/** Scheduling, cost exactness, cancellation, error order and codes. */
import test from "node:test";
import assert from "node:assert/strict";
import { NanoodleError, RunError, Workflow } from "../src/index.mjs";
import { RUNNERS } from "../src/nodes.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";
import { PNG_DATA_URL } from "./harness/mock-server.mjs";

const wide = (count, fields = {}) => graphOf(Array.from({ length: count }, (_, i) => ["n" + i, "llm", { model: "m", prompt: "p", ...fields }]));
const failed = async (promise) => {
  try { await promise; } catch (e) { assert.ok(e instanceof RunError, String(e)); return e; }
  assert.fail("expected the run to fail");
};

/* ---- concurrency ---- */

test("32 steps run at once by default and maxConcurrency changes that", async () => {
  for (const [options, peak] of [[{}, 32], [{ maxConcurrency: 2 }, 2], [{ maxConcurrency: 50 }, 40]]) {
    const { opts, stats } = stubProvider({ m: { delayMs: 20 } });
    const r = await Workflow.fromJSON(wide(40), opts).run({}, options);
    assert.equal(stats.peak, peak);
    assert.equal(Object.values(r.nodes).filter((n) => n.status === "done").length, 40);
  }
});

test("maxConcurrency must be a positive whole number", async () => {
  const { opts, calls } = stubProvider();
  for (const maxConcurrency of [0, -1, 1.5, "4", NaN, Infinity]) {
    await assert.rejects(Workflow.fromJSON(wide(1), opts).run({}, { maxConcurrency }), { code: "invalid-setting" });
  }
  assert.equal(calls.length, 0);
});

test("one slot is enough for a deep and branching graph", async () => {
  const { opts } = stubProvider({ bad: { status: 500 } });
  const graph = graphOf(
    [["a", "llm", { model: "m", prompt: "p" }], ["b", "llm", { model: "bad", onError: "skip" }], ["c", "llm", { model: "m" }], ["j", "join"], ["k", "join"]],
    ["a.text > b.prompt", "a.text > c.prompt", "b.text > j.a", "c.text > j.b", "j.text > k.a"]);
  const r = await Workflow.fromJSON(graph, opts).run({}, { maxConcurrency: 1 });
  assert.equal(r.get("Join"), "ok:ok:p");
});

test("cancelling releases steps that were waiting for a slot", async () => {
  const { opts, calls } = stubProvider({ m: { delayMs: 60_000 } });
  const stop = new AbortController();
  const run = Workflow.fromJSON(wide(10), opts).run({}, { maxConcurrency: 2, signal: stop.signal });
  setTimeout(() => stop.abort("enough"), 20);
  const e = await failed(run);
  assert.equal(calls.length, 2);
  assert.equal(e.result.errors.length, 10);
  assert.ok(Object.values(e.result.nodes).every((n) => n.status === "error"));
});

/* ---- a step that breaks never breaks the run ---- */

test("a runner that throws synchronously, returns nothing, or rejects with nothing settles its step", async (t) => {
  const original = RUNNERS.join;
  t.after(() => { RUNNERS.join = original; });
  const graph = graphOf([["j", "join"], ["k", "join"], ["ok", "text", { text: "fine" }]], ["j.text > k.a"]);
  for (const broken of [() => { throw new TypeError("boom"); }, async () => { throw undefined; }]) {
    RUNNERS.join = broken;
    const e = await failed(Workflow.fromJSON(graph, stubProvider().opts).run());
    assert.equal(e.result.nodes.j.status, "error");
    assert.equal(e.result.nodes.k.status, "error");
    assert.equal(e.result.get("Text"), "fine");
  }
});

test("a listener that throws or rejects does not disturb the run", async () => {
  for (const onProgress of [() => { throw new Error("listener"); }, async () => { throw new Error("listener"); }]) {
    const r = await Workflow.fromJSON(wide(2), stubProvider().opts).run({}, { onProgress });
    assert.equal(r.errors.length, 0);
  }
  await new Promise((resolve) => setImmediate(resolve)); // an unhandled rejection would fail this file
});

/* ---- cost exactness ---- */

const costOf = async (graph, models, options) => {
  const { opts } = stubProvider(models);
  const wf = Workflow.fromJSON(graph, opts);
  try { return await wf.run({}, options); } catch (e) { if (e.result) return e.result; throw e; }
};

test("costExact is false exactly when a sent request came back without a price", async () => {
  const two = (fields = {}) => graphOf([["a", "llm", { model: "a", prompt: "p", ...fields }], ["b", "llm", { model: "b", prompt: "p" }]]);
  for (const [label, graph, models, exact, usd] of [
    ["both priced", two(), {}, true, 0.02],
    ["HTTP 500 without a price", two(), { a: { status: 500, json: {} } }, false, 0.01],
    ["no price in a good reply", two(), { a: { cost: undefined } }, false, 0.01],
    ["connection reset", two(), { a: { throws: new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) }) } }, false, 0.01],
    ["never connected", two(), { a: { throws: new TypeError("fetch failed", { cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) }) } }, true, 0.01],
    ["a prompt refused before sending", two({ onError: "skip", temperature: "x", maxTokens: 5, model: "" }), {}, true, 0.01],
    ["timed out while waiting", two({ timeoutMs: 500 }), { a: { delayMs: 60_000 } }, false, 0.01],
  ]) {
    const r = await costOf(graph, models);
    assert.equal(r.costExact, exact, label);
    assert.ok(Math.abs(r.costUsd - usd) < 1e-9, `${label}: ${r.costUsd}`);
  }
});

test("a job that reported its price stays exact when the run times out later", async () => {
  const deadline = new AbortController();
  const fetch = async (url) => {
    const polled = /status/.test(url);
    if (polled) deadline.abort(new DOMException("too late", "TimeoutError")); // after the job was accepted, however slow the machine
    return new Response(JSON.stringify(polled ? { status: "IN_PROGRESS" } : { runId: "job1", cost: 0.4 }),
      { headers: { "content-type": "application/json" } });
  };
  const wf = Workflow.fromJSON(graphOf([["v", "tvideo", { model: "m", prompt: "p" }]]),
    { apiKey: "k", fetch, quiet: true, pollIntervals: { video: 5 } });
  const e = await failed(wf.run({}, { signal: deadline.signal }));
  assert.equal(e.code, "timeout");
  assert.equal(e.result.costUsd, 0.4);
  assert.equal(e.result.costExact, true);
  assert.equal(e.result.nodes.v.runId, "job1");
});

test("a failed pick order still records what the other order cost", async () => {
  let call = 0;
  const fetch = async () => {
    if (++call === 1) return new Response("{}", { status: 500 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    return new Response(JSON.stringify({ answers: { answer: { type: "choice", choice: "image_1", probabilities: { image_1: 1 } } }, usage: { cost: 0.03 } }),
      { headers: { "content-type": "application/json" } });
  };
  const wf = Workflow.fromJSON(graphOf(
    [["u1", "upload", { image: PNG_DATA_URL }], ["u2", "upload", { image: PNG_DATA_URL }], ["p", "decide", { mode: "pick", model: "d", question: "q" }]],
    ["u1.image > p.img1", "u2.image > p.img2"]), { apiKey: "k", fetch, quiet: true });
  const e = await failed(wf.run());
  assert.equal(e.result.costUsd, 0.03);
  assert.equal(e.result.costExact, false);
});

/* ---- errors ---- */

test("errors follow the graph, not the clock", async () => {
  const models = { m1: { status: 500, delayMs: 60 }, m2: { status: 500, delayMs: 30 }, m3: { status: 500 } };
  const graph = graphOf(
    [["t", "text", { text: "hi" }], ["a", "llm", { model: "m1" }], ["b", "llm", { model: "m2" }], ["c", "llm", { model: "m3" }]],
    ["t.text > a.prompt", "t.text > b.prompt", "t.text > c.prompt"]);
  const finished = [];
  const e = await failed(Workflow.fromJSON(graph, stubProvider(models).opts).run({}, {
    onProgress: (event) => { if (event.type === "node-error") finished.push([event.nodeId, event.code]); },
  }));
  assert.deepEqual(e.result.errors.map((x) => x.nodeId), ["a", "b", "c"]);
  assert.deepEqual(finished, [["c", "http"], ["b", "http"], ["a", "http"]]);
});

test("knock-on failures carry their own codes", async () => {
  const graph = graphOf(
    [["a", "llm", { model: "bad", prompt: "p" }], ["b", "join"], ["s", "llm", { model: "bad", prompt: "p", onError: "skip" }], ["d", "join"]],
    ["a.text > b.a", "s.text > d.a"]);
  const e = await failed(Workflow.fromJSON(graph, stubProvider({ bad: { status: 401, json: {} } }).opts).run());
  assert.deepEqual(Object.fromEntries(e.result.errors.map((x) => [x.nodeId, x.code])),
    { a: "auth", b: "upstream-failed", s: "auth", d: "inputs-skipped" });
  assert.match(e.result.nodes.b.error, /^upstream failed: LLM$/);
  assert.equal(e.result.nodes.s.skipReason, "error");
});

test("cancellation codes are words, and the caller's reason is kept", async () => {
  const run = (signal) => failed(Workflow.fromJSON(wide(1), stubProvider({ m: { delayMs: 60_000 } }).opts).run({}, { signal }));
  const abortWith = (...reason) => {
    const c = new AbortController();
    setTimeout(() => c.abort(...reason), 10);
    return c.signal;
  };
  const cause = new Error("user left");
  for (const [signal, code, message] of [
    [abortWith(), "aborted", /aborted/],
    [abortWith("stop"), "aborted", /stop/],
    [abortWith(cause), "aborted", /user left/],
    [AbortSignal.timeout(10), "timeout", /./],
    [abortWith(new NanoodleError("ctrl-c", { code: "cancelled" })), "cancelled", /ctrl-c/],
    [abortWith(Object.assign(new Error("host limit"), { code: "HOSTED_RUN_TIMEOUT" })), "HOSTED_RUN_TIMEOUT", /host limit/],
  ]) {
    const e = await run(signal);
    assert.equal(e.code, code);
    assert.equal(e.result.errors[0].code, code);
    assert.match(e.message, message);
  }
});

test("a trimmed prompt is listed on the result", async () => {
  const wf = Workflow.fromJSON(graphOf([["t", "music", { model: "short", prompt: "one two three four five" }]]), {
    ...stubProvider({ short: { json: { url: "https://cdn.example/a.mp3", cost: 0.01 } } }).opts,
    catalog: { audio: [{ id: "short", supported_parameters: { max_chars: 12 } }] },
  });
  const r = await wf.run();
  assert.deepEqual(r.promptTrims, [{ nodeId: "t", name: "Music", from: 23, to: 12, cap: 12 }]);
});

test("a failed run goes by the code of the first failure it did not tolerate", async () => {
  const step = (id, model, fields) => ({ id, type: "llm", fields: { model, prompt: "x", ...fields } });
  const fetch = async (url, init) => new Response("no", { status: JSON.parse(init.body).model === "busy" ? 500 : 401 });
  const run = (nodes) => Workflow.fromJSON({ nodes, links: [] }, { apiKey: "k", quiet: true, fetch }).run();
  await assert.rejects(run([step("a", "busy", { onError: "skip" }), step("b", "locked")]), { code: "auth" });
  await assert.rejects(run([step("a", "busy", { onError: "skip" })]), { code: "http" });
});
