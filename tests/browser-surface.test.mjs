/**
 * Phase A replace-prep: media/workflow core must not top-level-import Node
 * builtins, and the browser entry must re-export the public surface.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = (name) => readFileSync(join(ROOT, "src", name), "utf8");

function topLevelNodeImports(code) {
  // Match static import … from "node:…" only (not dynamic import() or strings in comments after //)
  const hits = [];
  for (const line of code.split("\n")) {
    const t = line.trim();
    if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) continue;
    if (/^import\s/.test(t) && /from\s+["']node:/.test(t)) hits.push(t);
  }
  return hits;
}

test("media.mjs has no top-level node: imports (browser-safe core)", () => {
  assert.deepEqual(topLevelNodeImports(src("media.mjs")), []);
});

test("workflow.mjs has no top-level node: imports", () => {
  assert.deepEqual(topLevelNodeImports(src("workflow.mjs")), []);
});

test("errors/graph/io/client/x402 have no top-level node: imports", () => {
  for (const f of ["errors.mjs", "graph.mjs", "io.mjs", "client.mjs", "x402.mjs", "mp4cat.mjs", "qr.mjs"]) {
    assert.deepEqual(topLevelNodeImports(src(f)), [], f);
  }
});

test("local-media/share/zlib/nodes have no top-level node: imports (Phase D: local graphs run in-browser)", () => {
  for (const f of ["local-media.mjs", "browser-media.mjs", "browser-mp4.mjs", "share.mjs", "zlib.mjs", "nodes.mjs", "documents.mjs", "split-text.mjs"]) {
    assert.deepEqual(topLevelNodeImports(src(f)), [], f);
  }
});

test("browser compression never requests a Node module, even with a process shim", async () => {
  // A caught import failure still triggers a browser security policy violation.
  // Shadow process inside this module only and observe actual import attempts.
  const requested = [];
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith("data:") && specifier.startsWith("node:")) requested.push(specifier);
      return next(specifier, context);
    },
  });
  try {
    for (const shim of ["undefined", "{ env: {} }", "{ browser: true, versions: { node: 'shim' } }"]) {
      const code = "const process = " + shim + ";\n" + src("zlib.mjs");
      const codec = await import("data:text/javascript," + encodeURIComponent(code));
      const bytes = Uint8Array.from([3, 1, 4, 1, 5, 9]);
      assert.deepEqual(await codec.inflate(await codec.deflate(bytes)), bytes);
    }
    assert.deepEqual(requested, []);
  } finally {
    hook.deregister();
  }
});

test("browser zlib path (Compression/DecompressionStream) interoperates with node:zlib", async () => {
  const { streamZlib } = await import("../src/zlib.mjs");
  const { deflateSync, gzipSync } = await import("node:zlib");
  const raw = new Uint8Array(2048).map((_, i) => (i * 7) & 255);

  // browser-deflate → browser-inflate round trip
  assert.deepEqual([...await streamZlib.inflate(await streamZlib.deflate(raw))], [...raw]);
  // node-deflate → browser-inflate (what a browser sees decoding an editor-minted PNG/link)
  assert.deepEqual([...await streamZlib.inflate(new Uint8Array(deflateSync(raw)))], [...raw]);
  // node-gzip → browser-gunzip (share links are gzip)
  assert.deepEqual([...await streamZlib.gunzip(new Uint8Array(gzipSync(raw)))], [...raw]);
});

test("browser PNG frames inflate from memory even when Blob streams are unavailable", async t => {
  const { streamZlib } = await import("../src/zlib.mjs");
  const { deflateSync } = await import("node:zlib");
  t.mock.method(Blob.prototype, "stream", () => { throw new Error("Blob stream unavailable"); });

  // Store instead of compressing to force more than one input chunk. Keep
  // bytes on each side of the frame to catch accidental whole-buffer reads.
  const frame = Uint8Array.from({ length: 131073 }, (_, i) => i & 255);
  const compressed = deflateSync(frame, { level: 0 });
  const bytes = new Uint8Array(compressed.length + 4);
  const slice = bytes.subarray(2, -2);
  slice.set(compressed);
  const pending = streamZlib.inflate(slice, frame.length);
  bytes.fill(0);
  assert.deepEqual(await pending, frame);
  const buffer = new Uint8Array(compressed).buffer;
  const whole = streamZlib.inflate(buffer, frame.length);
  new Uint8Array(buffer).fill(0);
  assert.deepEqual(await whole, frame);
  slice.set(compressed);
  assert.deepEqual(await streamZlib.inflate(new DataView(bytes.buffer, 2, slice.length), frame.length), frame);
  await assert.rejects(() => streamZlib.inflate(compressed, frame.length - 1), /declared image size/);
  const small = deflateSync(frame.subarray(0, 128));
  for (let i = 0; i < 12; i++) {
    assert.deepEqual(await streamZlib.inflate(small, 128), frame.subarray(0, 128));
  }
});

test("browser lax-gunzip recovers a member with a corrupted CRC trailer", async () => {
  const { streamZlib, gunzipLax } = await import("../src/zlib.mjs");
  const { gzipSync } = await import("node:zlib");
  const raw = new TextEncoder().encode(JSON.stringify({ v: 1, nodes: [{ id: "n1", type: "text" }], links: [] }));
  const gz = new Uint8Array(gzipSync(raw));
  gz[gz.length - 5] ^= 0xff; // stomp the CRC32/ISIZE trailer, body untouched
  await assert.rejects(() => streamZlib.gunzip(gz));                 // strict path refuses…
  assert.deepEqual([...await streamZlib.gunzipLax(gz)], [...raw]);   // …lax path recovers, byte-for-byte
  assert.deepEqual([...await gunzipLax(gz)], [...raw]);              // node path agrees
  assert.equal(await gunzipLax(new TextEncoder().encode("not gzip at all")), null);
});

test("pure PNG codec round-trips without Buffer (browser pixels contract)", async () => {
  const { decodePng, encodePngRgba } = await import("../src/local-media.mjs");
  const w = 3, h = 2;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { rgba[i * 4] = i * 40; rgba[i * 4 + 1] = 7; rgba[i * 4 + 2] = 200; rgba[i * 4 + 3] = 255; }
  const png = await encodePngRgba(w, h, rgba);
  assert.ok(png instanceof Uint8Array);
  const back = await decodePng(png);
  assert.equal(back.w, w);
  assert.equal(back.h, h);
  assert.deepEqual([...back.rgba], [...rgba]);
});

test("nanoodle/browser entry imports and re-exports Workflow + pure helpers", async () => {
  const browser = await import("../src/browser.mjs");
  assert.equal(typeof browser.Workflow, "function");
  assert.equal(typeof browser.Workflow.fromJSON, "function");
  assert.equal(typeof browser.NanoClient, "function");
  assert.equal(typeof browser.materialize, "function");
  assert.equal(typeof browser.deriveInputs, "function");
  assert.equal(typeof browser.bytesToBase64, "function");
  assert.equal(typeof browser.base64ToBytes, "function");
  assert.equal(typeof browser.MediaRef, "function");
  // Node-only helpers intentionally omitted from the browser surface
  assert.equal(browser.mediaFromFile, undefined);
});

test("bytesToBase64 / base64ToBytes round-trip without relying on Buffer API shape", async () => {
  const { bytesToBase64, base64ToBytes, bytesToDataUrl, dataUrlBytes } = await import("../src/media.mjs");
  const raw = new Uint8Array([0, 1, 2, 255, 128, 64]);
  const b64 = bytesToBase64(raw);
  assert.equal(typeof b64, "string");
  assert.deepEqual([...base64ToBytes(b64)], [...raw]);

  const url = bytesToDataUrl(raw, "application/octet-stream");
  assert.match(url, /^data:application\/octet-stream;base64,/);
  assert.deepEqual([...dataUrlBytes(url).bytes], [...raw]);
});

test("Workflow.fromJSON works with explicit apiKey and no process.env dependency", async () => {
  const { Workflow } = await import("../src/browser.mjs");
  const calls = [];
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null });
    return {
      ok: true, status: 200,
      headers: { get: () => null },
      json: async () => ({ choices: [{ message: { content: "ok" } }], cost: 0 }),
      text: async () => "",
    };
  };
  const wf = Workflow.fromJSON({
    nodes: [
      { id: "t1", type: "text", fields: { text: "hi" } },
      { id: "m1", type: "llm", fields: { model: "x" } },
    ],
    links: [{ id: "l1", from: { node: "t1", port: "text" }, to: { node: "m1", port: "prompt" } }],
  }, { apiKey: "test-key", fetch: fetchFn, quiet: true });

  const result = await wf.run({});
  assert.equal(result.get("LLM") || result.get("m1") || Object.values(result.outputs)[0], "ok");
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /chat\/completions/);
});
