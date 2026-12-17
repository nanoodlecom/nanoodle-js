/**
 * A connection failure names the host, the reason and, where the system code
 * tells, whether the request could have arrived. Node's fetch reports all of
 * them as TypeError("fetch failed") with the reason on `cause`, so a run used to
 * fail with just "fetch failed". Fully offline: an injected fetch throws.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { Workflow, NanoClient, RunError } from "../src/index.mjs";
import { networkError } from "../src/client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const LLM = {
  nodes: [{ id: "n1", type: "llm", name: "Writer", fields: { model: "m", prompt: "hi" } }],
  links: [],
};

function failingFetch(code, message = "boom") {
  return async () => {
    const cause = Object.assign(new Error(message), code ? { code } : {});
    throw new TypeError("fetch failed", { cause });
  };
}

const proxyless = () => {
  const saved = ["HTTPS_PROXY", "https_proxy", "NODE_USE_ENV_PROXY"].map((k) => [k, process.env[k]]);
  for (const [k] of saved) delete process.env[k];
  return () => { for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
};

test("a run that cannot resolve the API host says so, with code network", async (t) => {
  t.after(proxyless());
  const wf = Workflow.fromJSON(LLM, { apiKey: "k", baseUrl: "https://api.example.invalid", fetch: failingFetch("ENOTFOUND"), quiet: true });
  await assert.rejects(wf.run(), (e) => {
    assert.ok(e instanceof RunError);
    const err = e.result.errors[0];
    assert.equal(err.code, "network");
    assert.equal(err.message, "could not reach https://api.example.invalid — the host name did not resolve (ENOTFOUND)");
    return true;
  });
});

test("each system code gets its own wording, and only an open connection may have delivered", (t) => {
  t.after(proxyless());
  const url = "https://nano-gpt.com/api/v1/chat/completions?x=1";
  const cases = [
    ["ECONNREFUSED", /^could not reach https:\/\/nano-gpt\.com — the connection was refused \(ECONNREFUSED\)$/],
    ["UND_ERR_CONNECT_TIMEOUT", /^could not reach https:\/\/nano-gpt\.com — the connection timed out/],
    ["SELF_SIGNED_CERT_IN_CHAIN", /TLS certificate was not accepted \(SELF_SIGNED_CERT_IN_CHAIN\) — .*NODE_EXTRA_CA_CERTS/],
    ["ECONNRESET", /^network error talking to https:\/\/nano-gpt\.com — boom \(ECONNRESET\); the request may have reached it$/],
    [undefined, /^network error talking to https:\/\/nano-gpt\.com — boom$/],
  ];
  for (const [code, re] of cases) {
    const cause = Object.assign(new Error("boom"), code ? { code } : {});
    const e = networkError(new TypeError("fetch failed", { cause }), url);
    assert.equal(e.code, "network");
    assert.equal(e.causeCode, code);
    assert.match(e.message, re, code);
    assert.doesNotMatch(e.message, /x=1/, "never echo the query");
  }
});

test("a proxy in the environment that Node's fetch ignores is pointed out", (t) => {
  const restore = proxyless();
  t.after(restore);
  process.env.HTTPS_PROXY = "http://proxy.example:3128";
  const e = networkError(new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code: "ENOTFOUND" }) }), "https://nano-gpt.com");
  assert.match(e.message, /HTTPS_PROXY is set, but Node's fetch uses it only when NODE_USE_ENV_PROXY=1$/);
  process.env.NODE_USE_ENV_PROXY = "1";
  const quiet = networkError(new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code: "ENOTFOUND" }) }), "https://nano-gpt.com");
  assert.doesNotMatch(quiet.message, /HTTPS_PROXY/);
});

test("aborts and errors from an injected fetch pass through unchanged", async () => {
  const mine = new Error("my own fetch broke");
  const client = new NanoClient({ apiKey: "k", baseUrl: "https://nano-gpt.com", fetch: async () => { throw mine; } });
  await assert.rejects(client.chat([{ role: "user", content: "hi" }], "m"), (e) => e === mine);
  const ac = new AbortController();
  ac.abort();
  const aborting = new NanoClient({ apiKey: "k", baseUrl: "https://nano-gpt.com",
    fetch: async () => { throw new TypeError("fetch failed", { cause: new Error("aborted") }); } });
  await assert.rejects(aborting._fetchOrExplain("https://nano-gpt.com/x", { signal: ac.signal }), (e) => e instanceof TypeError);
});

test("the CLI prints a failed run's reason once, not 'run failed: run failed'", async () => {
  const r = await new Promise((resolve) => {
    const p = spawn(process.execPath, ["--", join(here, "..", "bin", "nanoodle.mjs"), "run", join(here, "fixtures", "starter-graph.json")], {
      env: { ...process.env, NANOGPT_API_KEY: "k", NANOGPT_BASE_URL: "http://127.0.0.1:1" },
    });
    let stderr = "";
    p.stderr.on("data", (d) => { stderr += d; });
    p.on("close", (status) => resolve({ status, stderr }));
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^run failed — "Image": upstream failed: LLM \(root cause — "LLM": network error talking to http:\/\/127\.0\.0\.1:1/m);
  assert.doesNotMatch(r.stderr, /run failed: run failed/);
});
