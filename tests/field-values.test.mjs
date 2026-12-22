/** Text fields always carry strings, number fields always carry finite numbers or nothing. */
import test from "node:test";
import assert from "node:assert/strict";
import { Workflow, RunError } from "../src/index.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";

async function run(nodes, wires, { inputs, settings, models } = {}) {
  const stub = stubProvider(models);
  const result = await Workflow.fromJSON(graphOf(nodes, wires), stub.opts).run(inputs, { settings });
  return { result, bodies: stub.calls.map((c) => c.body) };
}

test("scalars in text fields use JavaScript spelling", async () => {
  for (const [value, text] of [[5, "5"], [0, "0"], [1.0, "1"], [true, "true"], [false, "false"], ["", undefined]]) {
    if (text === undefined) continue;
    const { result } = await run([["a", "text", { text: value }]]);
    assert.equal(result.get("Text"), text);
  }
  const { result, bodies } = await run(
    [["a", "text", { text: 0 }], ["b", "text", { text: true }], ["j", "join", { sep: 5 }], ["w", "llm", { model: 7, system: true }]],
    ["a.text > j.a", "b.text > j.b", "j.text > w.prompt"]);
  assert.equal(result.nodes.j.out.text, "05true");
  assert.equal(bodies[0].model, "7");
  assert.deepEqual(bodies[0].messages, [{ role: "system", content: "true" }, { role: "user", content: "05true" }]);
});

test("a list or object in a text field is refused before any request", async () => {
  for (const bad of [["a", "b"], { a: 1 }]) {
    const { opts, calls } = stubProvider();
    const wf = Workflow.fromJSON(graphOf(
      [["p", "llm", { model: "m", prompt: "x" }], ["t", "text", { text: bad }]]), opts);
    await assert.rejects(wf.run(), (e) => e.code === "invalid-input" && /node t/.test(e.message));
    // Supplying the input replaces the stored value.
    assert.equal((await wf.run({ "t.text": "fine" })).nodes.t.out.text, "fine");
    assert.equal(calls.length, 1);
  }
});

test("a numeric Choice selection picks the option it spells", async () => {
  const { opts } = stubProvider();
  const wf = Workflow.fromJSON(graphOf([["c", "choice", { options: "1\n2", selected: 2 }]]), opts);
  assert.equal(wf.inputs[0].def, "2");
  assert.equal((await wf.run()).get("Choice"), "2");
});

test("number settings: JavaScript syntax, blank is the default, a bad stored value is unset", async () => {
  const llm = (fields) => [["w", "llm", { model: "m", prompt: "hi", ...fields }]];
  for (const [override, sent] of [[" ", 0.8], ["", 0.8], ["0x10", 16], [" 0.3 ", 0.3], [0, 0]]) {
    const { bodies } = await run(llm(), [], { settings: { "w.temperature": override } });
    assert.equal(bodies[0].temperature, sent, JSON.stringify(override));
  }
  for (const [stored, sent] of [["warm", 0.8], [" ", 0.8], [true, 0.8], [["1"], 0.8], ["0.5", 0.5]]) {
    const { bodies } = await run(llm({ temperature: stored }));
    assert.equal(bodies[0].temperature, sent, JSON.stringify(stored));
  }
  for (const bad of ["1_000", "１", "NaN"]) {
    const { opts, calls } = stubProvider();
    await assert.rejects(Workflow.fromJSON(graphOf(llm()), opts).run({}, { settings: { "w.temperature": bad } }), { code: "invalid-setting" });
    assert.equal(calls.length, 0);
  }
});

test("a wired number is checked before the step sends anything", async () => {
  const graph = (text) => graphOf(
    [["n", "text", { text }], ["a", "llm", { model: "m", prompt: "p" }]], ["n.text > a.temperature"]);
  const { opts, calls } = stubProvider();
  await assert.rejects(Workflow.fromJSON(graph("abc"), opts).run(), (e) => {
    assert.ok(e instanceof RunError);
    assert.equal(e.result.errors[0].code, "invalid-setting");
    assert.match(e.message, /temperature expects a number — got "abc"/);
    assert.equal(e.result.costExact, true);
    return true;
  });
  assert.equal(calls.length, 0);
  await Workflow.fromJSON(graph(" 0.25 "), opts).run();
  assert.equal(calls[0].body.temperature, 0.25);
});

test("a decision wired into text arrives as compact JSON", async () => {
  const decision = { answers: { answer: { type: "noul", noul: 0.9 } }, usage: { cost: 0.001 } };
  const { bodies, result } = await run(
    [["t", "text", { text: "hi" }], ["g", "decide-branch", { model: "d", question: "ok?" }], ["y", "llm", { model: "m" }], ["j", "join"]],
    ["t.text > g.text", "g.decision > y.prompt", "g.decision > j.a"], { models: { d: { json: decision } } });
  const sent = bodies.at(-1).messages.at(-1).content;
  const parsed = JSON.parse(sent);
  assert.equal(sent, JSON.stringify(parsed));
  assert.deepEqual(Object.keys(parsed), ["mode", "model", "cost", "rows", "yes", "branch"]);
  assert.equal(result.nodes.j.out.text, sent);
  assert.equal(typeof result.nodes.g.out.decision, "object", "the node's own result keeps the object");
});
