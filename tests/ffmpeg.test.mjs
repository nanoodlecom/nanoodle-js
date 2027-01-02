/**
 * How ffmpeg is run: choosing an encoder, stopping, cleaning up. Small shell scripts stand in for
 * the program, so what matters here is the same on every machine.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workflow, RunError } from "../src/index.mjs";
import { h264Args, isMissingAudioStream, runProgram, withTemp, writeInput } from "../src/ffmpeg.mjs";
import { extractVideoFrames, resizeCropImage, videoStills } from "../src/local-media.mjs";
import { encodePngRgba } from "../src/image-ops.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";
import { PNG_DATA_URL } from "./harness/mock-server.mjs";

/** Put scripts first (and alone) on PATH. Each one appends its arguments to `log`. */
async function programs(t, scripts) {
  const dir = await mkdtemp(join(tmpdir(), "nn-programs-"));
  const { PATH, TMPDIR } = process.env;
  const temp = join(dir, "tmp"), bin = join(dir, "bin"), log = join(dir, "log");
  await mkdir(temp);
  await mkdir(bin);
  for (const [name, body] of Object.entries(scripts)) {
    await writeFile(join(bin, name), `#!/bin/sh\necho "$@" >> '${log}'\n${body}\n`);
    await chmod(join(bin, name), 0o755);
  }
  process.env.PATH = bin;
  process.env.TMPDIR = temp;
  t.after(async () => {
    process.env.PATH = PATH;
    if (TMPDIR === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = TMPDIR;
    await rm(dir, { recursive: true, force: true });
  });
  return {
    calls: async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean),
    leftovers: () => readdir(temp),
  };
}
const only = (...encoders) => `case "$*" in ${encoders.map((e) => `*"${e}"*`).join("|")}) exit 0;; esac\necho "no such encoder" >&2\nexit 1`;
const posix = { skip: process.platform === "win32" && "shell scripts" };

test("H.264: libx264 with its quality settings when it works", posix, async (t) => {
  await programs(t, { ffmpeg: "exit 0" });
  assert.deepEqual(await h264Args({ crf: 20 }), ["-c:v", "libx264", "-crf", "20"]);
  assert.deepEqual(await h264Args({ crf: 18, preset: "ultrafast" }), ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "18"]);
});

test("H.264: openh264 never runs at its fixed default bit rate", posix, async (t) => {
  await programs(t, { ffmpeg: only("libopenh264 -rc_mode off") });
  assert.deepEqual(await h264Args({ crf: 20 }), ["-c:v", "libopenh264", "-rc_mode", "off"]);
});

test("H.264: an older openh264 gets a bit rate that suits the picture", posix, async (t) => {
  await programs(t, { ffmpeg: only("libopenh264 -b:v") });
  assert.deepEqual(await h264Args({ width: 1920, height: 1080, fps: 30 }), ["-c:v", "libopenh264", "-b:v", "31104000"]);
});

test("H.264: the search happens once, also when several steps ask together", posix, async (t) => {
  const { calls } = await programs(t, { ffmpeg: only("h264_nvenc") });
  const [a, b] = await Promise.all([h264Args(), h264Args()]);
  const searched = (await calls()).length;
  assert.equal(a[1], "h264_nvenc");
  assert.deepEqual(a, b);
  await h264Args();
  assert.equal((await calls()).length, searched);
});

test("H.264: without a working encoder the error names it, before a paid step runs", posix, async (t) => {
  await programs(t, { ffmpeg: "exit 1", ffprobe: "exit 0" });
  await assert.rejects(h264Args(), { code: "missing-tool", message: /H\.264/ });
  const { opts, calls } = stubProvider();
  const graph = graphOf([["a", "llm", { model: "m", prompt: "p" }], ["u", "upload", { image: PNG_DATA_URL }], ["d", "depthshift"]],
    ["u.image > d.image", "u.image > d.depth"]);
  await assert.rejects(Workflow.fromJSON(graph, opts).run(), { code: "missing-tool", nodeId: "d", message: /H\.264.*\(node d\)/ });
  assert.equal(calls.length, 0);
});

test("a run that is stopped while it looks for an encoder ends at once and leaves no program behind", posix, async (t) => {
  const { calls } = await programs(t, { ffmpeg: "exec /bin/sleep 20" });
  const { opts } = stubProvider();
  const graph = graphOf([["u", "upload", { image: PNG_DATA_URL }], ["d", "depthshift"]], ["u.image > d.image", "u.image > d.depth"]);
  const started = performance.now();
  await assert.rejects(Workflow.fromJSON(graph, opts).run({}, { timeoutMs: 300 }), (e) => e instanceof RunError && e.code === "timeout");
  assert.ok(performance.now() - started < 5000);
  assert.equal((await calls()).length, 1);
  // The interrupted search is not remembered as an answer.
  const again = new AbortController();
  const search = h264Args({}, { signal: again.signal });
  setTimeout(() => again.abort(new Error("enough")), 200);
  await assert.rejects(search, /enough/);
  assert.equal((await calls()).length, 2);
});

test("a stopped program is gone, and so is its folder", posix, async (t) => {
  const { leftovers } = await programs(t, { ffmpeg: "echo $$ > \"$1\"\nexec /bin/sleep 20" });
  const controller = new AbortController();
  let pid;
  await assert.rejects(withTemp(async (dir) => {
    const file = join(dir, "pid"), running = runProgram("ffmpeg", [file], { signal: controller.signal });
    running.catch(() => {});
    while (!(pid = Number(await readFile(file, "utf8").catch(() => "")))) await new Promise((r) => setTimeout(r, 10));
    controller.abort(new Error("stop now"));
    await running;
  }), /stop now/);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.deepEqual(await leftovers(), []);
});

test("a program that fails is quoted, without the name of its temporary folder", posix, async (t) => {
  await programs(t, { ffmpeg: "echo \"$1: Invalid data\" >&2\nexit 3" });
  await assert.rejects(withTemp((dir) => runProgram("ffmpeg", [join(dir, "clip1.mp4")])),
    (e) => e.code === "media-failed" && e.message === "ffmpeg failed (exit 3): clip1.mp4: Invalid data");
});

test("only a missing audio map gets the private marker, before the error excerpt is shortened", posix, async (t) => {
  await programs(t, { ffmpeg: 'echo "$1" >&2\nexit 1' });
  const prefix = "ffmpeg failed (exit 1): ", line = "Stream map '1:a:0' matches no streams.";
  const privateTail = "Error opening output file " + "/private".repeat(80) + "/out.wav";
  await assert.rejects(runProgram("ffmpeg", [`[out#0/wav @ 0xabc] Stream map '1:A:0' matches no streams.\r\n${privateTail}`]), e => {
    assert.equal(e.code, "media-failed");
    assert.equal(e.message, prefix + line);
    assert.equal(e.cause, undefined);
    assert.equal(isMissingAudioStream(e), true);
    assert.equal(isMissingAudioStream(new Error(e.message)), false);
    return true;
  });
  for (const text of ["Stream map '0:V:0' matches no streams.", `${privateTail}\nError opening input file /tmp/${line}`]) {
    await assert.rejects(runProgram("ffmpeg", [text]), e => {
      assert.equal(isMissingAudioStream(e), false);
      assert.equal(e.message, prefix + text.slice(-400));
      return true;
    });
  }
});

test("ffmpeg 8 can print the missing audio selector only in the next map error", posix, async (t) => {
  await programs(t, { ffmpeg: 'printf "%s\\n" "$1" >&2\nexit 234' });
  const empty = "Stream map '' matches no streams.", advice = "To ignore this, add a trailing '?' to the map.";
  const failed = selector => `Failed to set value '${selector}' for option 'map': Invalid argument`;
  const privateTail = "Error opening output file " + "/private".repeat(80) + "/out.wav";
  for (const [selector, lines] of [
    ["0:a:0", [empty, failed("0:a:0")]],
    ["1:a:0", [empty, advice, failed("1:a:0")]],
    ["1:a:0", ["[out#0/mp4] " + empty, "[warning] " + advice, "[error] " + failed("1:A:0") + "."]],
  ]) {
    await assert.rejects(runProgram("ffmpeg", [[...lines, privateTail].join("\r\n")]), e => {
      assert.equal(isMissingAudioStream(e), true);
      assert.equal(e.message, `ffmpeg failed (exit 234): Stream map '${selector}' matches no streams.`);
      return true;
    });
  }
  for (const lines of [
    [empty], [failed("0:a:0")], [failed("0:a:0"), empty], [empty, advice, failed("0:v:0")],
    [empty, failed("0:V:0"), failed("1:a:0")], [empty, "Invalid data", failed("0:a:0")],
    [empty, failed("2:a:0")], [empty, failed("1:a:0").replace("'map'", "'codec'")],
    [`Error opening input file /tmp/${empty}`, failed("1:a:0")],
  ]) {
    await assert.rejects(runProgram("ffmpeg", [lines.join("\n")]), e => {
      assert.equal(isMissingAudioStream(e), false, lines.join("\n"));
      return true;
    });
  }
});

test("a playlist in place of a file is refused, before ffmpeg opens what it lists", posix, async (t) => {
  const { calls } = await programs(t, { ffmpeg: "exit 1", ffprobe: "exit 1" }), home = "http://127.0.0.1:9/a.mp4";
  const lists = [`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n${home}`, "ffconcat version 1.0\nfile a.mp4", `<?xml version="1.0"?><!--${" ".repeat(70_000)}--><mpd profiles="urn:mpeg:dash:profile:isoff-on-demand:2011"><BaseURL>file:///a.mp4</BaseURL></mpd>`];
  for (const text of lists) for (const read of [(url) => videoStills(url), (url) => extractVideoFrames(url, { count: 1 }), (url) => resizeCropImage(url, "fit", 8, 8)]) {
    await assert.rejects(read("data:video/mp4;base64," + Buffer.from(text).toString("base64")), { code: "media-failed", message: /playlist/ });
  }
  assert.deepEqual(await calls(), []);
});

test("an address cannot make ffmpeg take a file for an AviSynth script", () => withTemp(async (dir) => {
  const named = async (url) => (await writeInput(dir, "video", Buffer.from("Version()"), url)).slice(-3);
  assert.deepEqual([await named("https://x.invalid/a.AVS?b"), await named("https://x.invalid/a.mkv")], ["bin", "mkv"]);
}));

test("48 frames start no more programs than 4 do", posix, async (t) => {
  // A clip of 60 pictures, one a second.
  const { calls } = await programs(t, {
    ffprobe: `case "$*" in
*show_frames*) echo '{"streams":[{"time_base":"1/1"}],"frames":['; i=0
  while [ $i -lt 59 ]; do echo "{\\"best_effort_timestamp\\":$i},"; i=$((i+1)); done; echo '{"best_effort_timestamp":59}]}';;
*packet=*) echo '{"packets":[{"pts_time":"0"},{"pts_time":"59"}]}';;
*) echo '{"streams":[{"codec_type":"video","width":2,"height":2}]}';;
esac`,
    ffmpeg: `for last; do :; done; dir="\${last%/*}"; i=0; while [ $i -lt 48 ]; do echo $i > "$dir/frame-$i.jpg"; i=$((i+1)); done`,
  });
  const started = [];
  for (const count of [4, 48]) {
    const before = (await calls()).length;
    const out = await extractVideoFrames("data:video/mp4;base64,AAAA", { count, gap: 1, dir: "start" });
    assert.equal(new Set(Object.values(out)).size, count);
    started.push((await calls()).length - before);
  }
  assert.equal(started[0], started[1]);
});

/** A clip with see-through parts, `kinds`: what ffmpeg makes of a picture in it by the ending that is asked for. */
async function clearClip(t, kinds, count) {
  const dir = await mkdtemp(join(tmpdir(), "nn-clear-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [kind, bytes] of Object.entries(kinds)) await writeFile(join(dir, kind), bytes);
  await programs(t, {
    ffprobe: `case "$*" in
*packet=*) echo '{"packets":[{"pts_time":"0"},{"pts_time":"${count}"}]}';;
*show_frames*) echo '{"streams":[{"time_base":"1/1"}],"frames":[${Array.from({ length: count }, (_, n) => `{"best_effort_timestamp":${n}}`)}]}';;
*) echo '{"streams":[{"codec_type":"video","codec_name":"vp9","pix_fmt":"yuv420p","width":2,"height":2,"tags":{"ALPHA_MODE":"1"}}]}';;
esac`,
    ffmpeg: `case "$*" in *"-c:v libvpx-vp9 -i"*|*libwebp*) ;; *) echo "read without the see-through parts" >&2; exit 1;; esac
for last; do :; done; kind="${dir}/\${last##*.}"
[ -e "$kind" ] || { echo "Unknown \${last##*.}" >&2; exit 1; }
i=0; case "$last" in *%d*) while [ $i -lt ${count} ]; do /bin/cp "$kind" "\${last%%%d*}$i.png"; i=$((i+1)); done;; *) /bin/cp "$kind" "$last";; esac`,
  });
  return extractVideoFrames("data:video/webm;base64,AAAA", { count, gap: 1, dir: "start" });
}

test("a see-through picture that takes more than its share of the room becomes a WebP, and never a JPEG", posix, async (t) => {
  const noise = await encodePngRgba(600, 600, randomBytes(600 * 600 * 4));
  assert.ok(noise.length * 4 / 3 > 2 ** 26 / 40);
  const kinds = (out) => [...new Set(Object.values(out).map((url) => url.slice(0, 15)))];
  await t.test("few pictures have room", async (t) => assert.deepEqual(kinds(await clearClip(t, { png: noise, webp: "x" }, 2)), ["data:image/png;"]));
  await t.test("many do not", async (t) => assert.deepEqual(kinds(await clearClip(t, { png: noise, webp: "x" }, 40)), ["data:image/webp"]));
  await t.test("an ffmpeg that writes no WebP keeps the PNG, up to 64 MB in all", async (t) => {
    await assert.rejects(clearClip(t, { png: noise }, 40), { code: "media-failed", message: "These frames are larger than 64 MB together. Take fewer frames or use a smaller video." });
  });
});

test("an ffmpeg that cannot read the see-through parts says so, and takes no picture without them", posix, async (t) => {
  await programs(t, {
    ffprobe: `case "$*" in
*packet=*) echo '{"packets":[{"pts_time":"0"}]}';;
*) echo '{"streams":[{"codec_type":"video","codec_name":"vp8","width":2,"height":2,"tags":{"alpha_mode":"1"},"time_base":"1/1"}],"frames":[{"best_effort_timestamp":0}]}';;
esac`,
    ffmpeg: `case "$*" in *"-c:v libvpx -i"*) echo "Unknown decoder 'libvpx'" >&2; exit 1;; esac`,
  });
  await assert.rejects(extractVideoFrames("data:video/webm;base64,AAAA", { count: 1 }), { code: "missing-tool", message: /see-through parts of the clip.*libvpx/ });
});

test("ffmpeg is looked for before anything bills, by the steps that always need it", posix, async (t) => {
  await programs(t, {});
  const paid = ["a", "llm", { model: "m", prompt: "p" }];
  const clip = ["v", "vupload", { video: "data:video/mp4;base64,AAAA" }], clip2 = ["w", ...clip.slice(1)];
  for (const [nodes, wires] of [
    [[clip, ["x", "extractaudio"]], ["v.video > x.video"]],
    [[clip, ["x", "vframes"]], ["v.video > x.video"]],
    [[clip, clip2, ["x", "combine"]], ["v.video > x.vid1", "w.video > x.vid2"]],
    [[["i", "upload", { image: PNG_DATA_URL }], ["x", "decide", { model: "m", mode: "choose", options: "a\nb", question: "q" }]], ["i.image > x.img1"]],
  ]) {
    const { opts, calls } = stubProvider();
    await assert.rejects(Workflow.fromJSON(graphOf([paid, ...nodes], wires), opts).run(), { code: "missing-tool", nodeId: "x", message: /ffmpeg/ });
    assert.equal(calls.length, 0);
  }
  // Without dedup matching clips are joined in JavaScript, so nothing is certain yet.
  const { opts, calls } = stubProvider();
  const graph = graphOf([paid, clip, clip2, ["x", "combine", { dedup: "false" }]], ["v.video > x.vid1", "w.video > x.vid2"]);
  await assert.rejects(Workflow.fromJSON(graph, opts).run(), RunError);
  assert.equal(calls.length, 1);
});
