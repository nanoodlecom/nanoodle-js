/** What a custom endpoint may answer, and what a run makes of it. */
import test from "node:test";
import assert from "node:assert/strict";
import { Workflow, RunError } from "../src/index.mjs";
import { graphOf } from "./harness/stub-provider.mjs";

const URL_ = "https://custom.example/x";
/** Run an endpoint step (and more) against answer(url, init). Returns the result or RunError, and the requests. */
async function run(fields, answer, { nodes = [], wires = [], ...opts } = {}) {
  const requests = [];
  const graph = graphOf([["e", "endpoint", { url: URL_, prompt: "p", ...fields }], ...nodes], wires);
  const workflow = Workflow.fromJSON(graph, {
    apiKey: "secret", quiet: true, pollIntervals: { video: 1 }, ...opts,
    fetch: async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body });
      return answer(String(url), init);
    },
  });
  const outcome = await workflow.run().catch((e) => { assert.ok(e instanceof RunError, String(e.stack)); return e; });
  return { outcome, result: outcome.result ?? outcome, requests };
}
const reply = (value) => () => Response.json(value);

test("an answer without a result has the code empty-result and costs nothing", async () => {
  const page = () => new Response("<html>login", { headers: { "content-type": "text/html" } });
  for (const [mode, answer, words] of [
    ["chat", reply({ choices: [] }), /no text/],
    ["chat", reply([1]), /no text/],
    ["chat", () => new Response("not json"), /not JSON/],
    ["chat", () => new Response(""), /empty response/],
    ["chat", reply({ error: { message: "model is loading" } }), /answered with an error: model is loading/],
    ["image", reply({ data: { url: "x" } }), /no image/],
    ["image", reply({ data: [null, {}] }), /no image/],
    ["video", reply({}), /no video url/],
    ["audio", page, /no audio/],
    ["audio", () => new Response(new Uint8Array(0), { headers: { "content-type": "audio/wav" } }), /no audio/],
    ["json", reply({ choices: [] }), /json mode expected/],
  ]) {
    const { outcome, result } = await run({ mode }, answer);
    assert.equal(outcome.code, "empty-result", `${mode}: ${outcome.message}`);
    assert.match(outcome.message, words);
    assert.equal(result.costUsd, 0);
    assert.equal(result.costExact, true);
  }
});

test("an address that is not allowed is refused before the run", async () => {
  for (const url of ["http://example.com/x", "ftp://example.com", "https://me:pw@example.com/"]) {
    const graph = { nodes: [{ id: "e", type: "endpoint", fields: { url, prompt: "p" } }], links: [] };
    const refused = await Workflow.fromJSON(graph, { fetch: assert.fail }).run().then(assert.fail, (e) => e);
    assert.equal(refused.code, "invalid-setting");
    assert.equal(refused.nodeId, "e");
    assert.equal(refused.result, undefined, "no step ran");
  }
});

test("structure in a json answer stays readable", async () => {
  const { result } = await run({ mode: "json" }, reply({ text: { a: [1, "é"] } }));
  assert.equal(result.nodes.e.out.text, '{\n  "a": [\n    1,\n    "é"\n  ]\n}');
});

test("a relative link belongs to the endpoint, and a link that is not http(s) is refused", async () => {
  const { result } = await run({ mode: "image" }, reply({ data: [{ url: "../v1/media/content/a.png" }, { b64_json: "", url: "//cdn.example/b.png" }] }));
  assert.deepEqual(result.nodes.e.out.images, ["https://custom.example/v1/media/content/a.png", "https://cdn.example/b.png"]);
  assert.equal((await run({ mode: "video" }, reply({ url: "file:///etc/passwd" }))).outcome.code, "download");
});

test("no link from an endpoint is ever opened with the NanoGPT key", async () => {
  const content = "https://nano-gpt.com/api/generate-video/content?id=someone-elses";
  const answer = (url) => {
    if (url === URL_) return Response.json({ url: content });
    if (url.endsWith("/api/generate-video")) return Response.json({ runId: "r1", cost: 0.5 });
    if (url.includes("/status")) return Response.json({ data: { status: "COMPLETED", output: { video: { url: "https://cdn.example/v.mp4" } } } });
    return assert.fail("unexpected request: " + url);
  };
  const { result, requests } = await run({ mode: "video" }, answer, {
    nodes: [["v", "vedit", { model: "m", prompt: "q" }]], wires: ["e.video > v.video"],
  });
  assert.equal(result.nodes.v.status, "done");
  assert.equal(result.nodes.e.out.video, content);
  assert.ok(!requests.some(({ url }) => url === content));
  assert.equal(JSON.parse(requests[1].body).videoUrl, content);
});

test("chat mode fetches a hosted sound without any login and sends its bytes", async () => {
  const { result, requests } = await run({ auth: "own" }, (url) =>
    (url === URL_ ? Response.json({ choices: [{ message: { content: "hi" } }] }) : new Response(Uint8Array.of(1, 2, 3))),
  { nodes: [["a", "aupload", { audio: "https://cdn.example/a.wav" }]], wires: ["a.audio > e.audio"] });
  assert.equal(result.nodes.e.out.text, "hi");
  assert.deepEqual(requests.map(({ url }) => url), ["https://cdn.example/a.wav", URL_]);
  assert.doesNotMatch(JSON.stringify(requests[0].headers), /own|secret/);
  assert.equal(JSON.parse(requests[1].body).messages[0].content[1].input_audio.data, "AQID");
});

test("a failed endpoint never makes the NanoGPT total uncertain", async () => {
  const lost = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) });
  const { outcome, result } = await run({}, () => { throw lost; });
  assert.equal(outcome.code, "network");
  assert.equal(result.costExact, true);
});

test("a failure that was tolerated upstream keeps its code when it starves the output", async () => {
  const { outcome, result } = await run({ onError: "skip", mode: "json" }, () => new Response("no", { status: 500 }), {
    nodes: [["j", "join"]], wires: ["e.text > j.a"],
  });
  assert.equal(outcome.code, "http");
  assert.equal(result.errors.find((e) => e.nodeId === "j").code, "inputs-skipped");
});
