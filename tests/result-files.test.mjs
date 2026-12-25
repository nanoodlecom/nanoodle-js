// What the shared cases (jobs/model3d-unnamed-files) leave open: every kind of file, how much is read, and browsers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileKind, ResultFiles } from "../src/result-files.mjs";
import { withKinds } from "../src/model3d-result.mjs";

const bytes = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const PNG = bytes("\x89PNG\r\n\x1a\n");

test("a file tells its kind by its type, else by its first bytes", () => {
  for (const [start, type, kind] of [
    ["\0\0\0\x1cftypavif", "image/avif", "image"],
    ["\0\0\0\x1cftypisom", "", "video"],
    ["RIFF\0\0\0\0WAVE", "", "audio"],
    ["glTF\x02\0\0\0", "application/octet-stream", "model3d"],
    ["glTF\x02\0\0\0", "text/plain", "model3d"],
    ["{\"asset\":{\"version\":\"2.0\"}}", "application/json", "model3d"],
    ["{\"printable\":true}", "application/json", "text"],
    ["{\"printable\":true}", "", "text"],
    ["PK\x03\x04\0\0model.obj", "application/zip", "model3d"],
    ["solid cube\nfacet normal 0 0 1", "", "model3d"],
    ["No problems found.", "", "text"],
    ["\x01\x02\0\x03", "", "file"],
  ]) assert.equal(fileKind(bytes(start), type), kind, `${start.slice(0, 20)} as ${type || "nothing"}`);
});

/** The files of a step whose links come back as they are, with an answer for each address. */
function filesWith(answers) {
  const asked = [];
  const client = {
    baseUrl: "https://nano-gpt.com",
    resolveContentUrl: async (link) => link,
    fetch: async (url) => { asked.push(url); return answers[url](); },
  };
  return { asked, files: new ResultFiles(client, { network: true, signal: new AbortController().signal, runId: () => "r1" }) };
}

test("of a public file only the start is read", async () => {
  let read = 0;
  const { files } = filesWith({ "https://files.example/1": () => new Response(new ReadableStream({
    pull(stream) { read += 65536; stream.enqueue(read === 65536 ? Uint8Array.from({ length: 65536 }, (_, i) => PNG[i] ?? 0) : new Uint8Array(65536)); },
  })) });
  assert.equal(await files.kindOf("https://files.example/1"), "image");
  assert.ok(read <= 4 * 65536, `${read} bytes were read`);
});

test("a web page is no file, and it is lost. In a browser a host may only keep pages out, so its link stays", async () => {
  const link = "https://files.example/1";
  const page = filesWith({ [link]: () => new Response("<html>", { headers: { "content-type": "text/html" } }) });
  assert.equal(await page.files.kindOf(link), "");
  assert.match(page.files.errors()[0].message, /instead of a file — NanoGPT job r1$/);
  assert.equal(page.files.errors()[0].url, link);

  const { process } = globalThis;
  const closed = filesWith({ [link]: () => { throw new TypeError("Failed to fetch"); } });
  try {
    globalThis.process = undefined;
    assert.equal(await closed.files.kindOf(link), "");
  } finally { globalThis.process = process; }
  assert.deepEqual(closed.files.errors(), []);
  assert.deepEqual(await closed.files.collect(link), { value: link });
});

test("a finished job of which only sound is left has no usable result", async () => {
  const result = { url: "", assets: [{ label: "Result", url: "https://files.example/1", kind: "file" }] };
  await assert.rejects(withKinds(result, async () => "audio"), { code: "empty-result" });
  assert.equal((await withKinds(result, async () => undefined)).assets[0].kind, "model3d");
});
