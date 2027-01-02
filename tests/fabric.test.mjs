import test from "node:test";
import assert from "node:assert/strict";
import { Workflow } from "../src/index.mjs";
import { emptyWav } from "../src/audio-ops.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";

const model = "veed-fabric-1.0";
const select = (values) => ({ type: "select", default: values[0], options: values.map(value => ({ value })) });
const parameters = { version: select(["1.0", "2.0"]), resolution: select(["480p", "720p", "1080p", "2k"]) };
const pricing = { default_version: "1.0", versions: {
  "1.0": { default_resolution: "480p", per_second_by_resolution: { "480p": 0.1, "720p": 0.2 } },
  "2.0": { default_resolution: "720p", per_second_by_resolution: { "720p": 0.12, "1080p": 0.18, "2k": 0.3 } },
} };

function run({ id = model, terms = pricing, options = {}, resolution, writer, wires = {}, audio = "https://cdn.example/voice.wav" }) {
  const catalog = { video: [{ id, pricing: terms, supported_parameters: { parameters } }] };
  const graph = graphOf([
    ["writer", "llm", { model: "chat", prompt: "Reply" }],
    ["portrait", "text", { text: "https://cdn.example/face.jpg" }],
    ["voice", "text", { text: audio }],
    ["movie", "lipsync", { model: id, prompt: "Smile", resolution, modelOpts: options }],
  ], ["portrait.text > movie.image", "voice.text > movie.audio"]);
  for (const [port, text] of Object.entries(wires)) {
    const node = text == null ? "writer" : "source-" + graph.nodes.length;
    if (text != null) graph.nodes.push({ id: node, type: "text", fields: { text } });
    graph.links.push({ id: "link-" + port, from: { node, port: "text" }, to: { node: "movie", port } });
  }
  const { opts, calls } = stubProvider({ chat: { text: writer }, [id]: { json: { runId: "job", cost: 0.5 } } });
  const fetch = (url, init) => new URL(url).pathname === "/api/video/status"
    ? Response.json({ data: { status: "COMPLETED", output: { video: { url: "https://cdn.example/movie.mp4" } } } }) : opts.fetch(url, init);
  return { result: Workflow.fromJSON(graph, { ...opts, fetch, catalog, pollIntervals: { video: 1 } }).run(), calls };
}

test("Fabric refuses unsupported saved choices before an unrelated call, including a version wire over JSON", async () => {
  for (const version of [null, "", false, 2, "3.0", ["2.0"]]) {
    const { result, calls } = run({ options: { version } });
    await assert.rejects(result, { code: "invalid-setting", message: /Choose a listed Fabric version\./ });
    assert.deepEqual(calls, []);
  }
  for (const json of [null, '{"version":"1.0"}']) {
    const { result, calls } = run({ resolution: "480p", wires: { modelOpts: json, "modelOpts.version": "2.0" } });
    await assert.rejects(result, { code: "invalid-setting", message: /Choose a resolution supported by this Fabric version\./ });
    assert.deepEqual(calls, []);
  }
});

test("Fabric checks the version supplied by a writer when it arrives", async () => {
  const wires = { "modelOpts.version": null };
  const bad = run({ resolution: "480p", writer: "2.0", wires });
  await assert.rejects(bad.result, { code: "invalid-setting" });
  assert.deepEqual(bad.calls.map(c => c.body.model), ["chat"]);
  const good = run({ resolution: "1080p", writer: "2.0", wires });
  await good.result;
  assert.equal(good.calls[1].body.version, "2.0");
  assert.equal(good.calls[1].body.resolution, "1080p");
});

test("Fabric defaults apply only to the named versioned row and preserve the step's own resolution", async () => {
  for (const [extra, expected] of [[{}, "720p"], [{ terms: {} }, "480p"], [{ id: model + "-other" }, "480p"],
    [{ resolution: "1080p", options: { version: "2.0", resolution: "480p" } }, "1080p"]]) {
    const job = run({ options: { version: "2.0" }, ...extra });
    await job.result;
    assert.equal(job.calls.find(c => c.body.model !== "chat").body.resolution, expected);
  }
});

test("Fabric checks the selected input limit with encoder tolerance, waiting for a version wire when needed", async () => {
  const terms = structuredClone(pricing);
  terms.versions["1.0"].maximum_duration = 120;
  terms.versions["2.0"].maximum_duration = 300;
  const wav = seconds => "data:audio/wav;base64," + Buffer.from(emptyWav(Math.round(seconds * 100), 1, 100).bytes).toString("base64");
  for (const [version, max] of [["1.0", 120], ["2.0", 300]]) {
    const options = { version };
    const over = run({ terms, options, audio: wav(max + 0.21) });
    await assert.rejects(over.result, { code: "unsupported-model-input", message: new RegExp(`takes up to ${max} s`) });
    assert.deepEqual(over.calls, []);
    await run({ terms, options, audio: wav(max + 0.2) }).result;
  }
  const changing = { terms, audio: wav(121), wires: { "modelOpts.version": null } };
  const older = run({ ...changing, options: { version: "2.0" }, writer: "1.0" });
  await assert.rejects(older.result, { code: "unsupported-model-input" });
  assert.deepEqual(older.calls.map(c => c.body.model), ["chat"]);
  await run({ ...changing, options: { version: "1.0" }, writer: "2.0" }).result;
  const fixed = run({ ...changing, wires: { modelOpts: null, "modelOpts.version": "1.0" } });
  await assert.rejects(fixed.result, { code: "unsupported-model-input" });
  assert.deepEqual(fixed.calls, []);
  for (const port of ["modelOpts", "modelOpts.version"]) {
    const writer = port === "modelOpts" ? '{"version":"2.0"}' : "2.0";
    const blocked = run({ terms, writer, audio: wav(300.21), wires: { [port]: null } });
    await assert.rejects(blocked.result, { code: "unsupported-model-input", message: /takes up to 300 s/ });
    assert.deepEqual(blocked.calls, []);
  }
  await run({ ...changing, audio: wav(300.2), writer: "2.0" }).result;
  delete terms.versions["2.0"].maximum_duration;
  await run({ ...changing, audio: wav(301), writer: "2.0" }).result;
});
