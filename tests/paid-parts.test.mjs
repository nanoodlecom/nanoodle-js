// Parts of a long text or recording: what is paid for is used, never bought twice and never given to two takes. The
// shared cases show it for the command line, one run after another.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { PaidParts, PartsFolder, Workflow } from "../src/index.mjs";
import { inParts } from "../src/paid-parts.mjs";
import { encodeWavMono } from "../src/local-media.mjs";

const THREE = "One two three four. Five six seven. Eight nine ten.";
const catalog = { audio: [{ id: "m1", supported_parameters: { max_chars: 20, voices: ["nova", "echo"] } }] };
const speech = { nodes: [{ id: "s", type: "tts", name: "Voice", fields: { model: "m1", prompt: THREE } }], links: [] };
const wav = (level) => new Response(encodeWavMono(new Float32Array(800).fill(level), 8000), { headers: { "content-type": "audio/wav", "x-cost": "0.01" } });
const levels = async (result) => {
  const bytes = await result.get("s").bytes(), dv = new DataView(bytes.buffer, bytes.byteOffset);
  return Array.from({ length: (bytes.length - 44) / 1600 }, (_, i) => Math.round(dv.getInt16(44 + i * 1600 + 800, true) / 327.67) / 100);
};
/** A provider that numbers its answers: the sound of request k has the level k / 100. `answer(k, input, init)` can replace one. */
function provider(answer = () => undefined) {
  const sent = [];
  const fetch = async (url, init = {}) => {
    if (init.method !== "POST") return answer(null, String(url), init);
    const { input } = JSON.parse(init.body), k = sent.push(input);
    return (await answer(k, input, init)) ?? wav(k / 100);
  };
  return { sent, fetch };
}
const workflow = (fetch, options) => Workflow.fromJSON(speech, { apiKey: "test-key", quiet: true, catalog, fetch, pollIntervals: { audio: 1 }, ...options });
const folder = async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nanoodle-parts-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "parts");
};
const broken = () => new Response('{"error":"broken"}', { status: 500, headers: { "content-type": "application/json" } });
const settled = async (parts) => { while (parts.sending) await new Promise((done) => setTimeout(done, 5)); await new Promise((done) => setTimeout(done, 50)); };

test("the next run of a workflow sends only the parts that are missing", async () => {
  const { sent, fetch } = provider((k) => (k === 2 ? broken() : undefined)), wf = workflow(fetch);
  await assert.rejects(wf.run(), (e) => e.result.costUsd === 0.01 && /broken.*Part 2 of 3 failed\. Run this step again: it sends only the parts that are missing\./.test(e.message));
  assert.deepEqual(await levels(await wf.run()), [0.01, 0.03, 0.04]);
  assert.deepEqual(sent.map((text) => text.slice(0, 4)), ["One ", "Five", "Five", "Eigh"]);
  assert.equal(sent.length, 4);
  await wf.run();
  assert.equal(sent.length, 7, "a finished sound is not used again");
});

test("runs at the same time never share the parts of a sound, and each gets a complete one", async () => {
  const { sent, fetch } = provider(), wf = workflow(fetch);
  const results = await Promise.all((await Promise.all([wf.run(), wf.run()])).map(levels));
  assert.equal(sent.length, 6);
  assert.equal(new Set(results.flat()).size, 6);
});

test("two runs that failed leave a part each, and each is used once", async () => {
  let fails = true;
  const { sent, fetch } = provider((k, input) => (fails && input.startsWith("Five") ? broken() : undefined)), wf = workflow(fetch);
  await Promise.allSettled([wf.run(), wf.run()]);
  assert.equal(sent.length, 4);
  fails = false;
  const results = await Promise.all([await wf.run(), await wf.run()].map(levels));
  assert.equal(sent.length, 8);
  assert.equal(new Set(results.flat()).size, 6);
});

test("other settings, another step and another provider have parts of their own", async () => {
  const parts = new PaidParts(), { sent, fetch } = provider((k) => (k % 2 ? undefined : broken()));
  for (const [settings, options] of [[{}, {}], [{ "s.voice": "echo" }, {}], [{}, { baseUrl: "https://other.example" }]]) {
    await assert.rejects(workflow(fetch, { parts, ...options }).run({}, { settings }));
  }
  assert.deepEqual(sent.map((text) => text.slice(0, 4)), Array(3).fill(["One ", "Five"]).flat());
});

test("a stopped run ends at once, and the answer that comes later is kept", async () => {
  let release;
  const held = new Promise((done) => { release = done; }), stop = new AbortController(), parts = new PaidParts();
  const { sent, fetch } = provider(async (k) => { if (k === 2) { stop.abort(); await held; } }), wf = workflow(fetch, { parts });
  await assert.rejects(wf.run({}, { signal: stop.signal }), { code: "aborted" });
  assert.equal(parts.sending, 1);
  assert.equal(parts.left, true);
  release();
  await settled(parts);
  assert.deepEqual(await levels(await wf.run()), [0.01, 0.02, 0.03]);
  assert.equal(sent.length, 3);
});

test("a run that starts while that answer is on its way waits for it", async () => {
  let release;
  const held = new Promise((done) => { release = done; }), stop = new AbortController();
  const { sent, fetch } = provider(async (k) => { if (k === 2) { stop.abort(); await held; } }), wf = workflow(fetch);
  await assert.rejects(wf.run({}, { signal: stop.signal }), { code: "aborted" });
  const next = wf.run();
  release();
  assert.deepEqual(await levels(await next), [0.01, 0.02, 0.03]);
  assert.equal(sent.length, 3);
});

test("a stop ends the request at once when each one is paid on its own", async () => {
  const stop = new AbortController(), parts = new PaidParts();
  const { fetch } = provider((k, input, init) => (k === 2 ? new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason));
    stop.abort();
  }) : undefined));
  await assert.rejects(workflow(fetch, { parts, apiKey: null, payment: async () => {} }).run({}, { signal: stop.signal }));
  await settled(parts);
  assert.equal(parts.sending, 0);
});

test("a job is asked for again after a stop, and sent again only when it failed", async () => {
  for (const [ending, requests] of [[() => Response.json({ status: "failed", error: "no luck" }), 4], [() => Response.json({ status: "completed", audioUrl: "https://files.example/2.wav" }), 3]]) {
    let checks = 0, stop = new AbortController();
    const { sent, fetch } = provider((k, what) => {
      if (what.startsWith("https://files.example")) return wav(0.5);
      if (k === null) { if (++checks === 1) { stop.abort(); return Response.json({ status: "pending" }); } return ending(); }
      return k === 2 ? Response.json({ runId: "r2", status: "pending", cost: 0.01 }, { status: 202 }) : undefined;
    });
    const wf = workflow(fetch);
    await assert.rejects(wf.run({}, { signal: stop.signal }), (e) => e.code === "aborted" && e.result.nodes.s.runId === "r2");
    const again = await wf.run().catch(() => wf.run());
    assert.equal(sent.length, requests);
    assert.equal((await levels(again)).length, 3);
  }
});

for (const status of [404, 410]) test(`a part whose job is gone (${status}) is sent again`, async () => {
  const take = [], send = async (i, io) => { take.push(io.resume?.runId ?? "sent"); if (io.resume) throw Object.assign(new Error("gone"), { status }); if (take.length === 1) { io.onRunId("r1"); throw new Error("lost"); } return "ok"; };
  const store = new PaidParts(), go = () => inParts({ store, name: "a", count: 1, send, finish: async ([answer]) => answer });
  await assert.rejects(go(), /lost/);
  await assert.rejects(go(), /gone/);
  assert.equal(await go(), "ok");
  assert.deepEqual(take, ["sent", "r1", "sent"]);
});

test("two runs of a recording at the same time buy its parts once", async () => {
  let sent = 0, runs = 0, allCame;
  const all = new Promise((done) => { allCame = done; });
  const parts = new (class extends PaidParts { open(...take) { if (++runs === 2) allCame(); return super.open(...take); } })();
  // No answer comes before both runs have cut the recording, however long that takes one of them.
  const fetch = async () => { const text = `part ${++sent}`; await all; return new Response(JSON.stringify({ text }), { headers: { "content-type": "application/json", "x-cost": "0.01" } }); };
  const graph = { nodes: [{ id: "a", type: "aupload", fields: {} }, { id: "t", type: "transcribe", name: "Words", fields: { model: "m1" } }], links: [{ from: { node: "a", port: "audio" }, to: { node: "t", port: "audio" } }] };
  const wf = Workflow.fromJSON(graph, { apiKey: "test-key", quiet: true, catalog: { audio: [{ id: "m1" }] }, fetch, parts }), audio = encodeWavMono(new Float32Array(150 * 16000), 16000);
  const texts = (await Promise.all([wf.run({ a: audio }), wf.run({ a: audio })])).map((result) => result.get("Words"));
  assert.deepEqual(texts, ["part 1 part 2", "part 1 part 2"]);
  assert.equal(sent, 2);
});

test("shared parts are bought once by runs at the same time", async () => {
  const store = new PaidParts();
  let sent = 0;
  const go = () => inParts({ store, name: "a", shared: true, count: 3, send: async (i) => { sent++; await null; return i; }, finish: async (all) => all });
  assert.deepEqual(await Promise.all([go(), go(), go()]), [[0, 1, 2], [0, 1, 2], [0, 1, 2]]);
  assert.equal(sent, 3);
});

test("a sound that cannot be read ends the purchase, and the step says what is read out", async () => {
  const { sent, fetch } = provider((k, what) => (k === null ? new Response("no", { status: 403 }) : k === 2 ? Response.json({ url: "https://files.example/2.wav", cost: 0.01 }) : undefined));
  const result = await workflow(fetch).run();
  assert.equal(sent.length, 2);
  assert.deepEqual(await levels(result), [0.01]);
  assert.match(result.warnings.find(({ code }) => code === "text-cut").message, /only the first 19 of 51 characters/);
});

test("a folder keeps the parts for the next process, and is gone when they are used", async (t) => {
  const dir = await folder(t), first = provider((k) => (k === 2 ? broken() : undefined)), second = provider();
  await assert.rejects(workflow(first.fetch, { parts: new PartsFolder(dir) }).run());
  const [take] = await readdir(dir);
  assert.deepEqual(await readdir(join(dir, take)), ["part-1.json"]);
  assert.equal(JSON.stringify(await readFile(join(dir, take, "part-1.json"), "utf8")).includes("test-key"), false);
  assert.deepEqual(await levels(await workflow(second.fetch, { parts: new PartsFolder(dir) }).run()), [0.01, 0.01, 0.02]);
  assert.equal(second.sent.length, 2);
  await assert.rejects(readdir(dir), { code: "ENOENT" });
  await assert.rejects(workflow(async () => broken(), { parts: new PartsFolder(dir) }).run());
  await assert.rejects(readdir(dir), { code: "ENOENT" }, "nothing was paid for, so nothing is kept");
});

test("a take of a process that is at work is left alone, and one of a process that is gone is used", async (t) => {
  const dir = await folder(t), first = provider((k) => (k === 2 ? broken() : undefined));
  await assert.rejects(workflow(first.fetch, { parts: new PartsFolder(dir) }).run());
  const [take] = await readdir(dir), lock = join(dir, take, "running");
  const locked = async (pid, host, age) => { await writeFile(lock, JSON.stringify({ pid, host })); const at = new Date(Date.now() - age); await utimes(lock, at, at); };
  const sent = async () => { const { sent, fetch } = provider(); await workflow(fetch, { parts: new PartsFolder(dir) }).run(); return sent.length; };
  await locked(process.ppid, hostname(), 0);
  assert.equal(await sent(), 3);
  await locked(1, "elsewhere", 0);
  assert.equal(await sent(), 3);
  await locked(1, "elsewhere", 60_000);
  assert.equal(await sent(), 2);
});

test("a part that was cut off on disk is sent again", async (t) => {
  const dir = await folder(t), first = provider((k) => (k === 3 ? broken() : undefined)), second = provider();
  await assert.rejects(workflow(first.fetch, { parts: new PartsFolder(dir) }).run());
  const [take] = await readdir(dir);
  await writeFile(join(dir, take, "part-2.json"), '{"answer":"data:audio/wav;ba');
  await workflow(second.fetch, { parts: new PartsFolder(dir) }).run();
  assert.deepEqual(second.sent.map((text) => text.slice(0, 4)), ["Five", "Eigh"]);
});

test("without a folder to write in, the run goes on and the parts are in memory", { skip: process.getuid?.() === 0 }, async (t) => {
  const dir = await folder(t), failures = [];
  await mkdir(dir);
  await chmod(dir, 0o500);
  const { sent, fetch } = provider((k) => (k === 2 ? broken() : undefined)), wf = workflow(fetch, { parts: new PartsFolder(dir, { onFailure: (e) => failures.push(e.code) }) });
  await assert.rejects(wf.run());
  await wf.run();
  assert.equal(sent.length, 4);
  assert.deepEqual(failures, ["EACCES"]);
});
