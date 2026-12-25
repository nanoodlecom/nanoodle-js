// Split text: what the shared cases (run/split-text) cannot show.
import test from "node:test";
import assert from "node:assert/strict";
import { Workflow, deriveOutputs, materialize } from "../src/index.mjs";
import { splitText } from "../src/split-text.mjs";

const wire = (from, port, to, target) => ({ from: { node: from, port }, to: { node: to, port: target } });

test("text of a model may be anything, and is read in a moment", () => {
  const long = (s) => s.repeat(3e5), deep = 2e5;
  const since = process.cpuUsage();
  for (const text of [
    long("`"), "```\n" + long("`") + "x", "```" + long(" ") + "`", long(" ") + "x", long("- \n"), long("\r"),
    long("["), "[".repeat(deep) + "]".repeat(deep), '{"a":'.repeat(deep) + "1" + "}".repeat(deep), '{"a":' + long("[") , long('"'), long("\\"),
    "[x ".repeat(100) + long('" '), "[ " + long(" ") + "x", "{" + long("a") + ":", '{"a":"' + long("\\"), "[" + long("null,") + "null]",
  ]) {
    for (const names of ["title\n1", "a.b"]) {
      try { for (const value of Object.values(splitText({ names, missing: "empty" }, text))) assert.equal(typeof value, "string"); }
      catch (e) { assert.ok(e.code, String(e)); }
      try { splitText({ names }, text); } catch (e) { assert.ok(e.code && e.message.length < 1000, String(e)); }
    }
  }
  assert.ok(process.cpuUsage(since).user < 20e6); // a pattern that starts over at every character takes minutes
});

test("a name of the language's own objects reaches nothing", () => {
  for (const name of ["__proto__", "constructor", "toString", "length", "__proto__.toString", "a.__proto__", "a.constructor.name", "0.length"]) {
    assert.throws(() => splitText({ names: name }, '{"a":["x"]}'), { code: "invalid-input" }, name);
    const out = splitText({ names: name, missing: "empty" }, '{"a":["x"]}');
    assert.deepEqual([Object.keys(out), Object.values(out)], [[name], [""]]);
    assert.equal(Object.getPrototypeOf(out), Object.prototype);
  }
});

test("a workflow lists an output for each name, and the values are in the result", async () => {
  const graph = {
    nodes: [{ id: "t", type: "text", fields: { text: '{"a":{"b":"x"},"__proto__":"p"}' } }, { id: "s.1", type: "split", name: "Parts", fields: { names: "a.b\n__proto__\nc", missing: "empty" } }],
    links: [wire("t", "text", "s.1", "text")],
  };
  assert.deepEqual(deriveOutputs(materialize(graph))[0].ports.map((p) => p.name), ["a.b", "__proto__", "c"]);
  const result = await Workflow.fromJSON(graph, { quiet: true }).run();
  assert.equal(result.outputs.Parts, "x");
  assert.deepEqual(Object.entries(result.nodes["s.1"].out), [["a.b", "x"], ["__proto__", "p"], ["c", ""]]);
});

test("dots in ids and names do not mix up two wires", async () => {
  const text = { id: "t", type: "text", fields: { text: '{"b":"1","a.b":"2"}' } };
  const graph = {
    nodes: [text, { id: "s", type: "split", fields: { names: "a.b" } }, { id: "s.a", type: "split", fields: { names: "b" } }, { id: "j", type: "join", fields: { sep: "," } }],
    links: [wire("t", "text", "s", "text"), wire("t", "text", "s.a", "text"), wire("s", "a.b", "j", "a"), wire("s.a", "b", "j", "a")],
  };
  await assert.rejects(Workflow.fromJSON(graph, { quiet: true }).run(), { code: "competing-input-wires" });
  graph.links[3].to.port = "b";
  assert.equal((await Workflow.fromJSON(graph, { quiet: true }).run()).outputs.Join, "2,1");
});
