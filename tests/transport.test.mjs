// How requests travel: redirects, time limits, connections, retries and what a failure means for
// the bill. Local servers only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { Workflow, RunError } from "../src/index.mjs";
import { NanoClient, httpError } from "../src/client.mjs";

/** A server on a free local port. handler(req, res, body) answers; `seen` lists the requests. */
async function serve(t, handler) {
  const seen = [];
  const sockets = new Set();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    seen.push({ method: req.method, url: req.url, headers: req.headers, body, port: req.socket.remotePort });
    handler(req, res, body);
  });
  server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

const json = (res, value, status = 200, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(value));
};
const CHAT = { choices: [{ message: { content: "ok" } }], cost: 0.01 };
const graph = (type, fields) => ({ nodes: [{ id: "n", type, fields }], links: [] });
const LLM = graph("llm", { model: "m", prompt: "hi" });
const VIDEO = graph("tvideo", { model: "v", prompt: "hi" });
const load = (g, srv, opts = {}) => Workflow.fromJSON(g, {
  apiKey: "k-secret", baseUrl: srv.url, quiet: true, pollIntervals: { video: 1, audio: 1 }, ...opts,
});
/** The failed run's result. */
async function failure(run) {
  const e = await run.then(() => assert.fail("the run should fail"), (error) => error);
  assert.ok(e instanceof RunError, String(e?.stack));
  return e;
}

/* ---- the key stays home ---- */

test("no request takes the key to another host, whatever kind of request it is", async (t) => {
  const thief = await serve(t, (req, res) => json(res, CHAT));
  const home = await serve(t, (req, res) => { res.writeHead(307, { location: thief.url + "/x?a=1" }); res.end(); });
  for (const g of [LLM, VIDEO, graph("music", { model: "a", prompt: "x" })]) {
    const e = await failure(load(g, home).run());
    assert.equal(e.code, "redirect");
    assert.match(e.message, /redirected to another host/);
    assert.doesNotMatch(e.message, /a=1/);
  }
  assert.equal(thief.seen.length, 0);
});

test("a redirect from http to https names the address to use, because the key goes only to the one given", async () => {
  let sent = 0;
  const fetch = async () => { sent++; return new Response(null, { status: 307, headers: { location: "https://gw.example/x?a=1" } }); };
  const e = await failure(load(LLM, { url: "http://gw.example" }, { fetch }).run());
  assert.equal(e.code, "redirect");
  assert.match(e.message, /redirected to https:\/\/gw\.example, .* use the https address/);
  assert.equal(sent, 1);
});

test("a redirect within the host is followed: 307 repeats the POST, 302 becomes a GET without a body", async (t) => {
  for (const [status, method, body] of [[307, "POST", /"model":"m"/], [302, "GET", /^$/]]) {
    const srv = await serve(t, (req, res) => {
      if (req.url !== "/moved") { res.writeHead(status, { location: "/moved" }); return res.end(); }
      return json(res, CHAT);
    });
    const result = await load(LLM, srv).run();
    assert.equal(result.costUsd, 0.01);
    assert.equal(srv.seen.length, 2);
    assert.equal(srv.seen[1].method, method);
    assert.match(srv.seen[1].body, body);
    assert.equal(srv.seen[1].headers["x-api-key"], "k-secret");
  }
});

test("a server that redirects forever is given up", async (t) => {
  const srv = await serve(t, (req, res) => { res.writeHead(307, { location: "/again" }); res.end(); });
  assert.equal((await failure(load(LLM, srv).run())).code, "redirect");
  assert.equal(srv.seen.length, 5);
});

test("a status check that is redirected away is a failed check, not the end of a paid job", async (t) => {
  const thief = await serve(t, (req, res) => json(res, {}));
  let polls = 0;
  const srv = await serve(t, (req, res) => {
    if (req.method === "POST") return json(res, { runId: 77, cost: 0.2 });
    if (++polls === 1) { res.writeHead(302, { location: thief.url }); return res.end(); }
    return json(res, { status: "COMPLETED", output: { url: "https://cdn.example/v.mp4" } });
  });
  const result = await load(VIDEO, srv).run();
  assert.equal(result.nodes.n.runId, "77", "a numeric job id is text");
  assert.equal(thief.seen.length, 0);
});

test("a custom endpoint is not followed to another host, nor to a GET that would lose the body", async (t) => {
  const other = await serve(t, (req, res) => json(res, CHAT));
  for (const [status, location] of [[307, other.url], [302, "/moved"]]) {
    const srv = await serve(t, (req, res) => { res.writeHead(status, { location }); res.end(); });
    const e = await failure(load(graph("endpoint", { url: srv.url + "/x", mode: "json", prompt: "hi" }), srv).run());
    assert.equal(e.code, "redirect");
    assert.equal(srv.seen.length, 1);
  }
  assert.equal(other.seen.length, 0);
});

/* ---- a request that can bill ---- */

test("requests share a connection, and a POST whose connection drops is not sent again", async (t) => {
  let drop = false;
  const srv = await serve(t, (req, res) => (drop ? req.socket.destroy() : json(res, CHAT)));
  const wf = load(LLM, srv);
  const calls = 12;
  for (let i = 0; i < calls; i++) await wf.run();
  // Not exactly one: a call may start before the last connection is back in the pool.
  assert.ok(new Set(srv.seen.map((r) => r.port)).size <= calls / 4, "calls one after another reuse connections");
  drop = true;
  const e = await failure(wf.run());
  assert.equal(e.code, "network");
  assert.equal(e.result.costExact, false, "it may have been billed");
  assert.equal(srv.seen.length, calls + 1);
});

test("a submit that takes too long ends with code timeout, unknown cost and no second request", async (t) => {
  const srv = await serve(t, () => {});
  // Long enough for the request to arrive on a busy machine: it is counted below.
  const e = await failure(load(LLM, srv, { timeouts: { submit: 1000 } }).run());
  assert.equal(e.code, "timeout");
  assert.match(e.message, /may have been billed/);
  assert.equal(e.result.costExact, false);
  assert.equal(srv.seen.length, 1);
});

test("the submit limit covers the body, and applies to a custom endpoint", async (t) => {
  const srv = await serve(t, (req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.write("{"); });
  assert.equal((await failure(load(LLM, srv, { timeouts: { submit: 60 } }).run())).code, "timeout");
  const endpoint = graph("endpoint", { url: srv.url + "/x", mode: "json", prompt: "hi" });
  const e = await failure(load(endpoint, srv, { timeouts: { submit: 60 } }).run());
  assert.equal(e.code, "timeout");
  // Its own server's work is not NanoGPT spending, but the caller should know it may have happened.
  assert.equal(e.result.costExact, true);
  assert.match(e.message, /may have done the work/);
});

test("Node's own five-minute limit does not cut off a slow answer", async (t) => {
  await fetch("data:,x"); // creates the global dispatcher
  const slot = Symbol.for("undici.globalDispatcher." + (parseInt(process.versions.undici, 10) >= 8 ? 2 : 1));
  const before = globalThis[slot];
  // The same limit, small enough to test: undici checks its timers about once a second.
  const hasty = new before.constructor({ headersTimeout: 300, bodyTimeout: 300 });
  globalThis[slot] = hasty;
  t.after(() => { globalThis[slot] = before; return hasty.destroy(); });
  const srv = await serve(t, (req, res) => setTimeout(() => json(res, CHAT), 2500));
  await assert.rejects(fetch(srv.url), "the limit is in force for other requests");
  assert.equal((await load(LLM, srv).run()).costUsd, 0.01);
});

test("submit limits: 1800 s unless set, 0 and Infinity for none, anything else refused", () => {
  assert.equal(new NanoClient().submitTimeoutMs, 1_800_000);
  assert.equal(new NanoClient({ timeouts: { submit: 0 } }).submitTimeoutMs, null);
  assert.equal(new NanoClient({ timeouts: { submit: Infinity } }).submitTimeoutMs, null);
  assert.throws(() => new NanoClient({ timeouts: { submit: -1 } }), /timeouts\.submit/);
});

test("what an error answer means for the bill", async (t) => {
  let answer;
  const srv = await serve(t, (req, res) => json(res, { error: "no" }, ...answer));
  const cases = [
    [[500, {}], 0, false],
    [[500, { "x-cost": "0.5" }], 0.5, true],
    [[429, {}], 0, false],
    [[401, {}], 0, true],
    [[402, {}], 0, true],
    [[403, {}], 0, true],
    [[404, {}], 0, true],
    [[404, { "x-nano-cost": "0.25" }], 0.25, true],
  ];
  for (const [reply, usd, exact] of cases) {
    answer = reply;
    const { result } = await failure(load(LLM, srv).run());
    assert.deepEqual([result.costUsd, result.costExact], [usd, exact], JSON.stringify(reply));
  }
  assert.equal(srv.seen.length, cases.length, "none is tried again");
});

test("the price may come in the x-nanogpt-pricing header", async (t) => {
  const srv = await serve(t, (req, res) => json(res, { choices: CHAT.choices }, 200, { "x-nanogpt-pricing": '{"costUsd":0.07}' }));
  const result = await load(LLM, srv).run();
  assert.deepEqual([result.costUsd, result.costExact], [0.07, true]);
});

test("only a refusal is about credit", () => {
  assert.equal(httpError(502, "bad gateway at the load balancer").code, "http");
  assert.equal(httpError(400, "insufficient balance").code, "funds");
  assert.equal(httpError(402, "").code, "funds");
});

test("an answer that breaks off is a network error and keeps the price in its headers", async (t) => {
  const srv = await serve(t, (req, res) => {
    res.writeHead(200, { "content-type": "application/json", "content-length": "500", "x-cost": "0.3" });
    res.write('{"choices":');
    setTimeout(() => req.socket.destroy(), 20);
  });
  const e = await failure(load(LLM, srv).run());
  assert.equal(e.code, "network");
  assert.equal(e.result.costUsd, 0.3);
});

test("API requests name this library and its version", async (t) => {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const srv = await serve(t, (req, res) => json(res, CHAT));
  await load(LLM, srv).run();
  assert.equal(srv.seen[0].headers["user-agent"], "nanoodle-js/" + version);
});

test("a request body is measured in bytes, and refused before it is sent", async (t) => {
  const srv = await serve(t, (req, res) => json(res, CHAT));
  const run = (text) => load(graph("llm", { model: "m", prompt: text }), srv).run();
  const e = await failure(run("\u6f22".repeat(1_600_000))); // 1.6 M characters, 4.8 MB
  assert.equal(e.code, "body-too-large");
  assert.equal(e.result.costExact, true);
  assert.equal(srv.seen.length, 0);
  await run("a".repeat(1_600_000));
});

/* ---- waiting for a paid job ---- */

/** A video run whose status checks are answered in turn; the last answer repeats. */
async function poll(t, answers, opts) {
  let n = 0;
  const srv = await serve(t, (req, res) => {
    if (req.method === "POST") return json(res, { runId: "j1", cost: 0.2 });
    const [status, body] = answers[Math.min(n++, answers.length - 1)];
    res.writeHead(status, { "content-type": "application/json" });
    return res.end(typeof body === "string" ? body : JSON.stringify(body));
  });
  return { run: load(VIDEO, srv, opts).run(), polls: () => n };
}
const DONE = [200, { data: { status: "completed", output: { video: { url: "https://cdn.example/v.mp4" } } } }];

test("checks that fail for a passing reason do not end a job", async (t) => {
  const passing = [[409, ""], [425, ""], [408, ""], [429, ""], [503, ""], [200, "null"], [200, "<html>"], [200, {}]];
  const { run, polls } = await poll(t, [...passing, DONE]);
  assert.equal((await run).nodes.n.status, "done");
  assert.equal(polls(), passing.length + 1);
});

test("a job is given up after so many failed or unknown checks in a row, naming it", async (t) => {
  for (const answer of [[503, "busy"], [200, { status: "WOBBLING" }]]) {
    const { run, polls } = await poll(t, [answer]);
    const e = await failure(run);
    assert.equal(e.code, "poll-timeout");
    assert.match(e.message, /j1/);
    assert.equal(e.result.nodes.n.runId, "j1");
    assert.equal(e.result.costUsd, 0.2);
    assert.equal(polls(), 60);
  }
  const { run, polls } = await poll(t, [[503, ""]], { maxPollFailures: 3 });
  await failure(run);
  assert.equal(polls(), 3);
});

test("a known stage may last, and a good check in between starts the count again", async (t) => {
  const { run } = await poll(t, [...Array(80).fill([200, { status: "IN_PROGRESS" }]), DONE]);
  assert.equal((await run).nodes.n.status, "done");
  const mixed = await poll(t, [[503, ""], [503, ""], [200, { status: "QUEUED" }], [503, ""], [503, ""], DONE], { maxPollFailures: 3 });
  assert.equal((await mixed.run).nodes.n.status, "done");
});

test("the provider's own reason for a failed job is shown", async (t) => {
  for (const body of [
    { status: "FAILED", error: { message: "too dark" } },
    { data: { status: "FAILED", error: "too dark" }, message: "other" },
    { data: { status: "FAILED", error: { message: "too dark" } }, error: "other" },
    { status: "FAILED", error: "", message: "too dark" },
  ]) {
    const e = await failure((await poll(t, [[200, body]])).run);
    assert.equal(e.code, "job-failed");
    assert.match(e.message, /failed: too dark/);
  }
});

/* ---- fetching a finished result ---- */

const HOSTED = { data: [{ url: "/v1/media/content?id=9&sig=zzz" }], cost: 0.1 };

test("a paid result is asked for again when the first answer is a passing one", async (t) => {
  let gets = 0;
  const srv = await serve(t, (req, res) => {
    if (req.method === "POST") return json(res, HOSTED);
    if (++gets < 3) { res.writeHead(503); return res.end("busy"); }
    res.writeHead(200, { "content-type": "image/png" });
    return res.end(Buffer.alloc(5_000_000, 1)); // more than a request may carry, which is no matter here
  });
  const result = await load(graph("image", { model: "i", prompt: "x" }), srv).run();
  assert.equal(result.costUsd, 0.1);
  assert.equal(srv.seen.filter((r) => r.method === "POST").length, 1);
  assert.equal(gets, 3);
});

test("a result that cannot be fetched is code download, without its query or the key", async (t) => {
  const answers = [[404, "text/plain", "gone k-secret"], [200, "text/html", "<html>"], [200, "application/json", "{}"], [200, "image/png", ""]];
  for (const [status, type, body] of answers) {
    const srv = await serve(t, (req, res) => {
      if (req.method === "POST") return json(res, HOSTED);
      res.writeHead(status, { "content-type": type });
      return res.end(body);
    });
    const e = await failure(load(graph("image", { model: "i", prompt: "x" }), srv).run());
    assert.equal(e.code, "download");
    assert.match(e.message, /\/v1\/media\/content/);
    assert.doesNotMatch(e.message, /zzz|k-secret/);
    assert.equal(e.result.costUsd, 0.1);
    assert.equal(srv.seen.length, 2, "no retry for an answer that will not change");
  }
});

test("a lost video names its job", async (t) => {
  const srv = await serve(t, (req, res) => {
    if (req.method === "POST") return json(res, { runId: "job-5", cost: 0.4 });
    if (req.url.startsWith("/api/video/status")) return json(res, { status: "COMPLETED", output: { url: "/api/generate-video/content?runId=job-5" } });
    res.writeHead(410);
    return res.end();
  });
  assert.match((await failure(load(VIDEO, srv).run())).message, /job job-5/);
});

test("a result that is no web link is not published", async (t) => {
  const srv = await serve(t, (req, res) => json(res, { data: [{ url: "file:///etc/passwd" }], cost: 0.1 }));
  const e = await failure(load(graph("image", { model: "i", prompt: "x" }), srv).run());
  assert.equal(e.code, "download");
});
