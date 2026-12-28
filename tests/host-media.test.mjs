import test from "node:test";
import assert from "node:assert/strict";
import { Workflow } from "../src/index.mjs";
import { emptyWav } from "../src/audio-ops.mjs";
import { bytesToDataUrl } from "../src/media.mjs";
import { PNG_DATA_URL, startMockServer } from "./harness/mock-server.mjs";

const wav = emptyWav(9600, 1, 8000).bytes, sound = bytesToDataUrl(wav, "audio/wav");
const link = "https://media.example.test/temporary.wav", made = "https://results.example.test/made.wav";
const audio = { id: "a", type: "aupload", fields: { audio: sound } };
const picture = { id: "p", type: "upload", fields: { image: PNG_DATA_URL } };
const wire = (source, port, node) => ({ id: source + node, from: { node: source, port }, to: { node, port } });
const clean = { nodes: [audio, { id: "c", type: "cleanvoice", fields: {} }], links: [wire("a", "audio", "c")] };
const post = "POST /api/v1/audio/speech";

async function offline(t) {
  const server = await startMockServer();
  t.after(() => server.close());
  server.script(post, { json: { url: made, cost: 0 } });
  const read = [], options = {
    apiKey: "test-key", baseUrl: server.url, quiet: true,
    fetch: async (url, init) => {
      if (new URL(url).origin === server.url) return fetch(url, init);
      assert.ok([link, made].includes(String(url)));
      assert.equal(new Headers(init?.headers).has("authorization"), false);
      read.push(String(url));
      return new Response(wav, { headers: { "Content-Type": "audio/wav" } });
    },
  };
  return { options, read, sent: () => server.of(post).map(({ json }) => json) };
}

test("a file still fails before any request by default, and graph JSON cannot switch on hosting", async (t) => {
  const { options, sent } = await offline(t);
  const graph = { ...clean, hostMedia: link };
  await assert.rejects(Workflow.fromJSON(graph, options).run(), /hosted file/);
  assert.deepEqual(sent(), []);
});

test("only the chosen wire gets a link, at execution, and the original clip stays available", async (t) => {
  const { options, sent } = await offline(t);
  const calls = [];
  const graph = { nodes: [...clean.nodes, { id: "v", type: "vupload", fields: { video: "https://files.example.test/a.mp4" } }],
    links: [...clean.links, wire("v", "video", "c")] };
  const wf = Workflow.fromJSON(graph, { ...options, hostMedia: (input) => { calls.push(input); return link; } });
  wf._plan({}, {}, true);
  assert.deepEqual(calls, []);
  const result = await wf.run();
  assert.equal(calls.length, 1);
  const [{ signal, ...input }] = calls;
  assert.ok(signal instanceof AbortSignal);
  assert.deepEqual(input, { nodeId: "c", type: "cleanvoice", port: "audio", value: sound });
  assert.deepEqual(sent().map(({ audio }) => audio), [link]);
  assert.equal(result.nodes.a.out.audio, sound);
  assert.equal(JSON.stringify(result.nodes).includes(link), false);
});

test("Split song measures the hosted file, including a track produced at run time", async (t) => {
  const { options, sent, read } = await offline(t);
  const graph = { nodes: [...clean.nodes, { id: "s", type: "splitsong", fields: {} }], links: [...clean.links, wire("c", "audio", "s")] };
  const inputs = [];
  await Workflow.fromJSON(graph, { ...options, hostMedia: async ({ value }) => { inputs.push(value); return link; } }).run();
  assert.deepEqual(inputs, [sound, made]);
  assert.ok(read.includes(link));
  assert.deepEqual(sent().map(({ audio, duration }) => [audio, duration]), [[link, 60], [link, 2]]);
});

test("model-dependent links are supplied only to the models that need them", async (t) => {
  const { options, sent } = await offline(t);
  const catalog = { audio: [
    { id: "picture", supported_parameters: { image_url: {} } },
    { id: "voice", supported_parameters: { ref_audio_url: {} } },
    { id: "cover", supported_parameters: { audio_url: {} } },
    { id: "inline", supported_parameters: { audio: {} } },
  ] };
  const steps = ["music", "tts", "remix", "remix"].map((type, i) => {
    const model = catalog.audio[i].id;
    return { id: model, type, fields: { model, prompt: "test" } };
  });
  const graph = { nodes: [picture, audio, ...steps], links: steps.map(({ id }, i) => i ? wire("a", "audio", id) : wire("p", "image", id)) };
  const calls = [];
  await Workflow.fromJSON(graph, { ...options, catalog, hostMedia: async ({ nodeId, port }) => { calls.push(nodeId + "." + port); return link; } }).run();
  assert.deepEqual(calls.sort(), ["cover.audio", "picture.image", "voice.audio"]);
  const byModel = Object.fromEntries(sent().map((request) => [request.model, request]));
  assert.equal(byModel.picture.image_url, link);
  assert.equal(byModel.voice.ref_audio_url, link);
  assert.equal(byModel.cover.audio_url, link);
  assert.equal(byModel.inline.audio, sound);
});

test("a link in a setting is outside the hook", async (t) => {
  const { options, sent } = await offline(t);
  const graph = { nodes: [{ id: "c", type: "cleanvoice", fields: { url: made } }], links: [] };
  await Workflow.fromJSON(graph, { ...options, hostMedia: () => assert.fail() }).run();
  assert.deepEqual(sent().map(({ audio }) => audio), [made]);
});

test("an unsafe, missing or failed link stops the step without a paid call or retry", async (t) => {
  const { options, sent } = await offline(t);
  for (const result of [sound, "http://files.example.test", "https://localhost/upload", "https://user:pass@files.example.test/file", undefined, null]) {
    await assert.rejects(Workflow.fromJSON(clean, { ...options, hostMedia: () => result }).run());
  }
  let attempts = 0;
  await assert.rejects(Workflow.fromJSON(clean, { ...options, hostMedia: async () => { attempts++; throw new Error("cannot host"); } }).run());
  assert.equal(attempts, 1);
  assert.deepEqual(sent(), []);
});

test("cancellation during hosting prevents submission", async (t) => {
  const { options, sent } = await offline(t);
  const controller = new AbortController();
  let during;
  const wf = Workflow.fromJSON(clean, { ...options, hostMedia: async ({ signal }) => {
    during = signal;
    controller.abort();
    return link;
  } });
  await assert.rejects(wf.run({}, { signal: controller.signal }));
  assert.equal(during.aborted, true);
  assert.deepEqual(sent(), []);
});
