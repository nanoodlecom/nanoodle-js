import test from "node:test";
import assert from "node:assert/strict";
import { costFromJson, costFromHeaders, costWithHeaders } from "../src/client.mjs";
import { Workflow } from "../src/index.mjs";

// Audit 2026-12-14, settlement-8. A provider-reported cost is money the run
// spent, so it can never be negative, NaN or infinite. A negative per-call
// figure used to be added to the run total, which a paid server then charged
// as exact: a -0.005 chat call next to a 0.009 image settled at 0.004. Any such
// figure is now unknown (null), and the run total is marked inexact.

const res = (headers = {}) => ({ headers: { get: (k) => (k.toLowerCase() in headers ? headers[k.toLowerCase()] : null) } });

test("costFromJson: negative, non-finite and blank costs are unknown, not money", () => {
  assert.equal(costFromJson({ x_nanogpt_pricing: { costUsd: -0.005 } }).usd, null);
  assert.equal(costFromJson({ x_nanogpt_pricing: { cost: "-1" } }).usd, null);
  assert.equal(costFromJson({ x_nanogpt_pricing: { amount: "" } }).usd, null);      // Number("") is 0, not a price
  assert.equal(costFromJson({ x_nanogpt_pricing: { amount: "  " } }).usd, null);
  assert.equal(costFromJson({ x_nanogpt_pricing: { costUsd: "Infinity" } }).usd, null);
  assert.equal(costFromJson({ metadata: { cost: -2 } }).usd, null);
  assert.equal(costFromJson({ cost: -0.5 }).usd, null);
  assert.equal(costFromJson({ cost: NaN }).usd, null);
  assert.equal(costFromJson({ cost: Infinity }).usd, null);
  assert.equal(costFromJson({ x_nanogpt_pricing: { costUsd: true } }).usd, null);    // Number(true) is 1
  assert.equal(costFromJson({ x_nanogpt_pricing: { costUsd: [0.1] } }).usd, null);   // Number([0.1]) is 0.1
});

test("costFromJson: a bad figure falls through to the next source, as a missing one does", () => {
  assert.equal(costFromJson({ x_nanogpt_pricing: { costUsd: -0.005 }, metadata: { cost: 0.002 } }).usd, 0.002);
  assert.equal(costFromJson({ cost: -1, x_nanogpt_pricing: { amount: "0.004" } }).usd, 0.004);
  // Honest figures are unchanged: zero is still known-free, strings still coerce.
  assert.equal(costFromJson({ cost: 0 }).usd, 0);
  assert.equal(costFromJson({ x_nanogpt_pricing: { amount: "0.004" } }).usd, 0.004);
  assert.equal(costFromJson({ x_nanogpt_pricing: { costUsd: 0 } }).usd, 0);
});

test("costFromHeaders: negative or infinite x-cost is unknown", () => {
  assert.equal(costFromHeaders(res({ "x-cost": "-0.01" })).usd, null);
  assert.equal(costFromHeaders(res({ "x-cost": "Infinity" })).usd, null);
  assert.equal(costFromHeaders(res({ "x-nano-cost": "-3" })).usd, null);
  assert.equal(costFromHeaders(res({ "x-cost": "0" })).usd, 0);
  // A bad JSON figure no longer hides a good header figure.
  assert.equal(costWithHeaders({ x_nanogpt_pricing: { costUsd: -1 } }, res({ "x-cost": "0.02" })).usd, 0.02);
});

test("a cost that is not written as a plain decimal number is unknown, not a figure parsed from part of it", () => {
  // parseFloat("12abc") is 12 and parseFloat("0x10") is 0 (an exact "free"); Number("0x10") is 16.
  assert.equal(costFromHeaders(res({ "x-cost": "0x10" })).usd, null);
  assert.equal(costFromHeaders(res({ "x-cost": "12abc" })).usd, null);
  assert.equal(costFromHeaders(res({ "x-cost": "0.01,0.02" })).usd, null);
  assert.equal(costFromJson({ x_nanogpt_pricing: { costUsd: "0x10" } }).usd, null);
  assert.equal(costFromJson({ metadata: { cost: "1e3e" } }).usd, null);
  // Honest spellings still read.
  assert.equal(costFromHeaders(res({ "x-cost": " 0.01 " })).usd, 0.01);
  assert.equal(costFromHeaders(res({ "x-nano-cost": "1.5e-3" })).usd, 0.0015);
  assert.equal(costFromHeaders(res({ "x-cost": ".5" })).usd, 0.5);
  assert.equal(costFromJson({ x_nanogpt_pricing: { costUsd: "+0.25" } }).usd, 0.25);
});

test("costFromHeaders: a bad x-cost falls through to x-nano-cost, as a missing one does", () => {
  assert.equal(costFromHeaders(res({ "x-cost": "bad", "x-nano-cost": "0.01" })).usd, 0.01);
  assert.equal(costFromHeaders(res({ "x-cost": "-1", "x-nano-cost": "0.01" })).usd, 0.01);
  assert.equal(costFromHeaders(res({ "x-cost": "", "x-nano-cost": "0.01" })).usd, 0.01);
  // A good x-cost still wins, and two bad figures are still unknown.
  assert.equal(costFromHeaders(res({ "x-cost": "0.02", "x-nano-cost": "0.01" })).usd, 0.02);
  assert.equal(costFromHeaders(res({ "x-cost": "bad", "x-nano-cost": "-3" })).usd, null);
});

test("a long cost string is read in time linear in its length", () => {
  // The decimal pattern used to try every split of a digit run between its
  // whole and fraction parts: 40,000 digits and a stray letter took seconds
  // per figure. Only the sizes are asserted, never the strings themselves.
  const digits = "9".repeat(40000);
  const t0 = performance.now();
  assert.equal(costFromHeaders(res({ "x-cost": digits + "x" })).usd, null);
  assert.equal(costFromJson({ x_nanogpt_pricing: { costUsd: digits + "x" } }).usd, null);
  assert.equal(costFromJson({ metadata: { cost: "1e" + digits + "x" } }).usd, null);
  assert.equal(costFromHeaders(res({ "x-cost": "1" + " ".repeat(40000) + "x" })).usd, null);
  const ms = performance.now() - t0;
  assert.ok(ms < 1500, `reading four long cost strings took ${Math.round(ms)} ms`);
});

// The scenario from the audit (s1-formula scenario E): a chat call reports a
// negative cost and an image call a positive one. The run total must not come
// out as a smaller "exact" figure.
test("run total: a negative per-call cost makes the total inexact instead of lowering it", async () => {
  const fetch = async (url) => {
    const u = String(url);
    if (u.includes("/chat/completions")) {
      return new Response(JSON.stringify({
        choices: [{ message: { content: "a red fox" } }],
        x_nanogpt_pricing: { costUsd: -0.005 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/images/generations")) {
      return new Response(JSON.stringify({
        data: [{ b64_json: "iVBORw0KGgo=" }],
        x_nanogpt_pricing: { costUsd: 0.009 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  };
  const wf = new Workflow({
    nodes: [
      { id: "t", type: "llm", fields: { model: "chat-model", prompt: "describe a fox" } },
      { id: "i", type: "image", fields: { model: "image-model", size: "1024x1024" } },
    ],
    links: [{ from: { node: "t", port: "text" }, to: { node: "i", port: "prompt" } }],
  }, { apiKey: "test-key", fetch, quiet: true, baseUrl: "http://127.0.0.1:9" });
  const r = await wf.run({});
  assert.deepEqual(r.errors, []);
  assert.equal(r.costExact, false);
  assert.equal(r.costUsd, 0.009);
  assert.equal(r.nodes.t.costUsd, null);
  assert.equal(r.nodes.i.costUsd, 0.009);
});
