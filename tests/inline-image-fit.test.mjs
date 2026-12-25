/**
 * Oversized inline images: NanoGPT 413s any request body over ~4.4 MB
 * (FUNCTION_PAYLOAD_TOO_LARGE — no upload endpoint exists), and modern image
 * models return 4K PNGs (~13 MB as base64). fitImageInline compresses them before
 * the send, and takes away pixels only when that is not enough, so
 * generate→animate/edit/describe chains survive instead of dying at the body-size
 * preflight.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { Workflow } from "../src/index.mjs";
import { fitImageInline, INLINE_IMAGE_BUDGET } from "../src/local-media.mjs";
import { RUNNERS } from "../src/nodes.mjs";
import { NanoClient } from "../src/client.mjs";
import { MEDIA_INLINE_MAX } from "../src/media.mjs";
import { startMockServer, mockOpts, PNG_DATA_URL } from "./harness/mock-server.mjs";

const hasFfmpeg = !spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).error
  && spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

function skipWithoutFfmpeg(t) {
  // t.skip() returns undefined and does NOT abort the body: return true so callers
  // (`if (skipWithoutFfmpeg(t)) return;`) actually stop before shelling out to ffmpeg.
  if (!hasFfmpeg) { t.skip("ffmpeg not on PATH"); return true; }
  return false;
}

/** Incompressible noise PNG well over the inline cap (pure resize path handles it). */
async function bigNoisePng(dir) {
  const path = join(dir, "noise.png");
  const r = spawnSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "color=c=gray:size=1600x1600", "-frames:v", "1",
    "-vf", "noise=alls=100:allf=t", path,
  ], { stdio: "ignore" });
  assert.equal(r.status, 0);
  const url = `data:image/png;base64,${(await readFile(path)).toString("base64")}`;
  assert.ok(url.length > MEDIA_INLINE_MAX, "fixture must exceed the inline cap");
  return url;
}

test("fitImageInline: passthrough for fitting data URLs and http(s) URLs", async () => {
  assert.equal(await fitImageInline(PNG_DATA_URL), PNG_DATA_URL);
  assert.equal(await fitImageInline("https://cdn.example/a.png"), "https://cdn.example/a.png");
});

test("fitImageInline: oversized PNG shrinks under the send budget", async (t) => {
  if (skipWithoutFfmpeg(t)) return;
  const dir = await mkdtemp(join(tmpdir(), "nn-fit-"));
  try {
    const big = await bigNoisePng(dir);
    let sizes = null;
    const out = await fitImageInline(big, { onShrink: (found) => { sizes = found; } });
    assert.match(out, /^data:image\//);
    assert.ok(out.length <= INLINE_IMAGE_BUDGET, `still ${out.length} bytes`);
    assert.deepEqual(sizes?.from, { w: 1600, h: 1600 });
    assert.deepEqual(sizes.to, { w: 1600, h: 1600 }, "a JPEG of the same size fits");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** A picture of random pixels as a data: URL, with every pixel solid or some of them see-through. */
async function noise(width, height, kind, { alpha = false, orientation } = {}) {
  const channels = alpha ? 4 : 3;
  let image = sharp(randomBytes(width * height * channels), { raw: { width, height, channels } });
  if (orientation) image = image.withMetadata({ orientation });
  const file = await image[kind](kind === "png" ? { compressionLevel: 1 } : { quality: 100 }).toBuffer();
  const url = `data:image/${kind};base64,${file.toString("base64")}`;
  assert.ok(url.length > INLINE_IMAGE_BUDGET, "fixture must be over the budget");
  return url;
}
const facts = async (url) => {
  const { format, width, height, hasAlpha } = await sharp(Buffer.from(url.slice(url.indexOf(",") + 1), "base64")).metadata();
  return { format, width, height, hasAlpha };
};

test("fitImageInline: an opaque picture becomes a JPEG at its own size, whatever it was", async () => {
  for (const [kind, w, h] of [["png", 1500, 1000], ["jpeg", 2400, 1700], ["webp", 2400, 1700]]) {
    let sizes;
    const out = await fitImageInline(await noise(w, h, kind), { onShrink: (found) => { sizes = found; } });
    assert.deepEqual(await facts(out), { format: "jpeg", width: w, height: h, hasAlpha: false }, kind);
    assert.deepEqual(sizes, { from: { w, h }, to: { w, h } }, kind);
    assert.ok(out.length <= INLINE_IMAGE_BUDGET, kind);
  }
});

test("fitImageInline: pixels go only when a JPEG of the full size is too large, and a photo stays upright", async () => {
  let sizes;
  const out = await fitImageInline(await noise(2400, 1200, "jpeg", { orientation: 6 }), { budget: 1_000_000, onShrink: (found) => { sizes = found; } });
  assert.deepEqual(sizes.from, { w: 1200, h: 2400 });
  assert.ok(sizes.to.h < 2400 && sizes.to.h === 2 * sizes.to.w, `${sizes.to.w}x${sizes.to.h}`);
  assert.deepEqual(await facts(out), { format: "jpeg", width: sizes.to.w, height: sizes.to.h, hasAlpha: false });
  assert.ok(out.length <= 1_000_000);
});

test("fitImageInline: a turn that is noted in a WebP is not applied, as in browsers", async () => {
  let sizes;
  const url = await noise(3000, 1500, "webp", { orientation: 6 });
  const out = await fitImageInline(url, { budget: url.length - 1, onShrink: (found) => { sizes = found; } });
  assert.deepEqual(sizes.from, { w: 3000, h: 1500 });
  const { width, height } = await facts(out);
  assert.equal(width, 2 * height);
});

test("fitImageInline: a picture with see-through pixels stays a PNG with them", async () => {
  let sizes;
  const out = await fitImageInline(await noise(1200, 1100, "png", { alpha: true }), { onShrink: (found) => { sizes = found; } });
  const made = await facts(out);
  assert.deepEqual([made.format, made.hasAlpha], ["png", true]);
  assert.ok(made.width < 1200 && made.width === sizes.to.w, String(made.width));
});

test("fitImageInline: a browser redraws JPEG and WebP with its canvas, without any Node module", async (t) => {
  // A canvas of a phone that paints nothing on more than 6 million pixels. A JPEG takes a byte per pixel at
  // quality 0.92 and half of that at 0.8, a PNG three.
  const asked = [], drawn = [];
  class Canvas {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext() {
      const works = this.width * this.height <= 6e6;
      return {
        fillRect() {}, clearRect() {}, drawImage() {},
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(works && !(Canvas.seeThrough && h > 1) ? 255 : 0) }),
      };
    }
    async convertToBlob({ type, quality }) {
      drawn.push([type, quality, this.width, this.height]);
      return new Blob([new Uint8Array(this.width * this.height * (type === "image/png" ? 3 : quality > 0.9 ? 1 : 0.5))], { type });
    }
  }
  const had = { createImageBitmap: globalThis.createImageBitmap, OffscreenCanvas: globalThis.OffscreenCanvas };
  const hook = registerHooks({ resolve(specifier, context, next) { asked.push(specifier); return next(specifier, context); } });
  t.after(() => { hook.deregister(); Object.assign(globalThis, had); });
  Object.assign(globalThis, { OffscreenCanvas: Canvas, createImageBitmap: async () => ({ width: 4000, height: 2000 }) });
  const file = (...head) => "data:application/octet-stream;base64," + Buffer.concat([Buffer.from(head), Buffer.alloc(4_000_000)]).toString("base64");
  const jpeg = file(0xff, 0xd8, 0xff, 0xe0);
  const webp = "data:image/webp;base64," + Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1"), Buffer.alloc(4_000_000)]).toString("base64");

  for (const url of [jpeg, webp]) {
    drawn.length = 0;
    let sizes;
    const out = await fitImageInline(url, { onShrink: (found) => { sizes = found; } });
    assert.match(out.slice(0, 40), /^data:image\/jpeg;base64,/);
    assert.deepEqual(sizes, { from: { w: 4000, h: 2000 }, to: { w: 2896, h: 1448 } });
    assert.deepEqual(drawn, [["image/jpeg", 0.92, 2896, 1448], ["image/jpeg", 0.8, 2896, 1448]], "nothing blank was sent");
  }
  Canvas.seeThrough = true;
  drawn.length = 0;
  assert.match((await fitImageInline(webp)).slice(0, 40), /^data:image\/png;base64,/);
  assert.deepEqual(drawn.map(([type, , w]) => [type, w]), [["image/png", 2896], ["image/png", 2048], ["image/png", 1448]]);
  assert.deepEqual(asked, [], "no module was asked for");
});

test("a picture that lost pixels leaves a warning with both sizes, one that did not only a remark", async () => {
  const run = async (image) => {
    const notes = [], remarks = [];
    let sent;
    await RUNNERS.vision({ id: "n", type: "vision", fields: { model: "m" } }, { image },
      { chat: async (request) => { sent = request; return "ok"; }, note: (code, message) => notes.push([code, message]), progress: (message) => remarks.push(message) });
    return { notes, remarks, sent };
  };
  const kept = await run(await noise(1500, 1000, "png"));
  assert.deepEqual(kept.notes, []);
  assert.match(kept.remarks.join("\n"), /still 1500×1000/);
  const lost = await run(await noise(1200, 1100, "png", { alpha: true }));
  assert.equal(lost.notes.length, 1);
  assert.equal(lost.notes[0][0], "image-resized");
  assert.match(lost.notes[0][1], /\d+×\d+ instead of 1200×1100/);
});

/** Run one step against the real client with an offline provider: what it posted, and what the report would say. */
async function send(type, fields, inp, ctx = {}) {
  const bodies = [], notes = [];
  const json = (value) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
  const client = new NanoClient({ apiKey: "test", baseUrl: "http://127.0.0.1:9", pollIntervals: { video: 1, model3d: 1 }, fetch: async (url, init) => {
    if (init?.method !== "POST") return json({ data: { status: "COMPLETED", output: type === "model3d" ? { kind: "3d", format: "glb", model_url: "https://cdn.example/m.glb" } : { video: { url: "https://cdn.example/v.mp4" } } } });
    bodies.push({ length: init.body.length, ...JSON.parse(init.body) });
    return json({ runId: "r", data: [{ url: "https://cdn.example/x.png" }], choices: [{ message: { content: "ok" } }] });
  } });
  let error = null;
  try {
    await RUNNERS[type]({ id: "n", type, fields: { model: "m", prompt: "p", ...fields } }, inp, { note: (code) => notes.push(code), inputDropped: (message) => notes.push(message), progress: () => {},
      image: (request) => client.image(request), chat: (...request) => client.chat(...request), video: (...request) => client.video(...request), ...ctx });
  } catch (e) { error = e; }
  return { bodies, notes, error };
}
const inline = (type, length) => `data:${type};base64,`.padEnd(length, "A");
const same = (a, b, what) => { assert.equal(a?.length, b.length, what); assert.ok(a === b, what); };

test("pictures that are each too large go out together, each in its share of the request", async () => {
  const wide = await noise(2400, 1600, "jpeg"), tall = await noise(1600, 2400, "jpeg");
  const views = { model3d: [{ id: "m", modalities: ["image"], supported_parameters: { parameters: { images: { type: "array", minItems: 2, maxItems: 4 } } } }] };
  const clip = inline("video/mp4", 1_500_000), song = "data:audio/wav;base64," + "A".repeat(2_000_000);
  for (const [name, type, inp, find, ctx] of [
    ["edit", "edit", { image: wide, image2: tall }, (b) => b.imageDataUrl],
    ["start and end", "ivideo", { image: wide, endframe: tall }, (b) => [b.imageDataUrl, b.last_image]],
    ["chat", "llm", { img: wide, img2: tall }, (b) => b.messages.at(-1).content.slice(1).map((part) => part.image_url.url)],
    ["chat and a sound", "llm", { img: wide, img2: tall, audio: song }, (b) => b.messages.at(-1).content.slice(1, 3).map((part) => part.image_url.url)],
    ["character and keyframe", "vedit", { video: "https://cdn.example/v.mp4", image: wide, keyframe: tall }, (b) => [b.imageDataUrl, b.keyframes[0].image_url]],
    ["beside a clip", "vedit", { video: clip, image: wide, keyframe: tall }, (b) => { same(b.videoDataUrl, clip); return [b.imageDataUrl, b.keyframes[0].image_url]; }],
    ["views", "model3d", { image: wide, image2: tall }, (b) => b.images, { catalog: views }],
  ]) {
    const { bodies, notes, error } = await send(type, {}, inp, ctx);
    assert.equal(error, null, name);
    assert.equal(bodies.length, 1, name);
    assert.ok(bodies[0].length <= MEDIA_INLINE_MAX, name);
    const [first, second] = await Promise.all(find(bodies[0]).map(facts));
    assert.deepEqual([first.format, second.format], ["jpeg", "jpeg"], name);
    assert.ok(first.width > first.height && second.height > second.width, name + ": in their order");
    assert.ok(Math.min(first.width, second.height) >= 1024, `${name}: ${first.width} and ${second.height}`);
    assert.deepEqual(notes, ["image-resized", "image-resized"], name);
  }
});

test("a small picture leaves its part of the room to a large one, and pictures that fit are not touched", async () => {
  const large = await noise(2400, 1600, "jpeg"), small = inline("image/png", 300_000);
  const mixed = await send("edit", {}, { image: small, image2: large, image3: "https://cdn.example/i.png" });
  assert.equal(mixed.error, null);
  same(mixed.bodies[0].imageDataUrl[0], small);
  assert.ok(mixed.bodies[0].imageDataUrl[1].length > 2_300_000, "more than half of the room");
  assert.equal(mixed.bodies[0].imageDataUrl[2], "https://cdn.example/i.png");

  // Over what is planned for pictures, but not over what a request may have.
  const pair = [inline("image/png", 2_290_000), inline("image/png", 2_290_000)];
  const whole = await send("edit", {}, { image: pair[0], image2: pair[1] });
  assert.equal(whole.error, null);
  whole.bodies[0].imageDataUrl.forEach((url, i) => same(url, pair[i]));
  assert.deepEqual(whole.notes, []);
});

test("a large picture leaves room for a long text to a chat model", async () => {
  const image = await noise(2400, 1600, "jpeg");
  for (const text of ["a \"line\"\n".repeat(60_000), "字".repeat(300_000)]) {
    for (const [type, fields, inp] of [["llm", { prompt: text }, { img: image }], ["llm", { system: text }, { img: image }], ["vision", { q: text }, { image }]]) {
      const { bodies, error } = await send(type, fields, inp);
      assert.equal(error, null, type);
      assert.equal(bodies.length, 1, type);
    }
  }
  const alone = await send("llm", { prompt: "a".repeat(4_700_000) }, {});
  assert.match(alone.error?.message, /^request body is too large/, "no picture is to blame");
  assert.equal(alone.bodies.length, 0);
});

test("files that do not fit however small the pictures get are refused before anything is sent", async () => {
  const image = await noise(2400, 1600, "jpeg");
  const beside = await send("vedit", {}, { video: inline("video/mp4", 4_475_000), image });
  assert.equal(beside.error?.code, "body-too-large");
  assert.match(beside.error.message, /^this video is too large to send/, "named after what fills the request");
  const seeThrough = await noise(1200, 1100, "png", { alpha: true });
  const many = await send("edit", {}, Object.fromEntries(Array.from({ length: 8 }, (_, i) => ["image" + (i + 1), seeThrough])));
  assert.equal(many.error?.code, "body-too-large");
  const unreadable = await send("edit", {}, { image1: inline("image/png", 3_000_000), image2: image });
  assert.equal(unreadable.error?.code, "body-too-large");
  assert.match(unreadable.error.message, /couldn't be resized down/);
  assert.deepEqual([beside, many, unreadable].map((run) => [run.bodies.length, run.notes.length]), [[0, 0], [0, 0], [0, 0]]);
});

test("ivideo: a 4K-class upstream image is downscaled into the generate-video body", async (t) => {
  if (skipWithoutFfmpeg(t)) return;
  const dir = await mkdtemp(join(tmpdir(), "nn-fit-"));
  try {
    const big = await bigNoisePng(dir);
    const srv = await startMockServer();
    t.after(() => srv.close());
    srv.script("POST /api/generate-video", { json: { runId: "v1", cost: 0.1 } });
    srv.script("GET /api/video/status", { json: { status: "COMPLETED", output: { url: "https://cdn.example/v.mp4" } } });

    const wf = Workflow.fromJSON({
      nodes: [
        { id: "n1", type: "upload", fields: { image: big } },
        { id: "n2", type: "ivideo", name: "Vid", fields: { model: "test-i2v", prompt: "go" } },
      ],
      links: [{ id: "l1", from: { node: "n1", port: "image" }, to: { node: "n2", port: "image" } }],
    }, mockOpts(srv));
    const result = await wf.run({});

    const body = srv.of("POST /api/generate-video")[0].json;
    assert.match(body.imageDataUrl, /^data:image\//);
    assert.ok(body.imageDataUrl.length <= INLINE_IMAGE_BUDGET, `sent ${body.imageDataUrl.length} bytes`);
    assert.equal(result.get("Vid").url, "https://cdn.example/v.mp4");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("run inputs: an oversized image input is no longer refused at load time", async (t) => {
  if (skipWithoutFfmpeg(t)) return;
  const dir = await mkdtemp(join(tmpdir(), "nn-fit-"));
  try {
    const big = await bigNoisePng(dir);
    const srv = await startMockServer();
    t.after(() => srv.close());
    srv.script("POST /api/generate-video", { json: { runId: "v1", cost: 0.1 } });
    srv.script("GET /api/video/status", { json: { status: "COMPLETED", output: { url: "https://cdn.example/v.mp4" } } });

    const wf = Workflow.fromJSON({
      nodes: [
        { id: "n1", type: "upload", fields: {} },
        { id: "n2", type: "ivideo", name: "Vid", fields: { model: "test-i2v", prompt: "go" } },
      ],
      links: [{ id: "l1", from: { node: "n1", port: "image" }, to: { node: "n2", port: "image" } }],
    }, mockOpts(srv));
    const result = await wf.run({ Image: big }); // pre-fix: threw "too large to send inline" before any node ran
    assert.equal(result.get("Vid").url, "https://cdn.example/v.mp4");
    const body = srv.of("POST /api/generate-video")[0].json;
    assert.ok(body.imageDataUrl.length <= INLINE_IMAGE_BUDGET);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
