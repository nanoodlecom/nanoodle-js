/** The voice sample of a Speech step where conformance/cases/provider/voice-sample.json cannot look: in a page. */
import test from "node:test";
import assert from "node:assert/strict";
import { Workflow } from "../src/index.mjs";
import { sampleFile } from "../src/audio-ops.mjs";
import { sampleKey } from "../src/voice-sample.mjs";
import { WAV_DATA_URL } from "./harness/mock-server.mjs";

const HOW = { seconds: 30, most: 1e6 };

test("a host can cut the sample with a cutter of its own", async () => {
  const asked = [];
  const trim = async (url, start, seconds, rate) => { asked.push([url === WAV_DATA_URL, start, seconds, rate]); return "data:audio/wav;base64,QUJD"; };
  assert.equal(await sampleFile(WAV_DATA_URL, { ...HOW, trim }), WAV_DATA_URL, "a short WAV is not cut");
  assert.equal(await sampleFile(WAV_DATA_URL, { ...HOW, most: 10, trim }), "data:audio/wav;base64,QUJD");
  assert.deepEqual(asked, [[true, 0, 30, 24000]]);
});

test("in a page the browser decodes the sample, without a program", async (t) => {
  const held = Object.getOwnPropertyDescriptor(globalThis, "process"), calls = [];
  t.after(() => { Object.defineProperty(globalThis, "process", held); delete globalThis.AudioContext; delete globalThis.OfflineAudioContext; });
  globalThis.AudioContext = class {
    decodeAudioData = async () => ({ duration: 2 });
    close() { calls.push("closed"); }
  };
  globalThis.OfflineAudioContext = class {
    constructor(...size) { calls.push(size); }
    createBufferSource = () => ({ connect() {}, start: (...part) => calls.push(part) });
    startRendering = async () => ({ getChannelData: () => new Float32Array(48_000) });
  };
  Object.defineProperty(globalThis, "process", { value: undefined, configurable: true, writable: true });
  const file = await sampleFile("data:audio/ogg;base64,T2dnUw==", HOW);
  Object.defineProperty(globalThis, "process", held);
  assert.match(file, /^data:audio\/wav;base64,UklGR/);
  assert.deepEqual(calls, ["closed", [1, 48_000, 24_000], [0, 0, 30]]);
});

test("only an entry of its own names the key", () => {
  const key = (supported_parameters) => sampleKey("m", { supported_parameters });
  assert.deepEqual(key({ ref_audio: true, reference_audio_url: { required: true } }), { key: "reference_audio_url", link: true, only: true });
  assert.deepEqual(key({ reference_audio: { type: "string" } }), { key: "reference_audio", link: false, only: false });
  for (const odd of [{ ref_audio: "yes" }, { ref_audio: null }, { my_ref_audio: {} }, { ref_audios: {} }, {}, undefined]) assert.equal(key(odd), null);
  assert.equal(sampleKey("m", null), undefined);
  for (const name of ["constructor", "__proto__"]) assert.equal(sampleKey(name, null), undefined);
});

test("nothing is looked up for a graph that needs no list", async () => {
  const asked = [], fetch = async (url) => { asked.push(new URL(url).pathname); return Response.json({ url: "https://cdn.example/a.mp3", cost: 0 }); };
  const graph = { nodes: [{ id: "s", type: "tts", fields: { model: "some-voice", prompt: "hi", voice: "ash" } }], links: [] };
  await Workflow.fromJSON(graph, { apiKey: "k", fetch, quiet: true }).run();
  assert.equal(asked[0], "/api/v1/audio/speech");
});
