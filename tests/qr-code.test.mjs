/** QR code: what it holds, and the kit's reader. The kit pins the pictures (conformance/cases/media/qr.json). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { contents, qr, squaresFor } from "../src/page-assets/qr/qr.mjs";
import { checkQrPicture, plainQr, qrContents, tilePlace } from "../src/qr-code.mjs";
import { checkMatcher, match } from "../conformance/lib/match.mjs";
import { readQr } from "../conformance/lib/qr.mjs";

const LINK = "https://nanoodle.com";

test("qrContents: the same as the website's module", () => {
  const parts = ["a", "Z", "9", "-", ".", ".com", ".Io", ".museum", "www.", "/", "?", "#", ":", ":80", " ", "\n", "\ufeff", "é", "end.Then", "@", "https://", "HTTP://", "\ud800", "K", "ſ"];
  let seed = 3;
  const next = (n) => (seed = seed * 16807 % 2147483647) % n;
  let links = 0;
  for (let i = 0; i < 20000; i++) {
    const text = Array.from({ length: 1 + next(6) }, () => parts[next(parts.length)]).join("");
    if (!text.trim()) continue;
    assert.equal(qrContents(text), contents(text), JSON.stringify(text));
    if (contents(text) !== text.trim()) links++;
  }
  assert.ok(links > 100, `${links} bare links`);
});

test("qrContents: refuses exactly what the website's module cannot hold", () => {
  for (const text of ["x".repeat(666), "x".repeat(667), "é".repeat(333), "é".repeat(334), "\ud800".repeat(222), "\ud800".repeat(223),
    "example.com/".padEnd(658, "x"), "example.com/".padEnd(659, "x")]) {
    let fits = true;
    try { qr(contents(text)); } catch { fits = false; }
    if (fits) qrContents(text);
    else assert.throws(() => qrContents(text), { code: "invalid-input", message: /too long/ });
  }
  for (const none of ["", " \n\ufeff", null, undefined]) assert.throws(() => qrContents(none), { code: "missing-input" });
});

test("qrContents: a very long text is refused at once", { timeout: 5000 }, () => {
  for (const text of ["a".repeat(5e6), "a.".repeat(2e6)]) assert.throws(() => qrContents(text), { code: "invalid-input" });
});

test("tilePlace: the smallest square is 6 pixels and the tile at most 60 % of the short side", () => {
  assert.deepEqual(tilePlace(370, 1000, 37, "top left"), { cell: 6, side: 222, left: 17, top: 17 });
  assert.throws(() => tilePlace(369, 1000, 37, "top left"), { code: "media-failed" });
  assert.deepEqual(tilePlace(2000, 1001, 37, "center"), { cell: 8, side: 296, left: 852, top: 352 });
});

test("checkQrPicture: refuses before the run exactly what tilePlace refuses, for every length of text", () => {
  for (let bytes = 1; bytes <= 666; bytes++) {
    const text = "x".repeat(bytes), n = qr(text).size + 8, least = Math.ceil(n * 6 / 0.6);
    checkQrPicture(text, { short: least });
    tilePlace(least, least, n);
    assert.throws(() => checkQrPicture(text, { short: least - 1 }), { code: "media-failed", message: /too small/ }, `${bytes} bytes`);
    assert.throws(() => tilePlace(least - 1, least, n), { code: "media-failed" });
  }
  checkQrPicture(LINK, {}); // a picture of unknown size
});

test("plainQr: stops when the run is cancelled", async () => {
  await assert.rejects(plainQr(LINK, "", "", { signal: AbortSignal.abort() }), (e) => e.name === "AbortError" || e.code === "cancelled");
});

/** A code of squares of 5 pixels, some of them turned over. */
function drawn(text, wrong = []) {
  const code = qr(text), squares = squaresFor(code), n = code.size + 8;
  for (const [x, y] of wrong) squares[(y + 4) * n + x + 4] ^= 1;
  const pixel = (x, y) => { const v = squares[Math.floor(y / 5) * n + Math.floor(x / 5)] ? 40 : 210; return [v, v, v, 255]; };
  return [pixel, { at: [20, 20], cell: 5, size: code.size }];
}

test("the kit's reader reads every size, and repairs a damaged code", () => {
  for (let bytes = 1; bytes <= 666; bytes += bytes < 50 ? 7 : 41) {
    const text = "x".repeat(bytes), { version, level } = qr(text), read = readQr(...drawn(text));
    assert.deepEqual([read.text, read.version, read.level, read.flaws], [text, version, level, 0]);
  }
  const damaged = readQr(...drawn(LINK, [[10, 10], [20, 12], [15, 24], [28, 28], [3, 3], [8, 0]]));
  assert.equal(damaged.text, LINK);
  assert.ok(damaged.flaws >= 5, `${damaged.flaws} flaws`);
  const lost = Array.from({ length: 200 }, (_, i) => [9 + i % 20, 9 + Math.floor(i / 20)]);
  assert.throws(() => readQr(...drawn(LINK, lost)), /too many bytes|cannot be read/);
});

test("the kit's matcher tells a code with another text, in another place or with a typo in the case", async () => {
  const picture = await plainQr("nanoodle.com", "", ""), where = { at: [121, 121], cell: 27, size: 29 };
  const compare = (more) => match(picture, { $media: "image/png", qr: { text: LINK, ...where, ...more } }, "x");
  assert.deepEqual(await compare({ version: 3, level: "H" }), []);
  assert.deepEqual((await compare({ text: "https://example.com" })).map((f) => f.at), ["x.qr.text"]);
  assert.deepEqual((await compare({ level: "M" })).map((f) => f.at), ["x.qr.level"]);
  assert.equal((await compare({ at: [94, 121] })).length, 1);
  assert.deepEqual(checkMatcher({ $media: "image/png", qr: { text: LINK, where } }, "x"), ['x.qr: unknown key "where"']);
});
