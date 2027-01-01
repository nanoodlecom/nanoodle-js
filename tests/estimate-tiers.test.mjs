// Audit 2026-12-14 pricing findings (pricing-3, -5, -6, -8, -9, -12): the
// estimate prices the tier, duration, size and count the run actually sends,
// marks every figure it had to guess, and can refuse guesses (strict).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { estimateGraphCost } from "../src/index.mjs";

// Public catalog snapshot, not a payment receipt. No network/paid calls.
const catalog = JSON.parse(readFileSync(new URL("./fixtures/audit-1214-catalog.json", import.meta.url)));
const near = (actual, expected, msg) => assert.ok(Math.abs(actual - expected) < 1e-9, `${msg || ""} ${actual} != ${expected}`);

function one(type, model, fields = {}, { links = [], extraNodes = [], cats = catalog, opts } = {}) {
  const graph = { nodes: [{ id: "n", type, fields: { model, ...fields } }, ...extraNodes], links };
  const r = estimateGraphCost(graph, cats, opts);
  return { ...r, item: r.items && r.items.find((i) => i.nodeId === "n") };
}
const wire = (port, from = "src_" + port) => ({ from: { node: from, port: "image" }, to: { node: "n", port } });
const sources = (links) => links.map((l) => ({ id: l.from.node, type: "iupload", fields: {} }));

test("Universal Summarizer caps billed prompt tokens after estimating the full length", () => {
  for (const [chars, usd] of [[39196, 0.29997], [39200, 0.30], [39202, 0.30], [200000, 0.30]]) {
    const { item } = one("llm", "universal-summarizer", { prompt: "a".repeat(chars) });
    near(item.usd, usd);
    assert.equal(item.basis, "guess");
    assert.match(item.guesses.join(" "), /muriel_request/);
  }
  const strict = one("llm", "universal-summarizer", { prompt: "a".repeat(200000) }, { opts: { strict: true } });
  assert.equal(strict.item.usd, null);
  assert.equal(strict.unpriced, 1);
});

test("the full prompt selects the chat tier while the billing cap affects only input", () => {
  const pricing = {
    prompt: 2, completion: 3, request: 0.015, max_billable_prompt_tokens: 250,
    firstContextThresholdTokens: 1000, inputPer1kTokensAboveFirstThreshold: 0.004, outputPer1kTokensAboveFirstThreshold: 0.005,
    highContextThresholdTokens: 2000, inputPer1kTokensAbove200k: 0.006, outputPer1kTokensAbove200k: 0.007,
  };
  const cats = { chat: [{ id: "tiered", pricing }] };
  for (const [tokens, input, output] of [[1000, 2, 3], [1001, 4, 5], [2000, 4, 5], [2001, 6, 7]]) {
    const prompt = "a".repeat((tokens - 200) * 4);
    const { item } = one("llm", "tiered", { prompt, maxTokens: 123 }, { cats });
    near(item.usd, 0.015 + (250 * input + 123 * output) / 1e6);
    assert.equal(item.basis, "catalog");
  }
});

test("chat billing caps accept zero and whole decimal token counts", () => {
  const cost = cap => {
    const pricing = { prompt: 1, completion: 2, max_billable_prompt_tokens: cap };
    const cats = { chat: [{ id: "chat", pricing }] };
    return one("llm", "chat", { prompt: "a".repeat(3200), maxTokens: 5 }, { cats }).item.usd;
  };
  for (const cap of [0, "0"]) near(cost(cap), 10 / 1e6);
  near(cost(" 001 "), 11 / 1e6);
  for (const cap of [undefined, null, true, false, "", " ", "0x10", "1e2", "1.0", "bad", -1, 0.5, NaN, Infinity, [], [0], { toString: "0" }])
    near(cost(cap), 1010 / 1e6);
});

test("pricing-3: a bare video node is priced at the provider's default tier, not the cheapest number", () => {
  for (const [model, usd] of [
    ["google/gemini-omni-flash/v1.1", 1.04],      // 0.13/s × 8 s at 720p
    ["skywork-ai/skyreels-v4", 1.75],             // standard 1080p 0.35/s × 5 s
    ["heygen/heygen-video-1", 0.18],
    ["pruna-ai/p-video-2/text-to-video", 0.125],
    ["blackforestlabs/flux-3.1-video", 0.60],
    ["kling-4.0", 1.2925],
    ["wan-26-flash", 0.25],                       // audio on by default: 0.05/s × 5 s
    ["bytedance-seedance-2-0-mini", 0.60],
  ]) {
    const r = one("tvideo", model, { prompt: "a fox" });
    near(r.usd, usd, model);
    assert.equal(r.item.basis, "catalog", model);
    assert.equal(r.guessed, 0, model);
  }
});

test("pricing-3: the requested resolution and duration are priced, as the executor sends them", () => {
  near(one("tvideo", "google/gemini-omni-flash/v1.1", { resolution: "4k", duration: "10" }).usd, 3.90);
  near(one("tvideo", "skywork-ai/skyreels-v4", { resolution: "1080p", duration: "15" }).usd, 5.25);
  // Image-to-video uses its own rate when the catalog lists one.
  const i2v = one("ivideo", "google/gemini-omni-flash/v1.1", {});
  assert.equal(i2v.item.basis, "catalog");
  assert.ok(i2v.usd >= 1.04);
});

test("pricing-3: a tier the catalog does not list is the dearest entry, marked a guess", () => {
  const cats = { video: [{ id: "toy", pricing: { per_second_by_resolution: { "480p": 0.01, "720p": 0.05, "1080p": 0.2 } },
    supported_parameters: { parameters: { resolution: { default: "720p" }, duration: { default: "5" } } } }] };
  const r = one("tvideo", "toy", { resolution: "8k", duration: "5" }, { cats });
  near(r.usd, 1.0); // 0.2 × 5, never the first (cheapest) entry
  assert.equal(r.item.basis, "guess");
  assert.equal(r.exact, false);
  assert.match(r.item.guesses.join(" "), /8k/);
  const listed = one("tvideo", "toy", { resolution: "720p", duration: "5" }, { cats });
  near(listed.usd, 0.25);
  assert.equal(listed.item.basis, "catalog");
});

test("pricing-3: an unrecognised pricing shape is a guess; strict mode refuses it", () => {
  const loose = one("tvideo", "minimax/h3-highspeed", { prompt: "x" });
  assert.equal(loose.item.basis, "guess");
  assert.equal(loose.exact, false);
  assert.equal(loose.priced, 1);
  assert.equal(loose.guessed, 1);
  const strict = one("tvideo", "minimax/h3-highspeed", { prompt: "x" }, { opts: { strict: true } });
  assert.equal(strict.usd, 0);
  assert.equal(strict.priced, 0);
  assert.equal(strict.unpriced, 1);
  assert.equal(strict.guessed, 1);
  assert.equal(strict.item.usd, null);
  assert.equal(strict.item.basis, "guess");
  // The generic scan never takes the smallest number, and nested resolution maps are not flat prices.
  const cats = { video: [{ id: "odd", pricing: { weird_rates: { "720p": { per_second: 0.02 }, "1080p": { per_second: 0.3 } }, supported_durations: [5, 10] } }] };
  const odd = one("tvideo", "odd", { resolution: "720p", duration: "10" }, { cats });
  near(odd.usd, 0.2); // the requested 720p entry × 10 s; never 0.02 flat, never the duration list
  assert.equal(odd.item.basis, "guess");
});

test("pricing-3: catalog minimums hold on every pricing shape", () => {
  for (const pricing of [
    { per_second_by_resolution: { "720p": 0.01 }, minimum: 0.5 },
    { per_second: 0.01, minimum_price: 0.5 },
    { per_video: 0.1, minimum_price_by_resolution: { "720p": 0.5 } },
  ]) {
    const cats = { video: [{ id: "floor", pricing, supported_parameters: { parameters: { resolution: { default: "720p" } } } }] };
    near(one("tvideo", "floor", { duration: "5" }, { cats }).usd, 0.5, JSON.stringify(pricing));
  }
});

// A model that lists its lengths gets its default for any other (model-settings.mjs), so that is priced.
test("pricing-8: a duration under the catalog's minimum is priced at the default the run sends", () => {
  near(one("tvideo", "sand-ai/magi-2", { duration: "1" }).usd, 0.40);                        // 5 s × 0.08
  near(one("tvideo", "pruna-ai/p-video-2-pro/text-to-video", { duration: "1" }).usd, 0.175);     // 5 s × 0.035 (speed, 768p defaults)
  near(one("tvideo", "copycat/interview", { duration: "1" }).usd, 2.20);                     // $0.70 + 15 s × $0.10
});
// A length in modelOpts goes out as written when the step has none and the catalog no default.
const withoutDefault = (id) => {
  const row = structuredClone(catalog.video.find((m) => m.id === id));
  delete row.supported_parameters.parameters.duration.default;
  delete row.pricing.default_duration;
  return { cats: { video: [row] } };
};
test("pricing-8: a modelOpts length under the catalog's minimum is priced at the minimum", () => {
  near(one("tvideo", "sand-ai/magi-2", { modelOpts: { duration: "1" } }, withoutDefault("sand-ai/magi-2")).usd, 0.32); // 4 s × 0.08
  near(one("tvideo", "copycat/interview", { modelOpts: { duration: "1" } }, withoutDefault("copycat/interview")).usd, 1.50); // $0.70 + 8 s × $0.10
});

test("pricing-5: an image with no size is priced at the 1024x1024 the executor sends", () => {
  const r = one("image", "flux-realism", { prompt: "x", variations: 4 });
  near(r.usd, 0.3604);
  assert.equal(r.item.basis, "catalog");
  near(one("image", "ernie-image", { prompt: "x" }).usd, 0.010486);
  // A catalog that does not list that size cannot price it: dearest entry, a guess.
  const cats = { image: [{ id: "tiers", pricing: { per_image: { "1k": 0.02, "2k": 0.06 } } }] };
  const blank = one("image", "tiers", { prompt: "x" }, { cats });
  near(blank.usd, 0.06);
  assert.equal(blank.item.basis, "guess");
  const sized = one("image", "tiers", { prompt: "x", size: "1k" }, { cats });
  near(sized.usd, 0.02);
  assert.equal(sized.item.basis, "catalog");
  assert.equal(sized.exact, true);
});

test("pricing-5: models billed on actual usage are never exact", () => {
  const r = one("image", "gpt-image-2.6-flare", { prompt: "x", size: "1k" });
  assert.equal(r.item.basis, "catalog");
  assert.equal(r.item.exact, false);
  assert.equal(r.exact, false);
});

test("pricing-6: edit reference-image surcharges are priced", () => {
  const l1 = [wire("image")];
  near(one("edit", "flux-2-flex", { prompt: "x" }, { links: l1, extraNodes: sources(l1) }).usd, 0.12);
  const l9 = ["image", "image2", "image3", "image4", "image5", "image6", "image7", "image8", "image9"].map((p) => wire(p));
  near(one("edit", "minimax-h3/image-edit", { prompt: "x", size: "1k" }, { links: l9, extraNodes: sources(l9) }).usd, 0.07); // 0.03 + 8 × 0.005
  const l4 = l9.slice(0, 4);
  near(one("edit", "minimax-h3-image", { prompt: "x" }, { links: l4, extraNodes: sources(l4) }).usd, 0.064);              // 0.04 + 3 × 0.008
  // References beyond max_input_images are not sent, so they are not priced.
  const cats = { image: [{ id: "cap", pricing: { per_image: { "1024x1024": 0.01 }, extra_reference_image_per_output: 1, included_reference_images: 1 }, supported_parameters: { max_input_images: 2 } }] };
  near(one("edit", "cap", { prompt: "x" }, { links: l9, extraNodes: sources(l9), cats }).usd, 1.01);
  // A usage-billed edit cannot price what its references add.
  assert.equal(one("edit", "gpt-image-2.6-flare", { prompt: "x", size: "1k" }, { links: l1, extraNodes: sources(l1) }).item.basis, "guess");
});

test("pricing-12: an edit asks for its variations, as an image does", () => {
  const l1 = [wire("image")];
  near(one("edit", "flux-2-flex", { prompt: "x", variations: 3 }, { links: l1, extraNodes: sources(l1) }).usd, 0.36);
  near(one("image", "flux-realism", { prompt: "x", variations: 2 }).usd, 0.1802);
});

test("pricing-9: per-request fees, sample counts, long-context rates and 3D input variants", () => {
  near(one("tvideo", "copycat/interview", { duration: "8" }).usd, 1.50);               // $0.70 fixed + 8 × $0.10
  near(one("music", "mirelo-ai/sfx2.0", { prompt: "rain" }).usd, 0.99);                // 0.0165 × 30 s × 2 samples
  near(one("music", "mirelo-ai/sfx2.0", { prompt: "rain", extraJson: '{"num_samples":1}' }).usd, 0.495);
  const many = one("music", "mirelo-ai/sfx2.0", { prompt: "rain", extraJson: '{"num_samples":9}' });
  near(many.usd, 1.98);                                                                // at most 4 samples
  assert.equal(many.item.basis, "guess");
  near(one("music", "mirelo-ai/sfx2.0", { prompt: "rain", extraJson: '{"num_samples":-4}' }).usd, 1.98); // out of range: the most it can bill
  // 45 200 prompt tokens is past the 32k threshold: the whole request moves to the dearer rates.
  const long = one("llm", "bytedance/doubao-seed-character", { prompt: "a".repeat(180000), maxTokens: 4000 });
  near(long.usd, (0.22 * 45200 + 1.1 * 4000) / 1e6);
  near(one("llm", "bytedance/doubao-seed-character", { prompt: "hi", maxTokens: 4000 }).usd, (0.15 * 201 + 0.37 * 4000) / 1e6);
  near(one("llm", "fastgpt", { prompt: "hi" }).usd, 0.015);
  assert.equal(one("llm", "universal-summarizer", { prompt: "hi" }).item.basis, "guess"); // muriel_request is not modelled
  // Tripo P1 bills image input at its own variant.
  const img = [wire("image")];
  near(one("model3d", "tripo3d/p1", {}, { links: img, extraNodes: sources(img) }).usd, 0.60);
  near(one("model3d", "tripo3d/p1", { image: "https://example.test/a.png" }).usd, 0.60);
  near(one("model3d", "tripo3d/p1", { prompt: "a chair" }).usd, 0.48);
  assert.equal(one("model3d", "microsoft/moge-2", {}).item.basis, "guess"); // per_started_input_megapixel
  // The audio switch's multiplier applies when sound is on.
  near(one("tvideo", "kling-v30-std", { modelOpts: { sound: true } }).usd, 0.42 * 1.5);
  near(one("tvideo", "kling-v30-std", {}).usd, 0.42);
  // Veo 3.1 text-to-video bills its own rate, not the image-to-video one.
  near(one("tvideo", "veo3-1-video", { resolution: "1080p" }).usd, 0.65 * 8);
});

test("a negative figure never lowers the total", () => {
  const r = estimateGraphCost({ nodes: [
    { id: "a", type: "image", fields: { model: "flux-realism", prompt: "x" } },
    { id: "b", type: "llm", fields: { model: "bytedance/doubao-seed-character", prompt: "hi", maxTokens: "-5000" } },
  ], links: [] }, catalog);
  near(r.usd, 0.0901);
  assert.equal(r.unpriced, 1);
  assert.equal(r.items[1].usd, null);
});

test("estimateGraphCost lists one item per billable node and keeps its old fields", () => {
  const graph = { nodes: [
    { id: "t", type: "text", fields: { text: "hi" } },
    { id: "a", type: "image", fields: { model: "flux-realism", prompt: "x" } },
    { id: "b", type: "tvideo", fields: { model: "minimax/h3-highspeed", prompt: "x" } },
    { id: "c", type: "tvideo", fields: { model: "not-in-catalog", prompt: "x" } },
  ], links: [] };
  const r = estimateGraphCost(graph, catalog);
  assert.deepEqual(Object.keys(r).sort(), ["exact", "guessed", "items", "priced", "unpriced", "usd"]);
  assert.deepEqual(r.items.map((i) => [i.nodeId, i.basis]), [["a", "catalog"], ["b", "guess"], ["c", null]]);
  assert.equal(r.priced, 2);
  assert.equal(r.unpriced, 1);
  assert.equal(r.guessed, 1);
  assert.equal(r.items[2].usd, null);
  near(r.usd, r.items[0].usd + r.items[1].usd);
  const strict = estimateGraphCost(graph, catalog, { strict: true });
  near(strict.usd, r.items[0].usd);
  assert.equal(strict.priced, 1);
  assert.equal(strict.unpriced, 2);
});

// ---- Verification pass: what the first fix still priced as "catalog" when the
// catalog did not say how long the run is, and guesses it raised for fields
// that do not apply to the request (strict mode refused honest callers).

test("pricing-3/-8: a clip length nobody states is a guess at the longest listed length", () => {
  // Kling motion control lists 3-30 s and follows the motion video; the run sends no duration.
  const motion = one("tvideo", "kling-v30-std-motion-control", { prompt: "x" });
  near(motion.usd, 0.126 * 30);
  assert.equal(motion.item.basis, "guess");
  assert.match(motion.item.guesses.join(" "), /how long/);
  // One listed length is a stated length.
  const hailuo = one("tvideo", "minimax-hailuo-23-pro", { prompt: "x" });
  near(hailuo.usd, 0.098 * 5);
  assert.equal(hailuo.item.basis, "catalog");
  // A duration the request sends is not assumed, even when the catalog lists others.
  const sent = one("tvideo", "kling-v30-std-motion-control", { prompt: "x", duration: "4" });
  near(sent.usd, 0.126 * 4);
  assert.equal(sent.item.basis, "catalog");
  // With no node duration and no parameter default, a modelOpts duration goes out on the wire.
  const viaOpts = one("tvideo", "kling-v30-std-motion-control", { prompt: "x", modelOpts: { duration: 6 } });
  near(viaOpts.usd, 0.126 * 6);
  assert.equal(viaOpts.item.basis, "catalog");
  // A per-clip table with no default: the dearest clip, not the first key.
  const cats = { video: [{ id: "clips", pricing: { per_duration: { 5: 0.5, 10: 1.0 } } },
    { id: "flat", pricing: { per_video: 0.3 } }, { id: "persec", pricing: { per_second: 0.1 } }] };
  const clips = one("tvideo", "clips", { prompt: "x" }, { cats });
  near(clips.usd, 1.0);
  assert.equal(clips.item.basis, "guess");
  // A flat price does not depend on the length, so nothing is assumed.
  assert.equal(one("tvideo", "flat", { prompt: "x" }, { cats }).item.basis, "catalog");
  const persec = one("tvideo", "persec", { prompt: "x" }, { cats });
  near(persec.usd, 0.5);
  assert.equal(persec.item.basis, "guess");
  assert.equal(one("tvideo", "persec", { prompt: "x" }, { cats, opts: { strict: true } }).unpriced, 1);
});

test("pricing-3: a price that follows an input's measured length is a guess", () => {
  for (const model of ["latentsync", "mirelo-ai/sfx1.6/video-to-video", "bytedance/dreamactor-v2"]) {
    const r = one("tvideo", model, { prompt: "x", duration: "5" });
    assert.equal(r.item.basis, "guess", model);
    assert.match(r.item.guesses.join(" "), /length of an input/, model);
    assert.equal(one("tvideo", model, { prompt: "x", duration: "5" }, { opts: { strict: true } }).unpriced, 1, model);
  }
  // Bare: the input could be as long as the catalog bills (Dreamactor: up to 30 s).
  near(one("tvideo", "bytedance/dreamactor-v2", { prompt: "x" }).usd, 0.05 * 30);
});

test("pricing-9: a start + end frame request is priced at PixVerse C1's transition rates", () => {
  const img = { id: "s", type: "iupload", fields: {} };
  const frames = [{ from: { node: "s", port: "image" }, to: { node: "n", port: "image" } }, { from: { node: "s", port: "image" }, to: { node: "n", port: "endframe" } }];
  const transition = one("ivideo", "pixverse-c1", { prompt: "x" }, { links: frames, extraNodes: [img] });
  near(transition.usd, 0.1 * 2 * 5);  // base × 720p multiplier × 5 s
  assert.equal(transition.item.basis, "catalog");
  near(one("ivideo", "pixverse-c1", { prompt: "x", resolution: "1080p", duration: "10" }, { links: frames, extraNodes: [img] }).usd, 0.1 * 4 * 10);
  const sound = one("ivideo", "pixverse-c1", { prompt: "x", modelOpts: { generateAudio: true } }, { links: frames, extraNodes: [img] });
  near(sound.usd, 0.1 * 2 * 5 + 0.1);  // plus the flat audio fee
  assert.equal(sound.item.basis, "catalog");
  // A start frame alone is an ordinary image-to-video request.
  const start = one("ivideo", "pixverse-c1", { prompt: "x" }, { links: frames.slice(0, 1), extraNodes: [img] });
  near(start.usd, 0.05 * 5);
  assert.equal(start.item.basis, "catalog");
});

test("pricing-9: a song count the catalog leaves to the provider is a guess at the most it allows", () => {
  // Mureka bills per number_of_songs (up to max_generations: 3) and names no default. The
  // runner drops the count from a Music request, so the provider's own default applies.
  const song = one("music", "mureka-ai/mureka-v8/generate-song", { prompt: "x" });
  near(song.usd, 0.07 * 3);
  assert.equal(song.item.basis, "guess");
  assert.match(song.item.guesses.join(" "), /number_of_songs but names no default/);
  assert.equal(one("music", "mureka-ai/mureka-v8/generate-song", { prompt: "x" }, { opts: { strict: true } }).unpriced, 1);
  // A count in extraJson does not reach the provider either, so it does not price one song.
  const asked = one("music", "mureka-ai/mureka-v8/generate-song", { prompt: "x", extraJson: '{"number_of_songs":1}' });
  near(asked.usd, 0.07 * 3);
  assert.equal(asked.item.basis, "guess");
  // A Speech step keeps the key: the count it sends is priced.
  const speech = one("tts", "mureka-ai/mureka-v8/generate-song", { prompt: "x", extraJson: '{"number_of_songs":2}' });
  near(speech.usd, 0.07 * 2);
  assert.equal(speech.item.basis, "catalog");
});

test("pricing-3: tables a request does not use do not make it a guess", () => {
  const img = { id: "s", type: "iupload", fields: {} };
  const start = { from: { node: "s", port: "image" }, to: { node: "n", port: "image" } };
  const end = { from: { node: "s", port: "image" }, to: { node: "n", port: "endframe" } };
  // MiniMax H3 Hyper: an end frame bills the first/last-frame table, not the image-to-video one.
  const hyper = one("ivideo", "minimax/h3-hyper", { prompt: "x" }, { links: [start, end], extraNodes: [img] });
  near(hyper.usd, 0.18);
  assert.equal(hyper.item.basis, "catalog");
  // Wan 3.0 Prime keys its task tables with hyphens; each request uses its own.
  for (const [type, links] of [["tvideo", []], ["ivideo", [start]]]) {
    const wan = one(type, "alibaba/wan-3.0-prime", { prompt: "x" }, { links, extraNodes: links.length ? [img] : [] });
    near(wan.usd, 0.15 * 5, type);
    assert.equal(wan.item.basis, "catalog", type);
  }
  // Image variants (FLUX 3.1 fast, Recraft pro, MAI flash) apply only when modelOpts selects them.
  const flux = one("image", "blackforestlabs/flux-3.1/image", { prompt: "x", size: "1k" });
  near(flux.usd, 0.03);
  assert.equal(flux.item.basis, "catalog");
  const fast = one("image", "blackforestlabs/flux-3.1/image", { prompt: "x", size: "1k", modelOpts: { flux31_speed: "fast" } });
  near(fast.usd, 0.015);
  assert.equal(fast.item.basis, "catalog");
  const vector = one("image", "recraft-ai/recraft-vectorize/image-to-vector", { prompt: "x" });
  near(vector.usd, 0.015);
  assert.equal(vector.item.basis, "catalog");
  near(one("image", "recraft-ai/recraft-vectorize/image-to-vector", { prompt: "x", modelOpts: { vectorize_tier: "pro" } }).usd, 0.04);
  assert.equal(one("image", "microsoft/mai-image-2.7", { prompt: "x", size: "1K" }).item.basis, "catalog");
  // The flash variant bills tokens, which this estimate does not model.
  assert.equal(one("image", "microsoft/mai-image-2.7", { prompt: "x", size: "1K", modelOpts: { mai_speed: "flash" } }).item.basis, "guess");
  // MOSS lists common sizes and a per-megapixel rate for the rest.
  const moss = one("image", "moss-image", { prompt: "x" });
  near(moss.usd, 0.052429);
  assert.equal(moss.item.basis, "catalog");
  // The run sends the first listed size for one that the row does not list, and any size when it lists none.
  near(one("image", "moss-image", { prompt: "x", size: "800x600" }).usd, 0.052429);
  const { pricing } = catalog.image.find((m) => m.id === "moss-image");
  const odd = one("image", "moss-image", { prompt: "x", size: "800x600" }, { cats: { image: [{ id: "moss-image", pricing }] } });
  near(odd.usd, 0.05 * 0.48);
  assert.equal(odd.item.basis, "catalog");
  // Hyper3D restates per_run as per_generation or per_request.
  for (const model of ["hyper3d/lowpoly", "hyper3d/rigging"]) {
    const r = one("model3d", model, { prompt: "x" });
    near(r.usd, 0.2, model);
    assert.equal(r.item.basis, "catalog", model);
  }
  const cats = { model3d: [{ id: "two", pricing: { per_run: 0.2, per_generation: 0.3 } }] };
  const two = one("model3d", "two", { prompt: "x" }, { cats });
  near(two.usd, 0.3);
  assert.equal(two.item.basis, "guess");
});

// Verifier pass 2: Wan 2.7 lists no reference_images parameter and no
// reference price, but its mode select offers reference-to-video, so the
// runner sends a wired reference image (video-reference.mjs). Its catalog
// bills that mode "5 reference seconds plus generated output seconds" in a
// text table: 2 s at 720p was quoted $0.20 and billed $0.70.
test("pricing-3: a reference image the runner sends is priced, with the reference seconds the catalog bills", () => {
  const ref = { links: [wire("ref1")], extraNodes: sources([wire("ref1")]) };
  for (const [res, usd] of [["720p", 0.7], ["1080p", 1.05]]) {
    const fields = { prompt: "the cat surfs", duration: "2", resolution: res };
    const r = one("tvideo", "wan-2.7-video", fields, ref);
    near(r.usd, usd, res);                                  // (2 + 5) s × the resolution's rate
    assert.equal(r.item.basis, "catalog", res);
    near(one("tvideo", "wan-2.7-video", fields, { ...ref, opts: { strict: true } }).usd, usd, "strict " + res);
  }
  // Without a reference the request bills its output seconds only.
  const plain = one("tvideo", "wan-2.7-video", { prompt: "x", duration: "2", resolution: "720p" });
  near(plain.usd, 0.2);
  assert.equal(plain.item.basis, "catalog");
  // HappyHorse bills an image-only reference request its output seconds.
  const hh = one("tvideo", "happyhorse-1.0", { prompt: "x" }, ref);
  near(hh.usd, 0.14 * 5);
  assert.equal(hh.item.basis, "catalog");
  // A dearer reference rate counts whenever the runner sends references,
  // including for a model that says so only through its mode select.
  const toy = (pricing) => ({ video: [{ id: "toy", pricing, supported_parameters: { parameters: {
    mode: { type: "select", options: [{ value: "auto" }, { value: "reference-to-video" }], default: "auto" },
    duration: { type: "select", options: [{ value: "5" }], default: "5" } } } }] });
  const byMode = toy({ per_second_by_mode: { text_to_video: 0.1, reference_to_video_image: 0.3 } });
  near(one("tvideo", "toy", { prompt: "x" }, { ...ref, cats: byMode }).usd, 1.5);
  near(one("tvideo", "toy", { prompt: "x" }, { cats: byMode }).usd, 0.5);
  // Billing text the estimator cannot read is a guess; strict mode leaves it unpriced.
  const odd = toy({ per_second: 0.1, mode_billing: { text_to_video: "generated output seconds",
    reference_to_video_image_only: "reference length times two plus generated output seconds" } });
  const g = one("tvideo", "toy", { prompt: "x" }, { ...ref, cats: odd });
  assert.equal(g.item.basis, "guess");
  assert.match(g.item.guesses.join(" "), /reference length times two/);
  assert.equal(one("tvideo", "toy", { prompt: "x" }, { ...ref, cats: odd, opts: { strict: true } }).unpriced, 1);
  assert.equal(one("tvideo", "toy", { prompt: "x" }, { cats: odd }).item.basis, "catalog");
  // A mode the table does not mention is not known to bill output seconds only.
  const missing = toy({ per_second: 0.1, mode_billing: { text_to_video: "generated output seconds" } });
  assert.equal(one("tvideo", "toy", { prompt: "x" }, { ...ref, cats: missing }).item.basis, "guess");
});

// Verifier pass 2: a catalog entry whose only figure is a minimum charge
// ("Output duration and resolution determine pricing") cannot bound the run.
// Without strict mode it is priced at that minimum, which is a floor, so the
// guess must say so; strict mode leaves it unpriced.
test("pricing-3: a catalog that gives only a minimum charge is a guess that says the run can cost more", () => {
  const fields = { prompt: "x", duration: "15", resolution: "1080p" };
  const r = one("tvideo", "grok-imagine-video-1.5-lite", fields);
  near(r.usd, 0.02);
  assert.equal(r.item.basis, "guess");
  assert.equal(r.exact, false);
  assert.match(r.item.guesses.join(" "), /only a minimum charge/);
  const strict = one("tvideo", "grok-imagine-video-1.5-lite", fields, { opts: { strict: true } });
  assert.equal(strict.usd, 0);
  assert.equal(strict.unpriced, 1);
  // A shape with a rate as well as a minimum is not reported as a floor.
  const cats = { video: [{ id: "odd", pricing: { minimum: 0.1, weird_rates: { per_second: 0.05 } } }] };
  const withRate = one("tvideo", "odd", { duration: "10" }, { cats });
  near(withRate.usd, 0.5);
  assert.doesNotMatch(withRate.item.guesses.join(" "), /only a minimum charge/);
});

// Follow-ups to the reference fix. Kling O1's mode select offers
// reference-to-video too, so its references now count; an edit that sends
// them must still be billed the edit rate, not the cheaper image-reference
// rate. Its catalog bills an edit by the source video's length, in text.
test("pricing-3: an edit with references keeps its edit rate, and an edit billed by its source's length is a guess", () => {
  const clip = { id: "clip", type: "input", fields: {} };
  const video = { from: { node: "clip", port: "video" }, to: { node: "n", port: "video" } };
  const ref = wire("ref1");
  for (const links of [[video], [video, ref]]) {
    const r = one("vedit", "kling-video-o1", { prompt: "x" }, { links, extraNodes: [clip, ...sources([ref])] });
    near(r.usd, 0.168 * 5, `${links.length} wires`);          // video_edit rate × the requested 5 s
    assert.equal(r.item.basis, "guess", `${links.length} wires`);
    assert.match(r.item.guesses.join(" "), /verified source-video seconds/);
    assert.equal(one("vedit", "kling-video-o1", { prompt: "x" }, { links, extraNodes: [clip, ...sources([ref])], opts: { strict: true } }).unpriced, 1);
  }
  // A text request with a reference is billed the image-reference rate.
  const t = one("tvideo", "kling-video-o1", { prompt: "x" }, { links: [ref], extraNodes: sources([ref]) });
  near(t.usd, 0.112 * 5);
  assert.equal(t.item.basis, "catalog");
});

// A hostile caller's next try after pricing-8: a length the model's duration
// select does not offer. Kling O1 offers 5 and 10 s and bills "the larger of
// the requested duration and the output seconds submitted upstream", so 1 s
// was quoted $0.112 as catalog and runs (and bills) 5 s. A length on the step now
// goes out as the default (5 s) then, and is priced so. A length in modelOpts
// still goes out as written.
test("pricing-8: a clip length the duration select does not list is priced at the default, or in modelOpts at the next listed length, as a guess", () => {
  for (const dur of ["1", "7", "4.5", "12"]) {
    const r = one("tvideo", "kling-video-o1", { prompt: "x", duration: dur }, { opts: { strict: true } });
    near(r.usd, 0.112 * 5, dur);
    assert.equal(r.item.basis, "catalog", dur);
  }
  const { cats } = withoutDefault("kling-video-o1");
  for (const [dur, secs] of [["1", 5], ["7", 10], ["4.5", 5]]) {
    const r = one("tvideo", "kling-video-o1", { prompt: "x", modelOpts: { duration: dur } }, { cats });
    near(r.usd, 0.112 * secs, dur);
    assert.equal(r.item.basis, "guess", dur);
    assert.match(r.item.guesses.join(" "), /does not list a/);
    assert.equal(one("tvideo", "kling-video-o1", { prompt: "x", modelOpts: { duration: dur } }, { cats, opts: { strict: true } }).unpriced, 1, dur);
  }
  // Above the longest listed length the requested length is priced.
  near(one("tvideo", "kling-video-o1", { prompt: "x", modelOpts: { duration: "12" } }, { cats }).usd, 0.112 * 12);
  // Listed lengths, and the default, are unchanged.
  for (const dur of ["5", "10", 10, ""]) {
    const r = one("tvideo", "kling-video-o1", { prompt: "x", duration: dur });
    near(r.usd, 0.112 * (dur === "" ? 5 : +dur), String(dur));
    assert.equal(r.item.basis, "catalog", String(dur));
  }
});

// Second verification: the lengths and minimum a catalog states only in its
// pricing block (MiniMax Hailuo 2.3 Pro makes 5 s clips and has no duration
// parameter; MiniMax H3 bills at least 5 s without a LoRA) bound the price too.
test("pricing-8: a length list or minimum given only in the pricing block is honoured", () => {
  const image = { extraNodes: [{ id: "src_image", type: "iupload", fields: {} }], links: [wire("image")] };
  for (const [type, ctx] of [["tvideo", {}], ["ivideo", image]]) {
    for (const dur of ["1", "2", "4.5"]) {
      const r = one(type, "minimax-hailuo-23-pro", { prompt: "x", duration: dur }, ctx);
      near(r.usd, 0.49, `${type} ${dur}`);
      assert.equal(r.item.basis, "guess", `${type} ${dur}`);
      assert.match(r.item.guesses.join(" "), /does not list a/);
      assert.equal(one(type, "minimax-hailuo-23-pro", { prompt: "x", duration: dur }, { ...ctx, opts: { strict: true } }).unpriced, 1);
    }
    // The listed length and the blank default are unchanged and exact.
    for (const dur of ["5", ""]) {
      const r = one(type, "minimax-hailuo-23-pro", { prompt: "x", duration: dur }, ctx);
      near(r.usd, 0.49, `${type} ${dur}`);
      assert.equal(r.item.basis, "catalog", `${type} ${dur}`);
    }
  }
  // Above the only listed length the requested length is priced, as a guess.
  const long = one("tvideo", "minimax-hailuo-23-pro", { prompt: "x", duration: "10" });
  near(long.usd, 0.98);
  assert.equal(long.item.basis, "guess");
  // A modelOpts length goes out when the node has none (client.video), and is held to the same list.
  const opt = one("tvideo", "minimax-hailuo-23-pro", { prompt: "x", modelOpts: { duration: "1" } });
  near(opt.usd, 0.49);
  assert.equal(opt.item.basis, "guess");
  // MiniMax H3 without a LoRA bills at least its 5 s minimum.
  for (const [dur, secs] of [["3", 5], ["4", 5], ["5", 5], ["6", 6], ["", 5]]) {
    const r = one("tvideo", "minimax-h3", { prompt: "x", duration: dur });
    near(r.usd, 0.14 * secs, `h3 ${dur}`);
    assert.equal(r.item.basis, "catalog", `h3 ${dur}`);
  }
  // With a LoRA the LoRA block's own 3 s minimum applies: 3 s at 480p.
  const lora = one("tvideo", "minimax-h3", { prompt: "x", duration: "3", loras: [{ url: "https://example.com/a.safetensors", strength: "1" }] });
  near(lora.usd, 0.05 * 3);
});

test("pricing-3: a fractional modelOpts length on a whole-second duration parameter is priced at the next whole second, as a guess", () => {
  for (const [model, fields, dur, usd] of [
    ["sand-ai/magi-2", {}, "4.01", 0.40],                          // integer 4–30, $0.08/s
    ["sand-ai/magi-2", {}, "4.5", 0.40],
    ["blackforestlabs/flux-3.1-video", {}, "5.01", 0.72],         // integer 5–20, $0.12/s at 1080p
    ["alibaba/wan-3.0-prime", { resolution: "1080p" }, "2.01", 0.90],   // number, step 1, $0.30/s
  ]) {
    const { cats } = withoutDefault(model), sent = { prompt: "x", modelOpts: { duration: dur }, ...fields };
    const r = one("tvideo", model, sent, { cats });
    near(r.usd, usd, `${model} ${dur}`);
    assert.equal(r.item.basis, "guess", `${model} ${dur}`);
    assert.match(r.item.guesses.join(" "), /whole seconds/);
    assert.equal(one("tvideo", model, sent, { cats, opts: { strict: true } }).unpriced, 1);
  }
  // On the step it goes out as the default, 5 s.
  near(one("tvideo", "sand-ai/magi-2", { prompt: "x", duration: "4.5" }, { opts: { strict: true } }).usd, 0.40);
  // Whole lengths are unchanged and exact.
  for (const [model, fields, dur, usd] of [
    ["sand-ai/magi-2", {}, "4", 0.32],
    ["sand-ai/magi-2", {}, "5", 0.40],
    ["blackforestlabs/flux-3.1-video", {}, "6", 0.72],
    ["alibaba/wan-3.0-prime", { resolution: "1080p" }, "3", 0.90],
    ["alibaba/wan-3.0-prime", { resolution: "1080p" }, "3.0", 0.90],
  ]) {
    const r = one("tvideo", model, { prompt: "x", duration: dur, ...fields });
    near(r.usd, usd, `${model} ${dur}`);
    assert.equal(r.item.basis, "catalog", `${model} ${dur}`);
  }
  // A parameter that takes tenths (Mirelo SFX 2.0, step 0.1) keeps the fraction.
  const toy = { video: [{ id: "toy/tenths", pricing: { currency: "USD", per_second: 0.1 },
    supported_parameters: { parameters: { duration: { type: "number", min: 1, max: 10, step: 0.1, default: 5 } } } }] };
  const r = one("tvideo", "toy/tenths", { prompt: "x", duration: "2.5" }, { cats: toy });
  near(r.usd, 0.25);
  assert.equal(r.item.basis, "catalog");
});
