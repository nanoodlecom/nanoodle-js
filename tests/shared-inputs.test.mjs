/** Two wires into one input, before a run. What a run shows is in conformance/cases/run/broken-joins.json. */
import assert from "node:assert/strict";
import test from "node:test";
import { planBranches } from "../src/branches.mjs";
import { topoSort } from "../src/graph.mjs";
import { staticCompetingInputIssues } from "../src/shared-inputs.mjs";

/** "a.text>b.prompt": a wire. The type of a step is the start of its id, and `llm` for any other id. */
const issues = (wires, brings) => {
  const ends = wires.map((wire) => wire.split(">").map((end) => end.split(".")));
  const ids = [...new Set(ends.flat().map(([id]) => id))];
  const nodes = ids.map((id) => ({ id, type: /^(?:text|compare)/.exec(id)?.[0] ?? "llm", fields: {} }));
  const graph = { nodes, links: ends.map(([[from, out], [to, port]]) => ({ from: { node: from, port: out }, to: { node: to, port } })) };
  const order = topoSort(graph);
  return staticCompetingInputIssues(graph, order, planBranches(graph, order.map(({ id }) => id)), { brings });
};
const both = ["a.text>end.prompt", "b.text>end.prompt"];
const clash = ["input end.prompt has competing wires from a.text, b.text. Leave one active wire for this input."];
const nobodyKnows = () => undefined;

test("a wire that opens “run only if” counts as soon as the inputs of the run are read", () => {
  const wires = ["text.text>a.runIf", "text.text>b.runIf", ...both];
  assert.deepEqual(issues(wires, nobodyKnows), clash);
  assert.deepEqual(issues(wires, () => true), clash);
  assert.deepEqual(issues(wires, () => false), [], "the step that waits for both never runs");
  assert.deepEqual(issues(wires), [], "loading a workflow does not judge texts that a run can replace");
});

test("each output of a step is an answer of its own", () => {
  assert.deepEqual(issues(["w.text>a.runIf", "w.reasoning>b.runIf", ...both], nobodyKnows), []);
  assert.deepEqual(issues(["compare.yes>a.runIf", "compare.no>b.runIf", ...both], nobodyKnows), []);
  assert.deepEqual(issues(["compare.yes>a.runIf", "compare.yes>b.runIf", ...both], nobodyKnows), clash);
});

test("the answers are counted for each step, and the work does not grow with their number in the workflow", () => {
  const many = 3000, wires = [];
  for (let i = 0; i < many; i++) {
    wires.push(`text.text>compare${i}.text`, `compare${i}.yes>s${i}.prompt`);
    if (i) wires.push(`s${i - 1}.text>s${i}.system`); // so the last step is behind all of them
  }
  assert.deepEqual(issues([...wires, "compare7.yes>a.runIf", "compare7.yes>b.runIf", ...both], nobodyKnows), clash);
  assert.deepEqual(issues([...wires, `s${many - 1}.text>end.runIf`, "compare7.yes>a.runIf", "compare7.no>b.runIf", ...both], nobodyKnows), []);
  assert.deepEqual(issues([...wires, `s${many - 1}.text>end.runIf`, ...both], nobodyKnows), clash, "two results that always come are refused behind any number of answers");
});

test("one input with very many wires is read once for each set of answers", () => {
  const wires = Array.from({ length: 20000 }, (_, i) => `compare${i % 8}.${i % 3 ? "yes" : "no"}>end.${i % 2 ? "prompt" : "runIf"}`);
  assert.equal(issues(wires, nobodyKnows).length, 1, "each step before it brings either its yes or its no, so four values always come");
});
