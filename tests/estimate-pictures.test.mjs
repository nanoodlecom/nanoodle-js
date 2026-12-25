/** Estimates of picture models that bill by settings or by the size of the source picture. Rows from the public catalog of 2026-12-25. */
import test from "node:test";
import assert from "node:assert/strict";
import { estimateGraphCost } from "../src/index.mjs";

/** A PNG that is nothing but its header: enough to know its size. */
function png(w, h) {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(bytes);
  bytes.writeUInt32BE(w, 16);
  bytes.writeUInt32BE(h, 20);
  return "data:image/png;base64," + bytes.toString("base64");
}

const block = (usd_per_started_block, megapixels_per_block) => ({ usd_per_started_block, megapixels_per_block });
const image = [
  { id: "ideogram/v4/fast", supported_parameters: { resolutions: ["1024x1024", "2048x2048"], max_output_images: 4 },
    pricing: { per_image: { "1024x1024": 0.010499, "2048x2048": 0.042 }, by_rendering_speed: { TURBO: { "1024x1024": 0.00525, "2048x2048": 0.021 }, QUALITY: { "1024x1024": 0.0175, "2048x2048": 0.069999 } }, currency: "USD" } },
  { id: "nano-banana-3", supported_parameters: { resolutions: ["1k", "2k"], max_output_images: 4 },
    pricing: { per_image: { "1k": 0.03552, "2k": 0.05232 }, billing: "actual_usage", web_search_per_call: 0.014, token_rates_per_million: { input: 1.5 }, currency: "USD" } },
  { id: "topaz-image-upscale", supported_parameters: { resolutions: ["scale", "2k", "4k", "8k"], max_output_pixels: 100000000, upscale_factor: { minimum: 1, maximum: 4, default: 2, applies_to: "scale" } },
    pricing: { per_image: {}, starting_at: 0.08, billing: "started_megapixel_blocks", megapixel_pixels: 1000000, area_basis: "output", target_megapixels: { "2k": 4.194304, "4k": 16.777216, "8k": 67.108864 }, target_integer_scale_tariff: "Targets exactly matching an integer scale use the scale tariff.",
      tariffs: [{ algorithm: "Standard V2", scale: block(0.08, 24), target: block(0.1, 24) }, { algorithm: "Bloom", scale: block(0.08, 2), target: block(0.1, 2) }, { algorithm: "Wonder 4", target: block(0.1, 8) }], currency: "USD" } },
  { id: "topaz-denoise-max", supported_parameters: { resolutions: ["source"], max_output_pixels: 100000000 },
    pricing: { per_image: {}, starting_at: 0.08, billing: "started_megapixel_blocks", megapixel_pixels: 1000000, area_basis: "source", tariffs: [{ algorithm: "Denoise Max", source: block(0.08, 20) }], currency: "USD" } },
  { id: "topaz/restore/image", supported_parameters: { resolutions: ["source"] }, pricing: { per_image: { source: 0.08 }, currency: "USD" } },
  { id: "plain", supported_parameters: { resolutions: ["1024x1024", "1536x1024", "1024x1536"] }, pricing: { per_image: { "1024x1024": 0.01, "1536x1024": 0.02, "1024x1536": 0.02 }, currency: "USD" } },
];
const model3d = [{ id: "microsoft/moge-3", architecture: { input_modalities: ["image"] },
  pricing: { per_run: 0.015, per_started_input_megapixel: 0.015, minimum_megapixels: 1, pixels_per_megapixel: 1000000, per_run_is_minimum: true, max_input_width: 2048, max_input_height: 2048, per_run_by_variant: { default: 0.015 }, default_variant: "default", currency: "USD" } }];

/** The estimate of one step with a picture on its first port: [usd, basis]. */
function priced(type, model, fields = {}, picture = null, opts) {
  const graph = { nodes: [{ id: "n", type, fields: { model, ...fields } }], links: [] };
  if (picture) {
    graph.nodes.push({ id: "p", type: "upload", fields: { image: picture } });
    graph.links.push({ from: { node: "p", port: "image" }, to: { node: "n", port: "image" } });
  }
  const { items: [item], usd } = estimateGraphCost(graph, { image, model3d }, opts);
  assert.equal(item.usd ?? 0, usd);
  return [item.usd && Number(item.usd.toFixed(6)), item.basis];
}

test("a rendering speed has prices of its own, and a web search is paid on top", () => {
  assert.deepEqual(priced("image", "ideogram/v4/fast", { size: "2048x2048" }), [0.042, "catalog"]);
  assert.deepEqual(priced("image", "ideogram/v4/fast", { size: "2048x2048", modelOpts: { rendering_speed: "TURBO" } }), [0.021, "catalog"]);
  assert.deepEqual(priced("image", "ideogram/v4/fast", { size: "1024x1024", modelOpts: { rendering_speed: "QUALITY" }, variations: 2 }), [0.035, "catalog"]);
  assert.deepEqual(priced("image", "nano-banana-3", { size: "2k", modelOpts: { enable_web_search: true } }), [0.06632, "catalog"]);
  assert.deepEqual(priced("image", "nano-banana-3", { size: "2k", modelOpts: { enable_web_search: false } }), [0.05232, "catalog"]);
});

test("Topaz bills started blocks of what comes out, at the rate of the algorithm", () => {
  const opts = (topaz_model, upscale_factor) => ({ size: "scale", modelOpts: { topaz_model, ...(upscale_factor ? { upscale_factor } : {}) } });
  const photo = png(2000, 1500); // 3 megapixels
  assert.deepEqual(priced("edit", "topaz-image-upscale", opts("Standard V2"), photo), [0.08, "catalog"], "12 MP is one block of 24");
  assert.deepEqual(priced("edit", "topaz-image-upscale", opts("Standard V2", 4), photo), [0.16, "catalog"], "48 MP is two");
  assert.deepEqual(priced("edit", "topaz-image-upscale", opts("Bloom"), photo), [0.48, "catalog"], "12 MP is six blocks of 2");
  assert.deepEqual(priced("edit", "topaz-image-upscale", opts("Bloom", 4), png(4000, 3000)), [4, "catalog"], "the picture is made smaller first: 100 MP at most");
  assert.deepEqual(priced("edit", "topaz-image-upscale", opts("Bloom")), [0.08, "guess"], "at least one block");
  assert.deepEqual(priced("edit", "topaz-image-upscale", { size: "scale" }, photo), [0.48, "guess"], "the dearest algorithm when none is named");
  assert.deepEqual(priced("edit", "topaz-denoise-max", { size: "source" }, png(6000, 4000)), [0.16, "catalog"], "24 MP is two blocks of 20");
});

test("Topaz to a target size: its area counts, and a whole multiple bills as a scale", () => {
  const to = (size, topaz_model) => ({ size, modelOpts: { topaz_model } });
  assert.deepEqual(priced("edit", "topaz-image-upscale", to("8k", "Wonder 4"), png(1000, 700)), [0.9, "catalog"], "67.1 MP is nine blocks of 8");
  assert.deepEqual(priced("edit", "topaz-image-upscale", to("8k", "Standard V2"), png(1000, 700)), [0.3, "catalog"]);
  assert.deepEqual(priced("edit", "topaz-image-upscale", to("8k", "Standard V2"), png(4096, 4096)), [0.24, "catalog"], "exactly twice the picture");
  assert.deepEqual(priced("edit", "topaz-image-upscale", to("8k", "Standard V2")), [0.3, "guess"]);
});

test("Topaz Restore bills every started 4 megapixels", () => {
  assert.deepEqual(priced("edit", "topaz/restore/image", { size: "source" }, png(2000, 2000)), [0.08, "catalog"]);
  assert.deepEqual(priced("edit", "topaz/restore/image", { size: "source" }, png(3000, 2000)), [0.16, "catalog"]);
  assert.deepEqual(priced("edit", "topaz/restore/image", { size: "source" }), [0.08, "guess"]);
  assert.deepEqual(priced("edit", "topaz/restore/image", { size: "source" }, "https://pictures.example/a.png"), [0.08, "guess"], "nothing is fetched");
  assert.deepEqual(priced("edit", "topaz/restore/image", { size: "source" }, null, { strict: true }), [null, "guess"], "a guess has no price in strict mode");
});

test("a 3D model can bill started megapixels of its picture, after it is made smaller", () => {
  assert.deepEqual(priced("model3d", "microsoft/moge-3", {}, png(800, 600)), [0.015, "catalog"]);
  assert.deepEqual(priced("model3d", "microsoft/moge-3", {}, png(1500, 1000)), [0.03, "catalog"]);
  assert.deepEqual(priced("model3d", "microsoft/moge-3", {}, png(6000, 6000)), [0.075, "catalog"], "2048 by 2048 is 4.2 MP");
  assert.deepEqual(priced("model3d", "microsoft/moge-3"), [0.015, "guess"]);
  assert.deepEqual(priced("model3d", "microsoft/moge-3", { image: png(1500, 1000) }), [0.03, "catalog"], "a picture in the step itself");
});

test("an edit that follows its picture is priced at the size that this gives", () => {
  const follow = { size: "1024x1024", matchSource: true };
  assert.deepEqual(priced("edit", "plain", follow, png(900, 600)), [0.02, "catalog"]);
  assert.deepEqual(priced("edit", "plain", follow, png(600, 600)), [0.01, "catalog"]);
  assert.deepEqual(priced("edit", "plain", follow), [0.02, "guess"]);
  assert.deepEqual(priced("edit", "plain", { size: "1024x1024" }), [0.01, "catalog"]);
});
