// The circuit kit as a function of the host, which is how a page brings it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Workflow } from "../src/index.mjs";
import { findChromium } from "../src/chromium.mjs";
import { askKit, missingKit } from "../src/circuit-host.mjs";
import { RUNNERS } from "../src/nodes.mjs";
import { withBrowserWorkflow } from "./harness/browser-workflow.mjs";
import { mockOpts, PNG_DATA_URL, startMockServer } from "./harness/mock-server.mjs";

const PROGRAM = fileURLToPath(new URL("../conformance/cases/media/fixtures/circuit-kit.mjs", import.meta.url));
const CODE = "```tsx\nexport default () => (<board />)\n```", LIST = '{"asked":["a lamp"]}', THERE = '{"points":[{"n":1,"state":"there","why":"D1"}]}';
const graph = { v: 1, nodes: [{ id: "lamp", type: "circuit", fields: { model: "test/engineer", prompt: "a lamp" } }], links: [] };
const answer = (more) => ({ api: 1, version: "test", checks: { leds: { ok: true, why: "D1" } }, report: "all good", outputs: { board: PNG_DATA_URL }, ...more });
const good = async ({ do: what }) => (what === "contract" ? { api: 1, text: "CONTRACT" } : what === "hello" ? { api: 1, ok: true } : answer());

test("a function is the kit, and then no program is looked for", async (t) => {
  delete process.env.NANOODLE_CIRCUIT_KIT;
  const srv = await startMockServer(); t.after(() => srv.close());
  const replies = [LIST, CODE, THERE], jobs = [];
  srv.script("POST /api/v1/chat/completions", () => ({ json: { choices: [{ message: { content: replies.shift() } }], cost: 0.01 } }));
  const result = await Workflow.fromJSON(graph, { ...mockOpts(srv), circuitKit: async (job, how) => {
    jobs.push(job.do); assert.ok(how.signal instanceof AbortSignal); assert.match(how.step, /circuit/i);
    process.env.NANOODLE_CIRCUIT_KIT = PROGRAM; // the real answers of the stand-in, from a function all the same
    try { return await askKit(job); } finally { process.env.NANOODLE_CIRCUIT_KIT = "/nowhere"; }
  } }).run();
  delete process.env.NANOODLE_CIRCUIT_KIT;
  assert.match(result.nodes.lamp.out.report, /^finished: all 3 checks passed in simulation/);
  assert.match(result.nodes.lamp.out.files, /^data:application\/zip;base64,/);
  assert.deepEqual(jobs, ["hello", "hello", "contract", "circuit"], "before the run, before the step pays, and then the work");
});

test("a page without a kit, and one whose kit cannot work there, pay for nothing", async (t) => {
  delete process.env.NANOODLE_CIRCUIT_KIT;
  const srv = await startMockServer(); t.after(() => srv.close());
  const refused = async (circuitKit, pattern) => {
    await assert.rejects(Workflow.fromJSON(graph, { ...mockOpts(srv), circuitKit }).run(), (error) => { assert.equal(error.code, "missing-tool"); assert.match(error.message, pattern); return true; });
    // A page that calls the step itself made no check before.
    const ctx = { circuitKit, catalog: {}, chat: () => assert.fail("paid"), signal: new AbortController().signal };
    await assert.rejects(RUNNERS.circuit(graph.nodes[0], {}, ctx), { code: "missing-tool" });
  };
  await refused(undefined, /NANOODLE_CIRCUIT_KIT is not set/);
  await refused(async () => ({ api: 1, error: { code: "missing-tool", message: "this browser cannot draw in 3D" } }), /cannot draw in 3D/);
  await refused(async () => { throw new Error("the page blocks it"); }, /the circuit kit failed: the page blocks it/);
  await refused(async () => ({ api: 2 }), /speaks version 2, and version 1 is needed/);
  assert.equal(srv.requests.length, 0);
});

test("an answer is only data: other shapes are refused, and what the step does not have is dropped", async () => {
  const ask = (reply, what = "circuit") => askKit({ do: what, code: "x" }, { kit: async () => reply });
  const kept = await ask(answer({ outputs: { board: PNG_DATA_URL, circuit: "{}", report: "mine", game: "<script>", files: null }, counts: { LED: 1 } }));
  assert.deepEqual(kept.outputs, { board: PNG_DATA_URL, circuit: "{}" });
  assert.deepEqual(kept.counts, { LED: 1 });
  for (const bad of [null, [], "text", 7]) await assert.rejects(ask(bad), /gave no answer/);
  for (const bad of [{ checks: null }, { checks: [] }, { checks: { leds: true } }, { report: undefined }, { outputs: "x" }, { outputs: { board: "https://example.com/board.png" } }, { outputs: { board: "data:text/html;base64,AAAA" } }, { outputs: { files: "data:text/html;base64,AAAA" } }, { outputs: { netlist: 3 } }]) {
    await assert.rejects(ask(answer(bad)), { code: "media-failed", message: /another shape/ }, JSON.stringify(bad));
  }
  await assert.rejects(ask({ api: 1 }, "contract"), /another shape/);
  await assert.rejects(ask({ api: 1, error: { code: "invalid-input", message: "too long" } }), { code: "invalid-input", message: "Circuit: too long" });
  await assert.rejects(ask({ api: 1, error: { code: "anything", message: "no" } }), { code: "media-failed" });
});

test("a failed check keeps a kit's archive off the files port, an open check keeps it available", async () => {
  const files = "data:application/zip;base64,UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==";
  for (const [kind, port] of [["circuit", "board"], ["case", "image"]]) {
    const ask = (ok) => askKit({ do: kind }, { kit: async () => answer({
      checks: { fit: { ok, why: "test" } }, outputs: { [port]: PNG_DATA_URL, files },
    }) });
    assert.deepEqual((await ask(false)).outputs, { [port]: PNG_DATA_URL });
    for (const ok of [true, null]) assert.equal((await ask(ok)).outputs.files, files);
    for (const invalid of ["false", 0, undefined]) await assert.rejects(ask(invalid), { code: "media-failed" });
  }
});

test("a function that never answers ends with its time, and with a stop", async () => {
  const signals = [], kit = (_, { signal }) => { signals.push(signal); return new Promise(() => {}); };
  await assert.rejects(askKit({ do: "circuit", code: "x" }, { kit, timeLimitMs: 30 }), { code: "media-failed", message: /took longer than/ });
  const stop = new AbortController(); setTimeout(() => stop.abort(), 20);
  await assert.rejects(askKit({ do: "circuit", code: "x" }, { kit, signal: stop.signal }), { name: "AbortError" });
  await assert.rejects(missingKit("circuit", { kit, signal: stop.signal }), { name: "AbortError" }, "a stop is no missing kit");
  assert.ok(signals.length >= 2 && signals.every((signal) => signal.aborted), "each was told to stop");
});

test("in a page, the whole step runs with a function as its kit", async (t) => {
  if (!await findChromium()) return t.skip("no chromium discoverable");
  await withBrowserWorkflow("Circuit in a page", async (evaluate) => {
    const run = (arg) => evaluate(async ({ graph, replies, board, withKit }) => {
      const { Workflow } = await import("./browser.mjs");
      let calls = 0;
      const circuitKit = async (job) => (job.do === "contract" ? { api: 1, text: "CONTRACT" } : job.do === "hello" ? { api: 1 } : { api: 1, checks: { leds: { ok: !/wrong/.test(job.code), why: "D1" } }, report: "said", outputs: { board } });
      const options = { apiKey: "test-key", ...(withKit && { circuitKit }), fetch: async () => Response.json({ choices: [{ message: { content: replies[calls++] } }], cost: 0.01 }) };
      try { const { nodes } = await Workflow.fromJSON(graph, options).run(); return { calls, out: nodes.lamp.out }; } catch (error) { return { calls, code: error.code, message: error.message }; }
    }, arg);
    const broken = CODE.replace("<board />", "<board />) // wrong\n"), mend = "```diff\n--- a/circuit.tsx\n+++ b/circuit.tsx\n@@ -1,1 +1,1 @@\n-export default () => (<board />) // wrong\n+export default () => (<board />) // right\n```";
    const done = await run({ graph, board: PNG_DATA_URL, withKit: true, replies: [LIST, broken, mend, THERE] });
    assert.match(done.out?.report ?? done.message, /^finished: all 1 checks passed in simulation/);
    assert.deepEqual([done.calls, done.out.board], [4, PNG_DATA_URL]);
    const without = await run({ graph, board: PNG_DATA_URL, replies: [] });
    assert.deepEqual([without.calls, without.code], [0, "missing-tool"]);
    assert.match(without.message, /A page gives it as the function circuitKit/);
  });
});

test("the kit's entry module for Node is in no page bundle", () => {
  const source = readFileSync(new URL("../src/circuit-host.mjs", import.meta.url), "utf8");
  assert.equal(source.match(/^import .*circuit-kit/m), null, "only asked for when a program has to be started");
});

test("a function that waits for its turn stops the clock, and only then", async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), ask = (kit, more) => askKit({ do: "circuit", code: "x" }, { kit, timeLimitMs: 300, ...more });
  const queued = await ask(async (job, { pause }) => { const go = pause(), again = pause(); await wait(450); go(); go(); await wait(200); again(); return answer(); });
  assert.equal(queued.report, "all good", "the time in the queue is not the time of the work, and a clock that is stopped twice needs both to go on");
  const late = (kit) => assert.rejects(ask(kit), { code: "media-failed", message: /the circuit kit took longer than/ });
  await late(async (job, { pause }) => { pause()(); await wait(900); return answer(); });
  await late(async (job, { pause }) => { await wait(200); const go = pause(); await wait(200); go(); await wait(600); return answer(); });
  const stopped = new AbortController(); setTimeout(() => stopped.abort(new Error("stopped by hand")), 100);
  await assert.rejects(ask((job, { pause }) => { pause(); return new Promise(() => {}); }, { signal: stopped.signal }), /stopped by hand/, "a stop works all the same");
});
