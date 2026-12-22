/** What a graph reports on load, with codes, and what run() refuses because the graph fixes it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { Workflow, decodeShareUrl } from "../src/index.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";

const codes = (graph) => Workflow.fromJSON(graph, { apiKey: "test-key", quiet: true }).loadWarnings.map((w) => w.code);

test("wires into fields that shape the run are refused with a code", async () => {
  const words = ["n1", "text", { text: "x" }];
  assert.deepEqual(codes(graphOf([words, ["n2", "llm", { model: "m", prompt: "p" }]], ["n1.text > n2.onError"])), ["unsupported-target-port"]);
  assert.deepEqual(codes(graphOf([words, ["n2", "decide", { model: "m" }]], ["n1.text > n2.branch"])), ["unsupported-target-port"]);
});

test("a cycle is a warning on load and an error in run()", async () => {
  const { opts, calls } = stubProvider();
  const wf = Workflow.fromJSON(graphOf([["a", "llm", { model: "m" }], ["b", "llm", { model: "m" }]], ["a.text > b.prompt", "b.text > a.prompt"]), opts);
  assert.deepEqual(wf.loadWarnings.map((w) => w.code), ["cycle"]);
  await assert.rejects(wf.run(), { code: "cycle" });
  assert.equal(calls.length, 0);
});

test("a recovered share link is told in loadWarnings only, since hosts refuse graphs that have `warnings`", async () => {
  const packed = gzipSync(JSON.stringify(graphOf([["n1", "text", { text: "x" }]])));
  packed[packed.length - 6] ^= 0xff; // the checksum
  const wf = await Workflow.load("https://nanoodle.com/#g=" + packed.toString("base64url"), { quiet: true });
  assert.deepEqual(wf.warnings, []);
  assert.deepEqual(wf.loadWarnings.map((w) => w.code), ["share-link-recovered"]);
});

test("a link that cannot be read and a network that cannot be reached have different codes", async () => {
  await assert.rejects(Workflow.load("https://nanoodle.com/#g=%%%", { quiet: true }), { code: "invalid-graph" });
  const fetch = async () => { throw new TypeError("offline"); };
  await assert.rejects(decodeShareUrl("https://nanoodle.com/s/abc", { fetch }), { code: "network" });
});

test("an input of a locked step is refused as locked, by any of its names", async () => {
  const wf = Workflow.fromJSON(graphOf([["n1", "text", { text: "fixed", locked: true }, "Words"], ["n2", "text", { text: "x" }]]), { quiet: true });
  for (const key of ["n1", "n1.text", "Words"]) {
    await assert.rejects(wf.run({ [key]: "other" }), (e) => e.code === "locked" && e.nodeId === "n1", key);
  }
  await assert.rejects(wf.run({ nobody: "x" }), { code: "unknown-input" });
});

test("a refused value names its step", async () => {
  const { opts } = stubProvider();
  const wf = Workflow.fromJSON(graphOf([["p", "upload", {}, "Photo"], ["i", "image", { model: "m", prompt: "x" }]]), opts);
  await assert.rejects(wf.run({ Photo: "not a picture" }), (e) => e.nodeId === "p");
  await assert.rejects(wf.run({}, { settings: { "i.variations": "many" } }), (e) => e.code === "invalid-setting" && e.nodeId === "i");
});

test("a blank value for a media input means no file", async () => {
  const { opts, calls } = stubProvider();
  const wf = Workflow.fromJSON(graphOf([["p", "upload", { image: "data:image/png;base64,iVBORw0KGgo=" }, "Photo"]]), opts);
  assert.match(String((await wf.run({ Photo: " " })).get("Photo")), /^data:image\/png/, "a required input keeps the saved file");
  assert.equal(calls.length, 0);
});

test("a Choice whose options arrive on a wire can be set, and is checked when they are known", async () => {
  const graph = graphOf([["o", "text", { text: "red\nblue" }], ["c", "choice", { options: "old", selected: "old" }, "Colour"]], ["o.text > c.options"]);
  const wf = Workflow.fromJSON(graph, { quiet: true });
  const input = wf.inputs.find((i) => i.nodeId === "c");
  assert.deepEqual([input.optional, input.options], [true, []]);
  assert.equal((await wf.run({ Colour: "blue" })).get("Colour"), "blue");
});
