import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Workflow } from "../src/index.mjs";
import { findChromium, withChromium } from "../src/chromium.mjs";
import { NO_WORDS, TOO_MANY_LETTERS, checkWords } from "../src/lettering.mjs";
import { drawLettering, drawSvg, drawTexture } from "../src/page-drawing.mjs";
import { linesFor } from "../src/page-assets/lettering/lettering.mjs";
import { textureRecipe } from "../src/texture-recipe.mjs";

// What the conformance cases can't see: that the checks made before a browser runs agree with the packaged modules,
// that a stopped browser is gone, that equal recipes are drawn once, and what the npm package holds.

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const windows = process.platform === "win32" && "shell scripts stand in for Chromium";
const recipe = { v: 1, a: 50, b: -1, mix: 0, seed: 1, size: 256 };

test("recipes are read as the packaged Texture maker reads them", () => {
  const [source] = /function textureRecipe[\s\S]*?\n}\n/.exec(readFileSync(join(ROOT, "src/page-assets/texture/recipe.mjs"), "utf8"));
  const original = new Function(`${source}; return textureRecipe;`)();
  const own = "A".repeat(43), second = { v: 2, a: 50, b: own, pattern: 0.2, surface: 1, wear: 3, seed: 0, size: 512 };
  const values = [undefined, null, NaN, Infinity, true, "", "1", [1], {}, -2, -1, -0, 0, 0.5, 1, 2, 3, 3.5, 50, 256, 512, 1023, 1024, 4294967295, 4294967296,
    own, own + own, own + own + own, own + "\n", "A".repeat(42) + "B", "*".repeat(42) + "A"];
  const recipes = [undefined, null, 0, "x", [], ...[recipe, second, { ...second, v: 3 }].flatMap((base) =>
    [...Object.keys(base), "other"].flatMap((key) => values.map((value) => ({ ...base, [key]: value }))))];
  let good = 0;
  for (const r of recipes) {
    const expected = original(r);
    assert.deepEqual(textureRecipe(r), expected, JSON.stringify(r));
    good += !!expected;
  }
  assert.ok(good > 50 && good < recipes.length / 2, `${good} of ${recipes.length} recipes are good`);
});

test("words are refused early only when the drawing would refuse them, and with its messages", () => {
  const refusal = (check) => { try { check(); return null; } catch (error) { return error.message; } };
  const drawing = (text) => refusal(() => linesFor(text, (s) => s.length, () => 1));
  const early = (text) => refusal(() => checkWords(text));
  for (const [text, message] of [
    ["", NO_WORDS], [null, NO_WORDS], [" \t\u0007\r\n\u2028\u00a0\ufeff", NO_WORDS],
    ["x".repeat(120), null], ["x".repeat(121), TOO_MANY_LETTERS], [`${"ab ".repeat(40)}a`, TOO_MANY_LETTERS],
    ["1\n2\u20283\u20294\n\n5\n6", null], ["1\n2\n3\n4\n5\n6\n7", TOO_MANY_LETTERS],
    [`${"x".repeat(60)}   \t  ${"y".repeat(59)}  `, null], [`${"x".repeat(60)}\r\n${"y".repeat(60)}`, null],
  ]) {
    assert.equal(early(text), message, JSON.stringify(text));
    assert.equal(drawing(text), message, JSON.stringify(text));
  }
  // Every character that has a composed form, typed in parts.
  let composed = 0;
  for (let c = 0; c < 0x110000; c++) {
    if (c >= 0xac01 && c <= 0xd7a3 && c % 97) continue; // Hangul has thousands that are alike
    if (c >= 0xd800 && c <= 0xdfff) continue;
    const letter = String.fromCodePoint(c), parts = letter.normalize("NFD");
    if (parts === letter || parts.normalize("NFC") !== letter) continue;
    composed++;
    const words = parts.repeat(letter.length === 1 ? 120 : 60);
    if (drawing(words) === null) assert.equal(early(words), null, `U+${c.toString(16)}`);
  }
  assert.ok(composed > 1000);
});

test("words in the middle, or without a place, are the same picture to the byte", async (t) => {
  if (!(await findChromium())) return t.skip("no chromium discoverable");
  const [plain, ...others] = await Promise.all([{}, { x: "", y: null }, { x: 50, y: "50" }, { x: 50, y: 51 }].map((place) => drawLettering({ text: "I", ...place }, {})));
  assert.deepEqual(others.map((picture) => picture === plain), [true, true, false]);
});

/** A program that stands in for Chromium: it writes its process id to `log`, a line for each start. */
function standIn(t, script) {
  const dir = mkdtempSync(join(tmpdir(), "nanoodle-test-")), log = join(dir, "log"), program = join(dir, "chromium"), temp = mkdtempSync(join(dir, "tmp-"));
  const profile = join(dir, "profile");
  writeFileSync(program, `#!/bin/sh\necho "$TMPDIR" > '${profile}'\necho $$ >> '${log}'\n${script}\n`);
  chmodSync(program, 0o755);
  const saved = { NANOODLE_CHROME: process.env.NANOODLE_CHROME, TMPDIR: process.env.TMPDIR };
  Object.assign(process.env, { NANOODLE_CHROME: program, TMPDIR: temp });
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(dir, { recursive: true, force: true });
  });
  const pids = () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map(Number) : [];
  return { temp, pids, profile: () => readFileSync(profile, "utf8").trim() };
}
const running = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const site = { assets: new URL("../src/page-assets/", import.meta.url), page: "page.html", api: "__nanoodle", files: new Map() };

test("Chromium reaches no address but 127.0.0.1", async (t) => {
  if (!(await findChromium())) return t.skip("no chromium discoverable");
  const reached = (host) => withChromium("lettering", undefined, async ({ open }) => {
    const evaluate = await open(site);
    return evaluate(`fetch("http://${host}:" + location.port + "/page.html", { mode: "no-cors" }).then(() => true, () => false)`, { awaitPromise: true });
  });
  assert.deepEqual(await Promise.all(["127.0.0.1", "localhost"].map(reached)), [true, false]);
});

test("a program is found only if it can run", { skip: windows }, async (t) => {
  const browser = standIn(t, "exit 1");
  assert.equal(await findChromium(), process.env.NANOODLE_CHROME);
  for (const unfit of [browser.temp, fileURLToPath(import.meta.url)]) {
    process.env.NANOODLE_CHROME = unfit;
    assert.equal(await findChromium(), null, "an explicit choice must not silently start a different browser");
  }
});

/** The two-minute clocks that run. They only run out when told to. */
function clocks(t) {
  const running = new Set(), { setTimeout, clearTimeout } = globalThis;
  t.mock.method(globalThis, "setTimeout", (done, ms, ...rest) => {
    if (ms !== 120_000) return setTimeout(done, ms, ...rest);
    const clock = { done };
    running.add(clock);
    return clock;
  });
  t.mock.method(globalThis, "clearTimeout", (timer) => running.delete(timer) || clearTimeout(timer));
  return { running, runOut() { for (const { done } of running) done(); } };
}

test("a stop and the two-minute limit end Chromium and remove its profile", { skip: windows }, async (t) => {
  const browser = standIn(t, "exec sleep 600");
  const limit = clocks(t), reason = new Error("stopped by the caller");
  for (const [stop, expected] of [
    [(caller) => caller.abort(reason), (error) => error === reason],
    [() => limit.runOut(), { code: "timeout", message: "lettering exceeded the two-minute limit" }],
  ]) {
    const caller = new AbortController(), starts = browser.pids().length;
    const work = withChromium("lettering", caller.signal, ({ open }) => open(site));
    while (browser.pids().length === starts) await sleep(20);
    const profile = browser.profile();
    try {
      assert.ok(existsSync(profile));
      assert.match(profile, /nanoodle-page-/);
      assert.ok(Buffer.byteLength(profile + "/org.chromium.Chromium.XXXXXX/SingletonSocket") <= (process.platform === "darwin" ? 103 : 107));
    } finally { stop(caller); }
    await assert.rejects(work, expected);
    assert.equal(existsSync(profile), false);
    assert.deepEqual(readdirSync(browser.temp), []);
    assert.equal(running(browser.pids().at(-1)), false);
    assert.equal(limit.running.size, 0);
  }
});

test("Chromium ends by itself when the command is killed", { skip: windows }, async (t) => {
  const browser = standIn(t, 'case "$*" in *--remote-debugging-pipe*) cat <&3 >/dev/null ;; *) exec sleep 600 ;; esac'); // Chromium quits when the pipe ends
  const graph = join(browser.temp, "graph.json");
  writeFileSync(graph, JSON.stringify({ nodes: [{ id: "n", type: "lettering", fields: { text: "Hi" } }], links: [] }));
  const command = spawn(process.execPath, ["--", join(ROOT, "bin/nanoodle.mjs"), "run", graph, "--out", join(browser.temp, "out")], { stdio: "ignore" });
  while (!browser.pids().length) await sleep(20);
  command.kill("SIGKILL");
  const [chromium] = browser.pids(), patience = AbortSignal.timeout(20_000);
  while (running(chromium) && !patience.aborted) await sleep(20);
  const isLeft = running(chromium);
  if (isLeft) process.kill(chromium, "SIGKILL");
  assert.equal(isLeft, false);
});

test("a page that Chromium drops because a network came or went is opened again", async (t) => {
  if (!(await findChromium())) return t.skip("no chromium discoverable");
  const send = WebSocket.prototype.send, opened = [];
  t.mock.method(WebSocket.prototype, "send", function (data) {
    const { id, sessionId, method } = JSON.parse(data);
    if (method !== "Page.navigate" || opened.push(method) > 1) return send.call(this, data);
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, sessionId, result: { errorText: "net::ERR_NETWORK_CHANGED" } }) }));
  });
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>');
  assert.match(await drawSvg(svg, null, () => ({ cw: 2, ch: 2, dx: 0, dy: 0, dw: 2, dh: 2 })), /^data:image\/png/);
  assert.equal(opened.length, 2);
});

test("work that shows it goes on gets two more minutes each time", async (t) => {
  const limit = clocks(t);
  assert.equal(await withChromium("vlettering", undefined, async ({ alive }) => {
    const [first] = limit.running;
    alive();
    alive();
    assert.ok(limit.running.size === 1 && !limit.running.has(first));
    return "done";
  }), "done");
  assert.equal(limit.running.size, 0);
  await assert.rejects(withChromium("vlettering", undefined, async ({ signal, alive }) => {
    alive();
    limit.runOut();
    signal.throwIfAborted();
  }), { code: "timeout", message: "vlettering: no new picture for two minutes" });
});

test("only the page itself is answered when it sends something", async (t) => {
  if (!(await findChromium())) return t.skip("no chromium discoverable");
  const got = [];
  await withChromium("vlettering", undefined, async ({ open }) => {
    const evaluate = await open({ ...site, post: { "/film": async ({ query, req }) => {
      const parts = [];
      for await (const part of req) parts.push(part);
      got.push([query.get("width"), Buffer.concat(parts).toString()]);
    } } });
    const origin = await evaluate("location.origin"), film = `${origin}/film?width=1`;
    const ask = (path) => evaluate(`fetch("${path}", { method: "POST", body: "page" }).then((r) => r.status)`, { awaitPromise: true });
    assert.deepEqual([await ask("film?width=2"), await ask("other")], [204, 404]);
    for (const headers of [{}, { origin: "https://example.com" }, { origin: origin.replace("127.0.0.1", "localhost") }]) {
      assert.equal((await fetch(film, { method: "POST", body: "stranger", headers })).status, 404);
    }
  });
  assert.deepEqual(got, [["2", "page"]]);
});

test("drawings take turns, also those of different runs", { skip: windows }, async (t) => {
  // It only notes when it starts and ends. The first one goes on until it is told to stop.
  const browser = standIn(t, 'cd "${0%/*}"; echo start >> turns; until [ -e go ] || [ ! -e "$PWD" ]; do sleep 0.05; done; echo end >> turns; exit 1');
  const turns = join(browser.temp, "../turns"), limit = clocks(t), order = [];
  const drawn = (name, fields, signal) => {
    const type = name.split(" ")[0], run = Workflow.fromJSON({ nodes: [{ id: "a", type, name, fields }], links: [] }).run({}, { signal });
    return run.then(() => assert.fail(), (error) => { order.push(name); return error; });
  };
  const words = drawn("lettering 1", { text: "I" });
  while (!existsSync(turns)) await sleep(20);
  const stop = new AbortController(), reason = new Error("not needed any more");
  const stopped = drawn("qr 2", { text: "I", look: "hedge" }, stop.signal), late = drawn("lettering 3", { text: "I", timeoutMs: 50 });
  const code = drawn("qr 4", { text: "I", look: "hedge" });
  await sleep(100);
  const texture = drawn("upload 5", { texture: recipe });
  stop.abort(reason);
  assert.match((await stopped).message, /not needed any more/);
  assert.equal((await late).code, "timeout");
  assert.equal(limit.running.size, 1, "only the one that draws has a clock");
  assert.equal(readFileSync(turns, "utf8"), "start\n");
  writeFileSync(join(browser.temp, "../go"), "");
  for (const error of await Promise.all([words, code, texture])) assert.equal(error.code, "missing-tool");
  assert.deepEqual(order.slice(-3), ["lettering 1", "qr 4", "upload 5"]);
  assert.equal(readFileSync(turns, "utf8"), "start\nend\n".repeat(3));
  assert.equal(limit.running.size, 0);
});

test("equal recipes in one run are drawn once", { skip: windows }, async (t) => {
  const chromium = await findChromium();
  if (!chromium) return t.skip("no chromium discoverable");
  const browser = standIn(t, `exec '${chromium}' "$@"`);
  const upload = (id, texture) => ({ id, type: "upload", fields: { texture } });
  const { nodes } = await Workflow.fromJSON({ nodes: [upload("a", recipe), upload("b", { ...recipe, b: 50, note: "x" }), upload("c", { ...recipe, seed: 2 })], links: [] }).run();
  assert.equal(browser.pids().length, 2);
  assert.match(nodes.a.out.image.slice(0, 30), /^data:image\/jpeg;base64,/);
  assert.ok(nodes.a.out.image === nodes.b.out.image && nodes.a.out.image !== nodes.c.out.image);
  assert.deepEqual(readdirSync(browser.temp), []);
});

test("the seed of a QR code changes its drawing: a missing one is 1, and an emptied one 0, as in the editor", { skip: windows }, async (t) => {
  if (!(await findChromium())) return t.skip("no chromium discoverable");
  // One after another: without a graphics chip each takes all cores for a while.
  const drawn = [];
  for (const seed of [undefined, 1, 0, ""]) {
    const { nodes } = await Workflow.fromJSON({ nodes: [{ id: "a", type: "qr", fields: { text: "nanoodle.com", look: "lawn", seed } }], links: [] }).run();
    drawn.push(nodes.a.out.image);
  }
  assert.ok(drawn[0] === drawn[1] && drawn[0] !== drawn[2] && drawn[2] === drawn[3]);
});

test("when the step that draws a shared recipe is stopped, a waiting step draws it", { skip: windows }, async (t) => {
  const chromium = await findChromium();
  if (!chromium) return t.skip("no chromium discoverable");
  const browser = standIn(t, `exec '${chromium}' "$@"`);
  const drawings = new Map(), first = new AbortController(), reason = new Error("first step stopped");
  const stopped = assert.rejects(drawTexture(recipe, { signal: first.signal, drawings }), (error) => error === reason);
  const waiting = drawTexture(recipe, { drawings });
  while (!browser.pids().length) await sleep(20);
  first.abort(reason);
  await stopped;
  assert.match((await waiting).slice(0, 30), /^data:image\/jpeg;base64,/);
  assert.equal(browser.pids().length, 2);
});

test("a stop ends the wait for a drawing of another step, and that step draws on", { skip: windows }, async (t) => {
  const browser = standIn(t, 'cd "${0%/*}"; until [ -e go ] || [ ! -e "$PWD" ]; do sleep 0.05; done; exit 1');
  const drawings = new Map(), second = new AbortController(), reason = new Error("second step stopped");
  const first = assert.rejects(drawTexture(recipe, { signal: new AbortController().signal, drawings }), { code: "missing-tool" });
  const waiting = assert.rejects(drawTexture(recipe, { signal: second.signal, drawings }), (error) => error === reason);
  while (!browser.pids().length) await sleep(20);
  second.abort(reason);
  await waiting;
  assert.ok(running(browser.pids()[0]));
  writeFileSync(join(browser.temp, "../go"), "");
  await first;
  assert.equal(browser.pids().length, 1);
});

test("without either a browser document or Node.js, rendering fails with missing-tool", async () => {
  const { process: real } = globalThis;
  const run = async (node, ...rest) => {
    const links = rest.map(({ id }) => ({ id, from: { node: id, port: "image" }, to: { node: "x", port: "image" } }));
    const workflow = Workflow.fromJSON({ nodes: [{ id: "x", ...node }, ...rest], links });
    globalThis.process = undefined;
    try { return await workflow.run(); } finally { globalThis.process = real; }
  };
  await assert.rejects(run({ type: "lettering", fields: { text: "Hi" } }), { code: "missing-tool" });
  await assert.rejects(run({ type: "vlettering", fields: { text: "Hi" } }), { code: "missing-tool" });
  for (const type of ["particles", "particlemorph", "inktransition"]) {
    await assert.rejects(run({ type, fields: {} }), { code: "missing-tool" });
  }
  await assert.rejects(run({ type: "upload", fields: { texture: recipe } }), { code: "missing-tool" });
  const drawing = { id: "u", type: "upload", fields: { image: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E" } };
  await assert.rejects(run({ type: "resize", fields: { width: 8 } }, drawing), { code: "missing-tool" });
});

test("the browser build does not load the Chromium driver, and the npm package holds the pages", () => {
  const reached = new Set(), read = (name) => {
    if (reached.has(name)) return;
    reached.add(name);
    const code = readFileSync(join(ROOT, "src", name), "utf8");
    for (const [, next] of code.matchAll(/^(?:import|export)\s[^;]*?from\s+"\.\/([\w-]+\.mjs)"/gm)) read(next);
  };
  read("browser.mjs");
  assert.ok(reached.has("nodes.mjs") && reached.has("texture-recipe.mjs"));
  assert.deepEqual(["chromium.mjs", "motion-film.mjs", "page-drawing.mjs", "page-film.mjs", "render3d.mjs", "vlettering.mjs"].filter((name) => reached.has(name)), []);

  const [{ files }] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: ROOT, encoding: "utf8", shell: process.platform === "win32" }));
  const packed = new Set(files.map((file) => file.path));
  for (const folder of ["src/page-assets", "src/render3d-assets", "src/browser-assets"]) {
    const names = readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(ROOT.length).replaceAll("\\", "/"));
    assert.ok(names.length > 1);
    // This package runs the loop of the game steps itself. Its page is for the other executors.
    assert.deepEqual(names.filter((name) => !packed.has(name) && name !== "src/page-assets/makers/page.html"), []);
  }
});
