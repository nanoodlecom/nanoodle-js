import test from "node:test";
import assert from "node:assert/strict";
import { Workflow } from "../src/index.mjs";
import { audioFormat, readFileOfKind } from "../src/media.mjs";

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const PNG_URL = "data:image/png;base64," + Buffer.from(PNG).toString("base64");

/** Vision looks at a link on the user's network. What the provider was asked, and which links were read. */
async function look(link, { baseUrl, from = { type: "upload", port: "image", fields: { image: link } }, reply = () => new Response(PNG, { headers: { "content-type": "image/png" } }) } = {}) {
  const read = [];
  let asked;
  const wf = Workflow.fromJSON({
    nodes: [{ id: "p", type: from.type, fields: from.fields }, { id: "v", type: "vision", fields: { model: "m" } }],
    links: [{ id: "1", from: { node: "p", port: from.port }, to: { node: "v", port: "image" } }],
  }, {
    apiKey: "k", baseUrl,
    fetch: async (url, options = {}) => {
      if ((options.method ?? "GET") === "GET") { read.push(String(url)); return reply(); }
      asked = JSON.parse(options.body).messages[0].content[1].image_url.url;
      return Response.json({ choices: [{ message: { content: "ok" } }], cost: 0 });
    },
  });
  const error = await wf.run().then(() => null, (e) => e);
  return { asked, read, error };
}

test("the provider gets the file behind a link on the user's own network", async () => {
  for (const link of ["http://192.168.1.5/pic.png", "http://localhost:3000/pic.png", "https://nas.local/pic.png"]) {
    assert.deepEqual(await look(link), { asked: PNG_URL, read: [link], error: null });
  }
});

test("a public link goes on as it is, and so does a local one to a provider on the same network", async () => {
  assert.deepEqual(await look("https://pictures.example/pic.png"), { asked: "https://pictures.example/pic.png", read: [], error: null });
  assert.deepEqual(await look("http://127.0.0.1:3000/pic.png", { baseUrl: "http://127.0.0.1:9000" }), { asked: "http://127.0.0.1:3000/pic.png", read: [], error: null });
});

test("a local link that cannot be read stops the step before it is paid for", async () => {
  const { asked, error } = await look("http://10.0.0.7/pic.png?token=secret", { reply: () => new Response("no", { status: 404 }) });
  assert.equal(asked, undefined);
  assert.equal(error.code, "download");
  assert.equal(error.result.errors[0].url, "http://10.0.0.7/pic.png?token=secret");
  assert.ok(!error.message.includes("secret"));
});

test("a local link that another step wrote is never opened, and stops the step before it is paid for", async () => {
  for (const link of ["http://127.0.0.1:8080/admin.png", "http://169.254.169.254/x.png", "http://nas.local/pic.png"]) {
    const { asked, read, error } = await look(link, { from: { type: "text", port: "text", fields: { text: link } } });
    assert.deepEqual({ asked, read, code: error?.code }, { asked: undefined, read: [], code: "download" }, link);
  }
  const both = [];
  const wf = Workflow.fromJSON({
    nodes: [{ id: "t", type: "text", fields: { text: "http://127.0.0.1/a.png" } }, { id: "p", type: "upload", fields: { image: "http://127.0.0.1/b.png" } },
      { id: "v", type: "vision", fields: { model: "m" } }, { id: "w", type: "vision", fields: { model: "m" } }],
    links: [["t", "text", "v"], ["p", "image", "w"]].map(([node, port, to], i) => ({ id: String(i), from: { node, port }, to: { node: to, port: "image" } })),
  }, { apiKey: "k", fetch: async (url, { method = "GET" } = {}) => {
    both.push(`${method} ${String(url).replace(/^https:.*/, "provider")}`);
    return method === "GET" ? new Response(PNG, { headers: { "content-type": "image/png" } }) : Response.json({ choices: [{ message: { content: "ok" } }], cost: 0 });
  } });
  await assert.rejects(wf.run());
  assert.deepEqual(both, ["GET http://127.0.0.1/b.png", "POST provider"], "only the link in the input step is read");
  const open = await look("https://pictures.example/pic.png", { from: { type: "text", port: "text", fields: { text: "https://pictures.example/pic.png" } } });
  assert.deepEqual(open, { asked: "https://pictures.example/pic.png", read: [], error: null });
});

test("a file is of the wanted kind when its server or its bytes say so", async () => {
  const kindOf = async (kind, type, bytes = PNG) => {
    const url = await readFileOfKind("http://localhost/f", kind, { fetch: async () => new Response(bytes, { headers: type ? { "content-type": type } : {} }) });
    return url && url.slice(5, url.indexOf(";"));
  };
  assert.equal(await kindOf("image", "image/webp"), "image/webp");
  assert.equal(await kindOf("image", "text/plain"), "image/png");
  assert.equal(await kindOf("image", "application/octet-stream", new Uint8Array(9)), "image/png");
  assert.equal(await kindOf("audio", "video/webm", new Uint8Array(9)), "video/webm");
  assert.equal(await kindOf("audio", "image/png"), null);
  assert.equal(await kindOf("image", "text/html"), null);
  assert.equal(await kindOf("image", "image/png", new Uint8Array(0)), null);
});

test("the format of a sound comes from its type, or else from its bytes", () => {
  const formats = { "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/x-wav": "wav", "audio/wave": "wav", "audio/vnd.wave": "wav", "audio/x-m4a": "m4a", "AUDIO/OGG;codecs=opus": "ogg", "": "wav", "audio/": "wav" };
  for (const [type, format] of Object.entries(formats)) assert.equal(audioFormat(`data:${type};base64,AAAA`), format, type);
  assert.equal(audioFormat("data:;base64,SUQzBAAA"), "mp3");
  assert.equal(audioFormat("data:application/octet-stream;base64,ZkxhQwAA"), "flac");
});
