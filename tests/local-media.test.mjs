/**
 * Local media nodes (resize / vframes / combine / soundtrack / trim / extractaudio).
 *
 * Pure-JS path (MP4CAT remux, PCM-WAV trim, PNG resize) runs without ffmpeg — same
 * algorithms as nanoodle/ play.html. ffmpeg is the heavy fallback for everything else.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { Workflow, mediaFromFile, MediaRef } from "../src/index.mjs";
import {
  resizePlan, encodeWavMono, concatVideos, resizeCropImage, trimAudioToWav, muxSoundtrack, MP4CAT,
} from "../src/local-media.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const media = (name) => join(here, "fixtures", "media", name);
const hasFfmpeg = !spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).error
  && spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

function skipWithoutFfmpeg(t) {
  // Must return: t.skip() only marks the test; it does not abort the body
  // (Node 20/22 then report exit 1 with fail=0 if the body later throws).
  // t.skip() returns undefined and does NOT abort the body: return true so callers
  // (`if (skipWithoutFfmpeg(t)) return;`) actually stop before shelling out to ffmpeg.
  if (!hasFfmpeg) { t.skip("ffmpeg not on PATH"); return true; }
  return false;
}

async function asDataUrl(path, mime) {
  const buf = await readFile(path);
  return `data:${mime};base64,${buf.toString("base64")}`;
}

/* ---------- resizePlan pure unit (no ffmpeg) ---------- */

test("resizePlan: fit never upscales and preserves aspect", () => {
  const p = resizePlan(200, 100, "fit", 100, 100);
  assert.equal(p.cw, 100);
  assert.equal(p.ch, 50);
  assert.equal(p.dw, 100);
  assert.equal(p.dh, 50);
});

test("resizePlan: exact stretches to box", () => {
  const p = resizePlan(200, 100, "exact", 50, 50);
  assert.equal(p.cw, 50);
  assert.equal(p.ch, 50);
  assert.equal(p.dw, 50);
  assert.equal(p.dh, 50);
});

test("resizePlan: fill covers and centers", () => {
  const p = resizePlan(200, 100, "fill", 50, 50);
  assert.equal(p.cw, 50);
  assert.equal(p.ch, 50);
  assert.ok(p.dw >= 50 && p.dh >= 50);
  assert.equal(p.dx, -25);
  for (const [value, expected] of [["", -25], ["bad", -25], [-3, 0], ["12.5", -6.25], [145, -50]]) {
    assert.ok(resizePlan(200, 100, "fill", 50, 50, value).dx === expected);
    assert.ok(resizePlan(100, 200, "fill", 50, 50, 50, value).dy === expected);
  }
  assert.equal(resizePlan(200, 100, "exact", 50, 50, 90).dx, 0);
});

test("resizePlan: missing both dims → null", () => {
  assert.equal(resizePlan(10, 10, "fit", 0, 0), null);
});

/* ---------- pure helpers (no ffmpeg) ---------- */

test("encodeWavMono: writes a valid PCM16 mono WAV header", () => {
  const samples = new Float32Array(160); // 10 ms @ 16 kHz
  for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i / 10);
  const wav = encodeWavMono(samples, 16000);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), "RIFF");
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), "WAVE");
  assert.equal(wav.length, 44 + samples.length * 2);
});

test("MP4CAT: matching fixtures remux without ffmpeg", async () => {
  const A = new Uint8Array(await readFile(media("clipA.mp4")));
  const B = new Uint8Array(await readFile(media("clipB.mp4")));
  assert.equal(MP4CAT.isMp4(A), true);
  assert.equal(MP4CAT.mp4ParamsMatch([A, B]), true);
  const out = MP4CAT.concatMp4([A, B], { dedup: false });
  assert.equal(MP4CAT.isMp4(out), true);
  assert.ok(out.length > A.length);
});

/* ---------- resize (pure PNG path — no ffmpeg) ---------- */

test("resize: fit shrinks a PNG and returns image MediaRef", async () => {
  const png = await asDataUrl(media("nn-red.png"), "image/png");
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "upload", fields: { image: png } },
      { id: "n2", type: "resize", fields: { mode: "fit", width: "32", height: "32" } },
    ],
    links: [{ id: "l1", from: { node: "n1", port: "image" }, to: { node: "n2", port: "image" } }],
  }, { apiKey: null });
  const result = await wf.run({});
  const out = result.get("Resize / crop");
  assert.ok(out instanceof MediaRef);
  assert.match(out.url, /^data:image\/png/);
  const bytes = await out.bytes();
  assert.ok(bytes.length > 20);
  // pure path: 64×48 fit into 32×32 → 32×24
  assert.equal(bytes[0], 0x89);
});

test("resizeCropImage pure: fit never needs ffmpeg for PNG", async () => {
  const png = await asDataUrl(media("nn-red.png"), "image/png");
  const out = await resizeCropImage(png, "fit", 32, 32);
  assert.match(out, /^data:image\/png;base64,/);
});

test("resize: missing width+height errors clearly", async () => {
  const png = await asDataUrl(media("nn-red.png"), "image/png");
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "upload", fields: { image: png } },
      { id: "n2", type: "resize", fields: { mode: "fit" } },
    ],
    links: [{ id: "l1", from: { node: "n1", port: "image" }, to: { node: "n2", port: "image" } }],
  }, { apiKey: null });
  await assert.rejects(wf.run({}), /width or height/i);
});

/* ---------- trim (pure PCM-WAV path — no ffmpeg) ---------- */

test("trim: slices wav to mono data:audio/wav", async () => {
  const wav = await mediaFromFile(media("nn-tone.wav"));
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "aupload", fields: {} },
      { id: "n2", type: "trim", fields: { start: "0", length: "0.25" } },
    ],
    links: [{ id: "l1", from: { node: "n1", port: "audio" }, to: { node: "n2", port: "audio" } }],
  }, { apiKey: null });
  const result = await wf.run({ Audio: wav });
  const out = result.get("Trim audio");
  assert.ok(out instanceof MediaRef);
  assert.match(out.mime || out.url, /wav|audio/i);
  const bytes = await out.bytes();
  assert.ok(bytes.length < 32078); // shorter than full 1s fixture
  assert.equal(String.fromCharCode(...bytes.slice(0, 4)), "RIFF");
});

test("trimAudioToWav pure: no ffmpeg for PCM WAV", async () => {
  const wav = await asDataUrl(media("nn-tone.wav"), "audio/wav");
  const out = await trimAudioToWav(wav, 0, 0.25, 16000);
  assert.match(out, /^data:audio\/wav/);
});

test("trim: start past end is a clear error", async () => {
  const wav = await mediaFromFile(media("nn-tone.wav"));
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "aupload", fields: {} },
      { id: "n2", type: "trim", fields: { start: "99", length: "1" } },
    ],
    links: [{ id: "l1", from: { node: "n1", port: "audio" }, to: { node: "n2", port: "audio" } }],
  }, { apiKey: null });
  await assert.rejects(wf.run({ Audio: wav }), /past the end/i);
});

/* ---------- extractaudio ---------- */

test("extractaudio: pulls audio track from mp4 → wav", async (t) => {
  if (skipWithoutFfmpeg(t)) return;
  const vid = await mediaFromFile(media("clipA.mp4"));
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "vupload", fields: {} },
      { id: "n2", type: "extractaudio", fields: { start: "0" } },
    ],
    links: [{ id: "l1", from: { node: "n1", port: "video" }, to: { node: "n2", port: "video" } }],
  }, { apiKey: null });
  const result = await wf.run({ Video: vid });
  const out = result.get("Extract audio");
  assert.ok(out instanceof MediaRef);
  const bytes = await out.bytes();
  assert.equal(String.fromCharCode(...bytes.slice(0, 4)), "RIFF");
});

/* ---------- vframes ---------- */

test("vframes: extracts N jpeg frames from video", async (t) => {
  if (skipWithoutFfmpeg(t)) return;
  const vid = await mediaFromFile(media("clipA.mp4"));
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "vupload", fields: {} },
      { id: "n2", type: "vframes", name: "Frames", fields: { frames: "2", gap: "0.2", dir: "start" } },
    ],
    links: [{ id: "l1", from: { node: "n1", port: "video" }, to: { node: "n2", port: "video" } }],
  }, { apiKey: null });
  const result = await wf.run({ Video: vid });
  // sink primary is frame1
  const f1 = result.get("Frames");
  assert.ok(f1 instanceof MediaRef);
  assert.match(f1.url, /^data:image\//);
  // full out map still has frame2
  assert.ok(result.nodes.n2.out.frame2);
  assert.match(result.nodes.n2.out.frame2, /^data:image\//);
});

test("vframes end-mode: 24fps clip with audio outlasting video still yields a frame", async (t) => {
  // Regression: EPS smaller than one frame interval + format duration (which tracks the
  // longer AUDIO stream) seeked past the last video frame's PTS → ffmpeg decoded zero
  // frames and "extend a video"-style graphs died before their paid node.
  if (skipWithoutFfmpeg(t)) return;
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "nn-vframes-"));
  try {
    const path = join(dir, "in.mp4");
    const r = spawnSync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc2=size=192x108:rate=24:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2.3",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path,
    ], { stdio: "ignore" });
    assert.equal(r.status, 0);
    const vid = await mediaFromFile(path);
    const wf = Workflow.fromJSON({
      nodes: [
        { id: "n1", type: "vupload", fields: {} },
        { id: "n2", type: "vframes", name: "Frames", fields: { frames: "1", dir: "end" } },
      ],
      links: [{ id: "l1", from: { node: "n1", port: "video" }, to: { node: "n2", port: "video" } }],
    }, { apiKey: null });
    const result = await wf.run({ Video: vid });
    const f1 = result.get("Frames");
    assert.ok(f1 instanceof MediaRef);
    assert.match(f1.url, /^data:image\//);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/* ---------- combine (pure MP4CAT path — no ffmpeg for matching mp4s) ---------- */

test("combine: concatenates two clips into one video", async () => {
  const a = await mediaFromFile(media("clipA.mp4"));
  const b = await mediaFromFile(media("clipB.mp4"));
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "vupload", name: "A", fields: {} },
      { id: "n2", type: "vupload", name: "B", fields: {} },
      { id: "n3", type: "combine", fields: { dedup: "false" } },
    ],
    links: [
      { id: "l1", from: { node: "n1", port: "video" }, to: { node: "n3", port: "clip1" } },
      { id: "l2", from: { node: "n2", port: "video" }, to: { node: "n3", port: "clip2" } },
    ],
  }, { apiKey: null });
  const result = await wf.run({ A: a, B: b });
  const out = result.get("Combine videos");
  assert.ok(out instanceof MediaRef);
  const bytes = await out.bytes();
  assert.ok(bytes.length > 1000);
  assert.equal(MP4CAT.isMp4(bytes), true);
  for (const shot of [a, b]) {
    const repeated = await wf.run({ A: shot, B: shot });
    const result = await repeated.get("Combine videos").bytes();
    const video = MP4CAT.parseMp4(result).tracks.find(t => t.kind === "video");
    assert.equal(video.samples.length, 50, "keep the same take when explicitly wired twice");
  }
});

test("concatVideos pure: matching mp4s remux without ffmpeg", async () => {
  const a = await asDataUrl(media("clipA.mp4"), "video/mp4");
  const b = await asDataUrl(media("clipB.mp4"), "video/mp4");
  const out = await concatVideos([a, b], false);
  assert.match(out, /^data:video\/mp4/);
});

// Like the model outputs in the train example. A is red with 44.1 kHz mono.
// C is blue, 192×96 at 25 fps with an 880 Hz / 32 kHz stereo tone. Both
// clips and the green silent insert last one second. All were made with lavfi.
test("combine: trimming a repeated opening frame also works on matching MP4s", async (t) => {
  if (skipWithoutFfmpeg(t)) return;
  const urls = await Promise.all(["clipA", "clipB"].map(name => asDataUrl(media(name + ".mp4"), "video/mp4")));
  const url = await concatVideos(urls, true);
  const input = Buffer.from(url.split(",")[1], "base64");
  const video = MP4CAT.parseMp4(input).tracks.find(t => t.kind === "video");
  assert.equal(video.samples.length, 49);
  const decoded = spawnSync("ffmpeg", ["-v", "error", "-xerror", "-i", "pipe:0", "-f", "null", "-"], { input });
  assert.equal(decoded.status, 0, decoded.stderr.toString());
});

test("combine: portrait display matrices survive matching phone clips", async (t) => {
  if (skipWithoutFfmpeg(t)) return;
  const shot = await readFile(media("clipA.mp4"));
  const start = shot.indexOf("tkhd") - 4;
  assert.ok(start > 0);
  const matrix = start + shot.readUInt32BE(start) - 44;
  [0, -65536, 0, 65536, 0, 0, 0, 0, 1073741824].forEach((n, i) => shot.writeInt32BE(n, matrix + i * 4));
  assert.ok(!MP4CAT.mp4ParamsMatch([shot, shot]));
  const src = "data:video/mp4;base64," + shot.toString("base64");
  const url = await concatVideos([src, src], false);
  const output = Buffer.from(url.split(",")[1], "base64");
  const v = MP4CAT.parseMp4(output).tracks.find(t => t.kind === "video");
  assert.deepEqual([v.width, v.height, v.transformed, v.samples.length], [120, 160, false, 50]);
});

test("combine: different video sizes, audio clocks and a silent middle shot", async (t) => {
  if (skipWithoutFfmpeg(t)) return;
  const urls = await Promise.all(["clipA", "clipSilent", "clipC"].map(name => asDataUrl(media(name + ".mp4"), "video/mp4")));
  for (const dedup of [false, true]) {
    const url = await concatVideos(urls, dedup);
    const input = Buffer.from(url.split(",")[1], "base64");
    const { tracks } = MP4CAT.parseMp4(input);
    const v = tracks.find(t => t.kind === "video");
    assert.deepEqual([v.width, v.height, v.samples.length], [160, 120, dedup ? 73 : 75]);

    // ffmpeg can exit successfully with damaged audio. Decode it and listen
    // for signal/silence/signal inside the shots, away from AAC boundaries.
    const audio = spawnSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-map", "0:a:0",
      "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"], { input });
    assert.equal(audio.status, 0, audio.stderr.toString());
    const pcm = audio.stdout;
    assert.ok(Math.abs(pcm.length / 16000 - v.samples.length / 25) < 0.04);
    for (const i of [0, 1, 2]) {
      let peak = 0;
      for (let j = i * 8000 + 3200; j < i * 8000 + 6400; j++) {
        peak = Math.max(peak, Math.abs(pcm.readInt16LE(j * 2)));
      }
      assert.ok(i === 1 ? peak < 10 : peak > 500, `shot ${i + 1}, peak ${peak}`);
    }
  }
});

test("combine: fewer than two clips errors", async () => {
  const a = await mediaFromFile(media("clipA.mp4"));
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "vupload", fields: {} },
      { id: "n2", type: "combine", fields: {} },
    ],
    links: [
      { id: "l1", from: { node: "n1", port: "video" }, to: { node: "n2", port: "clip1" } },
    ],
  }, { apiKey: null });
  await assert.rejects(wf.run({ Video: a }), /at least two clips/i);
});

/* ---------- soundtrack ---------- */

test("soundtrack: muxes wav onto video", async (t) => {
  if (skipWithoutFfmpeg(t)) return;
  const vid = await mediaFromFile(media("clipA.mp4"));
  const wav = await mediaFromFile(media("nn-tone.wav"));
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "vupload", fields: {} },
      { id: "n2", type: "aupload", fields: {} },
      { id: "n3", type: "soundtrack", fields: { loop: "false" } },
    ],
    links: [
      { id: "l1", from: { node: "n1", port: "video" }, to: { node: "n3", port: "video" } },
      { id: "l2", from: { node: "n2", port: "audio" }, to: { node: "n3", port: "audio" } },
    ],
  }, { apiKey: null });
  const result = await wf.run({ Video: vid, Audio: wav });
  const out = result.get("Soundtrack");
  assert.ok(out instanceof MediaRef);
  const bytes = await out.bytes();
  assert.ok(bytes.length > 500);
});

// lavfi fixtures: 30 purple frames at 25 fps with 1.75 s of old audio,
// and a 0.32 s 440 Hz MP3 with encoder delay. Neither audio length
// should change how many pictures survive the edit.
for (const loop of [false, true]) {
  test("soundtrack: keep every picture and a continuous audio clock, loop=" + loop, async t => {
    if (skipWithoutFfmpeg(t)) return;
    const url = await muxSoundtrack(await asDataUrl(media("picture.mp4"), "video/mp4"),
      await asDataUrl(media("beat.mp3"), "audio/mpeg"), loop);
    const input = Buffer.from(url.split(",")[1], "base64");
    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries",
      "stream=duration,nb_frames:packet=stream_index,duration", "-of", "json", "pipe:0"], { input });
    assert.equal(probe.status, 0, probe.stderr.toString());
    const { streams: [video, audio], packets } = JSON.parse(probe.stdout);
    assert.equal(+video.nb_frames, 30);
    assert.ok(Math.abs(+audio.duration - 1.2) < 0.025, audio.duration);
    const aac = packets.filter(p => p.stream_index === 1);
    assert.ok(aac.length > 50 && aac.slice(1, -1).every(p => p.duration === 1024), "gap at MP3 seam");
    const pcm = spawnSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-map", "0:a:0",
      "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"], { input });
    assert.equal(pcm.status, 0, pcm.stderr.toString());
    const peak = start => {
      let max = 0;
      for (let i = start; i < start + 800; i++) max = Math.max(max, Math.abs(pcm.stdout.readInt16LE(i * 2)));
      return max;
    };
    assert.ok(peak(800) > 500);
    assert.ok(loop ? peak(8000) > 500 : peak(8000) < 5);
  });
}

test("soundtrack: measure streamed Matroska without a duration header", async t => {
  if (skipWithoutFfmpeg(t)) return;
  const source = spawnSync("ffmpeg", ["-v", "error", "-i", media("picture.mp4"),
    "-map", "0:v:0", "-c:v", "copy", "-f", "matroska", "pipe:1"]);
  assert.equal(source.status, 0, source.stderr.toString());
  const clip = "data:video/x-matroska;base64," + source.stdout.toString("base64");
  const song = await asDataUrl(media("beat.mp3"), "audio/mpeg");
  const url = await muxSoundtrack(clip, song, false);
  const mp4 = MP4CAT.parseMp4(Buffer.from(url.split(",")[1], "base64"));
  assert.equal(mp4.tracks.find(t => t.kind === "video").samples.length, 30);
});

/* ---------- no longer unsupported ---------- */

test("materialize no longer warns on resize/vframes/combine/…", async () => {
  const { materialize } = await import("../src/graph.mjs");
  const { warnings } = materialize({
    nodes: [
      { id: "n1", type: "resize", fields: {} },
      { id: "n2", type: "vframes", fields: {} },
      { id: "n3", type: "combine", fields: {} },
      { id: "n4", type: "soundtrack", fields: {} },
      { id: "n5", type: "trim", fields: {} },
      { id: "n6", type: "extractaudio", fields: {} },
    ],
    links: [],
  });
  assert.equal(warnings.length, 0);
});

/* ---------- inpaint maskToSource (play.html parity) ------------------------ */

test("maskToSource: scales a small mask onto black at source size", async () => {
  const { maskToSource } = await import("../src/local-media.mjs");
  const { dataUrlBytes } = await import("../src/media.mjs");
  // 1×1 transparent PNG source and a 1×1 white mask — output is source-sized PNG
  const src = await asDataUrl(media("nn-red.png"), "image/png");
  const WHITE =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";
  const out = await maskToSource(WHITE, src);
  assert.match(out, /^data:image\/png;base64,/);
  // decode IHDR width/height from the pure PNG we just built
  const bytes = dataUrlBytes(out).bytes;
  const w = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
  const h = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
  // nn-red.png is 64×48
  assert.equal(w, 64);
  assert.equal(h, 48);
});

test("maskToSource: missing mask/source names the failure", async () => {
  const { maskToSource } = await import("../src/local-media.mjs");
  const src = await asDataUrl(media("nn-red.png"), "image/png");
  await assert.rejects(maskToSource(null, src), /couldn't read the mask/i);
  await assert.rejects(maskToSource(src, null), /couldn't read the source/i);
});
