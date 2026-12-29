/** Pictures, sound and clips edited on this computer: what comes out, compared by its content. */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workflow } from "../src/index.mjs";
import {
  compositeImages, concatVideos, decodePng, encodePngRgba, encodeWavMono, extractVideoFrames, fitImageJpeg,
  maskToSource, MP4CAT, muxSoundtrack, resizeCropImage, trimAudioToWav,
} from "../src/local-media.mjs";
import { loadPixels } from "../src/image-ops.mjs";
import { bytesToDataUrl, dataUrlBytes } from "../src/media.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
const needsFfmpeg = { skip: !hasFfmpeg && "ffmpeg not on PATH" };
const fixture = async (name, mime) =>
  bytesToDataUrl(await readFile(new URL("fixtures/media/" + name, import.meta.url)), mime);

/** A PNG whose pixels come from paint(x, y) → [r, g, b, a?]. */
async function png(w, h, paint) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([255, 255, 255, 255].map((_, c) => paint(i % w, Math.floor(i / w))[c] ?? 255), i * 4);
  return bytesToDataUrl(await encodePngRgba(w, h, rgba), "image/png");
}
const pixels = (url) => decodePng(dataUrlBytes(url).bytes);
const at = ({ w, rgba }, x, y) => [...rgba.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
const near = (got, want, tolerance, what) =>
  assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= tolerance), `${what}: got ${got}, wanted ${want}`);

/** Run ffmpeg in a folder of its own. "OUT" stands for the file to return. */
async function made(name, args, input) {
  const dir = await mkdtemp(join(tmpdir(), "nn-made-"));
  try {
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args.map((a) => (a === "OUT" ? join(dir, name) : a))], { input });
    assert.equal(r.status, 0, String(r.stderr));
    return await readFile(join(dir, name));
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const clip = (source, ...more) => made("a.mp4", ["-f", "lavfi", "-i", source, "-pix_fmt", "yuv420p", ...more, "OUT"])
  .then((bytes) => bytesToDataUrl(bytes, "video/mp4"));

/* ---- pictures ---- */

/** Set a JPEG's camera orientation: an APP1 segment with one TIFF entry. */
function turned(jpeg, orientation) {
  const exif = Buffer.from("ffe100224578696600004d4d002a00000008000101120003000000010001000000000000", "hex");
  exif.writeUInt16BE(orientation, 28);
  return Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
}

test("a photo is used the way its camera orientation shows it, as in a browser", needsFfmpeg, async () => {
  // Left red, right blue, with a green top left corner: every orientation puts them elsewhere.
  const stored = await pixels(await png(64, 32, (x, y) => (x < 16 && y < 16 ? [0, 255, 0] : x < 32 ? [255, 0, 0] : [0, 0, 255])));
  const jpeg = await made("a.jpg", ["-f", "rawvideo", "-pix_fmt", "rgba", "-s", "64x32", "-i", "pipe:0", "-q:v", "1", "OUT"], stored.rgba);
  // Where the stored top left and bottom right corners are shown.
  const L = 8, R = 56, T = 8, B = 24;
  const shown = {
    1: [64, 32, [L, T], [R, B]], 2: [64, 32, [R, T], [L, B]], 3: [64, 32, [R, B], [L, T]], 4: [64, 32, [L, B], [R, T]],
    5: [32, 64, [T, L], [B, R]], 6: [32, 64, [B, L], [T, R]], 7: [32, 64, [B, R], [T, L]], 8: [32, 64, [T, R], [B, L]],
  };
  for (const [tag, [w, h, corner, opposite]] of Object.entries(shown)) {
    const url = bytesToDataUrl(turned(jpeg, Number(tag)), "image/jpeg");
    for (const [what, result] of [
      ["composite", loadPixels(url)],
      ["resize", resizeCropImage(url, "fit", 64, 64).then((u) => loadPixels(u))],
      ["decide", fitImageJpeg(url, 2048, 1e6).then((u) => loadPixels(u))],
    ]) {
      const image = await result;
      assert.deepEqual([image.w, image.h], [w, h], `${what} ${tag}`);
      near(at(image, ...corner), [0, 255, 0, 255], 40, `${what} ${tag}`);
      near(at(image, ...opposite), [0, 0, 255, 255], 40, `${what} ${tag}`);
    }
    const source = await png(w, h, () => [9, 9, 9]);
    const mask = await pixels(await maskToSource(url, source));
    near(at(mask, ...corner), [0, 255, 0, 255], 40, `mask ${tag}`);
  }
});

test("resize refuses more than 8192 pixels a side before it draws, and before anything bills", async () => {
  const wide = await png(100, 1, () => [1, 2, 3]);
  await assert.rejects(resizeCropImage(wide, "exact", 8193, 1), { code: "invalid-setting" });
  // Only the picture's shape shows that this side grows too long.
  await assert.rejects(resizeCropImage(wide, "exact", 0, 100), { code: "invalid-setting", message: /10000×100/ });
  const { opts, calls } = stubProvider();
  const graph = graphOf([["a", "image", { model: "m", prompt: "p" }], ["r", "resize", { width: 9000 }]], ["a.image > r.image"]);
  await assert.rejects(Workflow.fromJSON(graph, opts).run(), { code: "invalid-setting", nodeId: "r" });
  assert.equal(calls.length, 0);
});

test("a resized picture may be larger than a request could carry", async () => {
  let seed = 1;
  const noise = () => (seed = (seed * 16807) % 2147483647) & 255;
  const url = await png(1300, 1100, () => [noise(), noise(), noise()]);
  assert.ok((await resizeCropImage(url, "exact", 1300, 1100)).length > 5e6);
});

test("a hosted picture is downloaded once, and its bytes say what it is", needsFfmpeg, async () => {
  const jpeg = await made("a.jpg", ["-f", "lavfi", "-i", "color=red:s=32x32", "-frames:v", "1", "OUT"]);
  let downloads = 0;
  const fetch = async () => { downloads++; return new Response(jpeg, { headers: { "content-type": "image/png" } }); };
  assert.match(await resizeCropImage("https://cdn.example/a.png", "fit", 16, 0, { fetch }), /^data:image\/jpeg/);
  assert.equal(downloads, 1);
  await maskToSource("https://cdn.example/mask.png", "https://cdn.example/a.png", { fetch });
  assert.equal(downloads, 3);
});

test("drawing lets other steps run and stops when the run does", async () => {
  const big = await png(1600, 1600, (x) => [x & 255, 0, 0]);
  const controller = new AbortController();
  let ticks = 0;
  const timer = setInterval(() => { if (++ticks === 3) controller.abort(new Error("stop")); }, 10);
  try {
    await assert.rejects(compositeImages([big, big, big, big, big, big], { layout: "grid" }, { signal: controller.signal }), /stop/);
  } finally { clearInterval(timer); }
});

test("unreadable media has a code, whichever reader finds it", async () => {
  const cut = "data:image/png;base64," + Buffer.from("89504e470d0a1a0a0000", "hex").toString("base64");
  const { opts } = stubProvider();
  const graph = graphOf([["u", "mupload", { model: "data:model/gltf-binary;base64,AAAA" }], ["s", "slice-3d"]], ["u.model > s.model"]);
  await assert.rejects(Workflow.fromJSON(graph, opts).run(), (e) => e.code === "media-failed" && e.result.errors[0].code === "media-failed");
  if (hasFfmpeg) await assert.rejects(resizeCropImage(cut, "fit", 4, 4), { code: "media-failed" });
  await assert.rejects(resizeCropImage("ftp://x/y", "fit", 4, 4), { code: "invalid-input" });
  await assert.rejects(resizeCropImage("", "fit", 4, 4), { code: "missing-input" });
});

/* ---- sound ---- */

const samplesOf = (url) => {
  const { bytes } = dataUrlBytes(url), view = new DataView(bytes.buffer, bytes.byteOffset);
  return Array.from({ length: (bytes.length - 44) / 2 }, (_, i) => view.getInt16(44 + i * 2, true) / 32768);
};

test("64-bit float WAV keeps its level instead of turning into noise", async () => {
  const n = 1600, head = encodeWavMono(new Float32Array(n), 16000).slice(0, 44), view = new DataView(head.buffer);
  view.setUint16(20, 3, true); view.setUint16(32, 8, true); view.setUint16(34, 64, true); view.setUint32(40, n * 8, true);
  const wav = bytesToDataUrl(Buffer.concat([head, Buffer.from(new Float64Array(n).fill(0.25).buffer)]), "audio/wav");
  const out = samplesOf(await trimAudioToWav(wav, 0, 0.05));
  assert.equal(out.length, 800);
  assert.ok(out.every((v) => Math.abs(v - 0.25) < 0.001));
});

test("a trim without a readable length takes 30 seconds, and a start past the end has a code", async () => {
  const wav = bytesToDataUrl(encodeWavMono(new Float32Array(8000 * 40), 8000), "audio/wav");
  for (const length of [undefined, "", "0", 0, "10s"]) assert.equal(samplesOf(await trimAudioToWav(wav, 0, length, 8000)).length, 240000);
  assert.equal(samplesOf(await trimAudioToWav(wav, "35", null, 8000)).length, 40000);
  await assert.rejects(trimAudioToWav(wav, 41, 1), { code: "media-failed", message: /past the end/ });
});

/* ---- clips ---- */

const tracks = (url) => MP4CAT.parseMp4(dataUrlBytes(url).bytes).tracks;
const seconds = (track) => track.samples.reduce((sum, s) => sum + s.dur, 0) / track.timescale;

/** When each picture of a file plays, according to ffprobe. */
async function playedAt(url) {
  const dir = await mkdtemp(join(tmpdir(), "nn-played-"));
  try {
    await writeFile(join(dir, "a.mp4"), dataUrlBytes(url).bytes);
    const r = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", join(dir, "a.mp4")],
      { encoding: "utf8" });
    return r.stdout.split("\n").map(parseFloat).filter(Number.isFinite).sort((a, b) => a - b);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test("clips joined without encoding keep picture and sound in step, however many there are", needsFfmpeg, async () => {
  const one = await fixture("ramp-sound.mp4", "video/mp4"); // B-frame delay and AAC priming in its edit lists
  const many = await concatVideos(Array(10).fill(one), false);
  const pictures = await playedAt(many);
  assert.equal(pictures.length, 100);
  assert.equal(pictures[0], 0);
  pictures.forEach((time, i) => assert.ok(Math.abs(time - i / 10) < 0.002, `picture ${i} plays at ${time}`));
  const sound = tracks(many).find((t) => t.kind === "audio");
  assert.ok(Math.abs(seconds(sound) - 10) < 0.05, `${seconds(sound)} s of sound for 10 s of pictures`);
});

test("a join of clips with different frame rates keeps the last picture and the full length", needsFfmpeg, async () => {
  const joined = await concatVideos([await clip("color=red:s=32x32:r=10:d=1"), await clip("color=blue:s=32x32:r=5:d=1")], false);
  const video = tracks(joined).find((t) => t.kind === "video");
  assert.equal(video.samples.length, 15);
  assert.ok(Math.abs(seconds(video) - 2) < 0.01);
});

test("Soundtrack pads an odd-sized clip when MP4 requires H.264 encoding", needsFfmpeg, async () => {
  // FFmpeg 8 can copy FFV1 into MP4. Use the Rust test's HuffYUV input to force the conversion.
  const odd = bytesToDataUrl(await made("a.avi", ["-f", "lavfi", "-i", "color=red:s=40x20:r=5:d=1",
    "-vf", "scale=33:17,setsar=1", "-c:v", "huffyuv", "-pix_fmt", "rgb24", "OUT"]), "video/x-msvideo");
  const out = await muxSoundtrack(odd, bytesToDataUrl(encodeWavMono(new Float32Array(16000), 16000), "audio/wav"));
  const video = tracks(out).find((t) => t.kind === "video");
  assert.deepEqual([video.width, video.height, video.samples.length], [34, 18, 5]);
  assert.equal(String.fromCharCode(...video.codecCfg.subarray(4, 8)), "avcC");
});

/* ---- frames ---- */

test("many frames cost one pass over the clip, not one each", needsFfmpeg, async () => {
  const long = await clip("testsrc2=s=640x360:r=24:d=20", "-preset", "ultrafast");
  for (const count of [4, 48]) {
    const notes = [];
    const out = await extractVideoFrames(long, { count, gap: 0.4, dir: "start", onProgress: (m) => notes.push(m) });
    assert.equal(Object.keys(out).length, count);
    assert.equal(notes.filter((m) => /extracting/.test(m)).length, 1);
  }
});

test("frames past the last picture: repeated going forward, counted from the end going back", needsFfmpeg, async () => {
  const short = await clip("testsrc2=s=64x64:r=10:d=1");
  const forward = await extractVideoFrames(short, { count: 6, gap: 0.3, dir: "start" });
  assert.deepEqual(Object.keys(forward), ["frame1", "frame2", "frame3", "frame4", "frame5", "frame6"]);
  assert.equal(new Set(Object.values(forward)).size, 4, "0, 0.3, 0.6 and the last");
  assert.equal(forward.frame6, forward.frame5);
  const back = await extractVideoFrames(short, { count: 3, gap: 0.3, dir: "end" });
  assert.equal(new Set(Object.values(back)).size, 3);
});

test("a range that cannot hold a frame is refused before the video is made", async () => {
  for (const fields of [{ stride: 0 }, { stride: 1.5 }, { startSec: -1 }, { startSec: 2, endSec: 1 }, { frames: 49 }]) {
    const { opts, calls } = stubProvider();
    const graph = graphOf([["v", "tvideo", { model: "m", prompt: "p" }], ["f", "vframes", fields]], ["v.video > f.video"]);
    await assert.rejects(Workflow.fromJSON(graph, opts).run(), { code: "invalid-setting", nodeId: "f" }, JSON.stringify(fields));
    assert.equal(calls.length, 0);
  }
});
