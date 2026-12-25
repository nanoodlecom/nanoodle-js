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

test("a picture is priced at the size that goes out", () => {
  const row = { id: "m", supported_parameters: { resolutions: ["1k", "2k"] }, pricing: { per_image: { "1k": 0.02, "2k": 0.06 } } };
  const item = (size, m = row) => estimateGraphCost({ nodes: [{ id: "i", type: "image", fields: { model: "m", prompt: "x", size } }], links: [] }, { image: [m] }, { strict: true }).items[0];
  for (const [size, usd] of [["2k", 0.06], ["1k", 0.02], ["", 0.02], [undefined, 0.02], ["1536x1024", 0.02]]) near(item(size).usd, usd, `size ${size}`);
  // Without a list the size goes out as saved, and the price of one that has none is not known.
  assert.equal(item("1536x1024", { ...row, supported_parameters: {} }).usd, null);
});

test("a size that follows the source video is no known price", () => {
  const row = { id: "x/ltx", supported_parameters: { parameters: { duration: { default: "5" }, resolution: { default: "720p", options: [{ value: "auto" }, { value: "720p" }] } } },
    pricing: { per_megapixel: 0.002, megapixels_by_resolution: { auto: 1, "720p": 0.9, "4k+": 8 }, default_resolution: "720p", default_duration: 5, default_frames_per_second: 24 } };
  const item = (type, resolution, strict) => estimateGraphCost({ nodes: [{ id: "v", type, fields: { model: "x/ltx", prompt: "x", resolution } }], links: [] }, { video: [row] }, { strict }).items[0];
  near(item("vedit", "auto", false).usd, 0.002 * 121 * 8, "the most that the source can cost");
  assert.equal(item("vedit", "auto", true).usd, null);
  near(item("vedit", "720p", true).usd, 0.002 * 109, "a chosen size is known");
  near(item("tvideo", "auto", true).usd, 0.002 * 121, "without a source, auto has its own price");
});

test("a step that is billed by its clip or its voice has no known price until that length is known", () => {
  const plain = { per_second_by_resolution: { "480p": 0.1 }, default_resolution: "480p", default_duration: 5 };
  const row = (parameters, pricing = plain) => ({ id: "m", supported_parameters: { parameters }, pricing });
  const item = (type, source, model, strict, fields = {}) => estimateGraphCost({
    nodes: [{ id: "s", ...source }, { id: "n", type, fields: { model: "m", prompt: "x", ...fields } }],
    links: [{ from: { node: "s", port: "out" }, to: { node: "n", port: type === "vedit" ? "video" : "audio" } }],
  }, { video: [model] }, { strict }).items.find((i) => i.nodeId === "n");
  const length = { duration: { default: "5", options: [{ value: "5" }, { value: "10" }] } };
  const clip = (duration) => ({ type: "vupload", fields: { duration } }), voice = (duration) => ({ type: "aupload", fields: { duration } });

  // Nothing says how long the clip is: the default in the list is priced, as a guess.
  near(item("vedit", clip(), row({}), false).usd, 0.5);
  assert.equal(item("vedit", clip(), row({}), false).basis, "guess");
  assert.equal(item("vedit", clip(), row({}), true).usd, null);
  near(item("vedit", clip(12), row({}), true).usd, 1.2, "a clip of a known length");
  near(item("vedit", clip(), row(length), true).usd, 0.5, "a length that the run sends");
  near(item("vedit", clip(), row({}, { per_video: 0.3 }), true).usd, 0.3, "one price for any length");

  near(item("lipsync", voice(20), row({}), true).usd, 2);
  assert.equal(item("lipsync", voice(), row({}), true).usd, null);
  assert.equal(item("lipsync", voice(), row(length), true).usd, null, "an avatar follows the voice, whatever length it is sent");
  // Where a length goes out beside the voice, a voice that is shorter does not make it cheaper.
  near(item("lipsync", voice(2), row(length), false).usd, 0.5);
  assert.equal(item("lipsync", voice(2), row(length), true).usd, null);
  near(item("lipsync", voice(20), row(length), true).usd, 2);
  // The words of a voice say about how long it is.
  const speech = { type: "tts", fields: { prompt: "one two three four five six seven" } };
  near(item("lipsync", speech, row({}), false).usd, 0.3);
  assert.equal(item("lipsync", speech, row({}), true).usd, null);
});

test("the clip of a video edit is billed as the reference it is", () => {
  const sp = { parameters: { duration: { default: "5", options: [{ value: "5" }] }, resolution: { default: "720p", options: [{ value: "720p" }] } } };
  const item = (type, pricing, strict = true, more = {}) => estimateGraphCost({ nodes: [{ id: "n", type, fields: { model: "m", prompt: "x" } }], links: [] },
    { video: [{ ...more, id: "m", supported_parameters: sp, pricing: { default_duration: 5, default_resolution: "720p", ...pricing } }] }, { strict }).items[0];
  // SkyReels V4: the rates with a reference video are higher. They are certain because the entry says what is billed.
  const tiers = { standard_per_second_by_resolution: { "720p": 0.14 }, fast_per_second_by_resolution: { "720p": 0.11 },
    standard_reference_video_per_second_by_resolution: { "720p": 0.25 }, fast_reference_video_per_second_by_resolution: { "720p": 0.2 }, default_mode: "std", billing: "rate x output seconds; mode=fast uses the fast rates" };
  near(item("tvideo", tiers).usd, 0.7);
  near(item("vedit", tiers).usd, 1.25);
  // PixVerse V6 bills the reference by a length of its own.
  const audio = { without_audio_per_second_by_resolution: { "720p": 0.045 }, reference_video_without_audio_per_second_by_resolution: { "720p": 0.09 }, reference_video_minimum_billable_duration: 5 };
  near(item("tvideo", audio).usd, 0.225);
  near(item("vedit", audio, false).usd, 0.45);
  assert.equal(item("vedit", audio).usd, null);
  // MiniMax H3 Max bills a mode of its own, and what references add in tokens is not known.
  const mode = { per_second_by_resolution: { "720p": 0.04 }, reference_mode: { per_second: { "720p": 0.08 }, included_reference_tokens: 4096, per_1000_extra_reference_tokens: 0.016 } };
  near(item("tvideo", mode).usd, 0.2);
  near(item("vedit", mode, false).usd, 0.4);
  assert.equal(item("vedit", mode).usd, null);
  // Flux 3.1 says it in a note, and a model that lists no clip among its inputs has no price for one.
  const note = { per_second_by_resolution: { "720p": 0.13 }, notes: "Per second of generated video; video-edit bills per rounded-up second of input video." };
  near(item("tvideo", note).usd, 0.65);
  assert.equal(item("vedit", note).usd, null);
  const plain = { per_second_by_resolution: { "720p": 0.13 } };
  near(item("vedit", plain).usd, 0.65);
  assert.equal(item("vedit", plain, true, { architecture: { input_modalities: ["text", "image"] } }).usd, null);
});

test("a LoRA costs only where the model takes one", () => {
  const pricing = { output_per_second: 0.1, default_duration: 5, lora: { text_or_image_per_second: { "480p": 0.3 } } };
  const usd = (parameters) => estimateGraphCost({ nodes: [{ id: "v", type: "tvideo", fields: { model: "minimax-h3", prompt: "x", resolution: "480p", loras: [{ url: "https://files.example/a.safetensors" }] } }], links: [] },
    { video: [{ id: "minimax-h3", pricing, supported_parameters: { parameters: { resolution: {}, ...parameters } } }] }).usd;
  near(usd({}), 0.5, "no lora_url parameter");
  near(usd({ lora_url_1: {} }), 1.5, "with one");
});

test("a host without the warning hook is told through its progress line", async () => {
  const said = [];
  await RUNNERS.image({ id: "i", type: "image", fields: { model: "m", prompt: "x", steps: 20 } }, {},
    { image: async () => ["data:,"], progress: (message) => said.push(message) });
  assert.equal(said.length, 1);
  assert.match(said[0], /^steps .*--catalog/);
});

test("a transcript and a cleaned recording have a known price only when the length of the recording is known", () => {
  const item = (type, pricing, duration, strict) => estimateGraphCost({
    nodes: [{ id: "s", type: "aupload", fields: { duration } }, { id: "n", type, fields: { model: "m" } }],
    links: [{ from: { node: "s", port: "audio" }, to: { node: "n", port: "audio" } }],
  }, { audio: [{ id: "m", pricing }] }, { strict }).items.find((i) => i.nodeId === "n");
  for (const type of ["transcribe", "cleanvoice"]) {
    // Ten minutes cost ten times what one minute costs, so one minute is no price to promise.
    near(item(type, { per_minute: 0.01 }, undefined, false).usd, 0.01, type);
    assert.equal(item(type, { per_minute: 0.01 }, undefined, false).basis, "guess", type);
    assert.equal(item(type, { per_minute: 0.01 }, undefined, true).usd, null, type);
    near(item(type, { per_minute: 0.01 }, 600, true).usd, 0.1, `${type}, ten minutes`);
    near(item(type, { per_second: 0.002 }, 45, true).usd, 0.09, `${type}, by the second`);
    near(item(type, { per_generation: 0.07 }, undefined, true).usd, 0.07, `${type}, one price for any length`);
  }
});
