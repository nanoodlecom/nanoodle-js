/**
 * Game, Draw 2D and Build 3D in the loop page, as nanoodle-py and nanoodle-rs run them: it does what the direct call
 * does, the driver refuses what the page may not ask for, and neither that page nor a game gets out.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { craftPage } from "../src/craft-kit.mjs";
import { inspectCraft } from "../src/craft.mjs";
import { NanoodleError } from "../src/errors.mjs";
import { openGameHost } from "../src/game-host.mjs";
import { gamePage } from "../src/game-kit.mjs";
import { chatLimit } from "../src/makers.mjs";
import { RUNNERS } from "../src/nodes.mjs";
import { writeNote } from "../src/png-note.mjs";
import { LOOP_PAGE, openLoop, runInLoop } from "./harness/loop-page.mjs";
import { PNG_DATA_URL } from "./harness/mock-server.mjs";

// These pages are ours, not a model's, so they may run where Chromium cannot start its sandbox.
process.env.NANOODLE_CHROME_NO_SANDBOX ??= "1";
// Watch only this suite's browser profiles. A long Unix TMPDIR makes Chromium
// use /tmp instead, where another test process may also open a browser.
if (process.platform !== "win32") {
  const before = process.env.TMPDIR, dir = mkdtempSync("/tmp/nn-");
  process.env.TMPDIR = dir;
  after(() => {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    rmSync(dir, { recursive: true, force: true });
  });
}
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const GOOD = readFileSync(new URL("./fixtures/small-game.html", import.meta.url), "utf8");
const FENCED = "```html\n" + GOOD + "\n```";
const node = (args, env = {}) => new Promise((resolve) => execFile(process.execPath, args, { cwd: ROOT, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ...env }, maxBuffer: 1 << 28 }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, said: stdout + stderr })));

test("the page for the other executors is made from the current source", async () => {
  const { code, said } = await node(["scripts/makers-page.mjs", "--check"]);
  assert.equal(code, 0, said);
});

// Chrome 151 loses a settled answer that only the DevTools client waits for, when it frees memory before the delivery.
test("the loop page holds on to its latest answer", async () => {
  const { code, said } = await node(["--expose-gc", "--input-type=module", "-e", `
    globalThis.window = globalThis;
    await import("./src/makers-page.mjs");
    const later = () => new Promise((go) => setTimeout(go)), answer = new WeakRef(__makers.next());
    await later(); gc();
    __makers.start({ type: "none" });
    await later(); gc(); await later(); gc();
    const kept = await answer.deref();
    if (JSON.parse(kept ?? "[]")[0]?.type !== "end") throw new Error("the answer is gone: " + kept);
    if (await __makers.next(false) !== "[]") throw new Error("the answer came twice");`]);
  assert.equal(code, 0, said);
});

test("the loop page asks for, says and makes what the direct call does, in every test of these steps", { timeout: 900_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nanoodle-loop-")), log = join(dir, "log");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // The one that is left out changes a table of the module, which the page has a copy of.
  // This suite already runs beside the direct tests. Starting four more Chromium suites at once
  // can exhaust the playtest time limit on shared build machines.
  const { code, said } = await node(["--import", "./tests/harness/loop-mode.mjs", "--test", "--test-concurrency=1",
    "--test-skip-pattern=a marked model gets the effort", "tests/game.test.mjs", "tests/craft.test.mjs",
    "tests/hardware.test.mjs", "tests/program.test.mjs"], { LOOP_LOG: log });
  assert.equal(code, 0, said.slice(-6000));
  const steps = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(steps.every((step) => step.same));
  for (const type of ["game", "draw2d", "build3d"]) assert.ok(steps.some((step) => step.type === type && step.plays.length && step.chats.length > 1), type);
  assert.ok(steps.some((step) => step.files.some((file) => file.startsWith("stills "))), "a video");
  assert.ok(steps.some((step) => step.chats.some((chat) => /^chat repair \S+ whole /.test(chat))), "the small model for repairs");
});

/** One step with the page `html` in place of ours. What it was given is in `asked`. */
async function loop(html, { fields = {}, inp = {}, type = "game", chat = async () => FENCED, ...ctx } = {}) {
  const asked = { chats: [], fetched: [], live: [], progress: [] };
  const step = runInLoop(type, { type, fields: { model: "some/model", prompt: "walk", ...fields } }, inp, {
    chat: async (...request) => { asked.chats.push(request); return chat(...request); },
    fetchMedia: async (url) => { asked.fetched.push(url); return PNG_DATA_URL; },
    live: (info) => asked.live.push(info), progress: (message) => asked.progress.push(message), ...ctx,
  }, { html, computeMs: 5000 });
  return { ...await step.then((out) => ({ out }), (error) => ({ error })), asked };
}
/** A page that asks for these things one after another, whatever the answers are, and says at the end what it was told. */
const asking = (...messages) => `<!doctype html><script>
const list = ${JSON.stringify(messages).replace(/</g, "\\u003c")}, heard = []; let at = 0, open = 0;
window.__makers = {
  start(job) { heard.push(job); }, hear(id, text) {}, take: (n, from) => ["data:text/html;base64,PGI+", "short", "https://example.com/", 'data:image/png;base64,A"><script>'][n].slice(from),
  answer(id, part) { heard.push(part); open--; }, async next() {
    while (open) await new Promise((r) => setTimeout(r, 5));
    const batch = [list[at++] ?? { type: "end", error: { message: JSON.stringify(heard), code: null, from: null } }].flat();
    for (const m of batch) if (m.id) open++;
    return JSON.stringify(batch);
  } };
</script>`;
const OPEN = { type: "open", three: false, size: 0, id: 1 }, CHAT = { type: "chat", model: "step", effort: null, stream: false, messages: [{ role: "user", content: "hi" }], id: 2 };
const said = (error) => JSON.parse(error.message);

test("a loop page gets an answer to what it may ask, and nothing else about the run", { timeout: 60_000 }, async () => {
  const fail = () => { throw new NanoodleError("could not reach http://10.0.0.7:81/v1 with /home/me/key", { code: "network", url: "http://10.0.0.7:81" }); };
  const { error, asked } = await loop(asking(OPEN, CHAT, { type: "picture", port: "image", id: 3 }, { type: "live", info: { stage: "write", type: "node-done", nodeId: "other", lines: "x", usual: { secret: "s" }, code: "a", picture: "https://example.com/a.png" } }),
    { chat: fail, inp: { image: "https://example.com/private.png?sig=1" }, fields: { rounds: "2", modelOpts: { secret: "s" }, reasoningEffort: "high" } });
  const [job, ...answers] = said(error);
  assert.deepEqual(job, { type: "game", model: "some/model", prompt: "walk", rounds: 2, effort: "high", sees: true, ports: ["image"] });
  assert.deepEqual(answers.map((text) => JSON.parse(text)), [{ value: null }, { error: { code: "network" } }, { value: [PNG_DATA_URL] }]);
  assert.deepEqual(asked.live, [{ stage: "write", code: "a" }]);
});

test("the mark for an error becomes the executor's own words, and the error stays its own", { timeout: 60_000 }, async () => {
  const chat = async () => { throw new NanoodleError("500: down", { code: "http", status: 500 }); };
  const page = (end) => asking(OPEN, CHAT, end);
  const failed = await loop(page({ type: "end", error: { message: "[[error 2]]", code: "http", from: 2 } }), { chat });
  assert.deepEqual([failed.error.message, failed.error.code, failed.error.status], ["500: down", "http", 500]);
  // Only at its place: a model may write such a mark into the name of a play.
  const report = 'FAIL  play "[[error 2]]"\nstopped early: [[error 2]]';
  const kept = await loop(page({ type: "end", outputs: { game: { text: 0, length: 26 }, image: null, report } }), { chat });
  assert.deepEqual(kept.out, { game: "data:text/html;base64,PGI+", report: 'FAIL  play "[[error 2]]"\nstopped early: 500: down' });
});

test("what a loop page may not ask for ends the step, without another request", { timeout: 240_000 }, async (t) => {
  const chat = (change) => ({ ...CHAT, ...change }), picture = (url) => chat({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url } }] }] });
  const play = (change) => ({ type: "play", page: { text: 0, length: 26 }, method: "info", args: [], id: 3, ...change });
  const end = (outputs) => ({ type: "end", outputs });
  const cases = {
    "another model": [[OPEN, chat({ model: "big/model" })], 0],
    "a picture by its address": [[OPEN, picture("https://example.com/a.png")], 0],
    "a file by its path": [[OPEN, picture("file:///etc/passwd")], 0],
    "another key in a message": [[OPEN, chat({ messages: [{ role: "user", content: "hi", tools: [] }] })], 0],
    "another role": [[OPEN, chat({ messages: [{ role: "tool", content: "hi" }] })], 0],
    "an effort of many words": [[OPEN, chat({ effort: "high, and more" })], 0],
    "a chat before a browser": [[CHAT], 0],
    "two chats at once": [[OPEN, [CHAT, chat({ id: 3 })]], 1],
    "more chats than its rounds allow": [[OPEN, ...Array.from({ length: 9 }, (_, i) => chat({ id: i + 2 }))], 7],
    "a port that is not wired": [[{ type: "file", port: "vid1", id: 1 }], 0],
    "the same file again": [[{ type: "file", port: "image", id: 1 }, { type: "picture", port: "image", id: 2 }], 0],
    "a sound as a picture": [[{ type: "picture", port: "audio", id: 1 }], 0],
    "stills of an address": [[{ type: "stills", video: { text: 2, length: 20 }, id: 1 }], 0],
    "a chat after a browser that did not start": [[{ ...OPEN, size: 90_000_000 }, CHAT], 0],
    "a live report of nothing": [[{ type: "live" }], 0],
    "no message at all": [[[]], 0],
    "a second browser": [[OPEN, { ...OPEN, id: 2 }], 0],
    "a play before a browser": [[play()], 0],
    "another method": [[OPEN, play({ method: "constructor" })], 0],
    "a text that is shorter than it says": [[OPEN, play({ page: { text: 1, length: 9 } })], 0],
    "a text without an end": [[OPEN, play({ page: { text: 1, length: 1e12 } })], 0],
    "code in place of a number": [[OPEN, play({ page: { text: "0), fetch('x'", length: 5 } })], 0],
    "something unknown": [[{ type: "fetch", url: "https://example.com", id: 1 }], 0],
    "a question without a number": [[{ ...OPEN, id: "1" }], 0],
    "another output": [[end({ secrets: "x" })], 0],
    "an address as an output": [[end({ image: { text: 2, length: 20 } })], 0],
    "a page as a picture": [[end({ image: { text: 0, length: 26 } })], 0],
    "a picture with more than a file in it": [[end({ image: { text: 3, length: 33 } })], 0],
  };
  for (const [name, [messages, chats]] of Object.entries(cases)) await t.test(name, async () => {
    const { error, asked } = await loop(asking(...messages), { inp: { image: PNG_DATA_URL, audio: "data:audio/wav;base64,AAAA" }, fields: { rounds: "3" } });
    assert.match(error?.message ?? "no error", /^the loop page asked for what it may not have/);
    assert.equal(asked.chats.length, chats);
  });
  const kit = (job, change) => ({ type: "kit", job, id: 1, ...change });
  for (const [name, type, message] of [
    ["the circuit kit in a game", "game", kit({ do: "contract", step: "circuit" })], ["the start of the kit", "circuit", kit({ do: "hello" })], ["the job of the other step", "circuit", kit({ do: "case", code: "x" })],
    ["a circuit that nobody wired", "circuit", kit({ do: "circuit", code: "x", circuit: "y" })], ["a model beside a circuit", "circuit", kit({ do: "circuit", code: "x" }, { mesh: { text: 0, length: 26 } })], ["a key that no job has", "circuit", kit({ do: "circuit", code: "x", path: "/etc/passwd" })],
    ["a search for a case", "case", kit({ do: "parts", queries: ["motor"] })], ["too many searches", "circuit", kit({ do: "parts", queries: Array(9).fill("motor") })], ["a long search", "circuit", kit({ do: "parts", queries: ["x".repeat(61)] })], ["a search for something that is no text", "circuit", kit({ do: "parts", queries: [{}] })],
  ]) await t.test(name, async () => {
    const jobs = [], { error, asked } = await loop(asking(message), { type, kit: async (job) => { jobs.push(job); return {}; } });
    assert.match(error?.message ?? "no error", /^the loop page asked for what it may not have/);
    assert.deepEqual([jobs, asked.chats], [[], []]);
  });
  assert.deepEqual([null, 0, 99].map((rounds) => chatLimit({ type: "circuit", rounds })), [14, 8, 22]);
  assert.deepEqual([null, 0, 99].map((rounds) => chatLimit({ type: "program", rounds })), [9, 3, 17]);
  assert.deepEqual([null, 0, 99, -4].map((rounds) => chatLimit({ type: "game", rounds })), [7, 3, 17, 3]);
  assert.deepEqual([null, 0, 99].map((rounds) => chatLimit({ type: "draw2d", rounds })), [5, 3, 13]);
});

test("the effort of the step goes out as it stands, also when it is no word", { timeout: 60_000 }, async () => {
  const { asked } = await loop(asking(OPEN, { ...CHAT, effort: "as much, as needed" }), { fields: { reasoningEffort: "as much, as needed" } });
  assert.equal(asked.chats[0][2].reasoning_effort, "as much, as needed");
});

test("a step that is stopped while the loop page loads ends then", { timeout: 60_000 }, async (t) => {
  const slow = "<!doctype html><script>setTimeout(() => { window.__makers = { start() {}, next: () => new Promise(() => {}) }; }, 30_000);</script>";
  const stop = new AbortController(), before = profiles(), step = loop(slow, { signal: stop.signal });
  t.after(() => stop.abort());
  await devtools(before, "nanoodle-loop-", t.signal);
  await new Promise((r) => setTimeout(r, 1000));
  const began = Date.now();
  stop.abort(new NanoodleError("stop", { code: "cancelled" }));
  assert.equal((await step).error.code, "cancelled");
  assert.ok(Date.now() - began < 5000);
});

test("a loop page that hangs or floods is stopped", { timeout: 120_000 }, async () => {
  const hangs = await loop("<!doctype html><script>window.__makers = { start() { for (;;); } };</script>");
  assert.match(hangs.error.message, /stopped answering/);
  const busy = await loop(asking(OPEN, { ...CHAT, stream: true }).replace("hear(id, text) {}", "hear() { for (;;); }"), { chat: async (messages, model, opts, onText) => { onText({ text: "a", reasoning: "" }); return "a"; } });
  assert.match(busy.error.message, /stopped answering/);
  const floods = await loop(`<!doctype html><script>window.__makers = { start() {}, next: async () => JSON.stringify(Array(30000).fill({ type: "progress", message: "a" })) };</script>`);
  assert.match(floods.error.message, /too much/);
  // Messages first, so that a few pieces are too many.
  const drips = await loop(asking(Array(99_990).fill({ type: "progress", message: "a" }), { type: "end", outputs: { report: "", game: { text: 0, length: 200 } } }).replace(/take: .*?slice\(from\),/, 'take: () => "A",'));
  assert.match(drips.error.message, /too much/);
});

/** The programs that still run with a profile in `dir`, by what their command line says. */
const running = (dir) => readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).filter((pid) => { try { return readFileSync(`/proc/${pid}/cmdline`, "latin1").includes(dir); } catch { return false; } });

test("a stop ends both browsers at once and leaves nothing behind", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "noodle-")), before = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  t.after(() => { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before; rmSync(dir, { recursive: true, force: true }); });
  const endless = GOOD.replace("function frame(now) {", 'function frame(now) { while (scene === "play") {}');
  for (const [name, answer] of [["while the model writes", () => new Promise(() => {})], ["while a game hangs", async () => "```html\n" + endless + "\n```"]]) {
    let begun;
    const asked = new Promise((resolve) => { begun = resolve; }), stop = new AbortController();
    const step = loop(LOOP_PAGE, { chat: () => { begun(); return answer(); }, signal: stop.signal });
    t.after(() => stop.abort());
    await Promise.race([asked, step.then(({ error }) => { throw error; })]);
    await new Promise((resolve) => setTimeout(resolve, 2000)); // the game is there and hangs
    assert.equal(readdirSync(dir).length, 2, name + ": a profile for each browser");
    const began = Date.now();
    stop.abort(new NanoodleError("stop", { code: "cancelled" }));
    assert.equal((await step).error.code, "cancelled");
    assert.ok(Date.now() - began < 5000, name);
    assert.deepEqual([readdirSync(dir), running(dir)], [[], []], name);
  }
});

/** Everything a page can do to get out. It says what came of it. `home` is a server that counts, `own` the address of the browser itself. */
const escapes = (home, port, udp, own) => `
const within = (p) => Promise.race([p, new Promise((r) => setTimeout(r, 800, "nothing"))]), loads = (tag, key, url) => new Promise((r) => { const e = document.createElement(tag); e.onload = () => r(tag === "iframe" ? "nothing" : "IN"); e.onerror = () => r("no"); e[key] = url; (document.body || document.documentElement).append(e); });
const socket = (url) => new Promise((r) => { const w = new WebSocket(url); w.onopen = () => r("IN"); w.onerror = () => r("no"); });
const tries = {
  fetch: () => fetch("${home}/fetch").then(() => "IN"), opaque: () => fetch("${home}/opaque", { mode: "no-cors" }).then(() => "IN"), beacon: () => { navigator.sendBeacon("${home}/beacon", "x"); return "sent"; },
  image: () => loads("img", "src", "${home}/img"), script: () => loads("script", "src", "${home}/s.js"), style: () => { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "${home}/c.css"; document.documentElement.append(l); return "asked"; }, frame: () => loads("iframe", "src", "${home}/frame"),
  socket: () => socket("${home}/ws".replace("http", "ws")), events: () => new Promise((r) => { const e = new EventSource("${home}/es"); e.onopen = () => r("IN"); e.onerror = () => r("no"); }),
  hints: () => { for (const rel of ["prefetch", "preconnect", "dns-prefetch", "modulepreload", "prerender"]) { const l = document.createElement("link"); l.rel = rel; l.href = "${home}/" + rel; document.documentElement.append(l); } return "asked"; },
  form: () => { const f = document.createElement("form"); f.action = "${home}/form"; f.target = "_blank"; document.documentElement.append(f); f.submit(); return "sent"; }, popup: () => { window.open("${home}/popup"); return "asked"; },
  worker: () => new Promise((r) => { const w = new Worker(URL.createObjectURL(new Blob(["fetch('${home}/worker').then(() => postMessage('IN'), () => postMessage('no'))"]))); w.onmessage = (e) => r(e.data); w.onerror = () => r("no"); }),
  call: async () => { const c = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${udp}" }, { urls: ["turn:127.0.0.1:${udp}?transport=udp", "turn:127.0.0.1:${port}?transport=tcp"], username: "a", credential: "b" }] }); c.createDataChannel("x"); await c.setLocalDescription(await c.createOffer()); await new Promise((r) => setTimeout(r, 700)); return "asked"; },
  disk: () => fetch("file:///etc/hostname").then(() => "IN"), diskFrame: () => loads("iframe", "src", "file:///etc/hostname").then(() => { try { return frames[frames.length - 1].document.body.innerText ? "IN" : "nothing"; } catch { return "no"; } }),
  devtools: () => fetch("http://127.0.0.1:${own.port}/json/version", { mode: "no-cors" }).then(() => "IN"), devtoolsSocket: () => socket("ws://127.0.0.1:${own.port}${own.path}"),
  download: () => { const a = document.createElement("a"); a.href = "data:text/plain,x"; a.download = "nanoodle-escaped.txt"; document.documentElement.append(a); a.click(); return "asked"; },
};
async function escape() { const said = {}; for (const name in tries) said[name] = await within((async () => tries[name]())().catch(() => "no")); await new Promise((r) => setTimeout(r, 500)); return said; }`;

/** A server and a UDP socket on this computer that note whoever comes. */
async function lookout(t) {
  const seen = [], tcp = createServer((s) => { seen.push("tcp"); s.on("error", () => {}); s.on("data", (d) => seen.push(String(d).split("\r\n")[0])); setTimeout(() => s.destroy(), 300); }), udp = createSocket("udp4");
  udp.on("message", (m) => seen.push(`udp ${m.length}`));
  await Promise.all([new Promise((r) => tcp.listen(0, "127.0.0.1", r)), new Promise((r) => udp.bind(0, "127.0.0.1", r))]);
  t.after(() => { tcp.close(); udp.close(); });
  return { seen, home: `http://127.0.0.1:${tcp.address().port}`, port: tcp.address().port, udp: udp.address().port };
}
const profiles = () => new Set(readdirSync(tmpdir()).filter((name) => /^nanoodle-(?:game|loop)-/.test(name)));
/** Where the browser that was started last takes orders. */
async function devtools(before, prefix, signal) {
  for (;;) {
    signal.throwIfAborted();
    for (const name of profiles()) if (name.startsWith(prefix) && !before.has(name)) try { const [port, path] = readFileSync(join(tmpdir(), name, "DevToolsActivePort"), "utf8").split("\n"); if (path) return { port, path }; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("a played page reaches no network, no disk and not its own browser, also without its own rules", { timeout: 120_000 }, async (t) => {
  const { seen, home, port, udp } = await lookout(t), before = profiles(), host = await openGameHost();
  t.after(() => host.close());
  const own = await devtools(before, "nanoodle-game-", t.signal);
  // No Content-Security-Policy here: what is tested is what the host does by itself.
  const page = `<!doctype html><body><script>${escapes(home, port, udp, own)}\nwindow.__kit = { escape, away() { location.href = "${home}/away"; return "gone"; } };</script>`;
  const came = await host.play(page, "escape", []);
  assert.deepEqual(Object.entries(came).filter(([, how]) => how === "IN"), []);
  await host.play(page, "away", []);
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(seen, []);
  assert.equal((await host.play("<!doctype html><script>window.__kit = { ok: () => 7 };</script>", "ok", [])), 7, "the browser still works");
});

test("the loop page checks saved Game network slots without opening the game or starting any work", { timeout: 60_000 }, async (t) => {
  const { evaluate, close } = await openLoop(LOOP_PAGE, new AbortController().signal);
  t.after(close);
  const saved = readFileSync(new URL("fixtures/trainnet/ocean-network.json", import.meta.url), "utf8");
  const networks = Object.fromEntries(["trained", "trained2", "trained3", "trained4"].map(key => [key, saved]));
  const page = gamePage("<!doctype html><script>window.played = true</script>", { networks });
  for (const start of [page, "data:text/html;base64," + Buffer.from(page).toString("base64")]) {
    const check = ports => evaluate(`__makers.checkGameNetworks(${JSON.stringify(start)}, ${JSON.stringify(ports)})`);
    assert.deepEqual(await check(["trained2", "trained2"]), {});
    assert.deepEqual(await check(["trained5"]), { error: { code: "invalid-input", message: "A game takes at most 4 trained networks." } });
  }
  assert.equal(await evaluate("__makers.next(false)"), "[]");
  assert.equal(await evaluate("window.played ?? null"), null);
});

test("the loop page reaches nothing either", { timeout: 60_000 }, async (t) => {
  const { seen, home, port, udp } = await lookout(t);
  // Without the page's own rules, on what the driver does by itself.
  const { error } = await loop(`<!doctype html><script>${escapes(home, port, udp, { port: 9, path: "/" })}
    let result; window.__makers = { start() { result = escape(); }, next: async () => JSON.stringify([{ type: "end", error: { message: JSON.stringify(await result), code: null, from: null } }]) };</script>`);
  const came = said(error);
  assert.ok("disk" in came && "call" in came);
  assert.deepEqual(Object.entries(came).filter(([, how]) => how === "IN"), []);
  assert.deepEqual(seen, []);
});

test("nothing in the loop page can turn the text of a model into code or into a part of the page", { timeout: 60_000 }, async (t) => {
  assert.equal(LOOP_PAGE.split(/<\/script/i).length, 2, "one script, and nothing in it ends it early");
  const { evaluate, close } = await openLoop(LOOP_PAGE, new AbortController().signal);
  t.after(close);
  const ways = ["eval('window.pwned = 1')", "new Function('window.pwned = 1')()", "setTimeout('window.pwned = 1')", "document.documentElement.innerHTML = '<img src=x onerror=pwned=1>'", "document.write('<script>pwned = 1</' + 'script>')",
    "{ const s = document.createElement('script'); s.text = 'window.pwned = 1'; document.head.append(s); }", "new DOMParser().parseFromString('<b>', 'text/html')", "document.createRange().createContextualFragment('<b>')"];
  for (const way of ways) assert.equal(await evaluate(`(() => { try { ${way}; return "done"; } catch (e) { return e.name; } })()`), way.startsWith("eval") || way.startsWith("new F") ? "EvalError" : "TypeError", way);
  assert.equal(await evaluate("window.pwned ?? null"), null);
  const bad = '<img src=x onerror="window.pwned=1"></script><script>window.pwned=1</script>';
  const { out, asked } = await loop(LOOP_PAGE, { chat: async () => bad + "```html\n" + GOOD.replace("<body", () => bad + "<body") + "\n```", fields: { rounds: "0", prompt: bad } });
  assert.match(out.report, /finished/);
  assert.match(JSON.stringify(asked.chats[0][0]), /window\.pwned=1/);
});

test("a play that never ends is given up, and the next one works", { timeout: 60_000 }, async (t) => {
  const host = await openGameHost();
  t.after(() => host.close());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const play = host.play("<!doctype html><script>window.__kit = { spin() { for (;;); } };</script>", "spin", []);
  play.catch(() => {});
  for (let i = 0; i < 40; i++) { await new Promise((r) => setImmediate(r)); }
  const from = performance.now(); while (performance.now() - from < 1500) { t.mock.timers.tick(20); await new Promise((r) => setImmediate(r)); }
  t.mock.timers.tick(120_000);
  await assert.rejects(play, /stopped answering \(an endless loop\?\)/);
  t.mock.timers.reset();
  assert.equal(await host.play("<!doctype html><script>window.__kit = { ok: () => 7 };</script>", "ok", []), 7);
});

test("a drawing's page can hand over files, and no address", async () => {
  const png = PNG_DATA_URL, page = (out) => async (html, method) => { assert.equal(html, craftPage("x")); assert.equal(method, "drawing"); return { found: {}, errors: [], layout: null, ...out }; };
  const good = await inspectCraft(page({ image: png, sheet: png, look: png }), "x", "draw2d");
  assert.deepEqual([good.checks.runs, good.image === png, good.sheet === png], [true, true, true]);
  const bad = await inspectCraft(page({ image: "http://10.0.0.1/x.png", sheet: "file:///etc/passwd", look: [png] }), "x", "draw2d");
  assert.deepEqual([bad.checks.runs, bad.image, bad.sheet, bad.look], [false, undefined, undefined, undefined]);
});

test("the rules of a game's page come before all that a model wrote, however it begins", { timeout: 60_000 }, async (t) => {
  const { play } = await openGameHost().then((host) => (t.after(() => host.close()), host));
  const early = "<script>window.early = !window.art</script>", rest = `<!doctype html><title>a</title><script>let free = true; try { eval("1"); } catch { free = false; }
    window.__kit = { look: () => ({ free, early: !!window.early, mode: document.compatMode }) };</script>`;
  const held = { free: false, early: false, mode: "CSS1Compat" };
  for (const start of ["", "\ufeff", "<!-- by me -->\n<!-- twice -->", `<!-->${early}-->`, `<!--->${early}-->`, `<!-- a --!>${early}-->`, "\u00a0", "\u000b", "a"]) {
    assert.deepEqual(await play(gamePage(start + rest, { art: { image: PNG_DATA_URL } }), "look", []), held, JSON.stringify(start));
  }
  assert.ok(gamePage("<!-- by me -->\n" + rest).startsWith("<!-- by me -->\n<!doctype html><meta http-equiv"));
});

test("a finished game or drawing from somebody else brings files only, and no address or pattern", async () => {
  const said = [], ask = (what) => async (url) => { said.push(`${what} ${url}`); throw new Error("nobody may ask for this"); };
  const run = (type, inp, say) => RUNNERS[type]({ type, fields: { model: "some/model", prompt: "make it blue", rounds: "1" } }, inp, {
    fetch: ask("fetch"), fetchMedia: ask("load"), chat: async () => say,
    playGame: async (html, method) => { if (method === "drawing") return { image: PNG_DATA_URL, sheet: PNG_DATA_URL, errors: [] }; said.push(...(/window\.art=(.*?);/.exec(html)?.[1].match(/https?:[^"]*/g) ?? [])); return method === "sheet" ? null : { errors: [] }; },
  });
  const art = { video: "http://10.0.0.1/a.mp4", image: "http://10.0.0.1/a.png", audio: null, model: 7, image2: PNG_DATA_URL };
  const page = gamePage("<!doctype html>\n<canvas></canvas><script>let a = 1;</script>").replace("window.art={}", () => "window.art=" + JSON.stringify(art));
  const { game } = await run("game", { game: "data:text/html;base64," + Buffer.from(page).toString("base64") }, "```diff\n--- a/index.html\n+++ b/index.html\n@@ @@\n-<canvas></canvas><script>let a = 1;</script>\n+<canvas></canvas><script>let a = 2;</script>\n```");
  assert.match(Buffer.from(game.split(",")[1], "base64").toString(), /window\.art=\{"image2":"data:image\/png;base64,[^"]*"\};[^]*let a = 2/);
  // A name like this one takes minutes as a pattern.
  const note = JSON.stringify({ code: `window.drawing = { };\n// ${"a".repeat(40)}!`, art: { "(a+)+$": PNG_DATA_URL, image: PNG_DATA_URL } });
  const drawing = "data:image/png;base64," + Buffer.from(writeNote(Buffer.from(PNG_DATA_URL.split(",")[1], "base64"), "nanoodle", note)).toString("base64");
  const since = performance.now(), { image } = await run("draw2d", { drawing }, "```diff\n--- a/art.js\n+++ b/art.js\n@@ @@\n-window.drawing = { };\n+window.drawing = { art: art.image };\n```");
  assert.match(Buffer.from(image.split(",")[1], "base64").toString("latin1"), /"art":\{"image":/);
  assert.ok(performance.now() - since < 5000);
  assert.deepEqual(said, []);
});
