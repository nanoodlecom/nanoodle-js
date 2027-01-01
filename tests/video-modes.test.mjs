/** What the shared cases do not show of the jobs of video models: the words of a guess, strict prices, and which steps wait for the list. */
import test from "node:test";
import assert from "node:assert/strict";
import { estimateGraphCost } from "../src/index.mjs";
import { checkHeldLength } from "../src/sound-limit.mjs";
import { needsVideoList } from "../src/video-jobs.mjs";

const pick = (...values) => ({ type: "select", default: values[0], options: values.map((value) => ({ value })) });
const row = (id, parameters, pricing, more = {}) => ({ id, supported_parameters: { parameters }, pricing, capabilities: { audio_input: true, image_to_video: true }, ...more });
const TALKS = { mode: pick("auto", "talking-avatar"), resolution: pick("1080p", "720p") };
const video = [
  row("seedance", TALKS, { per_second_by_resolution: { "720p": 0.3, "1080p": 0.9 }, talking_avatar: { per_second_by_resolution: { "720p": 0.5 }, billing: "max(4, ceil(audio))", max_duration: 120 } }),
  row("wan", TALKS, { talking_avatar_per_second_by_resolution: { "720p": 0.1 }, maximum_billable_duration: 45 }),
  row("p-video", { generation_mode: pick("auto", "talking-avatar", "lipsync"), audio: { description: "Talking Avatar follows the supplied audio for 1–180 seconds; Lipsync dubs up to 60 seconds." }, video: {} }, { per_second: 0.04, lipsync: { per_second: 0.025 } }),
  row("shots", { duration: pick("5", "7"), multi_prompt: { type: "text", description: "Use either prompt or multi_prompt." } }, { per_second: 0.1 }),
  row("layout", { mode: pick("upscale", "layout-to-render"), reference_image_url: {} }, { modes: { "layout-to-render": { unit: "output_video_second", per_second_by_output_short_side: { up_to_1080: 0.2 }, minimum_billable_seconds: 1 } } }),
];
const SOURCES = { image: ["upload", "image", {}], audio: ["aupload", "audio", { duration: "8" }], video: ["vupload", "video", { duration: "6.5" }], look: ["upload", "image", {}] };

function priced(type, fields, ports, { strict, sources = {}, catalog = { video } } = {}) {
  const wires = ports.map((port) => [port, ...(sources[port] ?? SOURCES[port])]);
  const graph = {
    nodes: [...wires.map(([port, kind, , own]) => ({ id: port, type: kind, fields: own })), { id: "n", type, fields: { prompt: "p", ...fields } }],
    links: wires.map(([port, , out]) => ({ id: port, from: { node: port, port: out }, to: { node: "n", port } })),
  };
  const { usd, guesses = [] } = estimateGraphCost(graph, catalog, { strict }).items.find(({ nodeId }) => nodeId === "n");
  return { usd: usd && +usd.toFixed(6), guesses };
}

test("a talking portrait has a sure price, also for a host that takes no guesses", () => {
  for (const strict of [false, true]) {
    assert.deepEqual(priced("lipsync", { model: "seedance", resolution: "1080p", duration: "6" }, ["image", "audio"], { strict }), { usd: 4, guesses: [] });
    assert.deepEqual(priced("lipsync", { model: "p-video" }, ["image", "audio"], { strict }), { usd: 0.32, guesses: [] });
  }
});

test("a guess says what is not known", () => {
  const dub = { model: "p-video", modelOpts: { generation_mode: "lipsync" } }, unknown = ["vupload", "video", {}];
  assert.deepEqual(priced("vedit", dub, ["video", "audio"], { sources: { video: unknown } }), { usd: 0.2, guesses: ["the price follows the length of the clip or its sound, which is not known"] });
  assert.deepEqual(priced("vedit", { model: "layout", modelOpts: { mode: "layout-to-render" } }, ["video", "look"]), { usd: 1.4, guesses: ["the price follows the size of the clip, which is not known, so 1080p is priced"] });
  assert.deepEqual(priced("tvideo", { model: "shots" }, ["multi_prompt"], { sources: { multi_prompt: ["llm", "text", { model: "m", prompt: "p" }] } }),
    { usd: 0.5, guesses: ["shots with durations of their own set the length of the clip, and nothing says yet what they are"] });
});

const wav = (seconds) => { // a header that promises this length
  const bytes = Buffer.alloc(44 + 8000 * seconds);
  bytes.write("RIFF", 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(8000, 28); bytes.writeUInt16LE(1, 32); bytes.writeUInt16LE(8, 34);
  bytes.write("data", 36); bytes.writeUInt32LE(8000 * seconds, 40);
  return `data:audio/wav;base64,${bytes.toString("base64")}`;
};

test("a talking portrait bills the measured voice at the current avatar rate, even with an old duration or resolution", () => {
  const audio = wav(8.15); // nine billable seconds
  for (const [model, rate, usd] of [
    ["bytedance/seedance-2.6", 0.46, 4.14], ["bytedance/seedance-2.6", 0.38, 3.42],
    ["bytedance/seedance-2.6-flash", 0.19, 1.71], ["bytedance/seedance-2.6-flash", 0.16, 1.44],
  ]) {
    const talking_avatar = { per_second_by_resolution: { "720p": rate }, billing: "max(4, ceil(audio))", max_duration: 120 };
    const catalog = { video: [row(model, TALKS, { per_second_by_resolution: { "1080p": 0.9 }, talking_avatar })] };
    for (const strict of [false, true]) for (const [resolution, fields] of [["720p", { audio }], ["1080p", { audio, duration: 7 }]]) {
      const sources = { audio: ["aupload", "audio", fields] };
      assert.deepEqual(priced("lipsync", { model, resolution }, ["image", "audio"], { catalog, strict, sources }), { usd, guesses: [] });
    }
  }
});

test("a measured voice stays within the avatar billing limits and a remote voice stays a guess", () => {
  const quote = (audio, strict) => priced("lipsync", { model: "seedance" }, ["image", "audio"],
    { strict, sources: { audio: ["aupload", "audio", { audio }] } });
  assert.deepEqual(quote(wav(1.25), true), { usd: 2, guesses: [] });
  assert.deepEqual(quote(wav(120), true), { usd: 60, guesses: [] });
  const unknown = "https://m.example/audio.wav";
  assert.equal(quote(unknown, false).usd, 2.5);
  assert.equal(quote(unknown, true).usd, null);
});

test("a clip dubbed with a shorter voice and a portrait with two voices also use the measured sound", () => {
  const voice = ["aupload", "audio", { audio: wav(3.25) }];
  const dub = { model: "p-video", modelOpts: { generation_mode: "lipsync" } };
  assert.deepEqual(priced("vedit", dub, ["video", "audio"], { sources: { audio: voice } }), { usd: 0.1, guesses: [] });
  const catalog = { video: [row("pair", { left_audio: {}, right_audio: {} }, { per_second: 0.1 })] };
  const pair = (strict) => priced("lipsync", { model: "pair" }, ["audio", "audio2"],
    { strict, catalog, sources: { audio2: ["aupload", "audio", { audio: wav(8.15) }] } });
  assert.equal(pair(false).usd, 0.9); // the longer of 8 and 9, still a guess about the order
  assert.equal(pair(true).usd, null);
});

test("a file that is too long for the job is refused, and the limit of a talking portrait is the one of the avatar step only", () => {
  const check = (type, model, seconds, modelOpts) => () => checkHeldLength({ type, fields: { model, modelOpts } }, new Map([["image", "https://m.example/a.png"], ["audio", wav(seconds)]]), { video });
  for (const [model, longest] of [["seedance", 120], ["wan", 45], ["p-video", 180]]) {
    assert.doesNotThrow(check("lipsync", model, longest), model);
    assert.throws(check("lipsync", model, longest + 1), { code: "unsupported-model-input", message: new RegExp(`takes up to ${longest} s`) }, model);
  }
  assert.doesNotThrow(check("vedit", "p-video", 200, { generation_mode: "lipsync" }), "new lips end with the clip");
});

test("only jobs that need the entry of their model wait for the list", () => {
  const waits = ["bytedance/seedance-2.6", "bytedance/seedance-2.6-flash", "alibaba/happy-wan", "alibaba/happy-wan/prime", "pruna-ai/p-video-2-pro/text-to-video", undefined];
  for (const model of waits) assert.equal(needsVideoList("lipsync", model, {}), true, model);
  for (const model of waits) assert.equal(needsVideoList("tvideo", model, {}), false, model);
  assert.equal(needsVideoList("lipsync", "longcat-avatar", { generation_mode: "single" }), false);
  assert.equal(needsVideoList("lipsync", "new", { mode: "talking-avatar" }), true);
  assert.equal(needsVideoList("vedit", "new", { generation_mode: "lipsync" }), true);
  assert.equal(needsVideoList("vedit", "new", { mode: "layout-to-render" }), true);
  assert.equal(needsVideoList("image", "new", { mode: "layout-to-render" }), false);
});
