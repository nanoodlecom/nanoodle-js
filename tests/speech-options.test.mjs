// Structured Speech settings affect the exact body, preflight, and the public forecast.
import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateGraphCost, Workflow } from "../src/index.mjs";
import { audioParams } from "../src/audio-params.mjs";
import { encodeWavMono } from "../src/local-media.mjs";
import { cliFolder, runCli } from "./harness/cli.mjs";
import { startMockServer } from "./harness/mock-server.mjs";

const model = "qwen-audio-4-tts";
const sp = {
  voices: ["longanlingxin_v4", "longanhuan_v4", "Claire_v4"], default_voice: "longanhuan_v4",
  response_format: { values: ["wav", "mp3"], default: "wav" }, speed: { min: 0.5, max: 2, default: 1 },
  instructions: { type: "string", alias: "instruction", max_length: 100 },
};
const row = { id: model, supported_parameters: sp };
const tts = (settings = {}) => ({ id: "s", type: "tts", fields: { model, prompt: "hi", ...settings } });
const graph = (node, wires = {}) => ({
  nodes: [...Object.entries(wires).map(([id, text]) => ({ id, type: "text", fields: { text } })), node],
  links: Object.keys(wires).map(port => ({ from: { node: port, port: "text" }, to: { node: node.id, port } })),
});

function mock(flow, audio = [row]) {
  const sent = [], lists = [];
  const fetch = async (url, init) => {
    if (init.method !== "POST") {
      lists.push(new URL(url).pathname);
      return Response.json({ data: [row] });
    }
    sent.push(JSON.parse(init.body));
    return new Response(encodeWavMono(new Float32Array(128), 8000), {
      headers: { "content-type": "audio/wav", "x-cost": "0.01" },
    });
  };
  const wf = Workflow.fromJSON(flow, { quiet: true, apiKey: "test-key", catalog: { audio }, fetch });
  return { wf, sent, lists };
}

async function refused(flow, reason, audio) {
  flow.nodes.unshift({ id: "first", type: "llm", fields: { model: "other", prompt: "before speech" } });
  const { wf, sent } = mock(flow, audio);
  await assert.rejects(wf.run(), { code: "invalid-setting", nodeId: "s", message: reason });
  assert.deepEqual(sent, []);
}

test("Speech sends supported nondefaults and reports dropped saved settings in request order", async () => {
  const ok = mock(graph(tts({ voice: "Claire_v4", speed: "1.1", response_format: "mp3" })));
  assert.deepEqual((await ok.wf.run()).warnings, []);
  assert.deepEqual(ok.sent, [{ model, input: "hi", voice: "Claire_v4", speed: 1.1, response_format: "mp3" }]);
  const fallback = mock(graph(tts({ speed: "0.32", response_format: "flac" })));
  const warnings = (await fallback.wf.run()).warnings;
  assert.deepEqual(fallback.sent, [{ model, input: "hi", speed: 0.5 }]);
  assert.deepEqual(warnings.map(w => w.code), ["setting-dropped", "setting-dropped"]);
  assert.match(warnings[0].message, /speed "0.32".*"0.5"/);
  assert.match(warnings[1].message, /response_format "flac".*"wav"/);
  const omit = mock(graph(tts({ speed: "1", response_format: "wav" })));
  assert.deepEqual((await omit.wf.run()).warnings, []);
  assert.deepEqual(omit.sent, [{ model, input: "hi" }]);
});

test("Speech typed wires use listed formats, custom voice IDs and the model's actual speed range", async () => {
  const wired = mock(graph(tts(), { voice: "my-own-voice", response_format: "mp3", speed: "0.32" }));
  assert.deepEqual((await wired.wf.run()).warnings, []);
  assert.deepEqual(wired.sent, [{ model, input: "hi", voice: "my-own-voice", response_format: "mp3", speed: 0.5 }]);
  const wider = mock(graph(tts(), { speed: "3.5" }), [{ ...row, supported_parameters: { speed: { min: 0.4, max: 4 } } }]);
  await wider.wf.run();
  assert.equal(wider.sent[0].speed, 3.5);
  await refused(graph(tts(), { response_format: "flac" }), /Format got .*flac.*wav, mp3/);
  await refused(graph(tts(), { speed: "fast" }), /Speed got .*fast.*0.5 to 2/);
  await refused(graph(tts(), { voice: "not a voice" }), /Voice got/);
  await refused(graph(tts(), { voice: "namedElsewhere" }), /Voice got/, [row, { id: "elsewhere", supported_parameters: { voices: ["namedElsewhere"] } }]);
});

test("Speech measures the final instructions in code points before any earlier payment", async () => {
  const full = "😀汉".repeat(50), over = full + "A", reason = /Voice instructions can be at most 100 characters/;
  await refused(graph(tts({ instructions: over })), reason);
  await refused(graph(tts(), { instructions: over }), reason);
  await refused(graph(tts({ extraJson: { instructions: over } })), reason);
  await refused(graph(tts({ extraJson: { instruction: over } })), reason);
  await refused(graph(tts(), { extraJson: JSON.stringify({ instructions: over }) }), reason);
  for (const flow of [graph(tts({ instructions: over }), { instructions: full }),
    graph(tts({ instructions: over, extraJson: { instructions: full } }))]) {
    const { wf, sent } = mock(flow);
    await wf.run();
    assert.deepEqual(sent, [{ model, input: "hi", instructions: full }]);
  }
});

test("Speech checks the relevant public list once and leaves ordinary defaults alone", async () => {
  for (const [fields, expected] of [[{ response_format: "mp3" }, { response_format: "mp3" }],
    [{ speed: 0.32 }, { speed: 0.5 }], [{ instructions: "quiet" }, { instructions: "quiet" }]]) {
    const { wf, sent, lists } = mock(graph(tts(fields)), []);
    await wf.run();
    assert.deepEqual(lists, ["/api/v1/audio-models"]);
    assert.deepEqual(sent, [{ model, input: "hi", ...expected }]);
  }
  for (const fields of [{}, { speed: "1" }, { model: "other", speed: 0.32, response_format: "mp3" }]) {
    const { wf, lists } = mock(graph(tts(fields)), []);
    await wf.run();
    assert.deepEqual(lists, []);
  }
});

test("Speech accepts --set response_format and sends it under the model's key", async t => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/audio/speech", { body: Buffer.from([0xff, 0xfb, 0x90, 0x00]), headers: { "content-type": "audio/mpeg", "x-cost": "0.01" } });
  const cwd = await cliFolder(t, { "speech.json": graph(tts()), "list.json": { audio: [row] } });
  const result = await runCli(["run", "speech.json", "--catalog", "list.json", "--set", "s.response_format=mp3",
    "--api-key", "test-key", "--base-url", srv.url], { cwd });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(srv.requests.map(r => r.json), [{ model, input: "hi", response_format: "mp3" }]);
});

test("Speech format precedence, malformed declarations and advanced overrides keep old behavior", () => {
  const params = (extra, fields, type = "tts") => audioParams({ ...tts(fields), type }, { ...row, supported_parameters: { ...sp, ...extra } });
  const output_format = { values: ["mp3", "flac"], default: "mp3" };
  assert.deepEqual(params({ output_format }, { response_format: "flac" }).send, { output_format: "flac" });
  const upload_audio_format = { options: ["mp3", "flac"] };
  assert.deepEqual(params({ upload_audio_format, output_format }, { response_format: "flac" }).send, { upload_audio_format: "flac" });
  assert.deepEqual(params({ response_format: { values: ["wav", "mp3"] } }, { response_format: "mp3" }).send, { response_format: "mp3" });
  assert.deepEqual(params({ response_format: { values: ["wav"], default: "wav" } }, { response_format: "mp3" }), { send: {}, notSent: [] });
  assert.deepEqual(params({}, { response_format: "flac" }, "music").send, { response_format: "flac" });
  for (const bad of [null, "", false]) {
    assert.deepEqual(params({ response_format: { values: ["wav", bad] }, speed: { min: 0.5, max: bad } }, { response_format: "flac", speed: 0.32 }).send, { response_format: "flac", speed: 0.32 });
  }
  const extraJson = { speed: 0.9, response_format: "mp3" };
  assert.deepEqual(params({}, { speed: 0.32, response_format: "flac", extraJson }), { send: extraJson, notSent: [] });
});

test("A wired extraJson replaces stale sample counts and durations for every Speech part", () => {
  const price = (pricing, fields, wired) => {
    const node = tts(fields), flow = graph(node, { extraJson: JSON.stringify(wired) });
    if (!wired) flow.nodes[0] = { id: "extraJson", type: "llm", fields: { model: "chat", prompt: "settings" } };
    return estimateGraphCost(flow, { audio: [{ id: node.fields.model, pricing, supported_parameters: { max_chars: 3 } }] }).items.at(-1);
  };
  const multiplier = { per_generation: 0.013, multiplier_parameter: "num_samples", multiplier_default: 1, multiplier_max: 5 };
  const byCount = price(multiplier, { extraJson: '{"num_samples":5}' }, { input: "abcde", num_samples: 2 });
  assert.equal(byCount.requests, 2);
  assert.equal(byCount.usd, 0.052);
  const byTime = price({ per_second: 0.003 }, { extraJson: '{"duration":44}' }, { input: "abcde" });
  assert.equal(byTime.requests, 2);
  assert.equal(byTime.usd, 0.18);
  assert.equal(price(multiplier, { extraJson: '{"num_samples":5}' }).usd, 0.013);
  for (const id of ["voice-design", "minimax/music-3"]) {
    assert.equal(price({ per_thousand_chars: 0.02 }, { model: id }).usd, 0.00004);
  }
});

test("A known Transcribe output wire overrides the saved output during Qwen preflight", async () => {
  const reader = { id: "s", type: "transcribe", fields: { model: "qwen-audio-4-asr", url: "https://example.test/audio.wav" } };
  await refused(graph(reader, { output: "times" }), /this model cannot return times/, []);
  reader.fields.output = "speakers";
  const flow = graph(reader, { output: "text" });
  const wav = Buffer.from(encodeWavMono(new Float32Array(8000), 8000)).toString("base64");
  flow.nodes.unshift({ id: "a", type: "aupload", fields: { audio: "data:audio/wav;base64," + wav } });
  flow.links.push({ from: { node: "a", port: "audio" }, to: { node: "s", port: "audio" } });
  const calls = [];
  const wf = Workflow.fromJSON(flow, { quiet: true, apiKey: "test-key", fetch: async (url, init) => {
    calls.push([new URL(url).pathname, init.body.get("model")]);
    return Response.json({ text: "hello", cost: 0.01 });
  } });
  await wf.run();
  assert.deepEqual(calls, [["/api/v1/audio/transcriptions", reader.fields.model]]);
});

test("Every plain Speech quote measures the words actually sent or uses the 600-character fallback", () => {
  const id = "qwen-audio-3.1-tts-plus", entry = { id, pricing: { per_thousand_chars: 0.051 } };
  const quote = flow => estimateGraphCost(flow, { audio: [entry] }).items.at(-1).usd;
  const source = tts({ model: id, prompt: "A" }), flow = graph(source, { prompt: " " + "x".repeat(1000) + " " });
  assert.equal(quote(flow), 0.051);
  flow.nodes[0] = { id: "prompt", type: "llm", fields: { model: "chat", prompt: "write" } };
  assert.ok(Math.abs(quote(flow) - 0.0306) < 1e-12);
});

test("A declared duration.default prices a request without an explicit length", () => {
  const id = "mureka-ai/skyaudio", pricing = { per_second: 0.0025, minimum: 0.0025 };
  const duration = { type: "number", min: 1, max: 300, default: 5 };
  const flow = graph(tts({ model: id, extraJson: '{"duration":44}' }), { extraJson: '{"input":"abcde"}' });
  const quote = fields => estimateGraphCost(flow, { audio: [{ id, pricing, supported_parameters: { duration, min_duration: 1, max_duration: 300, ...fields } }] }).items.at(-1).usd;
  assert.equal(quote({}), 0.0125);
  assert.equal(quote({ default_duration: 8 }), 0.02);
  assert.equal(quote({ duration: { ...duration, default: 0 } }), 0.075);
  assert.equal(quote({ duration: { ...duration, default: 301 } }), 0.075);
  assert.equal(quote({ duration_seconds: { automatic_when_omitted: true } }), 0.075);
});

test("SkyAudio sends the wired duration and quotes the higher of it and the default", async () => {
  const id = "mureka-ai/skyaudio";
  const entry = { id, pricing: { per_second: 0.0025, minimum: 0.0025, currency: "USD" },
    supported_parameters: { min_duration: 1, max_duration: 300, duration: { type: "number", min: 1, max: 300, default: 5 } } };
  for (const [duration, expected] of [[undefined, 0.0125], [2, 0.0125], [8, 0.02]]) {
    const extraJson = JSON.stringify({ input: "hello", duration });
    const flow = graph(tts({ model: id, extraJson: '{"duration":44}' }), { extraJson });
    const { wf, sent } = mock(flow, [entry]);
    await wf.run();
    assert.deepEqual(sent, [{ model: id, input: "hello", ...(duration === undefined ? {} : { duration }) }]);
    const catalog = { audio: [entry] }, item = estimateGraphCost(flow, catalog).items.at(-1);
    assert.equal(item.usd, expected);
    assert.equal(item.basis, "guess");
    assert.equal(estimateGraphCost(flow, catalog, { strict: true }).items.at(-1).usd, null);
  }
});
