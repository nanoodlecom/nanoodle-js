import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Workflow, UnsupportedNodeError, RunError, materialize, topoSort } from "../src/index.mjs";
import { startMockServer, mockOpts, chatJson, PNG_B64 } from "./harness/mock-server.mjs";

const fixture = (name) => fileURLToPath(new URL("./fixtures/" + name, import.meta.url));
const noNet = { apiKey: "unused", quiet: true };

test("loader: invalid node records identify the position and malformed property", () => {
  const valid = { id: "source", type: "text" };
  for (const [damaged, message] of [
    [null, /node at position 2 must be an object/],
    [[], /node at position 2 must be an object/],
    ["text", /node at position 2 must be an object/],
    [{ type: "text" }, /node at position 2 has a missing or invalid id/],
    [{ id: false, type: "text" }, /node at position 2 has a missing or invalid id/],
    [{ id: "  ", type: "text" }, /node at position 2 has a missing or invalid id/],
    [{ id: Infinity, type: "text" }, /node at position 2 has a missing or invalid id/],
    [{ id: "damaged" }, /node at position 2 has a missing or invalid type/],
    [{ id: "damaged", type: 1 }, /node at position 2 has a missing or invalid type/],
    [{ id: "damaged", type: "  " }, /node at position 2 has a missing or invalid type/],
  ]) {
    assert.throws(() => materialize({ nodes: [valid, damaged] }), {
      code: "invalid-node-record", message,
    });
  }
});

test("numeric IDs retain their normalized identity through scheduling and wires", async () => {
  const wf = Workflow.fromJSON({
    nodes: [{ id: 0, type: "text", fields: { text: "numeric source" } }, { id: 2.5, type: "join" }],
    links: [{ from: { node: 0, port: "text" }, to: { node: 2.5, port: "a" } }],
  }, { ...noNet, fetch: () => assert.fail("unexpected provider request") });
  assert.deepEqual(wf.graph.nodes.map(node => node.id), ["0", "2.5"]);
  assert.equal((await wf.run()).get("2.5"), "numeric source");
});

test("run revalidates node records edited after materialization before scheduling", async () => {
  const wf = Workflow.fromJSON({
    nodes: [{ id: "writer", type: "llm", fields: { model: "offline-fixture", prompt: "stored fallback" } }],
  }, { ...noNet, fetch: () => assert.fail("unexpected provider request") });
  wf.graph.nodes.push({ type: "text" });
  const events = [];
  await assert.rejects(wf.run({}, { onProgress: event => events.push(event) }), {
    code: "invalid-node-record", message: /node at position 2 has a missing or invalid id/,
  });
  assert.deepEqual(events, []);
});

test("loader: legacy 'audio' type aliases to tts + inbound 'text' port migrates to 'prompt'", () => {
  const { nodes, links } = materialize({
    nodes: [
      { id: "n1", type: "text", fields: { text: "hi" } },
      { id: "n2", type: "audio", fields: { model: "tts-1" } }, // legacy save
    ],
    links: [{ id: "l1", from: { node: "n1", port: "text" }, to: { node: "n2", port: "text" } }],
  });
  assert.equal(nodes[1].type, "tts");
  assert.equal(links[0].to.port, "prompt");
});

test("loader: unknown nodes and dangling wires are kept with warnings; minimal {nodes} form accepted", () => {
  const { nodes, links, warnings } = materialize({
    nodes: [
      { id: "n1", type: "hologram", fields: {} },
      { id: "n2", type: "text", fields: { text: "x" } },
    ],
    links: [
      { id: "l1", from: { node: "n2", port: "text" }, to: { node: "nGone", port: "a" } },
      { id: "l2", from: { node: "n2", port: "text" }, to: { node: "n1", port: "in" } },
    ],
  });
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].unknown, true);
  assert.deepEqual(links.map((link) => link.id), ["l1", "l2"]);
  assert.match(warnings[0], /unknown node type "hologram"/);
  assert.match(warnings[1], /wire n2\.text → nGone\.a references missing target node "nGone"/);
  assert.deepEqual(topoSort({nodes, links}).map((node) => node.id), ["n2", "n1"]);
  assert.ok(materialize({ nodes: [] })); // minimal form
  assert.throws(() => materialize({ hello: 1 }), /not a nanoodle graph/);
});

test("dangling wires and undeclared destinations fail before a fallback can reach the provider", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", chatJson("ok"));
  const nodes = [
    { id: "source", type: "text", fields: { text: "source value" } },
    { id: "request", type: "llm", fields: { model: "m", prompt: "stored fallback", promtp: "authored typo" } },
  ];
  const from = { node: "source", port: "text" };
  const to = { node: "request", port: "prompt" };
  for (const [badFrom, badTo, code, message] of [
    [{ ...from, node: "absent" }, to, "missing-wire-node",
      /wire absent\.text → request\.prompt references missing source node "absent"/],
    [from, { ...to, node: "absent" }, "missing-wire-node",
      /wire source\.text → absent\.prompt references missing target node "absent"/],
    [undefined, to, "missing-wire-node",
      /references missing source node/],
    [from, { port: "prompt" }, "missing-wire-node",
      /references missing target node/],
    [from, { ...to, port: "promtp" }, "invalid-target-port",
      /wire source\.text → request\.promtp uses undeclared target port "promtp" on LLM/],
    [from, { ...to, port: "ref1" }, "invalid-target-port",
      /wire source\.text → request\.ref1 uses undeclared target port "ref1" on LLM/],
  ]) {
    const data = { nodes, links: [{ id: "wire", from: badFrom, to: badTo }] };
    const wf = Workflow.fromJSON(data, mockOpts(srv));
    assert.equal(wf.graph.links[0].id, "wire");
    assert.equal(wf.warnings.length, 1);
    assert.match(wf.warnings[0], message);
    const events = [];
    await assert.rejects(wf.run({}, { onProgress: (event) => events.push(event) }), { code, message });
    assert.deepEqual(events, []);
    assert.deepEqual(srv.requests, []);
  }

  const valid = Workflow.fromJSON({ nodes, links: [{ id: "wire", from, to }] }, mockOpts(srv));
  assert.deepEqual(valid.warnings, []);
  await valid.run();
  assert.equal(srv.requests.length, 1);
  assert.equal(srv.requests[0].json.messages.at(-1).content, "source value");
});

test("a browser LLM video wire reports where to run it before submitting the stored prompt", async () => {
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "clip", type: "vupload", fields: { video: "https://example.test/source.mp4" } },
      { id: "llm", type: "llm", fields: { model: "video-chat", prompt: "describe the clip" } },
    ],
    links: [{ from: { node: "clip", port: "video" }, to: { node: "llm", port: "video" } }],
  }, { ...noNet, fetch: () => assert.fail("unexpected provider traffic") });
  const message = /wire clip\.video → llm\.video uses unsupported LLM input "video" in the JavaScript executor.*nanoodle editor or player/;
  assert.match(wf.warnings[0], message);
  await assert.rejects(wf.run(), { code: "unsupported-target-port", message });
});

test("unknown node type: load warns, run fails fast with UnsupportedNodeError", async () => {
  const wf = Workflow.fromJSON({
    nodes: [{ id: "n1", type: "hologram", fields: {} }],
    links: [],
  }, noNet);
  assert.equal(wf.warnings.length, 1);
  await assert.rejects(wf.run({}), (e) => {
    assert.ok(e instanceof UnsupportedNodeError);
    assert.match(e.message, /unknown node type 'hologram'/);
    return true;
  });
});

// The `draw` (chat-image) node was retired: NanoGPT dropped the gemini-omni chat-image
// contract, and the `image` node covers image generation. A graph carrying it must now be
// refused as an unknown type — naming 'draw' — before any network call is made.
test("retired 'draw' node: warns on load, fails fast as unknown type with no API spend", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  const wf = Workflow.fromJSON({
    nodes: [{ id: "n1", type: "draw", fields: { model: "gemini-3-pro-image-preview", prompt: "a moon" } }],
    links: [],
  }, mockOpts(srv));
  assert.match(wf.warnings[0], /unknown node type "draw"/);
  await assert.rejects(wf.run({}), (e) => {
    assert.ok(e instanceof UnsupportedNodeError);
    assert.match(e.message, /unknown node type 'draw'/);
    return true;
  });
  assert.equal(srv.requests.length, 0); // failed before any spend
});

test("local-media resize is executable (no longer UnsupportedNodeError); load does not warn", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", chatJson("never reached"));

  // Real tiny PNG so resize can succeed offline; parallel llm lane is independent.
  const png = "data:image/png;base64," + PNG_B64;
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "upload", fields: { image: png } },
      { id: "n2", type: "resize", name: "Shrink", fields: { mode: "fit", width: "16", height: "16" } },
      { id: "n3", type: "text", fields: { text: "a poem" } },
      { id: "n4", type: "llm", fields: { model: "m", prompt: "write it" } },
    ],
    links: [
      { id: "l1", from: { node: "n1", port: "image" }, to: { node: "n2", port: "image" } },
      { id: "l2", from: { node: "n3", port: "text" }, to: { node: "n4", port: "prompt" } },
    ],
  }, mockOpts(srv));
  assert.ok(!wf.warnings.some((w) => /not supported by this library/i.test(w)));
  const result = await wf.run({});
  // resize lane produces an image; llm lane still hits the mock
  assert.ok(result.nodes.n2.status === "done" || result.nodes.n2.status === "error");
  if (result.nodes.n2.status === "done") {
    assert.match(result.nodes.n2.out.image, /^data:image\//);
  }
  // must not have been refused as UnsupportedNodeError — either done or a media/ffmpeg error
  assert.notEqual(result.nodes.n2.error && /browser app; not supported/i.test(result.nodes.n2.error), true);
});

test("cycle: run rejects naming the cyclic nodes", async () => {
  const wf = await Workflow.load(fixture("cycle.json"), noNet);
  await assert.rejects(wf.run({}), /cycle involving:.*n1.*n2/s);
});

test("401 maps to key-rejected error and never echoes the key", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", { status: 401, body: "Unauthorized: bad token" });

  const wf = Workflow.fromJSON({
    nodes: [{ id: "n1", type: "llm", fields: { model: "m", prompt: "hi" } }],
    links: [],
  }, mockOpts(srv, { apiKey: "sk-secret-key-do-not-leak" }));
  await assert.rejects(wf.run({}), (e) => {
    assert.match(e.message, /API key rejected \(HTTP 401\)/);
    assert.ok(!e.message.includes("sk-secret-key-do-not-leak"));
    assert.ok(!JSON.stringify(e.result.errors).includes("sk-secret-key-do-not-leak"));
    return true;
  });
});

test("402 / balance-body maps to out-of-funds error", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", { status: 402, body: "payment required" });
  const wf = Workflow.fromJSON({
    nodes: [{ id: "n1", type: "llm", fields: { model: "m", prompt: "hi" } }],
    links: [],
  }, mockOpts(srv));
  await assert.rejects(wf.run({}), /out of balance/);

  srv.script("POST /api/v1/chat/completions", { status: 400, body: '{"error":"Insufficient balance for this generation"}' });
  await assert.rejects(wf.run({}), /out of balance/);
});

test("500 maps to '<status>: <body first 160 chars>'", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", { status: 500, body: "boom ".repeat(100) });
  const wf = Workflow.fromJSON({
    nodes: [{ id: "n1", type: "llm", fields: { model: "m", prompt: "hi" } }],
    links: [],
  }, mockOpts(srv));
  await assert.rejects(wf.run({}), (e) => {
    assert.match(e.result.errors[0].message, /^500: boom /);
    assert.ok(e.result.errors[0].message.length <= 170);
    return true;
  });
});

test("RunError carries partial results: independent lane succeeds, failed lane recorded", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  let call = 0;
  srv.script("POST /api/v1/chat/completions", (req) => {
    call++;
    return req.json.model === "good-model"
      ? { json: { choices: [{ message: { content: "fine" } }], cost: 0.001 } }
      : { status: 500, body: "model exploded" };
  });

  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "text", fields: { text: "seed" } },
      { id: "n2", type: "llm", name: "Good", fields: { model: "good-model" } },
      { id: "n3", type: "llm", name: "Bad", fields: { model: "bad-model" } },
      { id: "n4", type: "llm", name: "Downstream", fields: { model: "good-model" } },
    ],
    links: [
      { id: "l1", from: { node: "n1", port: "text" }, to: { node: "n2", port: "prompt" } },
      { id: "l2", from: { node: "n1", port: "text" }, to: { node: "n3", port: "prompt" } },
      { id: "l3", from: { node: "n3", port: "text" }, to: { node: "n4", port: "prompt" } },
    ],
  }, mockOpts(srv));

  await assert.rejects(wf.run({}), (e) => {
    assert.ok(e instanceof RunError);
    const r = e.result;
    assert.equal(r.nodes.n2.status, "done");
    assert.equal(r.get("Good"), "fine");             // partial result survives
    assert.equal(r.nodes.n3.status, "error");
    assert.equal(r.nodes.n4.status, "error");
    assert.match(r.nodes.n4.error, /upstream failed: Bad/);
    assert.match(e.message, /run failed —/);
    assert.equal(r.costUsd, 0.001);
    assert.equal(r.errors.length, 2);
    return true;
  });
  assert.equal(call, 2); // Downstream never submitted
});

test("RunError names the root cause, not just the sink's upstream neighbor", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", (req) =>
    req.json.model === "bad-model"
      ? { status: 500, body: "model exploded" }
      : { json: { choices: [{ message: { content: "fine" } }], cost: 0.001 } });

  // Bad → Mid → Sink: the sink only sees "upstream failed: Mid" — the message must dig deeper
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "text", fields: { text: "seed" } },
      { id: "n2", type: "llm", name: "Bad", fields: { model: "bad-model" } },
      { id: "n3", type: "llm", name: "Mid", fields: { model: "good-model" } },
      { id: "n4", type: "llm", name: "Sink", fields: { model: "good-model" } },
    ],
    links: [
      { id: "l1", from: { node: "n1", port: "text" }, to: { node: "n2", port: "prompt" } },
      { id: "l2", from: { node: "n2", port: "text" }, to: { node: "n3", port: "prompt" } },
      { id: "l3", from: { node: "n3", port: "text" }, to: { node: "n4", port: "prompt" } },
    ],
  }, mockOpts(srv));

  await assert.rejects(wf.run({}), (e) => {
    assert.match(e.result.nodes.n4.error, /upstream failed: Mid/);
    assert.match(e.message, /"Sink": upstream failed: Mid/);
    assert.match(e.message, /root cause — "Bad": 500: model exploded/);
    return true;
  });
});

test("comment nodes never run and never surface as IO", async () => {
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "text", fields: { text: "hello" } },
      { id: "n2", type: "comment", fields: { text: "authors note" } },
    ],
    links: [],
  }, noNet);
  assert.deepEqual(wf.inputs.map((i) => i.nodeId), ["n1"]);
  assert.deepEqual(wf.outputs.map((o) => o.nodeId), ["n1"]);
  const result = await wf.run({});
  assert.equal(result.nodes.n2.status, "skipped");
});

test("concurrency: sibling lanes hit the server at the same time", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  // Hold the first response for its sibling. A scheduled pause on a busy
  // host can outlast a fixed delay even when both lanes started together.
  // Release on timeout so serial execution reaches the assertion below.
  let release;
  const bothRunning = new Promise(resolve => { release = resolve; });
  const timeout = setTimeout(release, 5000);
  t.after(() => clearTimeout(timeout));
  let inFlight = 0, maxInFlight = 0;
  srv.script("POST /api/v1/chat/completions", async () => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    if (inFlight === 2) release();
    await bothRunning;
    inFlight--;
    return { json: { choices: [{ message: { content: "ok" } }], cost: 0.001 } };
  });

  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "text", fields: { text: "seed" } },
      { id: "n2", type: "llm", name: "A", fields: { model: "m" } },
      { id: "n3", type: "llm", name: "B", fields: { model: "m" } },
    ],
    links: [
      { id: "l1", from: { node: "n1", port: "text" }, to: { node: "n2", port: "prompt" } },
      { id: "l2", from: { node: "n1", port: "text" }, to: { node: "n3", port: "prompt" } },
    ],
  }, mockOpts(srv));
  await wf.run({});
  assert.equal(maxInFlight, 2);
});

test("run timeoutMs aborts in-flight work and rejects", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/generate-video", { json: { runId: "vid_slow", cost: 0.1 } });
  srv.script("GET /api/video/status", { json: { status: "PENDING" } });

  const wf = await Workflow.load(fixture("video-poll.json"), mockOpts(srv));
  await assert.rejects(wf.run({}, { timeoutMs: 80 }), (e) => {
    assert.ok(e instanceof RunError);
    assert.match(e.result.nodes.n1.error, /timed out after 80ms/);
    return true;
  });
});

test("cost unknown on one call → costExact false but total keeps known costs", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", { json: { choices: [{ message: { content: "no price info" } }] } });
  srv.script("POST /v1/images/generations", { json: { data: [{ b64_json: PNG_B64 }], cost: 0.02 } });

  const wf = await Workflow.load(fixture("starter-graph.json"), mockOpts(srv));
  const result = await wf.run({});
  assert.equal(result.costUsd, 0.02);
  assert.equal(result.costExact, false);
});
