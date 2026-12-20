import test from "node:test";
import assert from "node:assert/strict";
import { estimateGraphCost } from "../src/index.mjs";

// NanoGPT /api/v1/3d-models, 2026-12-20, trimmed to the pricing selectors.
const meshy = {
  id: "meshy/t3-preview",
  pricing: {
    currency: "USD", per_run: 0.80, default_variant: "textured-2k-4k:static",
    per_run_by_variant: {
      "geometry:static": 0.40, "geometry:rigged": 0.60, "geometry:animated": 0.72,
      "textured-2k-4k:static": 0.80, "textured-2k-4k:rigged": 1, "textured-2k-4k:animated": 1.12,
      "textured-8k:static": 1, "textured-8k:rigged": 1.20, "textured-8k:animated": 1.32,
    },
  },
  supported_parameters: { defaults: { should_texture: true, texture_resolution: "2k", enable_rigging: false, enable_animation: false } },
};
const beetle = { topology: "quad", target_polycount: 7500, should_texture: true, texture_model: "meshy-7",
  texture_resolution: "4k", enable_pbr: true, target_formats: ["glb", "obj", "fbx"] };
function estimate(modelOpts, model = meshy, options = {}) {
  return estimateGraphCost({ nodes: [{ id: "mesh", type: "model3d", fields: { model: model.id, modelOpts } }], links: [] },
    { model3d: [model] }, options);
}

test("Meshy T3 prices the static 4K beetle, geometry, 8K, rigs and animations from their own rows", () => {
  assert.equal(estimate().usd, 0.80);
  assert.equal(estimate(beetle).usd, 0.80);
  for (const [surface, prices] of [
    [{ should_texture: false }, [0.40, 0.60, 0.72]],
    [{ texture_resolution: "2k" }, [0.80, 1, 1.12]],
    [beetle, [0.80, 1, 1.12]],
    [{ texture_resolution: "8k" }, [1, 1.20, 1.32]],
  ]) {
    for (const [i, usd] of prices.entries()) {
      const r = estimate({ ...surface, enable_rigging: i > 0, enable_animation: i === 2 });
      assert.equal(r.usd, usd);
      assert.equal(r.items[0].basis, "catalog");
      assert.equal(r.exact, true);
    }
  }
  const changed = structuredClone(meshy);
  changed.pricing.per_run_by_variant["textured-2k-4k:static"] = 0.71;
  assert.equal(estimate(beetle, changed).usd, 0.71);
  changed.supported_parameters = { parameters: {
    should_texture: { default: true }, texture_resolution: { default: "8k" },
    enable_rigging: { default: false }, enable_animation: { default: false },
  } };
  assert.equal(estimate({}, changed).usd, 1);
});

test("Meshy T3 keeps unknown variants conservative and strict free-form policy intact", () => {
  for (const opts of [{ texture_resolution: "16k" }, { enable_animation: true }, { enable_rigging: "false" },
    { should_texture: null }, { unknown: 10 }, { model: "other" }, { image_url: "https://example.test" }]) {
    const r = estimate(opts);
    assert.equal(r.usd, 1.32);
    assert.equal(r.exact, false);
    assert.equal(r.items[0].basis, "guess");
  }
  const missing = structuredClone(meshy);
  delete missing.pricing.per_run_by_variant["textured-2k-4k:static"];
  assert.equal(estimate(beetle, missing).exact, false);
  delete missing.pricing.per_run_by_variant;
  assert.equal(estimate(beetle, missing).exact, false);
  assert.equal(estimate(beetle, { ...meshy, id: "meshy/other" }).exact, false);
  assert.equal(estimate(beetle, meshy, { strict: true }).unpriced, 1);
});
