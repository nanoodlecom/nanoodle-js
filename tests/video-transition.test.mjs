/** Frame counts, validation and cancellation outside the shared CLI cases. */
import assert from "node:assert/strict";
import test from "node:test";
import { h264Encoder, makeWithFfmpeg, mediaInfo } from "../conformance/lib/media.mjs";
import { bytesToDataUrl, dataUrlBytes } from "../src/media.mjs";
import { transitionVideo, videoTransitionPlan } from "../src/video-transition.mjs";

const size = { width: 720, height: 1280 }, first = { ...size, duration: 3 };
test("overlap is measured in frames and leaves both ends visible", () => {
  const plan = (a, b, duration) => videoTransitionPlan([a, b], duration);
  assert.deepEqual(plan(first, first), { ...size, sizes: [90, 90], overlap: 30 });
  assert.deepEqual(plan({ width: 3840, height: 2160, duration: 2 }, first, "0.15"),
    { width: 1920, height: 1080, sizes: [60, 90], overlap: 5 });
  for (const [a, b] of [[2, 90], [90, 2], [2, 2]]) {
    assert.equal(plan({ ...first, duration: a / 30 }, { duration: b / 30 }, 10).overlap, 1);
  }
  for (const duration of [0, NaN, 1 / 30, 601]) {
    assert.throws(() => plan(first, { duration }), { code: "media-failed" });
  }
});

test("unsupported options and cancellation stop before the first download", async () => {
  const url = "https://cdn.example/clip.mp4";
  let reads = 0;
  const fetch = () => { reads++; throw new Error("unexpected read"); };
  for (const effect of ["fade", "wipe", false, 0, ["wipeup"]]) {
    await assert.rejects(transitionVideo(url, url, { effect }, { fetch }), { code: "invalid-setting" });
  }
  for (const duration of [0, 0.09, 11, NaN, true, ["0.5"]]) {
    await assert.rejects(transitionVideo(url, url, { duration }, { fetch }), { code: "invalid-setting" });
  }
  await assert.rejects(transitionVideo(url, url, {}, { fetch, signal: AbortSignal.abort(new Error("stop")) }), /stop/);
  assert.equal(reads, 0);
});

const skip = await h264Encoder() ? false : "no ffmpeg with an H.264 encoder on PATH";
test("a short portrait clip and a landscape clip with different rates keep their first shape and silent track layout", { skip }, async () => {
  const clip = async source => bytesToDataUrl(await makeWithFfmpeg(["-f", "lavfi", "-i", source, "-c:v", "mpeg4"], "mp4"), "video/mp4");
  const a = await clip("color=red:s=90x160:r=25:d=0.2"), b = await clip("color=blue:s=160x90:r=10:d=1");
  const said = [];
  const joined = await transitionVideo(a, b, {}, { onProgress: text => said.push(text) });
  const info = await mediaInfo(dataUrlBytes(joined).bytes, "video/mp4");
  assert.deepEqual([info.width, info.height, info.frames, info.audio], [90, 160, 31, false]);
  assert.ok(said.some(s => /joining/.test(s)));
  assert.ok(joined === await transitionVideo(a, b, { effect: "crossfade", duration: 1 }));
  const stop = new AbortController();
  await assert.rejects(transitionVideo(a, b, {}, {
    signal: stop.signal, onProgress: text => { if (/joining/.test(text)) stop.abort(new Error("interrupted")); },
  }), /interrupted/);
});
