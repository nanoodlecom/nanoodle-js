// "Run only if" and Compare: what the shared cases (run/run-only-if, run/compare, run/switch-wires) cannot show.
import test from "node:test";
import assert from "node:assert/strict";
import { Workflow, estimateGraphCost, planBranches } from "../src/index.mjs";
import { Workflow as PageWorkflow } from "../src/browser.mjs";
import { compareText } from "../src/compare.mjs";

const step = (id, type, fields = {}) => ({ id, type, fields });
const wire = (path) => { const [from, to] = path.split(" > ").map((end) => { const [node, port] = end.split("."); return { node, port }; }); return { from, to }; };
const graph = {
  nodes: [step("l", "llm", { model: "m", prompt: "rate" }), step("c", "compare", { op: "at least", value: "7" }), step("a", "llm", { model: "m", prompt: "good" }),
    step("b", "llm", { model: "m", prompt: "bad" }), step("n", "llm", { model: "m" }), step("s", "join")],
  links: ["l.text > c.text", "c.yes > a.runIf", "c.no > b.runIf", "a.text > n.prompt", "c.yes > s.a"].map(wire),
};

/** A chat model that says the next of these scores, and else what it was asked. */
function chatWith(scores) {
  const asked = [];
  return { asked, fetch: async (_url, { body }) => {
    const prompt = JSON.parse(body).messages.at(-1).content;
    asked.push(prompt);
    return Response.json({ choices: [{ message: { content: prompt === "rate" ? scores.shift() : prompt.toUpperCase() } }], cost: 0.01 });
  } };
}

test("each run asks again which step runs, in Node and in a page", async () => {
  for (const Kind of [Workflow, PageWorkflow]) {
    const { asked, fetch } = chatWith(["8", "Score: 3"]), workflow = Kind.fromJSON(graph, { apiKey: "test-key", fetch }), said = [];
    const onProgress = (event) => { if (event.type === "node-skipped") said.push([event.nodeId, event.reason, event.byRunIf]); };
    const good = await workflow.run({}, { onProgress });
    assert.deepEqual([good.get("n"), good.get("s"), good.nodes.c.out.decision], ["GOOD", "8", { branch: "yes", bare: false, saw: "8" }]);
    const bad = await workflow.run({}, { onProgress });
    assert.equal(bad.get("b"), "BAD");
    assert.deepEqual(asked, ["rate", "good", "GOOD", "rate", "bad"]);
    // The step whose own port was closed says so. The ones after it, and those on a route, were not chosen.
    assert.deepEqual(said, [["b", "branch", true], ["a", "branch", true], ["s", "branch", undefined], ["n", "branch", undefined]]);
    assert.ok(Math.abs(good.costUsd - 0.03) < 1e-9 && Math.abs(bad.costUsd - 0.02) < 1e-9);
  }
});

test("planBranches tells what is passed over, and by which wires", () => {
  const plan = planBranches(graph, ["l", "c", "a", "b", "n", "s"]);
  const out = (id) => ({ l: { text: "8" }, c: { yes: "8", decision: { branch: "yes" } }, a: { text: "x" } })[id];
  assert.deepEqual(["l", "c", "a", "b", "n", "s"].map((id) => plan.isRouted(id)), [false, false, true, true, true, true]);
  assert.equal(plan.activeLinks("a", out).length, 1);
  assert.equal(plan.activeLinks("b", out), null);
  assert.deepEqual([plan.byRunIf("a"), plan.byRunIf("b")], [false, true]);
  assert.equal(planBranches({ nodes: graph.nodes, links: [wire("l.text > n.prompt")] }, ["l", "n"]), null);
});

test("a list opens a step when one of its items is there", () => {
  const nodes = [step("i", "image"), step("a", "llm")], open = (images) => planBranches({ nodes, links: [wire("i.images > a.runIf")] }, ["i", "a"]).activeLinks("a", () => ({ images }));
  assert.ok(open(["", "data:,x"]));
  assert.equal(open(["", " "]), null);
  assert.equal(open([]), null);
});

test("the forecast counts both sides, and Compare is free", () => {
  const chat = [{ id: "m", pricing: { prompt: 1, completion: 1, unit: "per_million_tokens" } }];
  const both = estimateGraphCost(graph, { chat }), models = estimateGraphCost({ nodes: graph.nodes.filter((n) => n.type === "llm"), links: [wire("a.text > n.prompt")] }, { chat });
  assert.ok(both.usd > 0 && Math.abs(both.usd - models.usd) < 1e-12);
  assert.deepEqual([both.priced, both.unpriced], [4, 0]);
});

test("the text of a model may be anything, and is compared in a moment", () => {
  const long = (s) => s.repeat(4e5), since = process.cpuUsage();
  for (const text of [`a${long("*")}a`, long("\"'"), `a${long(" ")}a`, long("1,"), long("1."), long("1 "), `${long("%")}5`, `5${long("0")}`, `${long(".")}5`, long("- "), long("😀"), `a${long(".,;!")}b`]) {
    for (const op of ["at least", "at most", "equals", "contains"]) for (const value of ["7", "yes"]) {
      if (op.startsWith("at ") && value === "yes") continue;
      try {
        const out = compareText({ op, value }, text);
        assert.ok(/^(?:yes|no)$/.test(out.decision.branch) && out.decision.saw.length <= 61);
      } catch (e) { assert.ok(e.code === "invalid-input" && e.message.length < 200, String(e)); }
    }
  }
  assert.ok(process.cpuUsage(since).user < 20e6); // a pattern that starts over at every character takes minutes
});

test("a number of millions of digits is read without running out of stack", () => {
  for (const text of ["1,".repeat(4e6), "1.2".repeat(4e6)]) assert.throws(() => compareText({ op: "at least", value: "7" }, text), { code: "invalid-input" });
  assert.throws(() => compareText({ op: "at least", value: "7" }, "9".repeat(8e6)), { code: "invalid-input" });
});

test("a way that every object has is no way to compare", () => {
  for (const op of ["constructor", "__proto__", "toString", null, {}]) assert.equal(compareText({ op, value: "7" }, "8").decision.branch, "yes");
});
