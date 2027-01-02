import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { estimateGraphCost } from "../src/index.mjs";

// Public /api/v1/video-models entry captured 2026-11-13. No inference or quote POST.
const model = JSON.parse(readFileSync(new URL("./fixtures/ltx-reframe-catalog-2026-11-13.json", import.meta.url)));
const quote = (seconds, resolution, overrides = {}, pricing = model.pricing) => estimateGraphCost({
  nodes: [
    { id: "source", type: "vupload", fields: { duration: seconds } },
    { id: "reframe", type: "vedit", fields: { model: model.id, resolution, duration: 999, ...overrides } },
  ],
  links: [{ from: { node: "source", port: "video" }, to: { node: "reframe", port: "video" } }],
}, { video: [{ ...model, pricing }] });

test("Reframe bills fractional input seconds at the chosen output resolution", () => {
  for (const [resolution, rate] of [["720p", 0.1], ["1080p", 0.2]]) {
    for (const seconds of [0.5, 1, 5, 5.041667, 12.25, 60]) {
      const result = quote(seconds, resolution);
      assert.ok(Math.abs(result.usd - seconds * rate) < 1e-9, `${resolution}, ${seconds}s`);
      assert.equal(result.priced, 1);
      assert.equal(result.unpriced, 0);
      assert.equal(result.exact, false);
    }
  }
});

test("Reframe uses the catalog's 1080p default rather than the first/cheapest rate", () => {
  assert.equal(quote(5).usd, 1);
  assert.equal(quote(5, undefined, { modelOpts: { resolution: "720p" } }).usd, 0.5);
});

test("Reframe input limits and output-duration fields never become a price", () => {
  assert.equal(quote(5, "720p", {}, { ...model.pricing, maximum_seconds: 400, maximum_frames: 300, max_input_bytes: 100 }).usd, 0.5);
  assert.equal(quote(5, "1080p", { duration: 60, modelOpts: { duration: 1800 } }).usd, 1);
});

test("missing, invalid, or over-limit source duration remains unpriced", () => {
  for (const seconds of [undefined, null, "", 0, -1, NaN, Infinity, "5 seconds", 60.01]) {
    const result = quote(seconds, "720p");
    assert.equal(result.usd, 0, String(seconds));
    assert.equal(result.priced, 0);
    assert.equal(result.unpriced, 1);
  }
  // The model does not offer 4k, so the run sends its default, 1080p. In modelOpts it goes out as written.
  assert.equal(quote(5, "4k").usd, 1);
  assert.equal(quote(5, undefined, { modelOpts: { resolution: "4k" } }).unpriced, 1);
});

test("an unmeasured Reframe step leaves an explicit unpriced count beside the subtotal", () => {
  const result = estimateGraphCost({ nodes: [
    { id: "image", type: "image", fields: { model: "still" } },
    { id: "reframe", type: "vedit", fields: { model: model.id, duration: 5, resolution: "1080p" } },
  ], links: [] }, { video: [model], image: [{ id: "still", pricing: { per_image: { square: 3 } } }] });
  assert.equal(result.usd, 3);
  assert.equal(result.priced, 1);
  assert.equal(result.unpriced, 1);
});

// The current LTX row has independent rate tables for six jobs.
const ltx = {
  id: "lightricks/ltx-2.5/upscale",
  supported_parameters: { parameters: { mode: { default: "upscale" }, resolution: { default: "1080p" }, reference_image_url: {} } },
  pricing: { unit: "input_video_second", per_second_by_output_resolution: { "1080p": .08 }, modes: {
    upscale: { unit: "input_video_second", per_second_by_output_resolution: { "1080p": .08, "4k": .3, "8k": 1.2 } },
    reframe: { unit: "input_video_second", per_second_by_output_resolution: { "720p": .1, "1080p": .2 }, maximum_seconds: 60 },
    compositing: { unit: "input_video_second", minimum_billable_seconds: 1, maximum_seconds: 20,
      per_second_by_input_short_side: { up_to_720: .2, up_to_1080: .4, up_to_1440: .8, up_to_2176: 1.6 } },
    hdr: { unit: "input_video_second", per_second_by_input_pixel_count: { up_to_2073600: .2, up_to_3686400: .4, up_to_8294400: .8 } },
    "alpha-gen": { unit: "input_video_second", per_second_by_input_short_side: { up_to_1080: .1, up_to_1440: .25, up_to_2160: 1 } },
    "layout-to-render": { unit: "output_video_second", minimum_billable_seconds: 1,
      per_second_by_output_short_side: { up_to_720: .15, up_to_1080: .2, up_to_1920: .3 } },
  } },
};
const shot = { id: "lightricks/ltx-2.5/shot-edit", supported_parameters: { parameters: { keyframes: { type: "array" } } },
  pricing: { unit: "input_video_second", minimum_billable_seconds: 1, per_second_by_input_short_side: { up_to_720: .12, up_to_1080: .17 } } };

function edit(mode, duration, width, height, strict = false) {
  const row = mode === "shot-edit" ? shot : ltx;
  const still = { time: 0, image_url: "https://example.invalid/look.png" };
  const fields = { model: row.id, duration: 999, resolution: "1080p", modelOpts: row === shot ? { keyframes: [still] } : { mode } };
  const result = estimateGraphCost({
    nodes: [{ id: "clip", type: "vupload", fields: { duration, width, height } }, { id: "v", type: "vedit", fields }],
    links: [{ from: { node: "clip", port: "video" }, to: { node: "v", port: "video" } }],
  }, { video: [row] }, { strict });
  return result.items.find(item => item.nodeId === "v");
}

test("LTX prices a measured clip by short side or pixel count and honors mode-specific limits", () => {
  for (const [mode, width, height, price] of [
    ["upscale", 2560, 1440, .248], ["reframe", 2560, 1440, .62], ["hdr", 1440, 2560, 1.24],
    ["alpha-gen", 1440, 2560, .775], ["compositing", 2560, 1440, 3.2],
    ["compositing", 4096, 720, .8], ["shot-edit", 720, 1280, .48],
  ]) {
    const item = edit(mode, 3.1, width, height);
    assert.equal(item.basis, "catalog", mode);
    assert.ok(Math.abs(item.usd - price) < 1e-9, mode);
  }
  for (const [mode, seconds, w, h] of [["bad", 3], ["compositing", 20.01], ["reframe", 60.01],
    ["compositing", 1, 2177, 2177], ["hdr", 1, 3841, 2160], ["shot-edit", 1, 1921, 720], ["alpha-gen", null]]) {
    assert.equal(edit(mode, seconds, w, h).usd, null, mode);
  }
});

test("unknown input dimensions and predicted layout output use an upper estimate only", () => {
  for (const [mode, expected] of [["compositing", 6.4], ["shot-edit", .68], ["layout-to-render", 1.2]]) {
    const w = mode === "layout-to-render" ? 1280 : undefined;
    const item = edit(mode, 3.1, w, 720);
    assert.equal(item.basis, "guess");
    assert.equal(item.usd, expected);
    assert.equal(edit(mode, 3.1, w, 720, true).usd, null);
  }
});
