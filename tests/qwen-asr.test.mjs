// Qwen Audio 4 ASR accepts only PCM WAV uploads. Inspect every multipart body without a provider.
import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateGraphCost, NanoClient, Workflow } from "../src/index.mjs";
import { emptyWav } from "../src/audio-ops.mjs";
import { bytesToDataUrl } from "../src/media.mjs";
import { parseWav } from "../src/sound-length.mjs";

const model = "qwen-audio-4-asr", url = "https://files.example/talk";
const row = {
  id: model, capabilities: { speech_to_text: true },
  supported_parameters: {
    supported_formats: ["WAV"], supported_languages: ["auto"], supports_remote_url: false, response_formats: ["json"],
    timestamp_granularities: [], min_duration_seconds: 1, max_duration_seconds: 300, max_file_size_mb: 4, max_request_body_mb: 4,
  },
  pricing: { per_minute: 0.0018, per_second: 0.00003, billing_increment_seconds: 1, reservation: "ceil(verified_input_audio_seconds)" },
};
const catalog = (limits = {}) => ({ audio: [{ ...row, supported_parameters: { ...row.supported_parameters, ...limits } }] });
const pcm = (seconds, rate = 8000) => emptyWav(Math.round(seconds * rate), 1, rate).bytes;
const clip = (seconds, rate) => bytesToDataUrl(pcm(seconds, rate), "audio/wav");
const wire = (from, port, to = port) => ({ id: from, from: { node: from, port }, to: { node: "t", port: to } });
function graph(audio, fields = {}, language) {
  const nodes = [{ id: "t", name: "Words", type: "transcribe", fields: { model, ...fields } }], links = [];
  if (audio) {
    nodes.push({ id: "a", type: "aupload", fields: { audio } });
    links.push(wire("a", "audio"));
  }
  if (language) {
    nodes.push({ id: "l", type: "text", fields: { text: language } });
    links.push(wire("l", "text", "language"));
  }
  return { v: 1, nodes, links };
}
function mock(audio) {
  const calls = [], forms = [];
  async function fetch(path, init) {
    calls.push(String(path));
    if (String(path) === url) {
      assert.equal(new Headers(init?.headers).has("authorization"), false);
      return new Response(audio, { headers: { "content-type": "audio/mpeg" } });
    }
    if (String(path).endsWith("/audio-models")) return Response.json({ data: [] });
    assert.ok(String(path).endsWith("/api/v1/audio/transcriptions"));
    assert.equal(init.method, "POST");
    const form = init.body;
    assert.ok(form instanceof FormData);
    assert.deepEqual([...form.keys()].sort(), ["file", "language", "model"]);
    assert.equal(form.get("model"), model);
    assert.equal(form.get("language"), "auto");
    const file = form.get("file");
    assert.equal(file.name, "audio.wav");
    assert.equal(file.type, "audio/wav");
    const buffer = await file.arrayBuffer();
    assert.equal(new DataView(buffer).getUint16(20, true), 1, "integer PCM");
    const wav = parseWav(new Uint8Array(buffer));
    const bytes = (await new Response(form).arrayBuffer()).byteLength;
    assert.ok(bytes <= 4 * 1024 * 1024);
    forms.push({ bytes, seconds: wav.count / wav.sampleRate, rate: wav.sampleRate });
    return Response.json({ text: "part " + forms.length, cost: 0.00003 });
  }
  const opts = { apiKey: "test-key", baseUrl: "https://api.example", quiet: true, fetch };
  return { calls, forms, client: new NanoClient(opts), run: (g, catalog) => Workflow.fromJSON(g, { ...opts, catalog }).run() };
}

test("Qwen ASR validates the effective language, output and minimum duration before spending", async () => {
  const { calls, run } = mock();
  for (const list of [catalog(), undefined]) {
    for (const fields of [{ language: "en" }, { output: "times" }, { output: "srt" }, { output: "speakers" }]) {
      await assert.rejects(run(graph(clip(1), fields), list), { code: "invalid-setting" });
    }
    await assert.rejects(run(graph(clip(0.999)), list), { code: "unsupported-model-input", message: /at least 1 second/ });
  }
  assert.deepEqual(calls, []);
});

test("Qwen ASR opens HTTPS without a key even with no row, fixes the MIME and honors a language wire over a saved value", async () => {
  const { calls, forms, run } = mock(pcm(1));
  const result = await run(graph(null, { url, language: "en" }, "Auto"));
  assert.equal(result.costUsd, 0.00003);
  assert.equal(result.costExact, true);
  assert.equal(calls.filter((path) => path === url).length, 1);
  assert.deepEqual(forms.map((f) => f.seconds), [1]);
});

test("direct transcription enforces Qwen ASR's upload and JSON-only protocol", async () => {
  const { client, calls, forms } = mock(pcm(1));
  for (const fields of [{ language: "fr" }, { response_format: "verbose_json" }, { diarize: true }, { timestamp_granularities: ["word"] }]) {
    await assert.rejects(client.transcription(model, url, fields), { code: "invalid-setting" });
  }
  assert.deepEqual(calls, []);
  assert.equal(await client.transcribe(model, url, "auto"), "part 1");
  assert.equal(forms.length, 1);
});

test("Qwen ASR converts float WAV instead of trusting a WAV label", async () => {
  const { forms, run } = mock(), bytes = pcm(4), header = new DataView(bytes.buffer);
  header.setUint16(20, 3, true); // two seconds of IEEE float32
  header.setUint32(28, 32000, true);
  header.setUint16(32, 4, true);
  header.setUint16(34, 32, true);
  await run(graph(bytesToDataUrl(bytes, "audio/wav")));
  assert.deepEqual(forms.map((f) => [f.seconds, f.rate]), [[2, 16000]]);
});

test("Qwen ASR refuses undecodable files before upload even when labeled WAV", async () => {
  const { calls, run } = mock();
  const garbage = bytesToDataUrl(new TextEncoder().encode("not a recording"), "audio/wav");
  await assert.rejects(run(graph(garbage)), (error) => ["media-failed", "missing-tool"].includes(error.code));
  assert.deepEqual(calls, []);
});

test("Qwen ASR measures small PCM and sums only the provider's actual charges", async () => {
  const { forms, run } = mock();
  await run(graph(clip(300, 600)), catalog());
  assert.deepEqual(forms.map((f) => f.seconds), [300]);
  forms.length = 0;
  const result = await run(graph(clip(301, 600)), catalog());
  assert.deepEqual(forms.map((f) => f.seconds), [75.25, 75.25, 75.25, 75.25]);
  assert.equal(result.costUsd, 0.00012);
  assert.equal(result.costExact, true);
});

test("Qwen ASR respects tighter supplied duration and multipart limits on small recordings", async () => {
  const { forms, run } = mock();
  const limits = catalog({ min_duration_seconds: 3, max_duration_seconds: 4 });
  await assert.rejects(run(graph(clip(5)), limits), { code: "unsupported-model-input" });
  assert.deepEqual(forms, []);
  await run(graph(clip(8)), limits);
  assert.deepEqual(forms.map((f) => f.seconds), [4, 4]);
  forms.length = 0;
  await run(graph(clip(5, 16000)), catalog({ max_request_body_mb: 0.1 }));
  assert.equal(forms.length, 2);
  assert.ok(forms.every((f) => f.bytes <= 0.1 * 1024 * 1024));
});

test("Qwen ASR rounds each reserved part when the catalog says so and marks moving cuts as uncertain", () => {
  const price = (audio, list = catalog(), strict = false) => estimateGraphCost(graph(audio), list, { strict }).items[0];
  const one = price(clip(1.2));
  assert.equal(one.usd, 0.00006);
  assert.equal(one.basis, "catalog");
  const many = price(clip(300.1, 600));
  assert.equal(many.usd, 0.00912);
  assert.equal(many.requests, 4);
  assert.equal(many.basis, "guess");
  assert.equal(price(clip(300.1, 600), catalog(), true).usd, null);
  assert.equal(price(clip(0.2)).usd, null);
  const plain = catalog();
  plain.audio[0].pricing = { per_second: 0.00003 };
  assert.equal(price(clip(1.2), plain).usd, 0.000036);
});
