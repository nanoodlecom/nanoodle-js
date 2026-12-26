// Document input and the document port of an LLM: what the shared cases (interface/documents, provider/llm-document) cannot show.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Workflow, estimateGraphCost, mediaFromFile } from "../src/index.mjs";
import * as browser from "../src/browser.mjs";

const wire = (from, port, to, target) => ({ from: { node: from, port }, to: { node: to, port: target } });
const GRAPH = {
  nodes: [{ id: "d", type: "dupload", fields: {} }, { id: "n", type: "llm", name: "Out", fields: { model: "m", prompt: "Sum up", system: " " } }],
  links: [wire("d", "document", "n", "document")],
};

/** Run a graph and return the content of each request. */
async function contents(inputs, { graph = GRAPH, Library = Workflow } = {}) {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push(JSON.parse(init.body).messages.at(-1).content);
    return Response.json({ choices: [{ message: { content: "ok" } }], cost: 0.01 });
  };
  await Library.fromJSON(graph, { apiKey: "test-key", quiet: true, fetch }).run(inputs);
  return sent;
}

test("a program gives a document as a file with its name, in Node and in a page", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nanoodle-doc-"));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, "a b é.txt");
  await writeFile(path, "hi");
  const file = await mediaFromFile(path);
  assert.equal(file.name, "a b é.txt");
  const want = ["Sum up\n\na b é.txt:\nhi"];
  assert.deepEqual(await contents({ Document: file }), want);
  assert.deepEqual(await contents({ Document: await mediaFromFile(pathToFileURL(path)) }), want);
  const given = { data: new TextEncoder().encode("hi"), name: "C:\\me\\a b é.txt", mime: "text/plain" };
  assert.deepEqual(await contents({ Document: given }, { Library: browser.Workflow }), want);
  assert.deepEqual(await contents({ Document: { ...given, data: given.data.buffer } }), want);
  assert.deepEqual(await contents({ Document: { data: "aGk=", mime: "text/markdown" } }), ["Sum up\n\ndocument.md:\nhi"]);
});

test("a document without a name to tell its kind is refused, and the message says how to give one", async () => {
  for (const value of [new Uint8Array([1]), "hello", 5, {}, { url: "x" }]) {
    await assert.rejects(contents({ Document: value }), { code: "invalid-input", nodeId: "d" });
  }
  await assert.rejects(contents({ Document: "hello" }), /mediaFromFile/);
  await assert.rejects(contents({ Document: { data: new Uint8Array([1]) } }), /Choose a PDF, \.txt, \.md or \.csv file\./);
});

test("the document of one run is the input of the next", async () => {
  const wf = Workflow.fromJSON({ nodes: [GRAPH.nodes[0]] }, { quiet: true });
  const { outputs } = await wf.run({ Document: { data: new TextEncoder().encode("ID3 is a tag"), name: "a.txt" } });
  await outputs["Document input"].bytes();
  assert.equal(outputs["Document input"].mime, "text/plain", "it keeps its type");
  assert.deepEqual(await contents({ Document: outputs["Document input"] }), ["Sum up\n\na.txt:\nID3 is a tag"]);
});

test("the caller's file and graph stay as they were", async () => {
  const graph = structuredClone(GRAPH), data = new Uint8Array([0xe9]);
  await contents({ Document: { data, name: "a.txt" } }, { graph });
  assert.deepEqual(graph, GRAPH);
  assert.deepEqual([...data], [0xe9]);
});

test("an LLM with a document has no sure price", async () => {
  const catalog = { chat: [{ id: "m", pricing: { prompt: 1, completion: 2 }, capabilities: { pdf_upload: true } }] };
  const guesses = (graph) => JSON.stringify(estimateGraphCost(graph, catalog));
  assert.match(guesses(GRAPH), /a document is billed by its length/);
  assert.doesNotMatch(guesses({ ...GRAPH, links: [] }), /billed by its length/);
});

test("long and odd saved documents hold nothing up", async () => {
  const since = performance.now();
  for (const url of ["data:" + " ".repeat(3e6), "data:" + ";name=".repeat(5e5) + ",x", "data:text/plain;name=" + "%20".repeat(1e6) + ";base64,aGk=", "data:text/plain;base64," + "=".repeat(3e6), "data:text/plain;base64," + " ".repeat(3e6)]) {
    const graph = { ...GRAPH, nodes: [{ id: "d", type: "dupload", fields: { document: url } }, GRAPH.nodes[1]] };
    await contents({}, { graph }).then((sent) => assert.equal(sent.length, 1), (e) => assert.ok(["invalid-input", "body-too-large"].includes(e.code), e.code));
  }
  assert.ok(performance.now() - since < 4000);
});
