/** Pictures in the form and size that a model takes (image-fit.mjs, picture-size.mjs, source-shape.mjs). */
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { headerSize, sizeLimit } from "../src/picture-size.mjs";
import { modelImage } from "../src/image-fit.mjs";
import { maskToSource } from "../src/image-ops.mjs";
import { bytesToDataUrl, dataUrlBytes } from "../src/media.mjs";
import { RUNNERS } from "../src/nodes.mjs";

const made = async (w, h, format, { alpha = 1, orientation, ...options } = {}) => {
  const picture = sharp({ create: { width: w, height: h, channels: 4, background: { r: 10, g: 200, b: 30, alpha } } });
  return new Uint8Array(await (orientation ? picture.withMetadata({ orientation }) : picture)[format](options).toBuffer());
};

test("the size of a picture is read from its first bytes", async () => {
  for (const [format, options] of [["png"], ["jpeg"], ["webp"], ["webp", { lossless: true }], ["webp", { alpha: 0.5 }], ["gif"]]) {
    const bytes = await made(301, 77, format, options);
    assert.deepEqual(headerSize(bytes), { w: 301, h: 77 }, format + JSON.stringify(options));
    assert.equal(headerSize(bytes.subarray(0, 8)), null, format + " cut off");
  }
  assert.deepEqual(headerSize(await made(301, 77, "jpeg", { orientation: 6 })), { w: 77, h: 301 }, "a camera's rotation counts");
  assert.equal(headerSize(new TextEncoder().encode("<svg/>")), null);
});

test("a limit never enlarges, keeps the shape and counts rounded sides", () => {
  const pixels = sizeLimit({ id: "m", supported_parameters: { input_image_constraints: { provider: { max_total_pixels: 1_000_000 } } } }, {});
  for (let i = 0; i < 500; i++) {
    const [w, h] = [1 + randomBytes(2).readUInt16LE() % 6000, 1 + randomBytes(2).readUInt16LE() % 6000];
    const out = pixels({ w, h });
    // The shorter side may be rounded up by half a pixel, which the 0.2% cover unless the picture is a very narrow strip.
    const most = w * h <= 1_000_000 ? w * h : 998_000 + Math.max(out.w, out.h) / 2;
    assert.ok(out.w * out.h <= most, `${w}x${h} -> ${out.w}x${out.h}`);
    assert.ok(out.w <= w && out.h <= h);
  }
  assert.equal(sizeLimit({ id: "m" }, {}), null, "nothing listed, no limit");
});

test("a picture that is only too large goes out as it is when it cannot be redrawn", async () => {
  const broken = Buffer.from((await made(300, 200, "png")).subarray(0, 60)).toString("base64");
  const url = "data:image/png;base64," + broken;
  assert.equal(await modelImage(url, { limit: () => ({ w: 30, h: 20 }) }), url);
});

test("a redrawn picture that has to lose pixels takes its mask along", async () => {
  // See-through noise: as a PNG it is far over the limit, and it cannot become a JPEG.
  const noise = await sharp(randomBytes(1300 * 1000 * 4), { raw: { width: 1300, height: 1000, channels: 4 } }).tiff({ compression: "lzw" }).toBuffer();
  const mask = bytesToDataUrl(await made(13, 10, "png")), sent = [], notes = [];
  await RUNNERS.inpaint({ id: "n", type: "inpaint", fields: { model: "m", prompt: "p", mask } }, { image: bytesToDataUrl(noise, "image/tiff") }, {
    image: async (request) => { sent.push(request); return [mask]; },
    note: (code) => notes.push(code),
  });
  assert.equal(sent.length, 1);
  const [picture, over] = [sent[0].imageDataUrl, sent[0].maskDataUrl].map((url) => headerSize(dataUrlBytes(url).bytes));
  assert.deepEqual(picture, over);
  assert.ok(picture.w < 1300 && sent[0].imageDataUrl.length + sent[0].maskDataUrl.length < 4.4 * 1024 * 1024, JSON.stringify(picture));
  assert.deepEqual(notes, ["image-resized"]);
});

test("white in a mask stays white, whatever the version of ffmpeg", async () => {
  // A GIF is left to ffmpeg. The right half is clear, so it is laid on black.
  const half = await sharp({ create: { width: 8, height: 8, channels: 4, background: "#fff" } })
    .extend({ right: 8, background: { r: 0, g: 0, b: 0, alpha: 0 } }).gif().toBuffer();
  const mask = await maskToSource(bytesToDataUrl(half, "image/gif"), bytesToDataUrl(await made(16, 8, "png")));
  const { data, info } = await sharp(dataUrlBytes(mask).bytes).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [16, 8, 3]);
  const at = (x) => [...data.subarray(x * 3, x * 3 + 3)];
  assert.deepEqual([at(0), at(7), at(8), at(15)], [[255, 255, 255], [255, 255, 255], [0, 0, 0], [0, 0, 0]]);
});

test("a data: URL without base64 is read as a browser reads it", () => {
  const read = (body) => [...dataUrlBytes("data:image/svg+xml," + body).bytes];
  const bytes = (text) => [...new TextEncoder().encode(text)];
  assert.deepEqual(read('width="50%" fill="%23f00" 5%2 %zz %'), bytes('width="50%" fill="#f00" 5%2 %zz %'));
  assert.deepEqual(read("%C3%A9é"), bytes("éé"));
  assert.deepEqual(read("%89PNG%0D%0a"), [0x89, ...bytes("PNG\r\n")], "bytes that are no text");
});

test("a browser draws an SVG through an image element, because it makes no bitmap from one", async (t) => {
  const drawn = [], had = {};
  const stubs = {
    Image: class { naturalWidth = 10; naturalHeight = 20; set src(url) { drawn.push(url.slice(0, 18)); queueMicrotask(() => this.onload()); } },
    createImageBitmap: async () => { throw new Error("not for an SVG"); },
    OffscreenCanvas: class {
      constructor(width, height) { drawn.push([width, height]); }
      getContext() { return { fillRect() {}, clearRect() {}, drawImage() {}, getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }) }; }
      convertToBlob({ type }) { return new Blob(["x"], { type }); }
    },
  };
  for (const name of Object.keys(stubs)) had[name] = globalThis[name];
  t.after(() => Object.assign(globalThis, had));
  Object.assign(globalThis, stubs);
  assert.match(await modelImage("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"), /^data:image\/png/);
  assert.equal(drawn[0], "data:image/svg+xml");
  assert.deepEqual(drawn.at(-1), [512, 1024]);
});

test("a slow link does not hold up an edit once the run is stopped", async () => {
  const stop = new AbortController();
  let sent = 0;
  const run = RUNNERS.edit({ id: "n", type: "edit", fields: { model: "m", prompt: "p", matchSource: true } }, { image: "https://pictures.example/a.png" }, {
    catalog: { image: [{ id: "m", supported_parameters: { resolutions: ["1:1", "16:9"] } }] },
    signal: stop.signal,
    fetch: () => new Promise(() => {}),
    image: async () => { sent++; return []; },
  });
  setTimeout(() => stop.abort(), 20);
  await assert.rejects(run, (e) => e.code === "aborted" || e.name === "AbortError");
  assert.equal(sent, 0);
});
