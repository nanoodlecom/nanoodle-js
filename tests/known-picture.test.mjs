/** What is known of a picture before the run. The kit pins which runs that refuses (mask.json and qr.json in conformance/cases/media). */
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { pictureHead } from "../src/known-picture.mjs";
import { bytesToDataUrl } from "../src/media.mjs";

const make = (channels, alpha = 1) => sharp({ create: { width: 300, height: 200, channels, background: { r: 200, g: 90, b: 20, alpha } } });
const headOf = async (image) => pictureHead(bytesToDataUrl(await image.toBuffer()));

test("pictureHead: the shorter side and what is sure to be solid", async () => {
  const solid = { short: 200, solid: true }, open = { short: 200, solid: false };
  assert.deepEqual(await headOf(make(3).png()), solid);
  assert.deepEqual(await headOf(make(3).png({ palette: true })), solid);
  assert.deepEqual(await headOf(make(3).greyscale().png()), solid);
  assert.deepEqual(await headOf(make(4).png()), open, "a channel for opacity, though every pixel is solid");
  assert.deepEqual(await headOf(make(4, 0.5).png({ palette: true })), open, "a palette with a clear color");
  for (const jpeg of [make(3).jpeg(), make(3).jpeg({ progressive: true }), make(3).jpeg({ mozjpeg: true }), make(3).withMetadata({ orientation: 6 }).jpeg()]) {
    assert.deepEqual(await headOf(jpeg), solid);
  }
  assert.deepEqual(await headOf(make(3).webp()), solid);
  assert.deepEqual(await headOf(make(4, 0.5).webp()), {});
  assert.deepEqual(await headOf(make(3).webp({ lossless: true })), {});
  assert.deepEqual(await headOf(make(3).gif()), {});
});

test("pictureHead: a file that is cut off or no picture says nothing it cannot know", async () => {
  const jpeg = await make(3).jpeg().toBuffer(), png = await make(3).png().toBuffer();
  for (const file of [jpeg, png]) for (let n = 0; n < Math.min(300, file.length); n++) {
    const { short } = pictureHead(bytesToDataUrl(file.subarray(0, n)));
    assert.ok(short === undefined || short === 200, `${n} bytes`);
  }
  assert.deepEqual(pictureHead(bytesToDataUrl(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 16), "image/png")), { solid: true }, "the first bytes count, not the stated type");
  for (const none of ["", undefined, "https://files.example/a.jpg", "data:image/png,%", "data:text/plain,hello"]) assert.deepEqual(pictureHead(none), {});
});
