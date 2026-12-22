// What a paid run must not lose, and what must not be paid for: results, prices, keys, certain failures.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { NanoClient, networkError } from "../src/client.mjs";
import { Workflow } from "../src/index.mjs";
import { PNG_B64 } from "./harness/mock-server.mjs";

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const wire = (id, from, to) => {
  const [a, b] = [from, to].map((end) => end.split("."));
  return { id, from: { node: a[0], port: a[1] }, to: { node: b[0], port: b[1] } };
};
const load = (nodes, fetch, { links = [], ...opts } = {}) => Workflow.fromJSON(
  { nodes: nodes.map(([id, type, fields = {}]) => ({ id, type, fields })), links },
  { apiKey: "test-key", baseUrl: "https://stub.invalid", quiet: true, pollIntervals: { video: 1, audio: 1 }, fetch, ...opts });
const LLM = ["t", "llm", { model: "m", prompt: "hi" }];
const outcome = (run) => run.then((result) => ({ result }), (error) => ({ error, result: error.result }));

test("a companion file that cannot be collected does not lose the paid model", async () => {
  for (const url of ["files/depth.png", "/api/files/depth.png", "/v1/media/content?id=gone"]) {
    const result = await load([["i", "model3d", { model: "m", prompt: "x" }]], async (u) =>
      /generate-video/.test(u) ? json(200, { runId: "job3d", cost: 0.5 })
        : /status/.test(u) ? json(200, { status: "COMPLETED", output: { kind: "3d", model_url: "https://cdn.x/m.glb", model3d_assets: [{ label: "depth", url, contentType: "image/png" }] } })
        : json(404, {})).run();
    assert.equal(result.nodes.i.out.model, "https://cdn.x/m.glb");
    assert.ok(!("depth" in result.nodes.i.out));
    assert.match(result.nodes.i.out.assets, /depth/, "the list of files stays complete");
    assert.deepEqual(result.warnings.map((w) => [w.code, w.nodeId]), [["download", "i"]]);
    assert.match(result.warnings[0].message, /depth/);
  }
});

test("pictures that can be collected are kept, with the layer notes that belong to them", async () => {
  const data = [1, 2, 3].map((id) => ({ url: "/v1/media/content?id=" + id, layer: { name: "L" + id } }));
  const fetch = (lost) => async (u) => /generations/.test(u) ? json(200, { data, cost: 0.4 })
    : lost.test(u) ? json(404, {}) : new Response(Buffer.from(PNG_B64, "base64"), { headers: { "content-type": "image/png" } });
  const nodes = [["e", "edit", { model: "m", prompt: "x" }], ["u", "upload", { image: "data:image/png;base64," + PNG_B64 }]];
  const links = [wire("1", "u.image", "e.image")];
  const { nodes: { e: { out } }, warnings, costUsd } = await load(nodes, fetch(/id=1/), { links }).run();
  assert.equal(out.images.length, 2);
  assert.equal(out.image, out.images[0]);
  assert.deepEqual(out.layers.map((l) => l.name), ["L2", "L3"]);
  assert.equal(costUsd, 0.4);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /picture 1 of 3/);
  assert.match(warnings[0].url, /^https:\/\/.*\/v1\/media\/content\?id=1$/, "the whole link is kept");

  const { error } = await outcome(load(nodes, fetch(/id=/), { links }).run());
  assert.equal(error.code, "download");
  assert.match(error.message, /file id 1\b/, "names the file, so that it can be asked for");
});

test("a key no request can carry is refused before the run and never repeated", async () => {
  for (const apiKey of ["sk-secret-1\nsk-secret-2", "sk–secret-1"]) {
    let hits = 0;
    const { error, result } = await outcome(load([LLM], async () => { hits++; return json(200, {}); }, { apiKey }).run());
    assert.equal(error.code, "auth");
    assert.equal(result, undefined);
    assert.doesNotMatch(error.message, /secret/);
    await assert.rejects(new NanoClient({ apiKey, fetch: async () => hits++ }).chat([], "m"), { code: "auth" });
    assert.equal(hits, 0);
  }
  await load([LLM], async () => json(200, { choices: [{ message: { content: "ok" } }] }), { apiKey: "test-key\n" }).run(); // fetch drops it
});

test("a header that fetch refuses is not quoted, and counts as not sent", async () => {
  const e = await fetch("http://127.0.0.1:9", { headers: { Authorization: "Bearer sk-secret\nx" } }).catch((error) => networkError(error, "http://127.0.0.1:9"));
  assert.equal(e.code, "network");
  const { inspect } = await import("node:util");
  assert.doesNotMatch(inspect(e), /sk-secret/);

  const fetchImpl = async () => { throw new TypeError('Headers.append: "Bearer sk-secret" is an invalid header value.'); };
  const { result } = await outcome(load([LLM], fetchImpl).run());
  assert.equal(result.costExact, true);
  assert.doesNotMatch(JSON.stringify(result.errors), /sk-secret/);
});

test("an error answer that repeats the key is shown without it", async () => {
  const { error } = await outcome(load([LLM], async () => new Response("bad key test-key given", { status: 400 })).run());
  assert.match(error.message, /bad key \[redacted\] given/);
});

test("a setting or a wire can replace the stored clip, so it is not refused for its size", async () => {
  const big = "data:audio/wav;base64," + "A".repeat(5e6);
  const nodes = [["a", "aupload", { audio: big }], ["r", "remix", { model: "minimax/music-cover", prompt: "p", extraJson: '{"audio_url":"https://x.example/a.mp3"}' }]];
  let sent;
  const run = (setting) => load(nodes, async (u, init) => { sent = JSON.parse(init.body); return json(200, { url: "https://x.example/out.mp3", cost: 0.1 }); },
    { links: [wire("1", "a.audio", "r.audio")] }).run({}, { settings: setting });
  await run({});
  assert.equal(sent.audio_url, "https://x.example/a.mp3");
  await assert.rejects(run({ "r.model": "other" }), { code: "body-too-large", nodeId: "r" });
});

test("a job limit of 0 is no limit, and a wrong one is refused before anything is sent", async () => {
  const fetch = async (u) => /generate-video/.test(u) ? json(200, { runId: "j", cost: 0.5 }) : json(200, { status: "COMPLETED", output: { video: { url: "https://c.x/v.mp4" } } });
  for (const video of [0, Infinity, undefined, "0"]) {
    const result = await load([["v", "tvideo", { model: "m", prompt: "x" }]], fetch, { timeouts: { video } }).run();
    assert.equal(result.nodes.v.status, "done");
  }
  for (const kind of ["video", "audio", "model3d", "submit"]) {
    for (const bad of [-1, NaN, "soon"]) assert.throws(() => new NanoClient({ timeouts: { [kind]: bad } }), { code: "invalid-timeout" });
  }
  assert.equal(new NanoClient({ timeouts: { audio: undefined } }).timeouts.audio, 300000);
});

test("a learned prompt cap belongs to the model that was asked, not to the stored one", async () => {
  const long = "word ".repeat(60).trim();
  const lengths = [];
  const fetch = async (u, init) => {
    const { model, prompt } = JSON.parse(init.body);
    lengths.push([model, prompt.length]);
    return model === "B" && prompt.length > 100 ? json(400, { error: "Your prompt is too long. Please shorten it to 100 characters or less." })
      : json(200, { data: [{ url: "https://c.x/a.png" }], cost: 0.1 });
  };
  const wf = load([["i", "image", { model: "A", prompt: long }]], fetch);
  await assert.rejects(wf.run({}, { settings: { "i.model": "B" } }));
  await wf.run({}, { settings: { "i.model": "B" } });
  await wf.run();
  assert.ok(lengths[1][1] <= 100);
  assert.deepEqual(lengths[2], ["A", long.length]);

  const wired = load([["m", "text", { text: "B" }], ["i", "image", { model: "A", prompt: long }]], fetch, { links: [wire("1", "m.text", "i.model")] });
  await assert.rejects(wired.run());
  await wired.run();
});

test("the default submit limit does not keep an abandoned program alive, a chosen one still ends it", async () => {
  const program = (timeouts) => `
    const { Workflow } = await import(${JSON.stringify(new URL("../src/index.mjs", import.meta.url).href)});
    Workflow.fromJSON({ nodes: [{ id: "t", type: "llm", fields: { model: "m", prompt: "x" } }] },
      { apiKey: "k", quiet: true, timeouts: ${timeouts}, fetch: () => new Promise(() => {}) }).run().catch((e) => console.log(e.code));`;
  const run = (timeouts) => new Promise((resolve) => {
    let said = "";
    const child = spawn(process.execPath, ["--input-type=module", "-e", program(timeouts)], { timeout: 60_000 });
    child.stdout.on("data", (d) => { said += d; });
    child.on("close", (code, killedBy) => resolve([said.trim(), killedBy]));
  });
  assert.deepEqual(await run("{}"), ["", null]);
  assert.deepEqual(await run("{ submit: 300 }"), ["timeout", null]);
});
