/** What a saved graph must look like to load, and the code each refusal carries. */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { NanoodleError, UnsupportedNodeError, Workflow, decodeShareUrl, topoSort } from "../src/index.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";

const load = (data) => Workflow.fromJSON(data, { apiKey: "", quiet: true });
const refused = (data, code, words) => assert.throws(() => load(data), (e) => {
  assert.ok(e instanceof NanoodleError, String(e));
  assert.equal(e.code, code);
  assert.match(e.message, words);
  return true;
});

test("links must be an array when present", () => {
  const nodes = [{ id: "a", type: "text", fields: { text: "hi" } }];
  for (const links of [{ l1: {} }, 5, "ab", true]) refused({ nodes, links }, "invalid-graph", /links must be an array/);
  for (const links of [undefined, null, []]) assert.equal(load({ nodes, links }).graph.links.length, 0);
});

test("anything that is not a graph is refused rather than run as an empty one", () => {
  for (const data of [{}, { graph: { nodes: [] } }, { nodes: {} }, [], null, 7]) {
    refused(data, "invalid-graph", /not a nanoodle graph/);
  }
});

test("fields must be an object when present", () => {
  for (const fields of ["abc", 7, true, [["model", "m"]], ["x"]]) {
    refused({ nodes: [{ id: "ok", type: "text" }, { id: "a", type: "llm", fields }] },
      "invalid-node-record", /node at position 2 has invalid fields \(expected an object\)/);
  }
  assert.deepEqual(load({ nodes: [{ id: "a", type: "text", fields: null }] }).graph.nodes[0].fields, {});
});

test("a numeric name becomes text and any other non-text name is ignored", async () => {
  for (const [name, key] of [[5, "5"], [{ x: 1 }, "Text"], [["a"], "Text"], [true, "Text"], [null, "Text"], ["  Mine ", "Mine"]]) {
    const wf = load({ nodes: [{ id: "a", type: "text", name, fields: { text: "x" } }] });
    assert.deepEqual(wf.outputs.map((o) => o.key), [key]);
    assert.equal((await wf.run()).get(key), "x");
  }
});

test("structural failures carry codes", async () => {
  refused({ nodes: [{ id: "a", type: "text" }, { id: "a", type: "text" }] }, "invalid-graph", /duplicate node id "a"/);
  refused({ nodes: [5] }, "invalid-node-record", /must be an object/);

  const cyclic = load(graphOf([["z", "join", {}, "First"], ["b", "join"], ["t", "text"]], ["z.text > b.a", "b.text > z.a"]));
  // The cycle is reported before the missing Text input.
  await assert.rejects(cyclic.run(), (e) => e.code === "cycle" && /First \(z\), Join \(b\)/.test(e.message));
  assert.throws(() => topoSort(cyclic.graph), { code: "cycle" });

  await assert.rejects(load({ nodes: [{ id: "a", type: "warp" }] }).run(),
    (e) => e instanceof UnsupportedNodeError && e.code === "unknown-node-type");
});

test("graph files: a byte-order mark is skipped and broken UTF-8 is refused", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nanoodle-load-"));
  t.after(() => rm(dir, { recursive: true }));
  const text = JSON.stringify({ nodes: [{ id: "a", type: "text", fields: { text: "é" } }] });
  const path = join(dir, "g.json");
  const opts = { apiKey: "", quiet: true };

  await writeFile(path, "\ufeff" + text);
  assert.equal((await (await Workflow.load(path, opts)).run()).get("Text"), "é");
  assert.equal((await Workflow.fromJSON("\ufeff" + text, opts).run()).get("Text"), "é");

  await writeFile(path, Buffer.from(text, "latin1"));
  await assert.rejects(Workflow.load(path, opts), (e) => e.code === "invalid-json" && /g\.json/.test(e.message) && /UTF-8/.test(e.message));
});

test("an app link with an empty files list has no files", async () => {
  const encode = (payload) => "#a=" + gzipSync(JSON.stringify(payload)).toString("base64url");
  const graph = { nodes: [{ id: "a", type: "text" }], links: [] };
  for (const [files, expected] of [[{}, false], [[], false], [undefined, false], [{ "a.image": "x" }, true]]) {
    const { app } = await decodeShareUrl(encode({ graph, files }));
    assert.equal(app.hasFiles, expected);
  }
});

test("input and setting names are refused with a code", async () => {
  const { opts, calls } = stubProvider();
  const wf = Workflow.fromJSON(graphOf(
    [["t", "text", { text: "x" }], ["a", "llm", { model: "m", prompt: "p" }], ["b", "llm", { model: "m" }], ["n", "text", { text: "1" }]],
    ["t.text > b.prompt", "n.text > a.temperature"]), opts);
  for (const [inputs, settings, code] of [
    [{ nope: 1 }, {}, "unknown-input"],
    [{ "b.prompt": "x" }, {}, "wired"],
    [{ "System prompt 9": "x" }, {}, "unknown-input"],
    [{ system: "x" }, {}, "ambiguous-name"],
    [{}, { "a.nope": 1 }, "unknown-setting"],
    [{}, { "a.temperature": 1 }, "wired"],
    [{}, { model: "x" }, "ambiguous-name"],
    [{ Text: { a: 1 } }, {}, "invalid-input"],
    [{}, { "a.model": { a: 1 } }, "invalid-setting"],
  ]) {
    await assert.rejects(wf.run(inputs, { settings }), (e) => {
      assert.equal(e.code, code, e.message);
      return true;
    });
  }
  await assert.rejects(Workflow.fromJSON(graphOf([["t", "text"]]), opts).run(), { code: "missing-input" });
  await assert.rejects(Workflow.fromJSON(graphOf([["c", "choice", { options: "a\nb" }]]), opts).run({ Choice: "z" }), { code: "invalid-input" });
  assert.equal(calls.length, 0);
});

test("a photo can be supplied to a text-or-image 3D step that does not list it", async () => {
  const wf = load(graphOf([["m", "model3d", { model: "tripo3d/h4" }, "Statue"]]));
  assert.deepEqual(wf.inputs.map((i) => i.key), ["Statue"]);
  const url = "https://cdn.example/a.png";
  let body;
  const paid = Workflow.fromJSON({ nodes: wf.graph.nodes }, {
    apiKey: "k", quiet: true, fetch: async (_, init) => { body = JSON.parse(init.body); return new Response("no", { status: 400 }); },
  });
  await assert.rejects(paid.run({ "m.image": url }));
  assert.equal(body.imageDataUrl, url);
  // A model that takes no photo still refuses it.
  await assert.rejects(load(graphOf([["m", "model3d", { model: "tripo3d/segment" }]])).run({ "m.image": url }), { code: "unknown-input" });
});

test("settings of a locked node are marked locked", () => {
  const wf = load(graphOf([["a", "join", { locked: true }], ["b", "join"]]));
  assert.deepEqual(wf.settings.map((s) => [s.key, s.locked]), [["a.sep", true], ["b.sep", undefined]]);
});
