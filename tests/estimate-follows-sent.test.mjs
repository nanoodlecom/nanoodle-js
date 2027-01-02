// The estimate prices the request the run sends; where it cannot know or
// price what goes out, the item is a guess and strict mode leaves it
// unpriced. These tests drive the real runner and client (a fetch that records
// the request body and refuses it: no network, nothing billed) next to the
// estimate for the same step: a Music or Remix length sent to a model whose
// entry has no supported_parameters, a model listed twice in the catalog, a
// model id written with spaces, and the free-form settings (modelOpts,
// extraJson) the runner merges into the request. Strict mode prices no step
// that sends free-form settings. Every compared value is a small request field
// or price line.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { estimateGraphCost } from "../src/index.mjs";
import { RUNNERS } from "../src/nodes.mjs";
import { NanoClient } from "../src/client.mjs";
import { PNG_DATA_URL, WAV_DATA_URL } from "./harness/mock-server.mjs";

// Public catalog snapshot, not a payment receipt.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/audit-1214-catalog.json", import.meta.url)));
const near = (actual, expected, msg) => assert.ok(Math.abs(actual - expected) < 1e-9, `${msg || ""} ${actual} != ${expected}`);

// The JSON body the runner POSTs for one step, or null when it sent nothing.
async function sentBody(node, cats, inp = {}) {
  let body = null;
  const client = new NanoClient({
    apiKey: "test-key",
    fetch: async (_url, init) => { body = JSON.parse(init.body); return new Response("{\"error\":\"test stops here\"}", { status: 400 }); },
  });
  const ctx = {
    catalog: cats, progress: () => {}, fitImage: async (u) => u,
    image: (a) => client.image(a),
    video: (m, p, o, i) => client.video(m, p, o, i),
    audio: (m, i, e) => client.audio(m, i, e),
  };
  await RUNNERS[node.type](node, inp, ctx).catch(() => {});
  return body;
}

// One step's price line, normal and strict.
function priced(node, cats, links = [], extraNodes = []) {
  const line = (opts) => {
    const it = estimateGraphCost({ nodes: [node, ...extraNodes], links }, cats, opts).items.find((i) => i.nodeId === node.id);
    return { usd: it.usd, basis: it.basis, guesses: it.guesses || [] };
  };
  return { loose: line({}), strict: line({ strict: true }) };
}
const has = (p, re) => p.loose.guesses.some((g) => re.test(g));
// A step that sends free-form settings: loose mode keeps the catalog's price,
// and strict mode leaves the step unpriced, whatever the keys.
const FREE_FORM = /free-form settings/;
function looseOnly(p, usd, msg = "") {
  assert.equal(p.loose.basis, "catalog", msg);
  near(p.loose.usd, usd, msg);
  assert.equal(p.strict.usd, null, msg);
  assert.ok(p.strict.guesses.some((g) => FREE_FORM.test(g)), `${msg}: ${p.strict.guesses.join("; ")}`);
}

test("a Music or Remix length sent to a model with no supported_parameters is priced as sent, as a guess", async () => {
  const pricing = { per_second: 0.01, default_duration: 45 };
  for (const sp of [undefined, null, false, 0, ""]) {
    const entry = { id: "x/plain", pricing, ...(sp === undefined ? {} : { supported_parameters: sp }) };
    const cats = { audio: [entry] };
    for (const type of ["music", "remix"]) {
      const inp = type === "remix" ? { audio: WAV_DATA_URL } : {};
      const node = (duration) => ({ id: "a", type, fields: { model: "x/plain", prompt: "a song", duration } });
      const what = `${type} supported_parameters=${JSON.stringify(sp)}`;
      // The runner's catalog check passes when there is no parameters object, so the length goes out.
      assert.equal((await sentBody(node("300"), cats, inp)).duration, 300, what);
      const long = priced(node("300"), cats);
      assert.equal(long.strict.usd, null, what);
      assert.equal(long.loose.basis, "guess", what);
      near(long.loose.usd, 3.00, what);
      // A shorter length may be ignored and the stated default billed: the dearer is the guess.
      assert.equal((await sentBody(node("10"), cats, inp)).duration, 10, what);
      const short = priced(node("10"), cats);
      assert.equal(short.strict.usd, null, what);
      near(short.loose.usd, 0.45, what);
      // A negative length goes out too, and is a guess, never the default as the catalog's price.
      assert.equal((await sentBody(node("-5"), cats, inp)).duration, -5, what);
      const negative = priced(node("-5"), cats);
      assert.equal(negative.strict.usd, null, what);
      assert.ok(has(negative, /negative length/), `${what}: ${negative.loose.guesses.join("; ")}`);
      near(negative.loose.usd, 0.45, what);
    }
  }
  // Where the entry lists the range, the length goes out and is the catalog's price.
  const ranged = { audio: [{ id: "x/plain", supported_parameters: { min_duration: 5, max_duration: 300 }, pricing }] };
  assert.equal((await sentBody({ id: "a", type: "music", fields: { model: "x/plain", prompt: "x", duration: "300" } }, ranged)).duration, 300);
  const listed = priced({ id: "a", type: "music", fields: { model: "x/plain", prompt: "x", duration: "300" } }, ranged);
  assert.equal(listed.strict.basis, "catalog");
  near(listed.strict.usd, 3.00);
});

test("a model listed twice is priced from the entry the runner reads, and a differing copy makes it a guess", async () => {
  const empty = { id: "x/dup", supported_parameters: {}, pricing: { per_second: 0.01 } };
  const ranged = { id: "x/dup", supported_parameters: { min_duration: 5, max_duration: 300 }, pricing: { per_second: 0.01 } };
  const node = { id: "a", type: "music", fields: { model: "x/dup", prompt: "x", duration: "5" } };
  // The runner reads the first entry: no range, so no length goes out and the provider bills its own.
  assert.equal("duration" in await sentBody(node, { audio: [empty, ranged] }), false);
  assert.equal((await sentBody(node, { audio: [ranged, empty] })).duration, 5);
  for (const audio of [[empty, ranged], [ranged, empty]]) {
    const p = priced(node, { audio });
    assert.equal(p.strict.usd, null);
    assert.ok(has(p, /more than once/), p.loose.guesses.join("; "));
    near(p.loose.usd, 0.30);   // the dearest reading: 30 s assumed for the provider's own length
  }
  // Identical copies are one entry.
  const same = priced(node, { audio: [ranged, structuredClone(ranged)] });
  assert.equal(same.strict.basis, "catalog");
  near(same.strict.usd, 0.05);
  // The same holds for every kind: two image prices for one id are a guess at the dearer.
  const img = (usd) => ({ id: "i/dup", supported_parameters: { max_output_images: 1 }, pricing: { per_image: { "1024x1024": usd } } });
  for (const image of [[img(0.01), img(0.05)], [img(0.05), img(0.01)]]) {
    const p = priced({ id: "i", type: "image", fields: { model: "i/dup", prompt: "x" } }, { image });
    assert.equal(p.strict.usd, null);
    near(p.loose.usd, 0.05);
  }
});

test("a model id written with spaces is priced like the trimmed id, which the runner's catalog checks use too", async () => {
  const cats = { audio: [{ id: "x/no-range", supported_parameters: {}, pricing: { per_second: 0.01, default_duration: 45 } }] };
  const music = { id: "a", type: "music", fields: { model: "  x/no-range ", prompt: "x", duration: "300" } };
  const body = await sentBody(music, cats);
  assert.equal(body.model, "x/no-range");   // the request sends the trimmed id
  assert.equal("duration" in body, false);   // and the length check finds its entry, which lists no range
  near(priced(music, cats).strict.usd, 0.45);
  // A video step's resolution check does the same.
  const video = { video: [{ id: "v/res", supported_parameters: { parameters: { resolution: { options: ["480p", "1080p"], default: "1080p" }, duration: { type: "integer" } } },
    pricing: { per_second_by_resolution: { "480p": 0.05, "1080p": 0.2 }, default_resolution: "1080p" } }] };
  const tv = { id: "v", type: "tvideo", fields: { model: " v/res", prompt: "x", resolution: "480p", duration: "5" } };
  assert.equal((await sentBody(tv, video)).resolution, "480p");
  assert.equal(priced(tv, video).strict.basis, "catalog");
});

test("a length in extraJson replaces the step's own; a different one is a guess at the dearer of the two", async () => {
  const cats = { audio: [{ id: "x/ranged", supported_parameters: { min_duration: 5, max_duration: 300 }, pricing: { per_second: 0.01 } }] };
  const node = (extraJson, duration = "30") => ({ id: "a", type: "music", fields: { model: "x/ranged", prompt: "x", duration, extraJson } });
  for (const [extra, sent, usd] of [['{"duration":300}', 300, 3.00], ['{"duration":10}', 10, 0.30], ['{"duration":"300"}', "300", 3.00]]) {
    assert.equal((await sentBody(node(extra), cats)).duration, sent, extra);
    const p = priced(node(extra), cats);
    assert.equal(p.strict.usd, null, extra);
    assert.equal(p.loose.basis, "guess", extra);
    near(p.loose.usd, usd, extra);
  }
  // The same length as the step's own is the same request.
  looseOnly(priced(node('{"duration":30}'), cats), 0.30);
  // A Speech step never sends its own length; one in extraJson goes out and is a guess where the price follows it.
  const tts = { audio: [{ id: "x/tts-seconds", pricing: { per_second: 0.01, default_duration: 20 } }] };
  const speech = (extraJson) => ({ id: "s", type: "tts", fields: { model: "x/tts-seconds", prompt: "hello", extraJson } });
  assert.equal((await sentBody(speech('{"duration":120}'), tts)).duration, 120);
  const long = priced(speech('{"duration":120}'), tts);
  assert.equal(long.strict.usd, null);
  near(long.loose.usd, 1.20);
  assert.equal(priced(speech(""), tts).strict.basis, "catalog");
});

test("a price flat over short lengths still follows the length where the default bills differently", async () => {
  // A minimum charge covers the first 500 s; the stated 600 s default costs more.
  const minimum = { per_second: 0.001, minimum: 0.5, default_duration: 600 };
  // One 600 s billing interval covers a short clip; the stated 1000 s default bills two.
  const interval = { per_billing_interval: 0.5, billing_interval_seconds: 600, default_duration: 1000 };
  for (const [name, pricing, dearer] of [["minimum", minimum, 0.6], ["interval", interval, 1.0]]) {
    const cats = { audio: [{ id: "x/flat-start", pricing }] };
    // No supported_parameters: the length goes out, and the provider may bill it or its own default.
    for (const type of ["music", "remix"]) {
      const inp = type === "remix" ? { audio: WAV_DATA_URL } : {};
      const node = { id: "a", type, fields: { model: "x/flat-start", prompt: "a song", duration: "30" } };
      assert.equal((await sentBody(node, cats, inp)).duration, 30, `${name} ${type}`);
      const p = priced(node, cats);
      assert.equal(p.strict.usd, null, `${name} ${type}`);
      assert.equal(p.loose.basis, "guess", `${name} ${type}`);
      near(p.loose.usd, dearer, `${name} ${type}`);
    }
    const speech = { id: "s", type: "tts", fields: { model: "x/flat-start", prompt: "hello", extraJson: '{"duration":30}' } };
    assert.equal((await sentBody(speech, cats)).duration, 30, name);
    const sp = priced(speech, cats);
    assert.equal(sp.strict.usd, null, name);
    near(sp.loose.usd, dearer, name);
  }
  // With a range listed, an extraJson length in place of the step's own (none
  // here, so the stated default) is a guess at the dearer of the two.
  const ranged = { audio: [{ id: "x/ranged-min", supported_parameters: { min_duration: 5, max_duration: 120 }, pricing: minimum }] };
  const music = (fields) => ({ id: "a", type: "music", fields: { model: "x/ranged-min", prompt: "a song", ...fields } });
  assert.equal((await sentBody(music({ extraJson: '{"duration":30}' }), ranged)).duration, 30);
  const extra = priced(music({ extraJson: '{"duration":30}' }), ranged);
  assert.equal(extra.strict.usd, null);
  near(extra.loose.usd, 0.6);
  // Another name for the length goes out beside the step's own.
  assert.equal((await sentBody(music({ duration: "30", extraJson: '{"seconds":200}' }), ranged)).seconds, 200);
  assert.equal(priced(music({ duration: "30", extraJson: '{"seconds":200}' }), ranged).strict.usd, null);
  // The step's own length within the range is the catalog's price.
  const own = priced(music({ duration: "30" }), ranged);
  assert.equal(own.strict.basis, "catalog");
  near(own.strict.usd, 0.5);
});

test("a model named in modelOpts or extraJson goes out in place of the step's, so the item is a guess", async () => {
  const audio = { audio: [{ id: "x/cheap", pricing: { per_generation: 0.01 } }, { id: "x/dear", pricing: { per_generation: 1 } }] };
  const music = { id: "a", type: "music", fields: { model: "x/cheap", prompt: "x", extraJson: '{"model":"x/dear"}' } };
  assert.equal((await sentBody(music, audio)).model, "x/dear");
  assert.equal(priced(music, audio).strict.usd, null);
  const video = { video: [{ id: "v/cheap", pricing: { per_video: 0.1 } }, { id: "v/dear", pricing: { per_video: 5 } }] };
  const tv = { id: "v", type: "tvideo", fields: { model: "v/cheap", prompt: "x", modelOpts: { model: "v/dear" } } };
  assert.equal((await sentBody(tv, video)).model, "v/dear");
  assert.equal(priced(tv, video).strict.usd, null);
  const mesh = { model3d: [{ id: "m/cheap", pricing: { per_run: 0.1 } }, { id: "m/dear", pricing: { per_run: 5 } }] };
  const m3 = { id: "m", type: "model3d", fields: { model: "m/cheap", prompt: "a chair", modelOpts: { model: "m/dear" } } };
  assert.equal((await sentBody(m3, mesh)).model, "m/dear");
  assert.equal(priced(m3, mesh).strict.usd, null);
  // The same id is the same request, and an image step's modelOpts never carries a model (imageModelOpts).
  looseOnly(priced({ ...tv, fields: { ...tv.fields, modelOpts: { model: "v/cheap" } } }, video), 0.1);
  const images = { image: [{ id: "i/cheap", supported_parameters: { max_output_images: 1 }, pricing: { per_image: { "1024x1024": 0.01 } } }] };
  const im = { id: "i", type: "image", fields: { model: "i/cheap", prompt: "x", modelOpts: { model: "i/dear" } } };
  assert.equal((await sentBody(im, images)).model, "i/cheap");
  looseOnly(priced(im, images), 0.01);
});

test("a count of outputs in modelOpts or extraJson goes out and is a guess", async () => {
  const video = { video: [{ id: "v/clip", pricing: { per_video: 0.5 } }] };
  const tv = (modelOpts) => ({ id: "v", type: "tvideo", fields: { model: "v/clip", prompt: "x", modelOpts } });
  assert.equal((await sentBody(tv({ num_videos: 2 }), video)).num_videos, 2);
  assert.equal(priced(tv({ num_videos: 2 }), video).strict.usd, null);
  looseOnly(priced(tv({ num_videos: 1 }), video), 0.5);
  const images = { image: [{ id: "i/one", supported_parameters: { max_output_images: 1 }, pricing: { per_image: { "1024x1024": 0.04 } } }] };
  const im = { id: "i", type: "image", fields: { model: "i/one", prompt: "x", modelOpts: { num_images: 4 } } };
  assert.equal((await sentBody(im, images)).num_images, 4);
  assert.equal(priced(im, images).strict.usd, null);
  // A model that makes a set bills each image it makes, up to the cap the request sends.
  const sets = { image: [{ id: "i/set", supported_parameters: { max_images: 15, max_output_images: 15 },
    pricing: { per_image: { "2560x1440": 0.04, "1920x1920": 0.04, auto: 0.04 } } }] };
  const set = (modelOpts) => ({ id: "i", type: "image", fields: { model: "i/set", prompt: "x", modelOpts } });
  assert.equal((await sentBody(set({ max_images: 4 }), sets)).max_images, 4);
  assert.equal(priced(set({ max_images: 4 }), sets).strict.usd, null);
  looseOnly(priced(set({ max_images: 1 }), sets), 0.04);
  for (const key of ["copies", "batch_count", "max_videos"]) {
    assert.equal((await sentBody(tv({ [key]: 2 }), video))[key], 2, key);
    assert.equal(priced(tv({ [key]: 2 }), video).strict.usd, null, key);
  }
  // A Speech step keeps every extraJson key; Music drops the song counts, so they price as before.
  const audio = { audio: [{ id: "x/song", pricing: { per_generation: 0.07 } }] };
  const tts = { id: "s", type: "tts", fields: { model: "x/song", prompt: "x", extraJson: '{"n":3}' } };
  assert.equal((await sentBody(tts, audio)).n, 3);
  assert.equal(priced(tts, audio).strict.usd, null);
  const music = { id: "a", type: "music", fields: { model: "x/song", prompt: "x", extraJson: '{"n":3}' } };
  assert.equal("n" in await sentBody(music, audio), false);
  looseOnly(priced(music, audio), 0.07);
});

test("media in modelOpts goes out and is a guess, unless a wire replaces it", async () => {
  const video = { video: [{ id: "v/refs", supported_parameters: { parameters: { reference_images: { type: "array" } } },
    pricing: { per_video: 0.5, reference_image_price: 0.05 } }] };
  const authored = { id: "v", type: "tvideo", fields: { model: "v/refs", prompt: "x", modelOpts: { reference_images: ["https://example.test/a.png"] } } };
  assert.deepEqual((await sentBody(authored, video)).reference_images, ["https://example.test/a.png"]);
  assert.equal(priced(authored, video).strict.usd, null);
  // A wired reference replaces the copy under the model's own key, and is priced.
  const src = { id: "r", type: "upload", fields: { image: PNG_DATA_URL } };
  const links = [{ from: { node: "r", port: "image" }, to: { node: "v", port: "ref1" } }];
  assert.deepEqual((await sentBody(authored, video, { ref1: PNG_DATA_URL })).reference_images, [PNG_DATA_URL]);
  looseOnly(priced(authored, video, links, [src]), 0.55);
  // An edit's extra image list in modelOpts goes out beside its sources.
  const images = { image: [{ id: "i/edit", supported_parameters: { max_input_images: 4 }, pricing: { per_image: { "1024x1024": 0.04 }, per_image_with_references: 0.08 } }] };
  const edit = { id: "e", type: "edit", fields: { model: "i/edit", prompt: "x", modelOpts: { image_urls: ["https://example.test/b.png"] } } };
  assert.deepEqual((await sentBody(edit, images, { image: PNG_DATA_URL })).image_urls, ["https://example.test/b.png"]);
  assert.equal(priced(edit, images).strict.usd, null);
  // A video edit drops keyframes its entry does not take, so a stale copy costs nothing.
  const keyframes = [{ time: 0, image_url: "https://example.test/k.png" }];
  const ve = (model) => ({ id: "e", type: "vedit", fields: { model, prompt: "x", modelOpts: { keyframes } } });
  const edits = { video: [
    { id: "v/plain", supported_parameters: { parameters: {} }, pricing: { per_video: 0.4 } },
    { id: "v/keys", supported_parameters: { parameters: { keyframes: { type: "array" } } }, pricing: { per_video: 0.4 } },
  ] };
  const clip = { video: "https://example.test/v.mp4" };
  assert.equal("keyframes" in await sentBody(ve("v/plain"), edits, clip), false);
  looseOnly(priced(ve("v/plain"), edits), 0.4);
  assert.equal((await sentBody(ve("v/keys"), edits, clip)).keyframes.length, 1);
  assert.equal(priced(ve("v/keys"), edits).strict.usd, null);
  // The step's aspect goes out over a modelOpts copy, so a link saved there is no media.
  const asp = { video: [{ id: "v/asp", pricing: { per_second: 0.1 },
    supported_parameters: { parameters: { duration: { options: [5, 10], default: 5 }, aspect_ratio: { options: ["16:9", "9:16"], default: "16:9" } } } }] };
  const av = { id: "v", type: "tvideo", fields: { model: "v/asp", prompt: "x", duration: "5", modelOpts: { aspect_ratio: "https://example.test/a.png" } } };
  assert.equal((await sentBody(av, asp)).aspect_ratio, "16:9");
  looseOnly(priced(av, asp), 0.5);
});

test("a LoRA the run sends is priced or a guess: an image step's LoRA rows, a video step's modelOpts LoRA", async () => {
  const lora = "https://huggingface.co/acme/style/resolve/main/style.safetensors";
  const edit = { id: "e", type: "edit", fields: { model: "minimax-h3/image-edit", prompt: "x", size: "1k", loras: [{ url: lora }] } };
  assert.equal((await sentBody(edit, fixture, { image: PNG_DATA_URL })).lora_url_1, lora);
  const p = priced(edit, fixture);
  assert.equal(p.strict.usd, null);
  assert.ok(has(p, /lora/), p.loose.guesses.join("; "));
  // Without a LoRA row the catalog's own price stands.
  assert.equal(priced({ ...edit, fields: { ...edit.fields, loras: [] } }, fixture).strict.basis, "catalog");
  // A video model priced per LoRA tier, given its LoRA through modelOpts.
  const pricing = { output_per_second: 0.13, lora: { text_or_image_per_second: { "480p": 0.05 }, min_duration: 5 } };
  const video = { video: [{ id: "v/h3", pricing, supported_parameters: { parameters: { duration: {}, resolution: {} } } }] };
  const tv = { id: "v", type: "tvideo", fields: { model: "v/h3", prompt: "x", duration: "5", resolution: "480p", modelOpts: { lora_url: lora } } };
  assert.equal((await sentBody(tv, video)).lora_url, lora);
  assert.equal(priced(tv, video).strict.usd, null);
});

test("a 3D model priced by input is priced for the input the runner sends, not every wired one", async () => {
  const by = { "text:standard": 0.48, "image:standard": 0.6, "multiview:standard": 0.9 };
  const src = { id: "u", type: "upload", fields: { image: PNG_DATA_URL } };
  const wire = (...ports) => ports.map((p) => ({ from: { node: "u", port: "image" }, to: { node: "n", port: p } }));
  // A model whose entry takes text only: a run refuses the wired image, so nothing is sent.
  const textOnly = { model3d: [{ id: "m/text", modalities: ["text"], pricing: { per_run: 0.48, per_run_by_variant: by, default_variant: "text:standard" } }] };
  const t = { id: "n", type: "model3d", fields: { model: "m/text", prompt: "a chair" } };
  assert.equal(await sentBody(t, textOnly, { image: PNG_DATA_URL }), null);
  const tp = priced(t, textOnly, wire("image"), [src]);
  assert.equal(tp.strict.usd, null);
  near(tp.loose.usd, 0.6);   // never below what was quoted for the wired image
  // Two views to a model whose entry asks for at least three: a run refuses them.
  const three = { model3d: [{ id: "m/views", supported_parameters: { parameters: { images: { type: "array", minItems: 3, maxItems: 4 } } },
    pricing: { per_run: 0.6, per_run_by_variant: by, default_variant: "image:standard" } }] };
  const v = { id: "n", type: "model3d", fields: { model: "m/views", prompt: "a chair" } };
  assert.equal(await sentBody(v, three, { image: PNG_DATA_URL, image2: PNG_DATA_URL }), null);
  const vp = priced(v, three, wire("image", "image2"), [src]);
  assert.equal(vp.strict.usd, null);
  near(vp.loose.usd, 0.9);
  // Three views reach the minimum and go out as views: the catalog's price.
  assert.equal((await sentBody(v, three, { image: PNG_DATA_URL, image2: PNG_DATA_URL, image3: PNG_DATA_URL })).images.length, 3);
  const all = priced(v, three, wire("image", "image2", "image3"), [src]);
  assert.equal(all.strict.basis, "catalog");
  near(all.strict.usd, 0.9);
});

test("media saved in a 3D step's modelOpts goes out unless the views or the mesh the runner sends replace it", async () => {
  const by = { "text:standard": 0.48, "image:standard": 0.6, "multiview:standard": 0.5 };
  const three = { model3d: [{ id: "m/views", supported_parameters: { parameters: { images: { type: "array", minItems: 3, maxItems: 4 } } },
    pricing: { per_run: 0.6, per_run_by_variant: by, default_variant: "image:standard" } }] };
  const saved = ["https://example.test/a.png", "https://example.test/b.png", "https://example.test/c.png", "https://example.test/d.png"];
  const src = { id: "u", type: "upload", fields: { image: PNG_DATA_URL } };
  const wire = (...ports) => ports.map((p) => ({ from: { node: "u", port: "image" }, to: { node: "n", port: p } }));
  const n = { id: "n", type: "model3d", fields: { model: "m/views", prompt: "a chair", modelOpts: { images: saved } } };
  // A single picture goes out, and the saved list with it.
  const one = await sentBody(n, three, { image: PNG_DATA_URL });
  assert.equal(typeof one.imageDataUrl, "string");
  assert.deepEqual(one.images, saved);
  // Two views fall short of the minimum: a run refuses them.
  assert.equal(await sentBody(n, three, { image: PNG_DATA_URL, image2: PNG_DATA_URL }), null);
  assert.equal(priced(n, three, wire("image", "image2"), [src]).strict.usd, null);
  // Three views reach it and replace the saved list: the catalog's price.
  const views = await sentBody(n, three, { image: PNG_DATA_URL, image2: PNG_DATA_URL, image3: PNG_DATA_URL });
  assert.equal(views.images.length, 3);
  assert.equal(views.images[0], PNG_DATA_URL);
  looseOnly(priced(n, three, wire("image", "image2", "image3"), [src]), 0.5);
  // A wired mesh replaces a saved model_url. A model that is known to take none is not asked.
  const meshBy = { "text:standard": 0.3, "image:standard": 0.6 };
  const cats = { model3d: [
    { id: "m/gen", modalities: ["image", "text"], pricing: { per_run: 0.6, per_run_by_variant: meshBy, default_variant: "image:standard" } },
    { id: "m/rig", modalities: ["3d"], pricing: { per_run: 0.6, per_run_by_variant: meshBy, default_variant: "image:standard" } },
    { id: "m/unsaid", pricing: { per_run: 0.6, per_run_by_variant: meshBy, default_variant: "image:standard" } },
    { id: "m/flat", pricing: { per_run: 0.6 } },
  ] };
  const mesh = { id: "u", type: "mupload", fields: {} };
  const meshLink = [{ from: { node: "u", port: "model" }, to: { node: "n", port: "model" } }];
  const stale = "https://example.test/old.glb", wiredMesh = "https://example.test/new.glb";
  const m3 = (model) => ({ id: "n", type: "model3d", fields: { model, prompt: "a chair", modelOpts: { model_url: stale } } });
  assert.equal(await sentBody(m3("m/gen"), cats, { model: wiredMesh }), null);
  assert.equal(priced(m3("m/gen"), cats, meshLink, [mesh]).strict.usd, null);
  assert.equal((await sentBody(m3("m/rig"), cats, { model: wiredMesh })).model_url, wiredMesh);
  looseOnly(priced(m3("m/rig"), cats, meshLink, [mesh]), 0.3);
  // Without a word about meshes in the catalog it goes out too. Its price is known only when every input costs the same.
  const bare = (model) => ({ id: "n", type: "model3d", fields: { model, prompt: "a chair" } });
  assert.equal((await sentBody(bare("m/unsaid"), cats, { model: wiredMesh })).model_url, wiredMesh);
  assert.equal(priced(bare("m/unsaid"), cats, meshLink, [mesh]).strict.usd, null);
  assert.equal(priced(bare("m/unsaid"), cats).strict.usd, 0.3);
  assert.equal(priced(bare("m/flat"), cats, meshLink, [mesh]).strict.usd, 0.6);
});

test("a wire into a priced setting can bring another value at run time, so the item is a guess", () => {
  const video = { video: [{ id: "v/secs", supported_parameters: { parameters: { duration: { type: "integer" } } }, pricing: { per_second: 0.1 } },
    { id: "v/flat", supported_parameters: { parameters: { duration: { type: "integer" } } }, pricing: { per_video: 0.3 } }] };
  const text = { id: "t", type: "text", fields: { text: "20" } };
  const tv = { id: "v", type: "tvideo", fields: { model: "v/secs", prompt: "x", duration: "5" } };
  // The length that the text sets is 10, the nearest one, and the model is the one that the text names.
  for (const [port, words, usd] of [["duration", "20", 1], ["model", "v/flat", 0.3], ["modelOpts", "20", 0.5]]) {
    const p = priced(tv, video, [{ from: { node: "t", port: "text" }, to: { node: "v", port } }], [{ ...text, fields: { text: words } }]);
    assert.equal(p.strict.usd, null, port);
    assert.ok(has(p, /wire sets/), `${port}: ${p.loose.guesses.join("; ")}`);
    near(p.loose.usd, usd, port);
  }
  // A wired prompt is the step's input, not one of its priced settings.
  const prompt = priced(tv, video, [{ from: { node: "t", port: "text" }, to: { node: "v", port: "prompt" } }], [text]);
  assert.equal(prompt.strict.basis, "catalog");
  // A Choice wired into a 3D step's model picker names the model; a 3D output wired there is the mesh.
  const mesh = { model3d: [{ id: "m/one", pricing: { per_run: 0.2 } }] };
  const m3 = { id: "m", type: "model3d", fields: { model: "m/one", prompt: "a chair" } };
  assert.equal(priced(m3, mesh, [{ from: { node: "t", port: "text" }, to: { node: "m", port: "model" } }], [text]).strict.usd, null);
  const up = { id: "u", type: "mupload", fields: {} };
  assert.equal(priced(m3, mesh, [{ from: { node: "u", port: "model" }, to: { node: "m", port: "model" } }], [up]).strict.basis, "catalog");
});

test("another name for a length or size in a free-form setting goes out and is a guess where the price follows it", async () => {
  const video = { video: [
    { id: "v/secs", supported_parameters: { parameters: { duration: { type: "integer" } } }, pricing: { per_second: 0.1 } },
    { id: "v/flat", supported_parameters: { parameters: { duration: { type: "integer" } } }, pricing: { per_video: 0.3 } },
  ] };
  const tv = (model) => ({ id: "v", type: "tvideo", fields: { model, prompt: "x", duration: "5", modelOpts: { num_frames: 241 } } });
  assert.equal((await sentBody(tv("v/secs"), video)).num_frames, 241);
  assert.equal(priced(tv("v/secs"), video).strict.usd, null);
  looseOnly(priced(tv("v/flat"), video), 0.3);   // a flat price does not follow the length
  const frames = { ...tv("v/secs"), fields: { ...tv("v/secs").fields, modelOpts: { frame_count: 241 } } };
  assert.equal((await sentBody(frames, video)).frame_count, 241);
  assert.equal(priced(frames, video).strict.usd, null);
  // A minimum billable length bills a short and a long clip alike; a length past it, under another name, does not.
  const floor = { video: [{ id: "v/floor", supported_parameters: { parameters: { duration: { type: "integer" } } }, pricing: { per_second: 0.1, minimum_billable_seconds: 400 } }] };
  const total = { id: "v", type: "tvideo", fields: { model: "v/floor", prompt: "x", duration: "5", modelOpts: { seconds_total: 1000 } } };
  assert.equal((await sentBody(total, floor)).seconds_total, 1000);
  assert.equal(priced(total, floor).strict.usd, null);
  assert.equal(priced({ ...total, fields: { ...total.fields, modelOpts: {} } }, floor).strict.basis, "catalog");
  // A Speech step billed by the second: short names and a bound on the length go out as written.
  const secs = { audio: [{ id: "x/tts-secs", pricing: { per_second: 0.01, default_duration: 20 } }] };
  const said = (extraJson) => ({ id: "s", type: "tts", fields: { model: "x/tts-secs", prompt: "hello", extraJson } });
  for (const extra of ['{"time":200}', '{"len":200}', '{"max_duration":200}', '{"min_duration":200}']) {
    assert.equal(Object.values(await sentBody(said(extra), secs)).includes(200), true, extra);
    assert.equal(priced(said(extra), secs).strict.usd, null, extra);
  }
  looseOnly(priced(said('{"seed":7}'), secs), 0.2);
  const images = { image: [{ id: "i/tiers", supported_parameters: { max_output_images: 1 }, pricing: { per_image: { "1k": 0.03, "2k": 0.09 } } }] };
  const im = { id: "i", type: "image", fields: { model: "i/tiers", prompt: "x", size: "1k", modelOpts: { resolution: "2k" } } };
  assert.equal((await sentBody(im, images)).resolution, "2k");
  assert.equal(priced(im, images).strict.usd, null);
  assert.equal(priced({ ...im, fields: { ...im.fields, modelOpts: {} } }, images).strict.basis, "catalog");
  // Text in extraJson replaces a char-priced Speech step's prompt.
  const audio = { audio: [{ id: "x/chars", pricing: { per_thousand_chars: 0.03 } }] };
  const tts = { id: "s", type: "tts", fields: { model: "x/chars", prompt: "hi", extraJson: JSON.stringify({ input: "x".repeat(5000) }) } };
  assert.equal((await sentBody(tts, audio)).input.length, 5000);
  assert.equal(priced(tts, audio).strict.usd, null);
  assert.equal(priced({ ...tts, fields: { ...tts.fields, extraJson: "" } }, audio).strict.basis, "catalog");
});

test("a length that is not a number goes out as written and is a guess wherever some reading of it bills differently", async () => {
  // Billed per started 600 s, or per second above a 400 s minimum: flat up to 300 s, dearer past it.
  const interval = { audio: [{ id: "x/iv", pricing: { per_billing_interval: 0.5, billing_interval_seconds: 600, default_duration: 45 } }] };
  const floor = { audio: [{ id: "x/floor", pricing: { per_second: 0.001, minimum_billable_seconds: 400, default_duration: 45 } }] };
  const remix = { id: "a", type: "remix", fields: { model: "x/iv", prompt: "x", extraJson: '{"duration":"1000s"}' } };
  assert.equal((await sentBody(remix, interval, { audio: WAV_DATA_URL })).duration, "1000s");
  const r = priced(remix, interval);
  assert.equal(r.strict.usd, null);
  assert.equal(r.loose.basis, "guess");
  near(r.loose.usd, 1.0);   // read as its leading number, 1000 s bills two intervals
  const music = (extraJson) => ({ id: "a", type: "music", fields: { model: "x/floor", prompt: "x", extraJson } });
  for (const extra of ['{"duration":"1000s"}', '{"duration":"20 min"}', '{"duration":true}', '{"duration":[30]}', '{"seconds":"1000s"}']) {
    const body = await sentBody(music(extra), floor);
    assert.equal(JSON.stringify(body.duration ?? body.seconds), JSON.stringify(Object.values(JSON.parse(extra))[0]), extra);
    const p = priced(music(extra), floor);
    assert.equal(p.strict.usd, null, extra);
    assert.equal(p.loose.basis, "guess", extra);
  }
  // A price that no length changes stays the catalog's.
  const flat = { audio: [{ id: "x/flat", pricing: { per_generation: 0.2 } }] };
  looseOnly(priced({ id: "a", type: "music", fields: { model: "x/flat", prompt: "x", extraJson: '{"duration":"1000s"}' } }, flat), 0.2);
  // A video step's other length names, and a length under the name the model does not list.
  const video = { video: [
    { id: "v/floor", pricing: { per_second: 0.1, minimum_billable_seconds: 400, default_duration: 5 } },
    { id: "v/secs", supported_parameters: { parameters: { seconds: { min: 1, max: 20 } } }, pricing: { per_second: 0.1, minimum_billable_seconds: 400, default_duration: 5 } },
  ] };
  const tv = (model, modelOpts) => ({ id: "v", type: "tvideo", fields: { model, prompt: "x", modelOpts } });
  for (const [model, opts] of [["v/floor", { seconds_total: "1000s" }], ["v/secs", { duration: "1000s" }]]) {
    const body = await sentBody(tv(model, opts), video);
    assert.equal(body[Object.keys(opts)[0]], "1000s", model);
    const p = priced(tv(model, opts), video);
    assert.equal(p.strict.usd, null, model);
    assert.ok(has(p, /under another name/), `${model}: ${p.loose.guesses.join("; ")}`);
  }
  assert.equal(priced(tv("v/floor", {}), video).strict.basis, "catalog");
});

test("a quality or an upscale in a video step's modelOpts is a guess where the price follows the resolution", async () => {
  const byRes = { per_second_by_resolution: { "480p": 0.05, "720p": 0.1, "1080p": 0.2 }, default_resolution: "720p", default_duration: 5 };
  const resOpts = { type: "select", default: "720p", options: [{ value: "480p" }, { value: "720p" }, { value: "1080p" }] };
  const video = { video: [
    // The entry names its resolution setting "quality": the run sends the step's value under it, not a resolution.
    { id: "v/q", supported_parameters: { parameters: { duration: { min: 1, max: 20 }, quality: resOpts } }, pricing: byRes },
    { id: "v/bare", pricing: byRes },
    { id: "v/flat", supported_parameters: { parameters: { duration: { min: 1, max: 20 } } }, pricing: { per_second: 0.1, default_duration: 5 } },
    { id: "v/tiers", supported_parameters: { parameters: { duration: { min: 1, max: 20 }, quality: { default: "quality", options: [{ value: "quality" }, { value: "fast" }] } } },
      pricing: { rates_per_second: { quality: { "720p": 0.2 }, fast: { "720p": 0.1 } }, default_resolution: "720p", default_duration: 5 } },
  ] };
  const tv = (model, modelOpts) => ({ id: "v", type: "tvideo", fields: { model, prompt: "x", duration: "5", modelOpts } });
  const q = await sentBody(tv("v/q", { quality: "1080p" }), video);
  assert.equal(q.quality, "1080p");
  assert.equal("resolution" in q, false);
  const p = priced(tv("v/q", { quality: "1080p" }), video);
  assert.equal(p.strict.usd, null);
  near(p.loose.usd, 1.0);   // the dearer reading: 1080p for 5 s
  // With no supported_parameters and no length of its own, only the quality or upscale is unknown.
  const bare = (modelOpts) => ({ id: "v", type: "tvideo", fields: { model: "v/bare", prompt: "x", modelOpts } });
  for (const opts of [{ quality: "1080p" }, { video_quality: "high" }, { upscale_factor: 2 }]) {
    const key = Object.keys(opts)[0];
    assert.equal((await sentBody(bare(opts), video))[key], opts[key], key);
    assert.equal(priced(bare(opts), video).strict.usd, null, key);
  }
  assert.equal(priced(bare({}), video).strict.basis, "catalog");
  // A price that does not follow the resolution, or a quality the catalog prices as a tier, is the catalog's.
  looseOnly(priced(tv("v/flat", { quality: "1080p" }), video), 0.5);
  looseOnly(priced(tv("v/tiers", { quality: "fast" }), video), 0.5);
  assert.equal(priced(tv("v/q", {}), video).strict.basis, "catalog");
});

test("other names for a count, a model, a length, a size, a prompt or an audio switch go out and are priced or a guess", async () => {
  const images = { image: [
    { id: "i/sizes", supported_parameters: { max_output_images: 4 }, pricing: { per_image: { "1024x1024": 0.04, "1536x1024": 0.06, "1024x1536": 0.06 } } },
    { id: "i/flat", supported_parameters: { max_output_images: 4 }, pricing: { per_image: { "1024x1024": 0.03 } } },
  ] };
  const im = (model, modelOpts) => ({ id: "i", type: "image", fields: { model, prompt: "x", modelOpts } });
  for (const opts of [{ candidate_count: 2 }, { quantity: 2 }, { num_images_per_prompt: 2 }, { model_version: "v2" },
    { output_resolution: "4k" }, { image_width: 2048 }]) {
    const key = Object.keys(opts)[0];
    assert.equal((await sentBody(im("i/flat", opts), images))[key], opts[key], key);
    assert.equal(priced(im("i/flat", opts), images).strict.usd, null, key);
  }
  // An aspect ratio or a scale changes the price only where sizes bill differently.
  for (const opts of [{ aspect_ratio: "16:9" }, { aspectRatio: "21:9" }, { scale: 2 }, { upscale_factor: 4 }]) {
    const key = Object.keys(opts)[0];
    assert.equal((await sentBody(im("i/sizes", opts), images))[key], opts[key], key);
    assert.equal(priced(im("i/sizes", opts), images).strict.usd, null, key);
    looseOnly(priced(im("i/flat", opts), images), 0.03, key);
  }
  const video = { video: [{ id: "v/secs", supported_parameters: { parameters: { duration: { type: "integer" } } }, pricing: { per_second: 0.1 } }] };
  const tv = (modelOpts) => ({ id: "v", type: "tvideo", fields: { model: "v/secs", prompt: "x", duration: "5", modelOpts } });
  for (const opts of [{ end_time: 30 }, { model_version: "v2" }, { quantity: 2 }]) {
    assert.equal(priced(tv(opts), video).strict.usd, null, JSON.stringify(opts));
  }
  const secs = { audio: [{ id: "x/secs", pricing: { per_second: 0.01, default_duration: 20 } }] };
  const said = (extraJson) => ({ id: "s", type: "tts", fields: { model: "x/secs", prompt: "hello", extraJson } });
  for (const extra of ['{"end_time":200}', '{"max_new_tokens":1500}', '{"model_version":"v2"}', '{"candidate_count":2}']) {
    assert.equal(Object.keys(await sentBody(said(extra), secs)).includes(Object.keys(JSON.parse(extra))[0]), true, extra);
    assert.equal(priced(said(extra), secs).strict.usd, null, extra);
  }
  const chars = { audio: [{ id: "x/chars", pricing: { per_thousand_chars: 0.03 } }] };
  const script = { id: "s", type: "tts", fields: { model: "x/chars", prompt: "hi", extraJson: JSON.stringify({ script: "x".repeat(5000) }) } };
  assert.equal((await sentBody(script, chars)).script.length, 5000);
  assert.equal(priced(script, chars).strict.usd, null);
  // An audio switch under another name turns audio on: priced with audio.
  const sound = { video: [{ id: "v/sound", supported_parameters: { parameters: { duration: { min: 1, max: 20 }, generate_audio: { type: "switch", default: false } } },
    pricing: { per_second: 0.1, audio_multiplier: 2, default_duration: 5 } }] };
  for (const key of ["generate_sound", "with_sound", "generateSound"]) {
    const node = { id: "v", type: "tvideo", fields: { model: "v/sound", prompt: "x", duration: "5", modelOpts: { [key]: true } } };
    assert.equal((await sentBody(node, sound))[key], true, key);
    near(priced(node, sound).loose.usd, 1.0, key);
  }
});

test("a tier the catalog does not list, or a length past a per-length table, goes out and is a guess", async () => {
  const tiers = { video: [{ id: "v/tiers", supported_parameters: { parameters: { duration: { min: 1, max: 20 }, mode: { options: ["standard", "pro"], default: "standard" } } },
    pricing: { standard_per_second: 0.1, pro_per_second: 0.3, default_duration: 5 } }] };
  const tv = (model, modelOpts, duration = "5") => ({ id: "v", type: "tvideo", fields: { model, prompt: "x", duration, modelOpts } });
  assert.equal((await sentBody(tv("v/tiers", { mode: "turbo" }), tiers)).mode, "turbo");
  const turbo = priced(tv("v/tiers", { mode: "turbo" }), tiers);
  assert.equal(turbo.strict.usd, null);
  assert.ok(has(turbo, /"turbo"/), turbo.loose.guesses.join("; "));
  looseOnly(priced(tv("v/tiers", { mode: "pro" }), tiers), 1.5);
  // The step picks the longest listed clip; another length name asks for more than the table lists.
  const table = { video: [{ id: "v/clips", supported_parameters: { parameters: { duration: { options: [5, 10], default: 5 } } }, pricing: { per_duration: { 5: 0.5, 10: 1.0 } } }] };
  assert.equal((await sentBody(tv("v/clips", { seconds: 300 }, "10"), table)).seconds, 300);
  assert.equal(priced(tv("v/clips", { seconds: 300 }, "10"), table).strict.usd, null);
  const listed = priced(tv("v/clips", {}, "10"), table);
  assert.equal(listed.strict.basis, "catalog");
  near(listed.strict.usd, 1.0);
});

test("a 3D input with no price of its own is still priced at least at the run price", async () => {
  // Text and image rows only: a run refuses two views without a view list, and the step has no multiview row.
  const pricing = { per_run: 0.8, per_run_by_variant: { "text:standard": 0.4, "image:standard": 0.6 }, default_variant: "image:standard" };
  const src = { id: "u", type: "upload", fields: { image: PNG_DATA_URL } };
  const wire = (...ports) => ports.map((p) => ({ from: { node: "u", port: "image" }, to: { node: "n", port: p } }));
  const n = { id: "n", type: "model3d", fields: { model: "m/rows", prompt: "a chair" } };
  const both = { model3d: [{ id: "m/rows", modalities: ["text", "image"], pricing }] };
  assert.equal(await sentBody(n, both, { image: PNG_DATA_URL, image2: PNG_DATA_URL }), null);
  const views = priced(n, both, wire("image", "image2"), [src]);
  assert.equal(views.strict.usd, null);
  assert.equal(views.loose.basis, "guess");
  near(views.loose.usd, 0.8);
  // A model that takes text only: a run refuses the views, and the run price still stands.
  const textOnly = { model3d: [{ id: "m/rows", modalities: ["text"], pricing }] };
  assert.equal(await sentBody(n, textOnly, { image: PNG_DATA_URL, image2: PNG_DATA_URL }), null);
  const text = priced(n, textOnly, wire("image", "image2"), [src]);
  assert.equal(text.strict.usd, null);
  near(text.loose.usd, 0.8);
  // Where the run price is the sent row's own price, that is the catalog's price.
  const same = { model3d: [{ id: "m/rows", modalities: ["text", "image"], pricing: { ...pricing, per_run: 0.6 } }] };
  const p = priced(n, same, wire("image", "image2"), [src]);
  assert.equal(p.strict.basis, "catalog");
  near(p.strict.usd, 0.6);
});

test("generate_sound, with_sound and enable_sound never price below reading them as no audio switch", async () => {
  const cheap = { with_audio: 0.3, without_audio: 0.5 };
  const dear = { per_second: 0.1, audio_multiplier: 2 };
  const duration = { options: [5, 10], default: 5 };
  const entry = (pricing, listed) => ({ video: [{ id: "v/s", pricing,
    supported_parameters: { parameters: { duration, ...(listed ? { generate_sound: { type: "switch", default: false } } : {}) } } }] });
  const tv = (modelOpts) => ({ id: "v", type: "tvideo", fields: { model: "v/s", prompt: "x", duration: "10", modelOpts } });
  // An entry that does not list the key: the provider may ignore it, so the dearer reading is a guess.
  for (const opts of [{ generate_sound: true }, { with_sound: "on" }, { enableSound: 1 }]) {
    const key = Object.keys(opts)[0];
    assert.equal((await sentBody(tv(opts), entry(cheap, false)))[key], opts[key], key);
    const p = priced(tv(opts), entry(cheap, false));
    assert.equal(p.strict.usd, null, key);
    near(p.loose.usd, 0.5, key);
    const up = priced(tv(opts), entry(dear, false));
    assert.equal(up.strict.usd, null, key);
    near(up.loose.usd, 2.0, key);
  }
  // An entry priced only with audio: read as no switch, the request has no price the catalog states.
  const onlyWith = priced(tv({ generate_sound: true }), entry({ per_second_with_audio: 0.2 }, false));
  assert.equal(onlyWith.strict.usd, null);
  assert.equal(onlyWith.loose.basis, "guess");
  // A price field for the audio-off reading still applies, and so does a reason that reading gives.
  const offField = priced(tv({ generate_sound: true }), entry({ per_second: 0.1, without_audio: 1 }, false));
  assert.equal(offField.strict.usd, null);
  assert.ok(offField.strict.guesses.some((g) => g.includes("without_audio")), offField.strict.guesses.join("; "));
  const listedSwitch = { video: [{ id: "v/s", pricing: { per_second: 0.1 }, supported_parameters: { parameters: {
    duration, generate_audio: { type: "switch", default: false } } } }] };
  const maybe = tv({ generate_sound: true, generate_audio: "maybe" });
  assert.equal((await sentBody(maybe, listedSwitch)).generate_audio, "maybe");
  assert.equal(priced(maybe, listedSwitch).strict.usd, null);
  // An entry that lists it: its own reading stands where it bills more, else the dearer is a guess.
  looseOnly(priced(tv({ generate_sound: true }), entry(dear, true)), 2.0);
  const listedCheap = priced(tv({ generate_sound: true }), entry(cheap, true));
  assert.equal(listedCheap.strict.usd, null);
  near(listedCheap.loose.usd, 0.5);
  // Set off, or absent, the key changes nothing.
  looseOnly(priced(tv({ generate_sound: false }), entry(cheap, false)), 0.5);
  near(priced(tv({}), entry(cheap, false)).strict.usd, 0.5);
});

test("a per-minute Music, Speech or Remix price bills the whole minutes of the length the run sends", async () => {
  const cats = (sp) => ({ audio: [{ id: "x/min", supported_parameters: sp, pricing: { per_minute: 0.1, default_duration: 30 } }] });
  const wide = cats({ min_duration: 5, max_duration: 1200 });
  const music = (fields) => ({ id: "a", type: "music", fields: { model: "x/min", prompt: "a song", ...fields } });
  // A negative length of its own, replaced by an extraJson length.
  const replaced = music({ duration: "-5", extraJson: '{"duration":1000}' });
  assert.equal((await sentBody(replaced, wide)).duration, 1000);
  const p = priced(replaced, wide);
  assert.equal(p.strict.usd, null);
  near(p.loose.usd, 1.7);   // 1000 s is 17 started minutes
  // The step's own length within the range is the catalog's price, by the started minute.
  for (const [duration, usd] of [["600", 1.0], ["90", 0.2], ["60", 0.1], ["30", 0.1]]) {
    assert.equal((await sentBody(music({ duration }), wide)).duration, Number(duration), duration);
    const own = priced(music({ duration }), wide);
    assert.equal(own.strict.basis, "catalog", duration);
    near(own.strict.usd, usd, duration);
  }
  // Within a shorter range the sent length is billed at most at the range's top, still as a guess.
  const short = priced(replaced, cats({ min_duration: 5, max_duration: 300 }));
  assert.equal(short.strict.usd, null);
  near(short.loose.usd, 0.5);
  // A transcript's input is measured by the provider: one minute, as a guess.
  const stt = priced({ id: "t", type: "transcribe", fields: { model: "x/min" } }, cats(undefined));
  assert.equal(stt.strict.usd, null);
  near(stt.loose.usd, 0.1);
});

test("a Remix step's length check does not count the model's per-second rate as priced", async () => {
  const entry = { id: "x/gen", supported_parameters: { min_duration: 5, max_duration: 300 }, pricing: { per_generation: 0.1, per_second: 0.01 } };
  const cats = { audio: [entry] };
  const node = (type, fields) => ({ id: "a", type, fields: { model: "x/gen", prompt: "a song", ...fields } });
  // A negative length of its own, replaced by an extraJson length: the run sends 30 s.
  const replaced = node("remix", { duration: "-5", extraJson: '{"duration":30}' });
  assert.equal((await sentBody(replaced, cats, { audio: WAV_DATA_URL })).duration, 30);
  // Remix bills that entry as Music does: per_second is a price the estimate does not use.
  for (const n of [replaced, node("remix", { duration: "30" }), node("music", { duration: "30" })]) {
    const p = priced(n, cats);
    assert.equal(p.strict.usd, null, n.type);
    assert.ok(p.strict.guesses.some((g) => g.includes("per_second")), `${n.type}: ${p.strict.guesses.join("; ")}`);
    assert.equal(p.loose.basis, "guess", n.type);
    near(p.loose.usd, 0.1, n.type);
  }
  // A Remix model priced by the second alone is priced at that rate.
  const own = priced(node("remix", { duration: "30" }), { audio: [{ ...entry, pricing: { per_second: 0.01 } }] });
  assert.equal(own.strict.basis, "catalog");
  near(own.strict.usd, 0.3);
});

test("text keys a music model never receives are not priced as its text", async () => {
  const chars = (id) => ({ audio: [{ id, pricing: { per_thousand_chars: 0.1 } }] });
  const song = (id, extra) => ({ id: "a", type: "music", fields: { model: id, prompt: "a fox", lyrics: "la", extraJson: JSON.stringify(extra) } });
  const long = "z".repeat(3000);
  // A model that takes its text as prompt gets no input; one that takes it as style gets neither.
  for (const [id, key] of [["x/prompt-to-song", "input"], ["m/yue2-3b/text-to-music", "input"], ["m/yue2-3b/text-to-music", "prompt"]]) {
    const what = `${id} ${key}`;
    assert.equal(key in await sentBody(song(id, { [key]: long }), chars(id)), false, what);
    looseOnly(priced(song(id, { [key]: long }), chars(id)), 0.0005, what);
  }
  // Text such a model does send in place of the step's prompt stays a guess.
  for (const [id, key] of [["x/prompt-to-song", "prompt"], ["m/yue2-3b/text-to-music", "style"]]) {
    const what = `${id} ${key}`;
    assert.equal((await sentBody(song(id, { [key]: long }), chars(id)))[key].length, long.length, what);
    const p = priced(song(id, { [key]: long }), chars(id));
    assert.equal(p.strict.usd, null, what);
    assert.equal(p.loose.basis, "guess", what);
  }
});

// One step of every billable type, each the catalog's price with no free-form settings.
const EVERY = {
  cats: {
    chat: [{ id: "c/chat", pricing: { prompt: 1, completion: 2 } }],
    decision: [{ id: "c/chat", pricing: { prompt: 1, completion: 2 } }],
    image: [{ id: "i/one", supported_parameters: { max_output_images: 1, max_input_images: 1 }, pricing: { per_image: { "1024x1024": 0.04 } } }],
    video: [{ id: "v/clip", supported_parameters: { parameters: {} }, pricing: { per_video: 0.5 } }],
    audio: [{ id: "x/gen", pricing: { per_generation: 0.07 } }, { id: "x/stt", pricing: { per_generation: 0.1 } }],
    model3d: [{ id: "m/one", pricing: { per_run: 0.2 } }],
  },
  models: { llm: "c/chat", vision: "c/chat", decide: "c/chat", "decide-branch": "c/chat", image: "i/one", edit: "i/one", inpaint: "i/one",
    tvideo: "v/clip", ivideo: "v/clip", vedit: "v/clip", lipsync: "v/clip", music: "x/gen", remix: "x/gen", tts: "x/gen",
    transcribe: "x/stt", cleanvoice: "x/gen", model3d: "m/one" },
};
const label = (v) => JSON.stringify(v, (k, x) => (x === undefined ? "<undefined>" : x)) ?? String(v);

test("strict mode prices no step that sends free-form settings, whatever the keys and the node type", async () => {
  // Not empty: an object with an own key (one holding undefined too), a list with an item, text that is
  // not blank and does not parse to {}, and any other value that is not null or false. modelOpts that
  // is text sends nothing, but strict mode does not vouch for a graph that holds it, whatever the text.
  const notEmpty = [{ seed: 7 }, { a: undefined }, ["x"], "x", '{"seed":7}', "[]", "null", true, 0, 5];
  const asText = { modelOpts: [" ", "{}"], extraJson: [] };
  const tv = { id: "n", type: "tvideo", fields: { model: "v/clip", prompt: "x", modelOpts: "{}" } };
  const sent = await sentBody(tv, EVERY.cats);
  assert.equal("0" in sent, false, "text must not go out one character per key");
  let checked = 0;
  for (const [type, model] of Object.entries(EVERY.models)) {
    const node = (fields) => ({ id: "n", type, fields: { model, prompt: "x", ...fields } });
    const bare = priced(node({}), EVERY.cats);
    assert.equal(bare.strict.basis, "catalog", `${type}: ${bare.strict.guesses.join("; ")}`);
    for (const field of ["modelOpts", "extraJson"]) {
      for (const v of [...notEmpty, ...asText[field]]) {
        const what = `${type} ${field}=${label(v)}`;
        const p = priced(node({ [field]: v }), EVERY.cats);
        assert.equal(p.strict.usd, null, what);
        assert.ok(p.strict.guesses.some((g) => FREE_FORM.test(g)), `${what}: ${p.strict.guesses.join("; ")}`);
        // Loose mode prices these as before: no key or value here moves a price rule.
        assert.equal(p.loose.basis, bare.loose.basis, what);
        near(p.loose.usd, bare.loose.usd, what);
        checked++;
      }
    }
  }
  assert.equal(checked, 17 * (2 * notEmpty.length + 2));
});

test("an empty modelOpts or extraJson leaves the strict price standing on every node type", () => {
  // Empty: null, false, "", an object with no key or a list with no item; extraJson text that is blank or {} too.
  const empty = { modelOpts: [null, false, "", {}, []], extraJson: [null, false, "", " ", "{}", " { }\n", {}, []] };
  let checked = 0;
  for (const [type, model] of Object.entries(EVERY.models)) {
    const node = (fields) => ({ id: "n", type, fields: { model, prompt: "x", ...fields } });
    const bare = priced(node({}), EVERY.cats);
    for (const field of ["modelOpts", "extraJson"]) {
      for (const v of empty[field]) {
        const what = `${type} ${field}=${label(v)}`;
        const p = priced(node({ [field]: v }), EVERY.cats);
        assert.equal(p.strict.basis, "catalog", `${what}: ${p.strict.guesses.join("; ")}`);
        near(p.strict.usd, bare.strict.usd, what);
        checked++;
      }
    }
  }
  assert.equal(checked, 17 * 13);
});

test("strict mode leaves unpriced a video step whose modelOpts empties its own LoRA", async () => {
  // MiniMax H3 with a LoRA row: an empty lora_url_1 in modelOpts goes out over the row's link.
  const h3 = { video: [fixture.video.find((m) => m.id === "minimax-h3")] };
  const lora = "https://example.test/style.safetensors";
  const tv = (resolution, modelOpts) => ({ id: "v", type: "tvideo",
    fields: { model: "minimax-h3", prompt: "a fox", duration: "5", resolution, loras: [{ url: lora, strength: 1 }], modelOpts } });
  for (const [resolution, usd] of [["480p", 0.25], ["768p", 0.5]]) {
    const own = priced(tv(resolution), h3);
    assert.equal(own.strict.basis, "catalog", resolution);
    near(own.strict.usd, usd, resolution);
    for (const v of ["", null, " ", false]) {
      const what = `${resolution} lora_url_1=${label(v)}`;
      assert.equal((await sentBody(tv(resolution, { lora_url_1: v }), h3)).lora_url_1, v, what);
      const p = priced(tv(resolution, { lora_url_1: v }), h3);
      assert.equal(p.strict.usd, null, what);
      assert.ok(p.strict.guesses.some((g) => FREE_FORM.test(g)), what);
    }
  }
});

test("strict mode leaves unpriced an Avatar step whose modelOpts holds an empty sound", async () => {
  // The wired sound goes out, not the empty one. A name the catalog does not list still leaves the price open.
  const v2 = { id: "x/v2", pricing: { per_second_by_resolution: { "480p": 0.05, "720p": 0.1, "1080p": 0.2 } },
    supported_parameters: { parameters: { duration: { options: [5, 10], default: 5 }, resolution: { default: "720p", options: ["480p", "720p", "1080p"] }, aspect_ratio: { default: "16:9" } } } };
  const interview = fixture.video.find((m) => m.id === "copycat/interview");
  const sources = [{ id: "sa", type: "aupload", fields: { audio: WAV_DATA_URL, duration: 16 } }, { id: "sp", type: "upload", fields: { image: PNG_DATA_URL } }];
  const wires = [{ from: { node: "sa", port: "audio" }, to: { node: "n", port: "audio" } }, { from: { node: "sp", port: "image" }, to: { node: "n", port: "image" } }];
  for (const [entry, usd] of [[v2, 1.6], [interview, 2.3]]) {
    const avatar = (modelOpts) => ({ id: "n", type: "lipsync", fields: { model: entry.id, prompt: "talk", modelOpts } });
    const own = priced(avatar(), { video: [entry] }, wires, sources);
    assert.equal(own.strict.basis, "catalog", entry.id);
    near(own.strict.usd, usd, entry.id);
    for (const v of ["", null]) {
      const what = `${entry.id} audioDataUrl=${label(v)}`;
      assert.equal((await sentBody(avatar({ audioDataUrl: v }), { video: [entry] }, { audio: WAV_DATA_URL, image: PNG_DATA_URL })).audioDataUrl, WAV_DATA_URL, what);
      const p = priced(avatar({ audioDataUrl: v }), { video: [entry] }, wires, sources);
      assert.equal(p.strict.usd, null, what);
      assert.ok(p.strict.guesses.some((g) => FREE_FORM.test(g)), what);
    }
  }
});

test("the number of samples a Music step holds is sent and priced, and every number the model bills is a certain price", async () => {
  const row = JSON.parse(readFileSync(new URL("./fixtures/media-billing-catalog-2026-10-31.json", import.meta.url))).audio.find((m) => m.id === "mirelo-ai/sfx2.0");
  const cats = { audio: [row] }, perSecond = row.pricing.per_second;
  const node = (fields) => ({ id: "a", type: "music", fields: { model: row.id, prompt: "rain", duration: "10", ...fields } });
  // Stored as text or as a number, the default, out of range (held to it), and replaced by extraJson.
  for (const [fields, sent, billed] of [[{ num_samples: "1" }, 1, 1], [{ num_samples: 4 }, 4, 4], [{ num_samples: "2" }, undefined, 2], [{}, undefined, 2],
    [{ num_samples: "9" }, 4, 4], [{ num_samples: "1", extraJson: "{\"num_samples\":3}" }, 3, 3]]) {
    const what = JSON.stringify(fields), line = priced(node(fields), cats);
    assert.equal((await sentBody(node(fields), cats)).num_samples, sent, what);
    near(line.loose.usd, perSecond * 10 * billed, what);
    if (!fields.extraJson) near(line.strict.usd, perSecond * 10 * billed, what);
  }
  // A key that orders songs is never sent, whatever the catalog calls it, so it is not priced either.
  const songs = { audio: [{ id: "x/songs", supported_parameters: {}, pricing: { per_generation: 0.1, multiplier_parameter: "number_of_songs", multiplier_default: 1, multiplier_max: 4 } }] };
  const song = { id: "a", type: "music", fields: { model: "x/songs", prompt: "x", number_of_songs: 4 } };
  assert.equal("number_of_songs" in await sentBody(song, songs), false);
  near(priced(song, songs).strict.usd, 0.1);
});

test("a length outside the catalog's range is priced as the length the run sends", async () => {
  const cats = { audio: [{ id: "x/ranged", supported_parameters: { min_duration: 5, max_duration: 60 }, pricing: { per_second: 0.01 } }] };
  for (const type of ["music", "remix"]) for (const [asked, sent] of [["500", 60], [2, 5], ["-3", 5], ["7.5", 7.5]]) {
    const node = { id: "a", type, fields: { model: "x/ranged", prompt: "x", duration: asked } }, what = `${type} ${asked}`;
    assert.equal((await sentBody(node, cats, type === "remix" ? { audio: WAV_DATA_URL } : {})).duration, sent, what);
    near(priced(node, cats).strict.usd, sent * 0.01, what);
  }
  // The step after it gets a clip of that length.
  const avatar = { id: "l", type: "lipsync", fields: { model: "v/avatar", prompt: "x" } };
  const withAvatar = { ...cats, video: [{ id: "v/avatar", supported_parameters: { parameters: {} }, pricing: { per_second: 0.1 } }] };
  const link = [{ from: { node: "a", port: "audio" }, to: { node: "l", port: "audio" } }];
  for (const [asked, made] of [["2", 5], ["20", 20], ["500", 60]]) {
    near(priced(avatar, withAvatar, link, [{ id: "a", type: "music", fields: { model: "x/ranged", prompt: "x", duration: asked } }]).loose.usd, made * 0.1, `avatar after ${asked}`);
  }
  // The same for a video whose length the model does not offer: it makes the default one.
  const clips = { video: [{ id: "v/clip", supported_parameters: { parameters: { duration: { default: "5", options: [{ value: "5" }, { value: "10" }] } } }, pricing: { per_second: 0.1 } },
    { id: "v/edit", supported_parameters: { parameters: {} }, pricing: { unit: "input_video_second", per_second_by_output_resolution: { "720p": 0.1 }, default_resolution: "720p" } }] };
  const edit = { id: "e", type: "vedit", fields: { model: "v/edit", prompt: "x" } };
  for (const [asked, made] of [["7", 5], ["10", 10]]) {
    near(priced(edit, clips, [{ from: { node: "c", port: "video" }, to: { node: "e", port: "video" } }],
      [{ id: "c", type: "tvideo", fields: { model: "v/clip", prompt: "x", duration: asked } }]).loose.usd, made * 0.1, `edit after ${asked}`);
  }
});

test("a Decide mode in another case is priced as the mode it is read as", () => {
  const cats = { decision: [{ id: "d", pricing: { prompt: 1, completion: 0, unit: "per_million_tokens" } }] };
  const usd = (mode) => priced({ id: "a", type: "decide", fields: { model: "d", mode, question: "ok?" } }, cats).loose.usd;
  near(usd("YesNo"), usd("yesno"));
  near(usd("Pick"), 2 * usd("yesno")); // a pick asks twice
});

test("the estimate reads any stored value without throwing", () => {
  const cats = { audio: [{ id: "x", supported_parameters: { min_duration: 5, max_duration: 60 }, pricing: { per_second: 0.01 } }] };
  for (const type of ["music", "tts", "remix"]) for (const value of [{ toString: 1 }, [], [1], null, true, NaN]) {
    const fields = { model: "x", prompt: "p" };
    for (const key of ["lyrics", "duration", "num_samples", "language", "voice", "speed", "response_format", "instrumental", "seed"]) fields[key] = value;
    assert.equal(estimateGraphCost({ nodes: [{ id: "a", type, fields }], links: [] }, cats).items.length, 1);
  }
});

test("the frame rate of a video step is priced as it is sent", async () => {
  const entry = (key) => ({ video: [{ id: "x/fps", pricing: { per_second: 0.02, high_fps_threshold: 30, high_fps_multiplier: 2 },
    supported_parameters: { parameters: { duration: { options: [5, 10], default: 5 }, ...(key ? { [key]: { options: ["24", "60"], default: "24" } } : {}) } } }] });
  const node = (fps, modelOpts) => ({ id: "v", type: "tvideo", fields: { model: "x/fps", prompt: "a fox", duration: "5", fps, modelOpts } });
  const usdFor = (key, step) => priced(step, entry(key)).loose.usd;
  const slow = usdFor("fps", node("24")), fast = usdFor("fps", node("", { fps: "60" }));
  for (const [key, fps, modelOpts] of [["fps", "60"], ["frames_per_second", "60"], ["fps", "60", { fps: "24" }], ["fps", "24", { fps: "60" }], ["fps", "", { fps: "60" }], ["fps", ""], [null, "60"]]) {
    const what = `${key} ${fps} ${JSON.stringify(modelOpts)}`;
    const body = await sentBody(node(fps, modelOpts), entry(key));
    const rate = body.fps ?? body.frames_per_second;
    assert.equal(rate, key ? fps || modelOpts?.fps || "24" : undefined, what);
    near(usdFor(key, node(fps, modelOpts)), usdFor(key, node("", rate == null ? undefined : { [key]: rate })), what);
  }
  assert.ok(fast > slow, `${fast} > ${slow}: this price depends on the rate`);
});

/* ---------- the length of the step before ---------- */

const wire = (from, output, to, input) => ({ from: { node: from, port: output }, to: { node: to, port: input } });
const FOLLOWS = {
  audio: [
    { id: "a/flat", supported_parameters: {}, pricing: { per_generation: 0.05 } },
    { id: "a/silent", pricing: { per_generation: 0.05 } },
    { id: "a/ranged", supported_parameters: { min_duration: 3, max_duration: 60 }, pricing: { per_generation: 0.05 } },
    { id: "a/scored", supported_parameters: { min_duration: 3, max_duration: 60, video_url: {} }, pricing: { per_generation: 0.05 } },
    { id: "a/clean", pricing: { per_second: 0.002 } },
  ],
  video: [
    ...["v/avatar", "v/edit"].map((id) => ({ id, supported_parameters: { parameters: {} }, pricing: { per_second: 0.1, default_duration: 5 } })),
    { id: "v/bysource", supported_parameters: { parameters: {} }, pricing: { unit: "input_video_second", per_second_by_output_resolution: { "720p": 0.1 }, default_resolution: "720p" } },
    { id: "v/fixed8", supported_parameters: { parameters: {} }, pricing: { per_video: 0.4, fixed_duration_seconds: 8 } },
    { id: "v/makes5", supported_parameters: { parameters: {} }, pricing: { per_video: 0.4, supported_durations: [5] } },
    { id: "v/listed", supported_parameters: { parameters: { duration: { default: "5", options: [{ value: "5" }, { value: "10" }] } } }, pricing: { per_video: 0.3 } },
  ],
};
/** The price line of a step behind `source`. `wires` are more wires, into the source. */
function behind(source, type, model, wires = []) {
  const port = { lipsync: "audio", vedit: "video", transcribe: "audio", cleanvoice: "audio" }[type];
  return priced({ id: "n", type, fields: { model, prompt: "x" } }, FOLLOWS, [wire("s", "out", "n", port), ...wires], [{ id: "s", ...source }, { id: "t", type: "text", fields: { text: "30" } }]);
}

test("strict mode trusts the length of the step before only when that step surely makes it", () => {
  const video = (type, model, fields) => ({ type, fields: { model, prompt: "x", duration: "5", ...fields } });
  const known = [
    [{ type: "aupload", fields: { duration: 7 } }, "lipsync", "v/avatar", 0.7],
    [{ type: "aupload", fields: { duration: 7 } }, "cleanvoice", "a/clean", 0.014],
    [{ type: "vupload", fields: { duration: 7 } }, "vedit", "v/edit", 0.7],
    [{ type: "vupload", fields: { duration: 7 } }, "vedit", "v/bysource", 0.7],
    [{ type: "render3d", fields: { duration: "2" } }, "vedit", "v/edit", 0.2],
    [{ type: "music", fields: { model: "a/ranged", prompt: "x", duration: "90" } }, "transcribe", "a/clean", 0.12],   // held to 60 s
    [video("tvideo", "v/listed"), "vedit", "v/edit", 0.5],
    [video("tvideo", "v/listed", { duration: "7" }), "vedit", "v/bysource", 0.5],   // not listed: 5 s go out
    [video("ivideo", "v/makes5"), "vedit", "v/edit", 0.5],
  ];
  for (const [source, type, model, usd] of known) {
    const what = `${type} behind ${JSON.stringify(source)}`, line = behind(source, type, model);
    assert.equal(line.strict.basis, "catalog", what);
    near(line.strict.usd, usd, what);
  }
  const wired = (port) => [wire("t", "text", "s", port)];
  const unknown = [
    [{ type: "aupload", fields: {} }, "lipsync", "v/avatar"],
    [{ type: "music", fields: { model: "a/flat", prompt: "x", duration: "5" } }, "lipsync", "v/avatar"],
    [{ type: "music", fields: { model: "a/silent", prompt: "x", duration: "5" } }, "transcribe", "a/clean"],
    [{ type: "music", fields: { model: "a/ranged", prompt: "x", duration: "5" } }, "transcribe", "a/clean", wired("duration")],
    [{ type: "music", fields: { model: "a/ranged", prompt: "x", duration: "5", extraJson: "{\"duration\":50}" } }, "transcribe", "a/clean"],
    [{ type: "music", fields: { model: "a/unlisted", prompt: "x", duration: "5" } }, "cleanvoice", "a/clean"],
    [{ type: "music", fields: { model: "a/scored", prompt: "x", duration: "5" } }, "transcribe", "a/clean", wired("video")],   // it ends with the video
    [{ type: "render3d", fields: { duration: "2" } }, "vedit", "v/edit", wired("duration")],
    [{ type: "render3d", fields: { duration: "2" } }, "vedit", "v/bysource", wired("duration")],
    [video("tvideo", "v/fixed8"), "vedit", "v/edit"],
    [video("ivideo", "v/makes5", { duration: "10" }), "vedit", "v/edit"],
    [video("tvideo", "v/listed", { modelOpts: { seconds: 10 } }), "vedit", "v/edit"],
    [video("tvideo", "v/listed"), "vedit", "v/edit", wired("model")],
    [video("vedit", "v/edit"), "vedit", "v/edit"],
    [video("lipsync", "v/listed"), "vedit", "v/edit"],   // it may last as long as its voice
  ];
  for (const [source, type, model, wires] of unknown) {
    const what = `${type} behind ${JSON.stringify(source)}`, line = behind(source, type, model, wires);
    assert.equal(line.strict.usd, null, what);
    assert.ok(line.strict.guesses.some((g) => /^the price follows the length of the (?:voice|clip|recording), which is not known$/.test(g)), `${what}: ${line.strict.guesses}`);
  }
});

test("a price that follows the length of a clip or a voice is sure only when the catalog says how that length is billed", () => {
  const params = { parameters: {} }, lips = { architecture: { input_modalities: ["video", "audio"] }, supported_parameters: { parameters: { audio: { required: true } } } };
  const video = [
    { id: "v/ceil", supported_parameters: params, pricing: { price_per_second: { "720p": 0.2 }, minimum_seconds: 5, rounding: "ceil_whole_seconds" } },
    { id: "v/lengths", supported_parameters: params, pricing: { per_second: 0.1, supported_durations: [5, 10] } },
    { id: "v/clip", supported_parameters: params, pricing: { per_video: 0.4, supported_durations: [5, 10] } },
    { id: "v/frames", supported_parameters: params, pricing: { per_frame_unit: 0.03, frames_per_unit: 30 } },
    { id: "v/lips", ...lips, pricing: { per_second: 0.1 } },
    { id: "v/lips-flat", ...lips, pricing: { per_video: 0.4 } },
  ];
  const line = (type, model, clip, voice) => priced({ id: "n", type, fields: { model, prompt: "x" } }, { video },
    [["c", "video", clip], ["u", "audio", voice]].filter(([, , source]) => source).map(([id, port]) => wire(id, port, "n", port)),
    [{ id: "c", type: "vupload", fields: { duration: clip } }, { id: "u", type: "aupload", fields: { duration: voice } }]);
  for (const [type, model, clip, voice, usd, sure] of [
    ["vedit", "v/ceil", 2.5, null, 1, true],
    ["vedit", "v/ceil", 6.5, null, 1.4, true],
    ["vedit", "v/lengths", 10, null, 1, true],
    ["vedit", "v/lengths", 7, null, 0.7, false],
    ["lipsync", "v/lengths", null, 7, 0.7, true],   // an avatar is as long as its voice
    ["vedit", "v/clip", 7, null, 0.4, true],
    ["vedit", "v/frames", 7, null, 0.21, false],   // at 30 frames a second. A clip can have more
    ["vedit", "v/lips", 3, 9, 0.9, false],   // nothing says which of the two decides
    ["vedit", "v/lips", 9, 3, 0.9, false],
    ["vedit", "v/lips", 4, 4, 0.4, true],
    ["vedit", "v/lips", 2.5, 2.5, 0.3, true],
    ["vedit", "v/lips", 3, "-", 0.3, false],
    ["vedit", "v/lips-flat", 3, 9, 0.4, true],
  ]) {
    const what = `${type} ${model} ${clip}/${voice}`, { loose, strict } = line(type, model, clip, voice);
    near(loose.usd, usd, what);
    assert.equal(strict.usd != null, sure, `${what}: ${loose.guesses}`);
  }
});

test("a duration_multiplier is for clips longer than the base length only", () => {
  const cats = (more) => ({ video: [{ id: "v", supported_parameters: { parameters: { resolution: { default: "480p", options: ["480p", "720p"] }, duration: { default: "5", options: ["5", "10"] } } },
    pricing: { base_prices_by_resolution: { "480p": 0.08007, "720p": 0.16201 }, duration_multiplier: 2, ...more } }] });
  const usd = (fields, more) => priced({ id: "v", type: "tvideo", fields: { model: "v", prompt: "x", ...fields } }, cats(more)).strict.usd;
  near(usd({ duration: "5" }), 0.08007);
  near(usd({ duration: "5", resolution: "720p" }), 0.16201);
  near(usd({}), 0.08007);
  near(usd({ duration: "10" }), 0.16014);
  near(usd({ duration: "10" }, { base_duration: 10 }), 0.08007);
});

test("FLUX.3 is priced by quality, by whether a clip is made or edited, and by resolution", () => {
  const cats = { video: [{ id: "flux-3", supported_parameters: { parameters: { quality: { default: "full", options: ["full", "draft"] }, resolution: { default: "720p", options: ["720p", "1080p"] }, duration: { default: "5", options: ["5", "6"] } } },
    pricing: { full_per_second_by_mode_and_resolution: { standard: { "720p": 0.17, "1080p": 0.29 }, extend: { "720p": 0.41, "1080p": 0.53 } },
      draft_per_second_by_mode: { standard: 0.06, extend: 0.12 }, enhance_per_second: 0.29, default_duration: 5, default_resolution: "720p" } }] };
  const line = (type, fields) => priced({ id: "v", type, fields: { model: "flux-3", prompt: "x", ...fields } }, cats);
  for (const [type, fields, usd] of [["tvideo", {}, 0.85], ["ivideo", { resolution: "1080p", duration: "6" }, 1.74]]) {
    near(line(type, fields).strict.usd, usd, `${type} ${JSON.stringify(fields)}`);
  }
  for (const [type, modelOpts, usd] of [["tvideo", { quality: "draft" }, 0.3], ["tvideo", { quality: "enhance" }, 1.45], ["tvideo", { mode: "extend" }, 2.05]]) {
    looseOnly(line(type, { modelOpts }), usd, `${type} ${JSON.stringify(modelOpts)}`);
  }
  // Nobody says whether the seconds of the clip are billed too.
  for (const [fields, usd] of [[{ duration: "6" }, 2.46], [{ duration: "6", resolution: "1080p" }, 3.18], [{ modelOpts: { quality: "draft" } }, 0.6]]) {
    const { loose, strict } = line("vedit", fields);
    near(loose.usd, usd, JSON.stringify(fields));
    assert.equal(strict.usd, null, JSON.stringify(fields));
  }
});

test("two voices are priced by the order they speak in, which is a guess", () => {
  const cats = { video: [{ id: "v/two", supported_parameters: { parameters: { left_audio: { type: "string" }, right_audio: { type: "string" } } }, pricing: { per_second_by_resolution: { "480p": 0.04 }, default_resolution: "480p", minimum_billable_duration: 3, maximum_billable_duration: 64 } }] };
  const voice = (id, duration) => ({ id, type: "aupload", fields: { duration } }), avatar = (order) => ({ id: "n", type: "lipsync", fields: { model: "v/two", prompt: "x", ...(order ? { modelOpts: { order } } : {}) } });
  const both = [wire("a", "audio", "n", "audio"), wire("b", "audio", "n", "audio2")];
  for (const [order, seconds] of [[null, 8], ["meanwhile", 8], ["left_right", 13], ["right_left", 13]]) {
    const { loose, strict } = priced(avatar(order), cats, both, [voice("a", 5), voice("b", 8)]);
    near(loose.usd, seconds * 0.04, order);
    assert.equal(strict.usd, null, order);
  }
  near(priced(avatar(), cats, both.slice(0, 1), [voice("a", 5)]).strict.usd, 5 * 0.04);
});

test("a saved picture, clip or sound that a wire replaces is no reason for a guess", () => {
  const row = (id, input_modalities) => ({ id, architecture: { input_modalities }, supported_parameters: { parameters: { duration: { type: "number", default: 5 } } }, pricing: { per_second: 0.1 } });
  const cats = { video: [row("i", ["text", "image"]), row("e", ["text", "video"]), row("a", ["image", "audio"])] };
  const reason = /sends media from modelOpts/, link = "https://cdn.example/old";
  for (const [type, model, port, source, names] of [
    ["ivideo", "i", "image", "upload", ["imageDataUrl"]],
    ["vedit", "e", "video", "vupload", ["videoUrl", "videoDataUrl"]],
    ["lipsync", "a", "audio", "aupload", ["audioUrl", "audioDataUrl"]],
  ]) for (const name of names) {
    const node = { id: "n", type, fields: { model, prompt: "p", modelOpts: { [name]: link } } };
    const given = [{ id: "s", type: source, fields: { optional: true } }];
    assert.doesNotMatch(String(priced(node, cats, [wire("s", port, "n", port)], given).loose.guesses), reason, `${type} ${name}`);
    assert.match(String(priced(node, cats, [], given).loose.guesses), reason, `${type} ${name}, not wired`);
  }
});

test("a list in a saved mode or task cannot select a source billing formula", () => {
  const rows = JSON.parse(readFileSync(new URL("../conformance/estimates/video.json", import.meta.url)));
  const { model } = rows.find(row => row.name === "source-seconds-by-job");
  const source = { id: "u", type: "vupload", fields: { duration: 5, video: "https://example.org/clip.mp4" } };
  for (const modelOpts of [{ mode: ["video-extend"] }, { mode: "auto", task: ["edit"] }]) {
    const node = { id: "v", type: "vedit", fields: { model: model.id, duration: "10", resolution: "720p", modelOpts } };
    const price = priced(node, { video: [model] }, [wire("u", "video", "v", "video")], [source]);
    assert.equal(price.loose.basis, "guess");
    assert.equal(price.strict.usd, null);
  }
});

test("a source charge uses the fitted request and never borrows a missing rate", async () => {
  const rows = JSON.parse(readFileSync(new URL("../conformance/estimates/video.json", import.meta.url)));
  const source = { id: "u", type: "vupload", fields: { duration: 9, video: "https://example.org/clip.mp4" } };
  const links = [wire("u", "video", "v", "video")];
  const quote = (node, model) => priced(node, { video: [model] }, links, [source]).loose;
  const { model } = rows.find(row => row.name === "source-and-output-by-variant");
  const node = { id: "v", type: "vedit", fields: { model: model.id, prompt: "A ferry", duration: "19", resolution: "4k" } };
  const body = await sentBody(node, { video: [model] }, { video: source.fields.video });
  assert.equal(body.resolution, "720p");
  assert.equal(Number(body.duration), 5);
  near(quote(node, model).usd, (9 + 5) * 0.075);
  for (const variant of [["standard"], "unknown"]) {
    const fields = { ...node.fields, modelOpts: { variant } };
    assert.equal(quote({ ...node, fields }, model).usd, null);
  }
  for (const [name, mode, key] of [
    ["source-and-output-with-a-floor", "video-edit", "minimum_per_second_by_resolution"],
    ["source-and-output-with-a-floor", "video-edit", "source_video_per_second"],
    ["source-and-output-by-variant", "video-edit", "standard_per_second_by_resolution"],
    ["whole-source-by-job", "video-edit", "video_edit_per_second_by_resolution"],
    ["whole-source-by-job", "video-extend", "video_extend"],
    ["whole-source-by-job", "motion-control", "motion_control"],
    ["measured-input-by-resolution", "video-edit", "per_second_by_resolution"],
    ["measured-driving-video", "video-edit", "price_per_second"],
  ]) {
    const row = structuredClone(rows.find(r => r.name === name).model);
    const fields = { ...node.fields, model: row.id, duration: "5", resolution: "720p", modelOpts: { mode } };
    const edit = { ...node, fields };
    assert.equal(quote(edit, row).basis, "catalog", key);
    delete row.pricing[key];
    assert.equal(quote(edit, row).usd, null, key);
  }
});

test("Aleph 2 prorates a known source within its limits, independent of the saved output duration", () => {
  const id = "runwayml/aleph-2", node = { id: "v", type: "vedit", fields: { model: id, duration: 5, prompt: "A ferry" } };
  const pricing = {
    unit: "USD/source_video_second", price_per_second: 0.37, price_per_5_seconds: 1.85,
    minimum_billable_duration: 2, maximum_billable_duration: 30, minimum: 0.74, maximum: 11.1,
  };
  const quote = (duration, changes = {}, video = "https://cdn.example/source.mp4") => {
    const source = { id: "s", type: "vupload", fields: { duration, video } };
    return priced(node, { video: [{ id, pricing: { ...pricing, ...changes } }] }, [wire("s", "video", "v", "video")], [source]);
  };
  for (const [seconds, usd] of [[2, 0.74], [6.25, 2.3125], [30, 11.10], [undefined, null], [1.999, null], [30.001, null]]) {
    for (const item of Object.values(quote(seconds))) {
      assert.equal(item.usd, usd);
      assert.equal(item.basis, usd == null ? null : "catalog");
    }
  }
  const held = "data:video/mp4;base64," + readFileSync(new URL("./fixtures/video-a.mp4", import.meta.url)).toString("base64");
  assert.equal(quote(19, {}, held).strict.usd, 0.74); // the two-second file wins over a stale hint
  for (const change of [{ price_per_second: 0 }, { price_per_second: undefined }, { price_per_5_seconds: 2 }, { maximum: 99 }, { minimum: 1 },
    { minimum_billable_duration: undefined }, { maximum_billable_duration: undefined }]) assert.equal(quote(6.25, change).loose.usd, null);
  const catalog = { video: [{ id, pricing }] };
  for (const type of ["vedit", "ivideo", "tvideo"]) assert.equal(priced({ ...node, type }, catalog).loose.usd, null);
});

test("input plus output bills the edit selected on the wire and needs that tier's rate", async () => {
  const cases = JSON.parse(readFileSync(new URL("../conformance/estimates/video.json", import.meta.url)));
  const clip = { id: "c", type: "vupload", fields: { video: "https://example.org/clip.mp4", duration: 10 } };
  for (const variant of ["standard", "turbo"]) {
    const { model } = cases.find(row => row.name === "input-plus-output-" + variant);
    const cats = { video: [model] }, rate = model.pricing.video_edit_per_second_by_resolution["720p"];
    const quote = (node) => priced(node, cats, [wire("c", "video", "v", "video")], [clip]).loose;
    const edit = modelOpts => ({ id: "v", type: "vedit", fields: { model: model.id, prompt: "A ferry", modelOpts } });
    // Standard fits an unsupported mode to auto. Turbo sends it unchanged.
    const stale = edit({ mode: "motion-control" }), body = await sentBody(stale, cats, { video: clip.fields.video });
    assert.equal(body.mode, variant === "standard" ? "auto" : "motion-control");
    if (body.mode === "auto") near(quote(stale).usd, (10 + Number(body.duration)) * rate);
    else assert.equal(quote(stale).usd, null);
    for (const opts of [{ mode: ["video-edit"] }, { mode: "auto", task: ["edit"] }, { task: "extend" }]) {
      const node = edit(opts), request = await sentBody(node, cats, { video: clip.fields.video });
      for (const key of Object.keys(opts)) assert.deepEqual(request[key], opts[key]);
      assert.equal(quote(node).usd, null);
    }
    const node = edit({ task: "edit" });
    near(quote(node).usd, 15 * rate);
    delete model.pricing.video_edit_per_second_by_resolution["720p"];
    assert.equal(quote(node).usd, null);
    delete model.pricing.video_edit_per_second_by_resolution;
    assert.equal(quote(node).usd, null);
  }
});

test("a saved video selector that shadows toString stays an object during a forecast", () => {
  const cases = JSON.parse(readFileSync(new URL("../conformance/estimates/video.json", import.meta.url)));
  const clip = { id: "c", type: "vupload", fields: { video: "https://example.org/clip.mp4", duration: 10 } };
  for (const name of ["input-plus-output-standard", "input-plus-output-turbo", "source-and-output-by-variant"]) {
    const { model } = cases.find(row => row.name === name);
    for (const key of ["mode", "task", "generation_mode", "variant"]) for (const list of [false, true]) {
      const node = (value) => ({ id: "v", type: "vedit", fields: {
        model: model.id, prompt: "A ferry", duration: list ? "5" : undefined, modelOpts: { [key]: list ? [value] : value },
      } });
      const tier = { id: "r", type: "text", fields: { text: "1080p" } };
      const links = [wire("c", "video", "v", "video")];
      if (list) links.push(wire("r", "text", "v", "resolution"));
      const quote = (n) => priced(n, { video: [model] }, links, [clip, tier]);
      const saved = node({ toString: "edit" });
      assert.deepEqual(quote(saved), quote(node({})), name + " " + key);
      assert.deepEqual(saved, node({ toString: "edit" }));
    }
  }
});

test("a single wired clip in reference mode uses its own rate and length", async () => {
  const cases = JSON.parse(readFileSync(new URL("../conformance/estimates/video.json", import.meta.url)));
  const { model } = cases.find(row => row.name === "source-seconds-by-job"); // Seedance 2.6 Flash
  const clip = { id: "c", type: "vupload", fields: { video: "https://example.org/clip.mp4", duration: 9.1 } };
  const node = { id: "v", type: "vedit", fields: {
    model: model.id, prompt: "A ferry", modelOpts: { mode: "reference-to-video" }, duration: "5", resolution: "720p",
  } };
  const video = wire("c", "video", "v", "video"), cats = { video: [model] };
  const quote = (extra = {}, links = [video]) => priced({
    ...node, fields: { ...node.fields, modelOpts: { ...node.fields.modelOpts, ...extra } },
  }, cats, links, [clip]).loose;
  const body = await sentBody(node, cats, { video: clip.fields.video });
  assert.equal(body.mode, "reference-to-video");
  assert.equal(body.videoUrl, clip.fields.video);
  assert.equal(quote().basis, "catalog");
  near(quote().usd, 1.425);
  assert.equal(quote({}, []).usd, null);
  for (const port of ["video", "refvideo", "refvideo2"]) {
    assert.equal(quote({}, [video, wire("c", "video", "v", port)]).usd, null);
  }
  for (const key of ["reference_videos", "reference_video_urls", "referenceVideos"]) {
    for (const value of [[], " [ ] ", ""]) near(quote({ [key]: value }).usd, 1.425);
    for (const value of [false, {}, [clip.fields.video]]) assert.equal(quote({ [key]: value }).usd, null);
  }
  assert.equal(quote({ mode: ["reference-to-video"] }).basis, "guess");
  delete model.pricing.with_video_reference.per_second_by_resolution["720p"];
  assert.equal(quote().usd, null);
});
