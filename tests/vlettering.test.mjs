import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import { findChromium, withChromium } from "../src/chromium.mjs";
import { SETTING_SPECS } from "../src/io-specs.mjs";
import { checkFilmWords, checkFinish, hasTimes } from "../src/lettering.mjs";
import { start } from "../src/page-drawing.mjs";
import { finishKey, LIVING } from "../src/page-assets/lettering/card.mjs";
import { pagesFrom } from "../src/page-assets/lettering/film.mjs";
import { QUICKER } from "../src/page-assets/vlettering.mjs";
import { drawFilm } from "../src/vlettering.mjs";

// What the conformance cases can't see: that the checks made before a run agree with the website's modules, and that
// drawing without a graphics chip was made quicker without changing a picture.

const ASSETS = new URL("../src/page-assets/", import.meta.url);
const refusal = (check) => { try { check(); return null; } catch (error) { return error.code; } };

test("the finishes are the website's, and are read as it reads them", () => {
  const known = ["patch", "thread", "inlay", ...LIVING];
  assert.deepEqual(SETTING_SPECS.vlettering.find(({ f }) => f === "finish").options, known);
  for (const name of [...known, "", null, undefined, "  ", "42", "Candy cane", "NORTHERN-LIGHTS", " light pen!", "velvet", "patchwork", "gold leaf", "né on"]) {
    assert.equal(refusal(() => checkFinish(name)), known.includes(finishKey(name)) ? null : "invalid-setting", String(name));
  }
});

test("words are refused early only when the film would refuse them, and every time is noticed", () => {
  const texts = ["", null, " \n\t\u00a0\ufeff\u2028", "\u0007", "Hi", "[0:12] Hi", "0:12 a\n0:14 b", "1:02:03,5 --> 1:02:04\nHi", "7:30 pm", "a\n\nb"];
  for (const text of texts) {
    const pages = pagesFrom(text);
    if (!hasTimes(text)) assert.equal(refusal(() => checkFilmWords(text)), pages.length ? null : "missing-input", JSON.stringify(text));
    if (pages.some((page) => page.from != null)) assert.ok(hasTimes(text), JSON.stringify(text));
  }
});

test("the quicker sums give the same pictures", async (t) => {
  const film = readFileSync(new URL("lettering/film.mjs", ASSETS), "utf8"), own = readFileSync(new URL("vlettering.mjs", ASSETS), "utf8");
  for (const [slow] of QUICKER) assert.equal(film.split(slow).length, 2, "the website changed a line that is replaced: " + slow.trim().slice(0, 60));
  if (!(await findChromium())) return t.skip("no chromium discoverable");
  const usual = own.replace("\n  drawQuicker();\n", "\n");
  assert.notEqual(usual, own);
  const pictures = (script) => withChromium("vlettering", undefined, async ({ open }) => {
    const hash = createHash("sha256");
    const run = await start(open, new Map([["/vlettering.mjs", { type: "text/javascript", bytes: script }]]), {
      "/alive"() {},
      async "/film"({ req }) { for await (const part of req) hash.update(part); },
    });
    // On a light ground a glowing finish goes through every part of its drawing.
    await run("vlettering", { fields: { text: "Go 🎉\nhey", finish: "neon", duration: "0.1", aspect: "1:1", start: "there", ending: "stay", backgroundColor: "#dfe8f0" } });
    return hash.digest("hex");
  });
  const [quick, slow] = await Promise.all([pictures(own), pictures(usual)]);
  assert.equal(quick, slow);
});

test("a picture that isn't taken, or doesn't come, is no sign of life", async (t) => {
  if (!(await findChromium())) return t.skip("no chromium discoverable");
  const stuck = (address, input) => withChromium("vlettering", undefined, async ({ open }) => {
    let last, waits = false;
    const alive = () => { last = Date.now(); };
    const run = await start(open, new Map(), { "/alive": alive, [address]() { alive(); waits = true; return new Promise(() => {}); } });
    run("vlettering", { fields: { text: "I", duration: "2", aspect: "1:1" }, ...input }).catch(() => {});
    for (const end = Date.now() + 20_000; Date.now() < end; await sleep(100)) if (waits && Date.now() > last + 2500) return;
    assert.fail(`${address} is stuck, and the page goes on as if it were not`);
  });
  await Promise.all([stuck("/film"), stuck("/clip", { clip: { width: 64, height: 64, seconds: 1, fps: 10, sound: false } })]);
});

test("a picture whose request breaks off is sent again, and the film is the same", async (t) => {
  if (!await findChromium()) return t.skip("needs Chromium");
  const { createServer } = http, broken = [], fields = { text: "I", duration: "0.2", finish: "marquee" };
  // Cut the connection once for each of these pictures: before its first byte, when all of it is there, and in the middle.
  // The first pictures of this finish differ enough to tell them apart in the film.
  const cuts = new Map([["0", 0], ["1", Infinity], ["3", 1]]);
  t.after(() => { http.createServer = createServer; syncBuiltinESMExports(); });
  const whole = await drawFilm(fields, {});
  http.createServer = (answer) => createServer((req, res) => {
    const picture = new URL(req.url, "http://x").searchParams.get("picture"), after = cuts.get(picture);
    if (after === undefined) return answer(req, res);
    cuts.delete(picture);
    broken.push(picture);
    if (after === Infinity) res.writeHead = () => { req.socket.destroy(); return res; };
    else if (after === 0) return req.socket.destroy();
    else setTimeout(() => req.socket.destroy(), 60);
    const slow = after === 1 && req[Symbol.asyncIterator].bind(req);
    if (slow) req[Symbol.asyncIterator] = async function* () { for await (const part of slow()) { yield part; await sleep(25); } };
    answer(req, res);
  });
  syncBuiltinESMExports();
  assert.equal(createHash("sha256").update(await drawFilm(fields, {})).digest("hex"), createHash("sha256").update(whole).digest("hex"));
  assert.deepEqual(broken, ["0", "1", "3"]);
});
