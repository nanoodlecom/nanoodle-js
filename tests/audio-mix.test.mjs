/** Mix audio and a soundtrack that keeps the video's sound: what the shared cases cannot see. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { mixSoundtrack } from "../src/audio-mix.mjs";
import { emptyWav } from "../src/audio-ops.mjs";
import { Workflow, estimateGraphCost, mediaFromFile } from "../src/index.mjs";
import { mixSounds, muxSoundtrack } from "../src/local-media.mjs";
import { bytesToDataUrl, dataUrlBytes } from "../src/media.mjs";

const skip = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0 ? false : "ffmpeg not on PATH";

/** A steady level as a WAV data URL. */
function steady(level, seconds, rate = 44100) {
  const { bytes, samples } = emptyWav(Math.round(seconds * rate), 1, rate);
  samples.fill(level);
  return bytesToDataUrl(bytes, "audio/wav");
}
const samplesOf = (url) => new Int16Array(dataUrlBytes(url).bytes.slice(44).buffer);
const wire = (from, port, to, on) => ({ from: { node: from, port }, to: { node: to, port: on } });

/** Run work with a temporary folder of its own, and say what is left in it. */
async function leftovers(work) {
  const dir = await mkdtemp(join(tmpdir(), "mix-test-")), before = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  try { await work(); return await readdir(dir); }
  finally {
    if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before;
    await rm(dir, { recursive: true, force: true });
  }
}

test("a sound that spans several blocks has no seam", { skip }, async () => {
  // 65,536 samples are added at a time. The second sound starts one sample before the end of a block.
  const mixed = samplesOf(await mixSounds([
    { url: steady(100, 3), volume: 1, start: 0 }, { url: steady(1000, 2), volume: 0.5, start: 65535 / 44100 },
  ], false));
  assert.equal(mixed.length, 65535 + 2 * 44100);
  assert.deepEqual([65534, 65535, 65536, 131071, 131072].map((i) => mixed[i]), [100, 600, 600, 600, 600]);
  assert.deepEqual([3 * 44100 - 1, 3 * 44100, mixed.length - 1].map((i) => mixed[i]), [600, 500, 500]);
});

test("a repeated sound goes on with its first sample right after its last one", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "mix-loop-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // One shorter and one longer than the 65,536 samples that are added at a time. The video has no sound.
  const video = join(dir, "video.mp4"), seconds = 3.5;
  await copyFile(new URL("./fixtures/media/picture.mp4", import.meta.url), video);
  for (const length of [100, 70_001]) {
    const { bytes, samples } = emptyWav(length, 1, 48000), sound = join(dir, "sound.wav");
    for (let i = 0; i < length; i++) samples[i] = i % 30_011;
    await writeFile(sound, bytes);
    const mixed = await readFile(await mixSoundtrack(video, sound, { seconds, loop: true, volumes: { video: 1, audio: 1 } }, dir));
    const out = new Int16Array(mixed.buffer.slice(mixed.byteOffset + 44, mixed.byteOffset + mixed.length));
    assert.equal(out.length, seconds * 48000 * 2);
    assert.equal(out.findIndex((v, i) => Math.abs(v - samples[(i >> 1) % length]) > 1), -1, `${length} samples`);
  }
});

test("files are closed and removed, also after a failure", { skip }, async () => {
  assert.deepEqual(await leftovers(() => mixSounds([{ url: steady(1, 0.1), volume: 1, start: 0 }], false)), []);
  const bad = [{ url: steady(1, 0.1), volume: 1, start: 0 }, { url: "data:audio/wav;base64,AAAA", volume: 1, start: 0 }];
  assert.deepEqual(await leftovers(() => assert.rejects(mixSounds(bad, false), { code: "media-failed", message: /read one of the sounds/ })), []);
  const video = await mediaFromFile(new URL("./fixtures/media/picture.mp4", import.meta.url).pathname);
  const long = AbortSignal.abort(new Error("stop"));
  assert.deepEqual(await leftovers(() => assert.rejects(muxSoundtrack(bytesToDataUrl(video.data, "video/mp4"), steady(1, 0.1), true,
    { volumes: { video: 1, audio: 1 }, signal: long }))), []);
});

test("a long path to a silent MP4 keeps the added sound, but a misleading filename cannot hide damage", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "mix-silent-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // ffmpeg 6 and 7 repeat the output path after reporting the missing stream.
  const silent = join(dir, "long-".repeat(36) + "silent.mp4"), damaged = join(dir, "matches no streams.mp4");
  await copyFile(new URL("./fixtures/media/clipSilent.mp4", import.meta.url), silent);
  await writeFile(damaged, "broken MP4");
  const { bytes, samples } = emptyWav(2400, 1, 48000), sound = join(dir, "sound.wav");
  samples.fill(1500);
  await writeFile(sound, bytes);
  const mix = video => mixSoundtrack(video, sound, { seconds: 0.05, loop: false, volumes: { video: 1, audio: 1 } }, dir);
  const result = await readFile(await mix(silent));
  assert.equal(result.length, 44 + samples.length * 4);
  assert.ok(Math.abs(result.readInt16LE(44) - 1500) <= 1);
  await assert.rejects(mix(damaged), { code: "media-failed", message: /read the video’s own sound/ });
  await assert.rejects(mixSoundtrack(silent, silent, { seconds: 0.05, volumes: { video: 1, audio: 1 } }, dir),
    { code: "media-failed", message: "the audio input has no sound in it" });
});

test("a large sound may go into a mix, because the mix is what is sent", async () => {
  const graph = {
    nodes: [
      { id: "s", type: "aupload", fields: {} }, { id: "m", type: "mixaudio", fields: {} },
      { id: "t", type: "transcribe", fields: { model: "m1" } }, { id: "d", type: "aupload", name: "Direct", fields: {} },
      { id: "u", type: "llm", fields: { model: "m1", prompt: "What is this?" } },
    ],
    links: [wire("s", "audio", "m", "audio"), wire("m", "audio", "t", "audio"), wire("d", "audio", "u", "audio")],
  };
  const big = "data:audio/wav;base64," + "A".repeat(5 * 1024 * 1024), small = steady(1, 0.1);
  const refusal = (inputs) => Workflow.fromJSON(graph, { apiKey: "k", fetch: async () => { throw new Error("sent"); } }).run(inputs).then(() => null, (e) => e.code);
  assert.equal(await refusal({ Direct: big, Audio: small }), "body-too-large");
  assert.notEqual(await refusal({ Direct: small, Audio: big }), "body-too-large");
});

test("the steps are free", () => {
  const nodes = [{ id: "m", type: "mixaudio", fields: {} }, { id: "s", type: "soundtrack", fields: { keepSound: true } }];
  assert.deepEqual(estimateGraphCost({ nodes, links: [] }, {}), estimateGraphCost({ nodes: [], links: [] }, {}));
});
