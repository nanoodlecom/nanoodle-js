/** Mask: where it is white, and how it grows. The kit pins the pixels (conformance/cases/media/mask.json). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodePng, encodePngRgba } from "../src/image-ops.mjs";
import { maskImage, maskOf } from "../src/mask.mjs";
import { bytesToDataUrl, dataUrlBytes } from "../src/media.mjs";

test("maskOf: grows and shrinks by every pixel within the distance", async () => {
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647, w = 37, h = 23;
  const on = Array.from({ length: w * h }, () => random() < 0.02);
  const picture = (mark) => ({ w, h, rgba: Uint8Array.from(on.flatMap((v) => [0, 0, 0, v === mark ? 255 : 0])) });
  const near = (i, r) => on.some((o, j) => o && (i % w - j % w) ** 2 + (Math.floor(i / w) - Math.floor(j / w)) ** 2 <= r * r);
  for (const r of [1, 3, 8]) {
    const grown = await maskOf(picture(true), { grow: r });
    assert.ok(grown.every((v, i) => v === (near(i, r) ? 1 : 0)), `${r} pixels wider`);
    if (r === 8) continue; // nothing white would be left
    const shrunk = await maskOf(picture(false), { grow: -r });
    assert.ok(shrunk.every((v, i) => v === (near(i, r) ? 0 : 1)), `${r} pixels narrower`);
  }
});

test("maskImage: a large picture and a long distance take no time to speak of", { timeout: 60000 }, async () => {
  const w = 1500, h = 1200, rgba = new Uint8Array(w * h * 4);
  for (let i = 3; i < rgba.length; i += 4 * 97) rgba[i] = 255;
  const out = await decodePng(dataUrlBytes(await maskImage(bytesToDataUrl(await encodePngRgba(w, h, rgba), "image/png"), { grow: 1000 })).bytes);
  assert.deepEqual([out.w, out.h], [w, h]);
  assert.ok(out.rgba.every((v) => v === 255));
});

test("maskImage: stops when the run is cancelled", async () => {
  const signal = AbortSignal.abort();
  await assert.rejects(maskImage("data:image/png;base64,AA==", {}, { signal }), (e) => e.name === "AbortError" || e.code === "cancelled");
});
