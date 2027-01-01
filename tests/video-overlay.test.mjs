/** Overlay video: the plan, the same bytes in every run, and what the shared cases cannot see. */
import assert from "node:assert/strict";
import test from "node:test";
import { h264Encoder, makeWithFfmpeg } from "../conformance/lib/media.mjs";
import { estimateGraphCost, Workflow } from "../src/index.mjs";
import { overlayPlan, overlayVideo } from "../src/local-media.mjs";
import { bytesToDataUrl, dataUrlBytes } from "../src/media.mjs";
import { overlayMoment, overlayTimes } from "../src/video-overlay.mjs";
import { assertNoVideoStamps } from "./harness/video-stamps.mjs";

const skip = await h264Encoder() ? false : "no ffmpeg with an H.264 encoder on PATH";

test("where the upper video goes", () => {
  const below = { width: 640, height: 360 }, plan = (fields, top = { width: 320, height: 180 }) => { const { x, y, w, h } = overlayPlan(below, top, fields); return `${w}x${h} at ${x},${y}`; };
  assert.equal(plan({}), "192x108 at 448,252");
  assert.equal(plan({ fitInside: true }), "192x108 at 448,252");
  assert.equal(plan({ scale: 100, fitInside: "1", x: 50 }, { width: 90, height: 160 }), "203x360 at 219,0");
  assert.equal(plan({ scale: 200, fitInside: true }), "640x360 at 0,0");
  assert.equal(plan({ scale: 200, fitInside: "false" }), "1280x720 at -640,-360");
  assert.equal(plan({ place: "top left", scale: "50" }), "320x180 at 0,0");
  assert.equal(plan({ place: "middle", y: 0 }), "192x108 at 224,0");
  assert.equal(plan({ x: "0", y: "12.5" }), "192x108 at 0,32");
  assert.equal(plan({ scale: 100, place: "top" }, { width: 90, height: 160 }), "640x1138 at 0,0");
  assert.equal(plan({ scale: 900, x: 500, y: -5 }), "2560x1440 at -1920,0");
  assert.equal(plan({ scale: 0.1, place: "left" }, { width: 4000, height: 10 }), "6x1 at 0,180");
});

test("half-pixel offsets round up just as in the editor", () => {
  const square = { width: 64, height: 64 };
  assert.deepEqual(overlayPlan(square, square, { x: 70, y: "70", scale: 30, fitInside: true }),
    { x: 32, y: 32, w: 19, h: 19 });
  assert.deepEqual(overlayPlan(square, square, { x: "14", y: 14, scale: 139 }),
    { x: -3, y: -3, w: 89, h: 89 });
});

test("which moment of the upper video shows", () => {
  const at = (time, ending) => overlayMoment(time, { start: 1, ending, seconds: 2 });
  assert.deepEqual([at(0.9), at(1), at(2.5), at(3), at(9)], [null, 0, 1.5, 2, 2]);
  assert.deepEqual([at(2.5, "loop"), at(3, "loop"), at(5.5, "loop")], [1.5, 0, 0.5]);
  assert.deepEqual([at(2.5, "leave"), at(3, "leave")], [1.5, null]);
});

test("a picture for each one below, and more when the upper video has more a second", () => {
  const begins = (...given) => overlayTimes(...given).map(([from]) => +from.toFixed(4));
  assert.deepEqual(begins([0, 0.5], 1, 2), [0, 0.5]);
  assert.deepEqual(begins([0, 0.5], 1, 6), [0, 0.1667, 0.3333, 0.5, 0.6667, 0.8333]);
  assert.deepEqual(begins([0.00005, 0.25, 0.25, 0.99995], 1, 1), [0, 0.25], "a moment from either end or twice is no picture of its own");
  assert.deepEqual(begins([0.4], 1, 1), [0, 0.4], "the first one shows from the start");
});

const clip = async (color, size, rate, seconds, ...more) => bytesToDataUrl(await makeWithFfmpeg(["-f", "lavfi", "-i", `${color}=s=${size}:r=${rate}:d=${seconds}`, ...more, "-c:v", "mpeg4"], "mp4"), "video/mp4");

test("the same file in every run, with no name of a program in it, and progress that says what happens", { skip }, async () => {
  const below = await clip("testsrc2", "320x180", 25, 1), top = await clip("testsrc", "160x90", 30, 0.4), said = [];
  const [first, second] = await Promise.all([1, 2].map(() => overlayVideo(below, top, { ending: "loop", scale: "60" }, { onProgress: (text) => said.push(text) })));
  assert.ok(first === second);
  assertNoVideoStamps(Buffer.from(dataUrlBytes(first).bytes));
  assert.ok(said.includes("reading the videos…") && said.some((text) => /^putting the videos together: 25 pictures of 320×180/.test(text)), said.join());
});

test("a stop ends the step, also in the middle of its work", { skip }, async () => {
  const below = await clip("testsrc2", "1280x720", 30, 8), top = await clip("testsrc", "160x90", 30, 0.4), controller = new AbortController();
  const work = overlayVideo(below, top, {}, { signal: controller.signal, onProgress: (text) => { if (text.startsWith("putting")) setTimeout(() => controller.abort(new Error("stop")), 50); } });
  await assert.rejects(work, /stop/);
  await assert.rejects(overlayVideo(below, top, {}, { signal: AbortSignal.abort(new Error("stop")) }), /stop/);
});

test("the step is free, and says what it misses", async () => {
  const step = (links) => ({ nodes: [{ id: "v", type: "vupload", fields: { video: "https://cdn.example/v.mp4" } }, { id: "x", type: "overlayvideo", fields: {} }],
    links: links.map((port, i) => ({ id: String(i), from: { node: "v", port: "video" }, to: { node: "x", port } })) });
  const { total, items } = estimateGraphCost(step(["video", "top"]), {});
  assert.deepEqual([total ?? 0, (items ?? []).length], [0, 0]);
  const refused = (links) => Workflow.fromJSON(step(links), { apiKey: "test-key" }).run().catch((e) => e.message);
  assert.match(await refused(["top"]), /^Connect the video below\./);
  assert.match(await refused(["video"]), /^Connect the video on top\./);
});
