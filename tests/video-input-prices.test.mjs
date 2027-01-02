import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { estimateGraphCost } from "../src/estimate.mjs";

// Offline public catalog excerpts. Upload lengths are independent of each requested output.
const { video } = JSON.parse(readFileSync(new URL("./fixtures/audit-1214-catalog.json", import.meta.url)));
const catalog = id => structuredClone(video.find(row => row.id === id));
const params = { duration: { default: 5 }, resolution: { default: "720p" }, reference_videos: { type: "array", max_items: 2 } };
const wan = {
  id: "alibaba/happy-wan/prime", supported_parameters: { parameters: params },
  pricing: {
    per_second_by_resolution: { "480p": 0.068, "720p": 0.14 }, input_video_per_second_by_resolution: { "480p": 0.0408, "720p": 0.084 },
    motion_control_per_second_by_resolution: { "480p": 0.112, "720p": 0.224 }, minimum_billable_duration: 2, maximum_billable_duration: 45,
    billing: "input/reference videos bill at 60% of the output rate ($0.0408/$0.084/$0.168/s). Motion control bills $0.112/$0.224/$0.448 per source video second (2–45s).",
  },
};
function quote(row, inputs, modelOpts = {}, fields = {}, strict = false) {
  const type = "video" in inputs ? "vedit" : "image" in inputs ? "ivideo" : "tvideo";
  const nodes = [{ id: "v", type, fields: { model: row.id, resolution: "720p", duration: "5", prompt: "A ferry", modelOpts, ...fields } }];
  const links = Object.entries(inputs).map(([port, duration]) => {
    const media = port.includes("video") ? "video" : port.includes("audio") ? "audio" : "image";
    nodes.push({ id: port, type: { video: "vupload", audio: "aupload", image: "upload" }[media], fields: { duration } });
    return { from: { node: port, port: media }, to: { node: "v", port } };
  });
  return estimateGraphCost({ nodes, links }, { video: [row] }, { strict }).items[0];
}
function priced(item, expected, basis = "catalog") {
  assert.equal(item.basis, basis, JSON.stringify(item));
  assert.ok(Math.abs(item.usd - expected) < 1e-9, JSON.stringify(item));
  assert.equal(item.exact, false);
}

test("edit and motion control follow the source, while extension adds the requested output", () => {
  const clip = { video: 12 }, size = { resolution: "480p" };
  priced(quote(wan, clip, { mode: "edit" }, size), 1.3056);
  priced(quote(wan, clip, { mode: "motion-control" }, size), 1.344);
  priced(quote(wan, { ...clip, refvideo1: 4 }, { mode: "extend" }), 2.044);
  priced(quote(wan, { video: 8.2 }, { mode: "extend" }), 1.3888, "guess");
  for (const video of [null, 1, 45.1]) assert.equal(quote(wan, { video }, { mode: "edit" }).usd, null);
  assert.equal(quote(wan, { video: 43, refvideo1: 4 }, { mode: "extend" }).usd, null);
  assert.equal(quote(wan, clip, { mode: "motion-control" }, { resolution: "1080p" }).usd, null);
  const nodes = [{ id: "v", type: "vedit", fields: { model: wan.id, modelOpts: { mode: "edit" } } }];
  assert.equal(estimateGraphCost({ nodes }, { video: [wan] }).items[0].usd, null);
});

test("the active reference list replaces a saved list and uses the sender's order and limit", () => {
  const opts = { mode: "reference-to-video", reference_videos: ["https://example.invalid/saved.mp4"] };
  priced(quote(wan, { refvideo3: 31, refvideo1: 4, refvideo2: 7 }, opts), 1.624);
  priced(quote(wan, { refvideo1: 4.5, refvideo2: 6.5 }, opts), 1.624, "guess");
  assert.equal(quote(wan, {}, opts).usd, null);
  assert.equal(quote(wan, { refvideo1: 4, refvideo2: null }, opts).usd, null);
});

test("Kling 4 rounds the combined input once, caps it at 30s, and bills only new seconds on extension", () => {
  const row = catalog("kling-4.0"), edit = { mode: "video-edit" };
  priced(quote(row, { video: 12 }, edit), 1.7578);
  priced(quote(row, { video: 12 }, edit, { duration: "auto" }), 2.4816, "guess");
  priced(quote(row, { refvideo1: 6.1, refvideo2: 4.2 }), 1.6544);
  priced(quote(row, { refvideo1: 25, refvideo2: 12 }), 3.619);
  priced(quote(row, { video: null }, { mode: "video-extend" }), 0.8635);
  delete row.pricing.video_input_per_counted_second_by_resolution["720p"];
  assert.equal(quote(row, { video: 10 }, edit).usd, null);
});

test("Kling selects the source or generated length, honoring the edit limits and O1 request floor", () => {
  const o3 = { id: "kling-o3-4k", supported_parameters: { parameters: params }, pricing: {
    generated_per_second: 0.42, source_video_per_second: 0.462,
    video_edit_billing: "verified source-video seconds, rounded up and clamped to 3-16",
    video_reference_billing: "generated seconds, clamped to 3-15",
  } };
  for (const [video, usd] of [[0.3, 1.386], [11.1, 5.544], [25, 7.392]]) priced(quote(o3, { video }), usd);
  priced(quote(o3, { video: null }, { source_video_mode: "video-reference" }), 2.31);
  assert.equal(quote(o3, { video: 12 }, { source_video_mode: ["video-edit"] }).usd, null);
  const o1 = catalog("kling-video-o1");
  priced(quote(o1, { video: 11.1 }), 1.68, "guess");
  priced(quote(o1, { video: 5.1 }, { mode: "video-edit" }), 1.008);
  priced(quote(o1, { video: 3 }, { mode: "video-edit" }, { duration: "10" }), 1.68);
  priced(quote(o1, { video: 11.1 }, { mode: "reference-to-video" }), 0.84);
});

test("Wan 3.0 Prime enforces separate input and combined duration limits", () => {
  const row = catalog("alibaba/wan-3.0-prime"), opts = { mode: "reference-to-video" };
  priced(quote(row, { video: 9.1 }, opts), 2.25);
  assert.equal(quote(row, { video: 15.1 }, opts).usd, null);
  assert.equal(quote(row, { video: 13.1 }, opts, { duration: "17" }).usd, null);
});

function pixverse() {
  const list = { type: "array", max_items: 5 };
  const parameters = { ...params, reference_images: list, reference_audios: list };
  return { id: "pixverse-v7", supported_parameters: { parameters }, pricing: {
    formula: "(requested duration in seconds + ceil(sum of reference video durations in seconds)) * resolution rate",
    billing: "Reference videos add ceil(total reference video seconds) up to 30s total.",
    minimum_billable_duration: 3, maximum_billable_duration: 60, per_second: { "720p": 0.08 },
    providers: { auto: { per_second: { "720p": 0.08 } },
      fal: { per_second: { "720p": 0.07104 }, modes: ["text-to-video", "image-to-video"] } },
  } };
}

test("PixVerse direct generation uses the selected provider's rate only for text or one starting image", () => {
  const row = pixverse(), fal = { provider: "fal" };
  for (const inputs of [{}, { image: null }]) {
    priced(quote(row, inputs), 0.4);
    priced(quote(row, inputs, { provider: "auto" }), 0.4);
    priced(quote(row, inputs, fal), 0.3552);
    assert.equal(quote(row, inputs, fal, {}, true).usd, null); // Strict mode excludes free-form settings.
    const mode = "image" in inputs ? "image-to-video" : "text-to-video";
    priced(quote(row, inputs, { ...fal, mode }, { duration: "3" }), 0.21312);
  }
  for (const inputs of [{ ref1: null }, { refaudio1: 4 }, { refvideo1: 5 }, { video: 10 }, { image: null, endframe: null }]) {
    assert.equal(quote(row, inputs, fal).usd, null);
  }
  const imageUrl = "https://example.invalid/pic.png";
  assert.equal(quote(row, { image: null }, { ...fal, imageUrl }).usd, 0.3552);
  assert.equal(quote(row, {}, { ...fal, imageUrl }).usd, 0.3552);
  assert.equal(quote(row, {}, { ...fal, imageUrl, image_url: imageUrl }).usd, null);
  assert.equal(quote(row, {}, { ...fal, last_image: imageUrl }).usd, null);
  priced(quote(row, {}, { provider: " FAL ", mode: " Text-to-Video ", task: " Generate " }), 0.3552);
  assert.equal(quote(row, {}, { provider: ["fal"] }).usd, null);
  assert.equal(quote(row, {}, { ...fal, task: "edit" }).usd, null);
  assert.equal(quote(row, {}, { ...fal, mode: "reference-to-video" }).usd, null);
  assert.equal(quote(row, {}, { ...fal, referenceImages: ["https://example.invalid/image.png"] }).usd, null);
  row.pricing.providers.fal.modes = ["text-to-video"];
  assert.equal(quote(row, { image: null }, fal).usd, null);
  delete row.pricing.providers.fal.per_second["720p"];
  assert.equal(quote(row, {}, fal).usd, null);
});

test("PixVerse on fal withholds the quote only when the prompt or extra media is already incompatible", () => {
  const row = pixverse(), fal = { provider: "fal" }, limit = "🍂".repeat(512), over = limit + "!";
  const wired = (prompt, source) => estimateGraphCost({
    nodes: [{ id: "v", type: "tvideo", fields: { model: row.id, prompt, modelOpts: fal } }, { id: "t", ...source }],
    links: [{ from: { node: "t", port: "text" }, to: { node: "v", port: "prompt" } }],
  }, { video: [row] }).items[0];
  priced(quote(row, {}, fal, { prompt: "  " + limit + "  " }), 0.3552);
  assert.equal(quote(row, {}, fal, { prompt: over }).usd, null);
  assert.equal(quote(row, {}, fal, { prompt: { toString: 0 } }).usd, null);
  priced(quote(row, {}, { provider: "auto" }, { prompt: over }), 0.4);
  assert.equal(wired(limit, { type: "text", fields: { text: over } }).usd, null);
  assert.equal(wired(limit, { type: "text", fields: { text: { toString: 0 } } }).usd, null);
  priced(wired(over, { type: "text", fields: { text: limit } }), 0.3552);
  priced(wired(over, { type: "llm", fields: { model: "chat", prompt: "Describe a leaf" } }), 0.3552);
  assert.equal(quote(row, { image: null, middle1: null }, fal).usd, null);
  assert.equal(quote(row, { presenter_image: null }, fal).usd, null);
  assert.equal(quote(row, {}, { ...fal, reference_images: "[]" }).usd, null);
  priced(quote(row, {}, { ...fal, reference_images: [] }), 0.3552);
});

test("a wired PixVerse options object is checked like saved options before selecting a price", () => {
  const row = pixverse();
  const wired = (prompt, options) => estimateGraphCost({
    nodes: [
      { id: "v", type: "tvideo", fields: { model: row.id, prompt, modelOpts: { provider: "auto" } } },
      { id: "t", type: "text", fields: { text: JSON.stringify({ provider: "fal", ...options }) } },
    ],
    links: [{ from: { node: "t", port: "text" }, to: { node: "v", port: "modelOpts" } }],
  }, { video: [row] }).items[0];
  priced(wired("Rain"), 0.3552, "guess");
  assert.equal(wired("x".repeat(2049)).usd, null);
  for (const key of ["mode", "task"]) assert.equal(wired("Rain", { [key]: { toString: 0 } }).usd, null);
});

test("PixVerse rounds the sum of the reference lengths and keeps the single-frame route separate", () => {
  const row = pixverse();
  const opts = { mode: "reference-to-video" };
  priced(quote(row, { video: 10 }, opts), 1.2);
  priced(quote(row, { refvideo1: 2.1, refvideo2: 4.2 }, opts), 0.96);
  priced(quote(row, { video: 30 }, opts, { duration: 60 }), 7.2);
  assert.equal(quote(row, { video: 30.1 }, opts).usd, null);
  assert.equal(quote(row, { video: 10 }, { ...opts, provider: "fal" }).usd, null);
  assert.equal(quote(row, {}, { ...opts, videoUrl: "https://example.invalid/clip.mp4" }).usd, null);
});

test("older extension quotes are guesses only for the known minimum-only catalog entries", () => {
  for (const [id, minimum, usd] of [["minimax/h3-max/extend-video", 0.25, 0.4], ["minimax/h3-max-turbo/extend-video", 0.025, 0.2]]) {
    const row = { id, pricing: { minimum }, supported_parameters: { parameters: params } };
    const clip = { video: 8.1 }, fields = { resolution: "768p" };
    priced(quote(row, clip, {}, fields), usd, "guess");
    assert.equal(quote(row, clip, {}, fields, true).usd, null);
    row.pricing.per_second_by_resolution = { "768p": 0.12 };
    priced(quote(row, clip, {}, fields), 0.60);
  }
});
