/** Mix audio and a soundtrack that keeps the video's sound: what the shared cases cannot see. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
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

test("files are closed and removed, also after a failure", { skip }, async () => {
  assert.deepEqual(await leftovers(() => mixSounds([{ url: steady(1, 0.1), volume: 1, start: 0 }], false)), []);
  const bad = [{ url: steady(1, 0.1), volume: 1, start: 0 }, { url: "data:audio/wav;base64,AAAA", volume: 1, start: 0 }];
  assert.deepEqual(await leftovers(() => assert.rejects(mixSounds(bad, false), { code: "media-failed", message: /read one of the sounds/ })), []);
  const video = await mediaFromFile(new URL("./fixtures/media/picture.mp4", import.meta.url).pathname);
  const long = AbortSignal.abort(new Error("stop"));
  assert.deepEqual(await leftovers(() => assert.rejects(muxSoundtrack(bytesToDataUrl(video.data, "video/mp4"), steady(1, 0.1), true,
    { volumes: { video: 1, audio: 1 }, signal: long }))), []);
});

test("a large sound may go into a mix, because the mix is what is sent", async () => {
  const graph = {
    nodes: [
      { id: "s", type: "aupload", fields: {} }, { id: "m", type: "mixaudio", fields: {} },
      { id: "t", type: "transcribe", fields: { model: "m1" } }, { id: "d", type: "aupload", name: "Direct", fields: {} },
      { id: "u", type: "transcribe", fields: { model: "m1" } },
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
