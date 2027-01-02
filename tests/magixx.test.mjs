import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { estimateGraphCost } from "../src/estimate.mjs";
import { RUNNERS } from "../src/nodes.mjs";
import { withFittedPrompt } from "../src/prompt-caps.mjs";
import { checkRequirements } from "../src/requirements.mjs";

// The controls and tariffs of the public row. No routing depends on marketing text.
const model = "wavespeed-ai/magixx";
const rates = { "360p": 0.03, "480p": 0.04, "540p": 0.05, "720p": 0.07, "1080p": 0.08, "2k": 0.11, "4k": 0.15 };
const pricing = {
  unit: "USD/billed_second", default_resolution: "720p", default_duration: 5, minimum_duration: 4, maximum_duration: 30,
  per_second_by_resolution: rates, video_edit_per_second_by_resolution: { "360p": 0.06, "480p": 0.08, "540p": 0.1, "720p": 0.14, "1080p": 0.16, "2k": 0.22, "4k": 0.3 },
  reference_image_usd: 0.015, reference_audio_usd: 0, video_extend_read_surcharge_seconds: 3,
};
const parameters = {
  duration: { type: "integer", min: 4, max: 30, default: 5 },
  resolution: { default: "720p", options: Object.keys(rates).map((value) => ({ value })) },
  mode: { default: "auto" }, task: {}, generate_audio: { type: "boolean" }, seed: { min: -1, max: 2147483647 },
  imageUrl: { aliases: ["image", "imageDataUrl"] }, lastImageUrl: { aliases: ["last_image"] }, videoUrl: { aliases: ["video", "videoDataUrl"] },
  reference_images: { max_items: 10, aliases: ["images", "referenceImages"] },
  reference_videos: { max_items: 3, aliases: ["videos"] }, reference_audios: { max_items: 3, aliases: ["audios"] },
};
const row = {
  id: model, pricing, architecture: { input_modalities: ["text", "image", "video", "audio"] },
  capabilities: { text_to_video: true, image_to_video: true, video_to_video: true },
  supported_parameters: { parameters, max_prompt_characters: 15000, prompt_length: { status: "known", unit: "utf16_code_units", trim_whitespace: true } },
};
const clip = "https://cdn.example/clip.mp4", picture = "https://cdn.example/scene.jpg", sound = "https://cdn.example/voice.wav";
const held = "data:video/mp4;base64," + readFileSync(new URL("./fixtures/video-a.mp4", import.meta.url)).toString("base64"); // two seconds

function quote(type, fields = {}, inputs = {}, prices = pricing, strict = false) {
  const nodes = [{ id: "movie", type, fields: { model, prompt: "A leaf", ...fields } }];
  const links = Object.entries(inputs).map(([port, duration]) => {
    const file = port.includes("video") ? "video" : port.includes("audio") ? "audio" : "image";
    nodes.push({ id: port, type: { video: "vupload", audio: "aupload", image: "upload" }[file],
      fields: typeof duration === "object" && duration ? duration : { duration, [file]: { video: clip, audio: sound, image: picture }[file] } });
    return { from: { node: port, port: file }, to: { node: "movie", port } };
  });
  const [result] = estimateGraphCost({ nodes, links }, { video: [{ ...row, pricing: prices }] }, { strict }).items;
  if (result.usd == null) return null;
  assert.equal(result.basis, "catalog", JSON.stringify(result));
  return +result.usd.toFixed(8);
}

test("MAGIXX uses the selected table and the sent duration, with free start, end and sound", () => {
  assert.equal(quote("tvideo"), 0.35);
  for (const [resolution, rate] of Object.entries(rates)) {
    assert.equal(quote("ivideo", { resolution, duration: 4, modelOpts: { generateAudio: "off", duration: 30 } }, { image: 0, endframe: 0 }), 4 * rate);
    assert.equal(quote("vedit", { resolution, duration: 30 }, { video: 0.5 }), 8 * rate);
  }
  assert.equal(quote("tvideo", { duration: 4.5 }), 0.35); // the integer control sends the five-second default
  assert.equal(quote("tvideo", { resolution: "4k" }, {}, { ...pricing, per_second_by_resolution: {} }), null);
});

test("MAGIXX adds each image once, rounds after the per-clip floor, and caps the total", () => {
  assert.equal(quote("ivideo", { modelOpts: { mode: "reference-to-video" } }, { image: 0 }), 0.365);
  assert.equal(quote("ivideo", {}, { image: 0, ref2: 0, refvideo3: 2.1, refvideo: 2.2, refvideo2: 0.5, refaudio: 2 }), 0.87);
  assert.equal(quote("tvideo", {}, { refvideo1: 25, refvideo2: 10 }), 2.45);
  assert.equal(quote("tvideo", {}, { refvideo1: 27.1, refvideo2: null }), 2.45);
  assert.equal(quote("tvideo", {}, { refvideo1: 27, refvideo2: null }), null);
  assert.equal(quote("tvideo", {}, { refvideo1: { duration: 26, video: held } }), 0.49);
  assert.equal(quote("tvideo", { modelOpts: { videos: [held] } }), 0.49);
  assert.equal(quote("tvideo", { modelOpts: { videos: [clip] } }), null);
  assert.equal(quote("tvideo", { modelOpts: { images: JSON.stringify([picture, picture]), audios: [sound] } }), 0.38);
  assert.equal(quote("tvideo", { modelOpts: { images: [picture, picture] } }, { ref: 0 }), 0.365);
  assert.equal(quote("tvideo", {}, { ref: 0 }, { ...pricing, reference_image_usd: undefined }), null);
});

test("MAGIXX edits bill the measured source, extensions bill only added seconds and the catalog read charge", () => {
  const extend = { modelOpts: { task: "extend" }, duration: 7 };
  assert.equal(quote("vedit", { duration: 30, modelOpts: { duration: 22, mode: "video-edit" } }, { video: 5.001, ref: 0 }), 0.855);
  assert.equal(quote("vedit", {}, { video: 55 }), 4.2);
  assert.equal(quote("vedit", {}, { video: null }), null);
  assert.equal(quote("vedit", {}, { video: 6 }, { ...pricing, video_edit_per_second_by_resolution: { "720p": 0.21 } }), 1.26);
  assert.equal(quote("vedit", {}, { video: 6 }, { ...pricing, video_edit_per_second_by_resolution: {} }), null);
  assert.equal(quote("vedit", extend), null);
  assert.equal(quote("vedit", extend, { video: null, ref: 0, refaudio2: 10 }), 0.715);
  assert.equal(quote("vedit", extend, { video: 120 }, { ...pricing, video_extend_read_surcharge_seconds: 5 }), 0.84);
  assert.equal(quote("vedit", extend, { video: 120 }, { ...pricing, video_extend_read_surcharge_seconds: undefined }), null);
  assert.equal(quote("vedit", {}, { video: 6 }, pricing, true), 0.84);
  assert.equal(quote("vedit", extend, { video: 6 }, pricing, true), null); // strict never quotes free-form settings
});

test("MAGIXX rejects unsupported saved inputs before dispatch and wires replace every alias", async () => {
  const calls = [], ctx = { catalog: { video: [row] }, video: (...args) => { calls.push(args); return clip; } };
  const run = (type, modelOpts, inp) => RUNNERS[type]({ type, fields: { model, prompt: "A leaf", modelOpts } }, inp, ctx);
  for (const [modelOpts, code] of [
    [{ images: [null] }, "invalid-setting"], [{ videos: "null" }, "invalid-setting"], [{ images: Array(11).fill(picture) }, "invalid-setting"],
    [{ audios: ["data:audio/wav;base64,AAAA"] }, "invalid-input"], [{ referenceImages: ["http://cdn.example/pic"] }, "invalid-input"],
    [{ mode: "reference-to-video" }, "missing-input"], [{ video: clip }, "unsupported-model-input"], [{ seed: true }, "invalid-setting"],
  ]) await assert.rejects(run("tvideo", modelOpts, {}), { code });
  for (const refaudio of ["https:", "https://localhost/voice", "ftp://cdn.example/voice", "sound"]) {
    await assert.rejects(run("tvideo", {}, { refaudio }), { code: "invalid-input" });
  }
  assert.equal(calls.length, 0);
  await run("ivideo", { image: picture, images: [picture], audios: [sound], prompt: "stale", model: "other", generateAudio: "oFf", seed: "42" }, { image: picture, ref: picture });
  assert.deepEqual(calls[0][2].extra, { mode: "reference-to-video", resolution: "720p", duration: "5", reference_audios: [sound], generate_audio: false, seed: 42 });
  assert.deepEqual(calls[0][2].refImages, [picture]);
  assert.equal(calls[0][3], picture);
});

test("MAGIXX waits for a wired prompt or model but never needs the options to rule out Avatar", () => {
  const check = (type, wired, pending, prompt) => checkRequirements(type, { type, fields: { model, prompt } }, {
    catalog: { video: [row] }, ports: new Map(wired.map((key) => [key, true])), pending: new Set(pending),
  });
  for (const [type, wires] of [["tvideo", []], ["ivideo", ["image"]], ["vedit", ["video"]]]) {
    check(type, wires, ["modelOpts", "prompt"]);
    check(type, wires, ["modelOpts"], "A leaf");
    assert.throws(() => check(type, wires, ["modelOpts"], "  "), { code: "missing-input" });
  }
  const avatar = ["image", "audio"];
  check("lipsync", avatar, ["model", "modelOpts"]);
  assert.throws(() => check("lipsync", avatar, ["prompt", "modelOpts"]), { code: "invalid-setting" });
});

test("MAGIXX counts trimmed UTF-16 units without splitting an emoji", () => {
  const fit = (prompt) => withFittedPrompt({ type: "tvideo" }, { model, prompt }, { catalog: { video: [row] } });
  const text = "🌿".repeat(7500);
  assert.equal(fit("  " + text + "  ").trimmed, null);
  const long = fit("  A" + text + "  ");
  assert.deepEqual(long.trimmed, { cap: 15000, from: 15005, to: 14999 });
  assert.equal(long.fields.prompt, "A" + text.slice(2));
});
