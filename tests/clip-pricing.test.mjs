import assert from "node:assert/strict";
import test from "node:test";
import { estimateGraphCost } from "../src/estimate.mjs";

// Public video catalog excerpts. Only the edit has a price. No requests.
const select = (value, ...options) => ({ default: value, options: options.map(value => ({ value })) });
function clip(pricing, parameters, seconds, fields, strict = false) {
  const row = { id: "video", pricing, supported_parameters: { parameters } };
  const graph = {
    nodes: [{ id: "clip", type: "vupload", fields: { duration: seconds } },
      { id: "edit", type: "vedit", fields: { model: row.id, duration: 3, ...fields } }],
    links: [{ from: { node: "clip", port: "video" }, to: { node: "edit", port: "video" } }],
  };
  return estimateGraphCost(graph, { video: [row] }, { strict }).items[0];
}
function price(item, usd, basis = "catalog") {
  if (usd == null) return assert.equal(item.usd, null);
  assert.equal(item.basis, basis);
  assert.ok(Math.abs(item.usd - usd) < 1e-10, JSON.stringify(item));
}

test("PixVerse Swap takes the tier of the clip, including fractional seconds past five", () => {
  const p = { unit: "USD/video_clip", maximum_duration_seconds: 10, minimum: 0.15,
    up_to_5s_by_resolution: { "360p": 0.15, "540p": 0.15, "720p": 0.20 },
    over_5s_up_to_10s_by_resolution: { "360p": 0.30, "540p": 0.30, "720p": 0.40 } };
  const at = (s, resolution) => clip(p, { resolution: select("720p", "360p", "540p", "720p") }, s, { resolution });
  price(at(5), 0.20);
  price(at(5.01), 0.40);
  price(at(10, "540p"), 0.30);
  price(at(1.2, "360p"), 0.15);
  for (const s of [10.01, null, 0]) price(at(s), null);
  delete p.over_5s_up_to_10s_by_resolution["720p"];
  price(at(8.1), null);
});

test("P-Video caps the measured clip at the selected resolution and output FPS", () => {
  const p = { per_second_by_resolution: { "1080p": 0.02, "4k": 0.08 }, default_resolution: "1080p",
    frame_limits_by_resolution: { "1080p": 1200, "4k": 300 }, default_fps: 24, supported_fps: [24, 30, 60],
    high_fps_multiplier: 2, billing: "rate × ceil(min(measured source seconds, (frame limit − 2) / fps)); 60 FPS doubles the rate; Turbo has no surcharge" };
  const args = { resolution: select("1080p", "1080p", "4k"), fps: select(24, "24", "30", "60") };
  const at = fields => clip(p, args, 8.1, fields);
  price(at({}), 0.18);
  price(at({ fps: 60 }), 0.36);
  price(at({ modelOpts: { resolution: "4k" } }), 0.72);
  price(at({ resolution: "1080p", modelOpts: { resolution: "4k" } }), 0.18);
  price(at({ fps: 30, modelOpts: { fps: 60 } }), 0.18);
  price(at({ modelOpts: { target_resolution: "4k", fps: 60, turbo: true } }), 0.80);
  price(at({ modelOpts: { fps: 47 } }), null);
  delete p.frame_limits_by_resolution["4k"];
  price(at({ resolution: "4k" }), null);
});

test("Recast bills at least the source. The reservation is only certain at the cap", () => {
  const p = { unit: "video_second", duration_basis: "max_source_output", rounding: "ceil_whole_seconds",
    price_per_second: { "720p": 0.24 }, minimum_seconds: 5, maximum_seconds: 45, reservation_seconds: 45,
    reference_photos_free: true };
  const fields = { modelOpts: { reference_image_urls: ["https://example.invalid/photo.jpg"] } };
  const at = (s, strict) => clip(p, { resolution: select("720p", "720p") }, s, fields, strict);
  price(at(8.1), 2.16, "guess");
  assert.match(at(8.1).guesses.join(" "), /reserves 45 seconds.*longer of source and output/);
  price(at(8.1, true), null);
  price(at(5), 1.20, "guess");
  price(at(44.1), 10.80);
  price(at(45), 10.80);
  price(at(45, true), null); // Strict mode leaves out every step with modelOpts.
  for (const s of [4.99, 45.01, null]) price(at(s), null);
});

test("Mirelo 1.6 rounds the source and bills only samples sent in model options", () => {
  const p = { per_second: 0.01, num_samples: { min: 1, max: 4, default: 1 },
    supported_durations: Array.from({ length: 60 }, (_, i) => i + 1),
    billing: "per generated second (source length rounded up to whole seconds), multiplied by num_samples" };
  const at = (s, fields) => clip(p, {}, s, fields);
  price(at(8.1, { duration: 3.5, num_samples: 3 }), 0.09);
  price(at(8.1, { modelOpts: { num_samples: 3 } }), 0.27);
  price(at(8.1, { modelOpts: { num_samples: 9 } }), 0.36, "guess");
  price(at(60), 0.60);
  price(at(60.01), null);
  price(at(null), null);
});

test("Mirelo 2.0 caps each sample at the precise source length", () => {
  const p = { per_second: 0.0165, min_duration: 1, max_duration: 600, default_duration: 10, duration_step: 0.1,
    multiplier_parameter: "num_samples", multiplier_min: 1, multiplier_max: 4, multiplier_default: 2,
    billing: "Output sound seconds per sample. Video sound duration clamps to source length verified from media bytes. Fractional seconds are preserved." };
  const params = { duration: { type: "number", min: 1, max: 600, default: 10, step: 0.1 } };
  const at = (s, fields) => clip(p, params, s, fields);
  price(at(3.2, { duration: 10 }), 0.1056);
  price(at(8.1, { duration: 3 }), 0.099);
  price(at(3.25, { duration: undefined, num_samples: 4, modelOpts: { num_samples: 2 } }), 0.2145);
  price(at(9, { duration: 2.26, modelOpts: { num_samples: 3 } }), 0.11385);
  price(at(9, { duration: 3, modelOpts: { num_samples: 2.5 } }), 0.198, "guess");
  price(at(9, { duration: 3, num_samples: 2.5 }), 0.1485);
  price(at(0.99), null);
  price(at(null), null);
});
