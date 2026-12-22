import test from "node:test";
import assert from "node:assert/strict";
import { Workflow, materialize, deriveInputs, deriveOutputs, deriveSettings, displayName, topoSort } from "../src/index.mjs";
import { assertLinear } from "./harness/scale.mjs";

// Audit 2026-12-14, intake-8. Loading a graph derived its input and output
// keys by trying "Text", "Text 2", "Text 3", … for every node and by scanning
// every wire for every node, so a 195 kB graph of 7000 bare text nodes took
// 14 s of synchronous CPU before a paid server could count its nodes. Loading
// is now near-linear, and the keys are exactly the ones the old rule gave.

const SMALL = 4000; // measured against 4 times as many
const ids = (n, f) => Array.from({ length: n }, (_, i) => f(i));

const SHAPES = {
  "text sinks": (n) => ({ nodes: ids(n, (i) => ({ id: String(i), type: "text" })), links: [] }),
  "join sinks": (n) => ({ nodes: ids(n, (i) => ({ id: String(i), type: "join" })), links: [] }),
  "llm nodes": (n) => ({ nodes: ids(n, (i) => ({ id: String(i), type: "llm" })), links: [] }),
  // Half the ids squat on the suffixes the other half would be given.
  "ids on suffixes": (n) => ({ nodes: [...ids(n / 2, (i) => ({ id: String(i), type: "text" })), ...ids(n / 2, (i) => ({ id: `Text ${i + 2}`, type: "text" }))], links: [] }),
  // Names that differ only in case share one lowercase key sequence.
  "case variants": (n) => ({
    nodes: ids(n, (i) => ({ id: String(i), type: "text", name: [..."abcdefghijklm"].map((c, b) => ((i >> b) & 1 ? c.toUpperCase() : c)).join("") })),
    links: [],
  }),
  // Wires: field overrides on every node, and vframes fan-out.
  "text into join": (n) => ({
    nodes: [...ids(n / 2, (i) => ({ id: "t" + i, type: "text" })), ...ids(n / 2, (i) => ({ id: "j" + i, type: "join" }))],
    links: ids(n / 2, (i) => ({ from: { node: "t" + i, port: "text" }, to: { node: "j" + i, port: "a" } })),
  }),
  "vframes": (n) => ({
    nodes: [...ids(n / 2, (i) => ({ id: "v" + i, type: "vframes" })), ...ids(n / 2, (i) => ({ id: "r" + i, type: "resize" }))],
    links: ids(n / 2, (i) => ({ from: { node: "v" + i, port: "frame1" }, to: { node: "r" + i, port: "image" } })),
  }),
};

test("large graphs load in near-linear time", async () => {
  for (const [label, shape] of Object.entries(SHAPES)) {
    await assertLinear(label, SMALL, (n) => {
      const graph = shape(n);
      return () => new Workflow(graph, { quiet: true, apiKey: "" });
    });
  }
});

test("a cycle in a large graph is reported in near-linear time", async () => {
  await assertLinear("cycle", SMALL, (n) => {
    const nodes = ids(n, (i) => ({ id: String(i), type: "join" }));
    const links = ids(n / 2, (k) => {
      const i = n / 2 + k;
      return { from: { node: String(i), port: "text" }, to: { node: String(i + 1 < n ? i + 1 : n / 2), port: "a" } };
    });
    const graph = materialize({ nodes, links });
    return () => assert.throws(() => topoSort(graph), /cycle/);
  });
});

/* ---- the keys are the old rule's keys ---- */

// The old allocator, verbatim: try each suffix in turn.
function oldUniqueKey(base, used, isReserved) {
  let key = base;
  for (let suffix = 2; used.has(key.toLowerCase()) || isReserved(key.toLowerCase()); suffix++) key = base + " " + suffix;
  used.add(key.toLowerCase());
  return key;
}

// Old deriveInputs key assignment, applied to the entries the new code derived.
function oldInputKeys(graph, entries) {
  const nodeOf = new Map(graph.nodes.map((n) => [n.id, n]));
  const byNode = new Map();
  for (const e of entries) {
    if (!byNode.has(e.nodeId)) byNode.set(e.nodeId, []);
    byNode.get(e.nodeId).push(e);
  }
  const reserved = new Map();
  const reserve = (address, owner) => {
    const key = address.trim().toLowerCase();
    reserved.set(key, reserved.has(key) && reserved.get(key) !== owner ? null : owner);
  };
  for (const e of entries) {
    reserve(`${e.nodeId}.${e.field}`, e);
    if (byNode.get(e.nodeId).length === 1) reserve(e.nodeId, e);
  }
  for (const { to } of graph.links) if (to.node != null) reserve(`${to.node}.${to.port}`, null);
  const used = new Set();
  return entries.map((e) => {
    const nodeEntries = byNode.get(e.nodeId);
    const required = nodeEntries.filter((x) => !x.optional);
    const custom = (nodeOf.get(e.nodeId).name || "").trim();
    const names = (required.length === 1 && required[0] === e) || (required.length === 0 && nodeEntries.length === 1);
    return oldUniqueKey(custom && names ? custom : e.label, used, (key) => reserved.has(key) && reserved.get(key) !== e);
  });
}

// Old deriveOutputs key assignment.
function oldOutputKeys(graph, outputs) {
  const nodeOf = new Map(graph.nodes.map((n) => [n.id, n]));
  const sinks = outputs.map((o) => nodeOf.get(o.nodeId));
  const used = new Set();
  return sinks.map((n) => {
    const aliases = new Set(sinks.filter((other) => other.id !== n.id).map((other) => other.id.toLowerCase()));
    return oldUniqueKey(displayName(n), used, (key) => aliases.has(key));
  });
}

// Deterministic PRNG so a failure reproduces.
function rng(seed) {
  return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
}

test("keys match the old one-suffix-at-a-time rule on random tricky graphs", () => {
  const rand = rng(1214);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  // Ids and names chosen to collide: suffixes, case variants, addresses, spaces, sigma.
  const IDS = ["Text", "text", "TEXT", "Text 2", "text 3", "Text 10", "Prompt", "prompt 2", "Out", "out 2",
    "a", "A", "a.text", "Text 2 2", " Text", "Choice", "ΟΔΟΣ", "οδος 2", "Join", "join 2", "1", "2", "LLM", "llm 2"];
  const NAMES = ["", "", "", "Text", "text", "Text 2", "Prompt", "Out", "out", "Choice", "ΟΔΟΣ", "Join", "a", "LLM 2"];
  const TYPES = ["text", "text", "llm", "join", "choice", "image", "tts", "upload", "edit", "inpaint", "decide"];
  for (let round = 0; round < 400; round++) {
    const count = 2 + Math.floor(rand() * 14);
    const nodes = [];
    const seen = new Set();
    for (let i = 0; i < count; i++) {
      let id = pick(IDS);
      if (seen.has(id)) id = id + "#" + i;
      seen.add(id);
      const n = { id, type: pick(TYPES), fields: {} };
      const name = pick(NAMES);
      if (name) n.name = name;
      if (rand() < 0.2) n.fields.optional = true;
      nodes.push(n);
    }
    const links = [];
    for (let i = 0; i < count; i++) {
      if (rand() < 0.5) continue;
      const from = pick(nodes), to = pick(nodes);
      if (from === to) continue;
      const port = pick(["prompt", "a", "b", "text", "system", "image", "image2", "question"]);
      links.push({ from: { node: from.id, port: "text" }, to: { node: to.id, port } });
    }
    const m = materialize({ nodes, links });
    let inputs, outputs;
    try { inputs = deriveInputs(m); outputs = deriveOutputs(m); } catch (e) { assert.fail(`round ${round}: ${e.message}`); }
    assert.deepEqual(inputs.map((e) => e.key), oldInputKeys(m, inputs), `inputs, round ${round}: ${JSON.stringify({ nodes, links })}`);
    assert.deepEqual(outputs.map((o) => o.key), oldOutputKeys(m, outputs), `outputs, round ${round}: ${JSON.stringify({ nodes, links })}`);
  }
});

test("hand-picked key cases keep their exact keys", () => {
  // A node id squatting on a suffix pushes the second "Text" past it; the id's owner keeps it.
  const m = materialize({ nodes: [
    { id: "n1", type: "text" }, { id: "Text 2", type: "text" }, { id: "n3", type: "text" },
  ], links: [] });
  assert.deepEqual(deriveInputs(m).map((e) => e.key), ["Text", "Text 2", "Text 3"]);
  assert.deepEqual(deriveOutputs(m).map((o) => o.key), ["Text", "Text 2", "Text 3"]);
  // Case variants share one key sequence.
  const c = materialize({ nodes: [
    { id: "x1", type: "text", name: "Cat" }, { id: "x2", type: "text", name: "CAT" }, { id: "x3", type: "text", name: "cat" },
  ], links: [] });
  assert.deepEqual(deriveInputs(c).map((e) => e.key), ["Cat", "CAT 2", "cat 3"]);
  // Wired fields are not inputs, and settings skip wired knobs.
  const w = materialize({ nodes: [
    { id: "t", type: "text", fields: { text: "hi" } }, { id: "j", type: "join", fields: {} },
  ], links: [{ from: { node: "t", port: "text" }, to: { node: "j", port: "a" } }] });
  assert.ok(!deriveSettings(w).some((s) => s.nodeId === "j" && s.field === "a"));
  assert.deepEqual(deriveOutputs(w).map((o) => o.nodeId), ["j"]);
});
