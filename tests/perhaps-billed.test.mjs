/** What a run may repeat, what it counts, and what it still knows after something was lost. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import test from "node:test";
import { neverSent } from "../src/client.mjs";
import { NanoClient, Workflow } from "../src/index.mjs";
import { resolveProviderMediaUrl } from "../src/content-url.mjs";
import { costFromHeaders, costFromJson } from "../src/cost.mjs";
import { decideRun } from "../src/decide.mjs";
import { downloadMedia } from "../src/media.mjs";

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const wire = (id, from, to) => { const [a, p] = from.split("."), [b, q] = to.split("."); return { id, from: { node: a, port: p }, to: { node: b, port: q } }; };
const LLM = { nodes: [{ id: "w", type: "llm", fields: { model: "m", prompt: "x" } }], links: [] };
const load = (graph, options) => Workflow.fromJSON(graph, { apiKey: "test-key", baseUrl: "https://stub.invalid", quiet: true, ...options });
const outcome = async (work) => { try { return { result: await work }; } catch (error) { return { error, result: error.result }; } };
const listen = (t, server) => new Promise((resolve) => {
  const sockets = new Set();
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); s.on("error", () => {}); });
  t.after(() => { for (const s of sockets) s.destroy(); server.close(); });
  server.listen(0, "127.0.0.1", () => resolve(server.address().port));
});

/* ---- when Lipsync may submit again ---- */

const lipsync = async (answer) => {
  let submits = 0;
  const fetch = async (url, init) => {
    if (init?.method !== "POST") return json({ data: { status: "COMPLETED", output: { video: { url: "https://cdn.invalid/v.mp4" } } } });
    return url.endsWith("/next") || ++submits === 1 ? answer(url) : json({ runId: "r", cost: 0.5 });
  };
  const graph = { nodes: [{ id: "i", type: "text", fields: { text: "https://cdn.invalid/i.png" } }, { id: "a", type: "text", fields: { text: "data:audio/wav;base64," + wav(20) } }, { id: "v", type: "lipsync", fields: { model: "m" } }],
    links: [wire("1", "i.text", "v.image"), wire("2", "a.text", "v.audio")] };
  const { error, result } = await outcome(load(graph, { fetch, pollIntervals: { video: 1 } }).run());
  return { submits, error, result };
};
function wav(seconds) {
  const data = 8000 * seconds, b = Buffer.alloc(44 + data, 0x80);
  b.write("RIFF", 0); b.writeUInt32LE(36 + data, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write("data", 36); b.writeUInt32LE(data, 40);
  return b.toString("base64");
}

test("Lipsync submits again only when a refusal names the longest length", async () => {
  for (const [message, submits] of [
    ["INVALID_AUDIO_DURATION: up to 10 seconds", 2], ["audio duration must be up to 9.5 seconds", 2],
    ["the payload is too large", 1], ["FUNCTION_PAYLOAD_TOO_LARGE", 1], ["MEDIA_INLINE limit", 1], ["over the ~4 MB limit", 1],
    ["the audio duration is too long", 1], ["video of up to 10 seconds", 1], ["cannot enlarge the face", 1],
  ]) {
    assert.equal((await lipsync(() => json({ error: message }, 400))).submits, submits, message);
  }
});

test("Lipsync does not submit again after a redirect, a price or a job id", async () => {
  const large = { error: "audio duration may be up to 10 seconds" };
  for (const [name, answer] of [
    ["redirect", (url) => (url.endsWith("/next") ? json(large, 400) : new Response(null, { status: 307, headers: { location: "/next" } }))],
    ["price", () => json({ ...large, x_nanogpt_pricing: { costUsd: 0.2 } }, 400)],
    ["job", () => json({ ...large, id: "job-7" }, 400)],
  ]) {
    const { submits, error, result } = await lipsync(answer);
    assert.equal(error?.code, "http", name);
    assert.equal(submits, 1, name + ": one submit");
    if (name === "job") assert.equal(result.nodes.v.runId, "job-7");
    if (name === "price") assert.deepEqual([result.costUsd, result.costExact], [0.2, true]);
  }
});

/* ---- what never left ---- */

test("a request counts as not sent whatever kept the connection from opening", () => {
  const cause = (props, message = "x") => ({ cause: Object.assign(new Error(message), props) });
  for (const e of [
    cause({ code: "ETIMEDOUT", syscall: "connect" }), cause({ code: "ECONNRESET" }, "Client network socket disconnected before secure TLS connection was established"),
    cause({ code: "ERR_TLS_CERT_ALTNAME_INVALID" }), cause({ code: "UND_ERR_ABORTED" }, "Proxy response (403) !== 200 when HTTP Tunneling"),
    { cause: Object.assign(new AggregateError([Object.assign(new Error("a"), { syscall: "connect" }), Object.assign(new Error("b"), { syscall: "connect" })]), { code: "ETIMEDOUT" }) },
  ]) assert.equal(neverSent(e), true, e.cause.message);
  for (const e of [cause({ code: "ECONNRESET", syscall: "read" }), cause({ code: "ETIMEDOUT", syscall: "read" }), cause({ code: "EPIPE" })]) assert.equal(neverSent(e), false);
});

test("a run stopped while it still connects has sent nothing, one stopped later may have been billed", async (t) => {
  const connected = Promise.withResolvers(), asked = Promise.withResolvers();
  // Accepts the connection and never answers the TLS handshake.
  const silent = await listen(t, createTcpServer((s) => { s.on("data", () => connected.resolve()); }));
  const slow = await listen(t, createServer(() => asked.resolve()));
  for (const [baseUrl, ready, exact] of [[`https://127.0.0.1:${silent}`, connected, true], [`http://127.0.0.1:${slow}`, asked, false]]) {
    const stop = new AbortController();
    const run = outcome(load(LLM, { baseUrl, fetch: globalThis.fetch }).run({}, { signal: stop.signal }));
    await ready.promise;
    stop.abort();
    const { error, result } = await run;
    assert.equal(error.code, "aborted");
    assert.equal(result.costExact, exact, baseUrl);
  }
});

test("the submit limit says whether anything was sent", async (t) => {
  const silent = await listen(t, createTcpServer(() => {}));
  const { error, result } = await outcome(load(LLM, { baseUrl: `https://127.0.0.1:${silent}`, fetch: globalThis.fetch, timeouts: { submit: 500 } }).run());
  assert.equal(result.errors[0].code, "timeout");
  assert.match(error.message, /nothing was sent/);
  assert.equal(result.costExact, true);
});

test("a TLS failure after a redirect still counts as perhaps billed", async () => {
  const fetch = async (url) => {
    if (!url.endsWith("/next")) return new Response(null, { status: 307, headers: { location: "/next" } });
    throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) });
  };
  assert.equal((await outcome(load(LLM, { fetch }).run())).result.costExact, false);
});

test("a stopped step does not follow a redirect, even with a fetch that ignores its signal", async () => {
  const stop = new AbortController(), urls = [];
  let answered;
  const fetch = async (url) => {
    urls.push(url);
    stop.abort();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    answered = true;
    return new Response(null, { status: 307, headers: { location: "/next" } });
  };
  await outcome(load(LLM, { fetch }).run({}, { signal: stop.signal }));
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  assert.equal(answered, true);
  assert.equal(urls.length, 1);
});

/* ---- downloads ---- */

/** A body that sends `parts`, one every few ms, and then goes on or falls silent. */
const trickle = (parts, end) => new Response(new ReadableStream({
  async start(c) { for (const p of parts) { c.enqueue(Uint8Array.of(p)); await new Promise((r) => { setTimeout(r, 60); }); } if (end) c.close(); },
}), { headers: { "content-type": "image/png" } });

test("a download may take long, but not be silent, and silence is not tried again", async () => {
  const slow = async () => trickle([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], true);
  assert.equal((await downloadMedia("https://cdn.invalid/a.png", { fetch: slow, idleMs: 400 })).bytes.length, 10);
  for (const silent of [() => trickle([1], false), () => new Promise(() => {})]) {
    let gets = 0;
    const fetch = async () => { gets++; return silent(); };
    await assert.rejects(downloadMedia("https://cdn.invalid/a.png?sig=s3cret", { fetch, idleMs: 200 }), (e) => {
      assert.equal(e.code, "download");
      assert.equal(e.url, "https://cdn.invalid/a.png?sig=s3cret");
      assert.doesNotMatch(e.message, /s3cret/);
      return true;
    });
    await assert.rejects(resolveProviderMediaUrl("/v1/media/content?id=a&sig=s3cret", { baseUrl: "https://stub.invalid", fetch, idleMs: 200 }), (e) => {
      assert.deepEqual([e.code, e.url], ["download", "https://stub.invalid/v1/media/content?id=a&sig=s3cret"]);
      assert.doesNotMatch(e.message, /s3cret/);
      return true;
    });
    assert.equal(gets, 2);
  }
});

test("without a key, a content download sends neither key header nor payment header", async () => {
  let headers;
  const client = new NanoClient({ payment: async () => {}, baseUrl: "https://stub.invalid", fetch: async (_url, init) => { headers = init.headers; return trickle([1], true); } });
  await client.resolveContentUrl("/v1/media/content?id=a");
  assert.deepEqual(Object.keys(headers), ["User-Agent"]);
});

/* ---- x402 ---- */

const invoice = (more = {}) => {
  const accepted = { scheme: "nano", network: "nano-mainnet", amount: "1000000", payTo: "nano_1test", paymentId: "pay_1", expiresAt: new Date(Date.now() + 60_000).toISOString(),
    statusUrl: "https://stub.invalid/api/x402/status/pay_1", completeUrl: "https://stub.invalid/api/x402/complete/pay_1", ...more };
  return json({ error: "pay", payment: { ...accepted, accepted: [accepted] } }, 402);
};
const payRun = async (quote, complete) => {
  const seen = { asked: 0, paid: 0, posts: 0 };
  const fetch = async (url) => { if (url.includes("/complete/")) { seen.asked++; return complete(); } seen.posts++; return quote(); };
  const { error, result } = await outcome(load(LLM, { apiKey: null, payment: async () => { seen.paid++; }, fetch, pollIntervals: { x402: 20 }, maxPollFailures: 2 }).run());
  return { ...seen, error, result };
};

test("x402: a failing completion call is asked again until the invoice ends", async () => {
  const lost = () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); };
  for (const complete of [() => json({}, 500), () => json({}, 409), lost]) {
    const r = await payRun(() => invoice({ expiresAt: new Date(Date.now() + 1500).toISOString() }), complete);
    assert.equal(r.result.errors[0].code, "x402");
    assert.equal(r.result.errors[0].paymentId, "pay_1");
    assert.ok(r.asked > 5, `asked ${r.asked} times`);
    assert.deepEqual([r.paid, r.posts, r.result.costExact], [1, 1, false]);
  }
});

test("x402: nobody pays for an answer that could not be collected", async () => {
  for (const completeUrl of ["http://", "ftp://stub.invalid/x", "javascript:0", 7, "https://user:pw@stub.invalid/x"]) {
    const r = await payRun(() => invoice({ completeUrl }), () => json({}));
    assert.deepEqual([r.result.errors[0].code, r.paid, r.asked, r.result.costExact], ["x402", 0, 0, true], String(completeUrl));
  }
  const r = await payRun(() => invoice({ statusUrl: "http://" }), () => json({ choices: [{ message: { content: "ok" } }], cost: 0.1 }));
  assert.equal(r.error, undefined, "a status link that nobody can open does not matter");
  assert.equal(r.result.payments[0].statusUrl, null);
});

/* ---- values ---- */

test("figures that are no numbers are unknown", () => {
  const headers = new Headers({ "x-remaining-balance": "Infinity" });
  assert.equal(costFromHeaders({ headers }).balance, null);
  assert.deepEqual(costFromJson({ cost: Infinity, remainingBalance: Infinity, x_nanogpt_pricing: { remainingBalance: NaN } }), { usd: null, balance: null });
});

test("the library trims the key and the base URL, and refuses a base URL before the run", async () => {
  const seen = [];
  const fetch = async (url, init) => { seen.push([url, init.headers.Authorization]); return json({ choices: [{ message: { content: "ok" } }] }); };
  await load(LLM, { fetch, apiKey: " test-key \n", baseUrl: "  https://stub.invalid/ \n" }).run();
  assert.deepEqual(seen, [["https://stub.invalid/api/v1/chat/completions", "Bearer test-key"]]);
  for (const baseUrl of ["ftp://s3cret.invalid", "s3cret", "https:s3cret", "https://user:s3cret@stub.invalid"]) {
    const { error, result } = await outcome(load(LLM, { fetch, baseUrl }).run());
    assert.equal(error.code, "invalid-setting", baseUrl);
    assert.equal(result, undefined);
    assert.doesNotMatch(error.message, /s3cret/);
  }
  assert.equal(seen.length, 1);
  const text = await load({ nodes: [{ id: "t", type: "text", fields: { text: "hi" } }], links: [] }, { baseUrl: "nowhere" }).run();
  assert.equal(text.costUsd, 0, "a run that asks the provider nothing does not need the address");
});

test("a stored time limit that cannot be read is unset when its wire brings nothing", async () => {
  const fetch = async (_url, init) => (/"bad"/.test(init.body) ? json({}, 404) : json({ choices: [{ message: { content: "ok" } }], cost: 0 }));
  const { result, error } = await outcome(load({
    nodes: [{ id: "x", type: "llm", fields: { model: "bad", prompt: "x", onError: "skip" } }, { id: "t", type: "text", fields: { text: "hi" } }, { id: "w", type: "llm", fields: { model: "m", timeoutMs: "soon" } }],
    links: [wire("1", "x.text", "w.timeoutMs"), wire("2", "t.text", "w.prompt")],
  }, { fetch }).run());
  assert.equal(error, undefined);
  assert.equal(result.nodes.w.status, "done");
});

test("Decide refuses an answer that lacks what its mode reads", async () => {
  const ask = (fields, answer, imgs = []) => decideRun({ question: "ok?", ...fields }, "m", "x", imgs, { maxDimension: 512, maxEncodedBytes: 1000 }, async () => ({ answers: { answer } }), async (u) => u);
  const labels = { mode: "choose", options: "a\nb" }, score = { mode: "score" }, yes = { mode: "yesno" };
  for (const [fields, answer, imgs] of [
    [yes, { type: "noul" }], [yes, { type: "noul", noul: "maybe" }], [yes, { type: "noul", noul: null }], [yes, ["noul"]], [yes, "yes"], [yes, null],
    [labels, { type: "choice" }], [labels, { type: "choice", choice: "" }], [score, { type: "score" }], [score, { type: "score", score: {} }],
    [{ mode: "pick" }, { type: "choice", choice: "image_1", probabilities: {} }, ["data:,a", "data:,b"]], [{ mode: "pick" }, { type: "choice", probabilities: "all" }, ["data:,a", "data:,b"]],
  ]) await assert.rejects(ask(fields, answer, imgs), { code: "empty-result" }, JSON.stringify([fields, answer]));
  await assert.rejects(ask({ ...yes, branch: true }, "yes"), { code: "decide-branch" });
  assert.equal((await ask(score, { type: "score", score: 0 })).text, "1", "zero is an answer");
  assert.equal((await ask(yes, { type: "noul", noul: 0 })).text, "no");
});
