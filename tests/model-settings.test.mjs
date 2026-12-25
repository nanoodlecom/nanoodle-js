// The settings that only some picture and video models take (model-settings.mjs): the estimate
// follows what the run sends. What goes out is checked by the kit (provider/image-settings and
// jobs/video-settings). No request is sent.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { estimateGraphCost } from "../src/index.mjs";
import { RUNNERS } from "../src/nodes.mjs";

const catalog = JSON.parse(readFileSync(new URL("./fixtures/media-billing-catalog-2026-10-31.json", import.meta.url)));
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} != ${expected}`);
/** The price line of one video edit of a 5 s clip. */
function edit(model, fields, { strict = true, wired } = {}) {
  const nodes = [{ id: "src", type: "vupload", fields: { duration: 5 } }, { id: "t", type: "text", fields: { text: "4" } },
    { id: "n", type: "vedit", fields: { model, prompt: "x", ...fields } }];
  const links = [{ from: { node: "src", port: "video" }, to: { node: "n", port: "video" } }];
  if (wired) links.push({ from: { node: "t", port: "text" }, to: { node: "n", port: wired } });
  return estimateGraphCost({ nodes, links }, catalog, { strict }).items[0];
}

test("a frame rate that doubles the rate doubles the price", () => {
  const model = "pruna-ai/p-video/upscale";
  // This catalog bills the length of the source, which only the provider measures: always a guess.
  const usd = (fields) => edit(model, { resolution: "1080p", ...fields }, { strict: false }).usd;
  near(usd({ fps: "60" }), 0.20, "60 fps");
  near(usd({ fps: 60 }), 0.20, "60 fps as a number");
  near(usd({ fps: "30" }), 0.10, "30 fps");
  near(usd({}), 0.10, "the default, 24 fps");
  near(usd({ fps: "50" }), 0.10, "50 fps is not offered, so 24 goes out");
  near(usd({ fps: "30", modelOpts: { fps: "60" } }), 0.10, "the step wins over modelOpts");
  near(usd({ modelOpts: { fps: "60" } }), 0.20, "a blank frame rate leaves the copy");
});

test("every sample is billed, in strict mode too", () => {
  const model = "mirelo-ai/sfx2.0", at = (fields) => edit(model, { duration: "5.5", ...fields });
  const sample = at({ num_samples: "1" });
  assert.equal(sample.basis, "catalog");
  for (const [num_samples, count] of [["4", 4], [3, 3], ["9", 4], ["", 2], [undefined, 2], ["many", 2]]) {
    near(at({ num_samples }).usd, sample.usd * count, `num_samples ${num_samples}`);
  }
});

test("a wire into a setting that changes the price leaves the step unpriced in strict mode", () => {
  assert.equal(edit("mirelo-ai/sfx2.0", { duration: "5.5" }).basis, "catalog");
  for (const wired of ["num_samples", "fps"]) assert.equal(edit("mirelo-ai/sfx2.0", { duration: "5.5" }, { wired }).usd, null, wired);
});

test("a host without the warning hook is told through its progress line", async () => {
  const said = [];
  await RUNNERS.image({ id: "i", type: "image", fields: { model: "m", prompt: "x", steps: 20 } }, {},
    { image: async () => ["data:,"], progress: (message) => said.push(message) });
  assert.equal(said.length, 1);
  assert.match(said[0], /^steps .*--catalog/);
});
