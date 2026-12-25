/** The Game step: a scripted model builds and repairs a page that a real Chromium plays. */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Workflow } from "../src/index.mjs";
import { gamePage, unpackGame } from "../src/game-kit.mjs";
import { GAME_REPAIR_MODEL, applyParts, gameFinished, gamePageOf, playtestGame } from "../src/game.mjs";
import { smartapply } from "../src/patchling/index.js";
import { openGameHost } from "../src/game-host.mjs";
import { GAME_BUILDERS } from "../src/model-rules.mjs";
import { dataUrlBytes } from "../src/media.mjs";
import { startMockServer, mockOpts, PNG_DATA_URL } from "./harness/mock-server.mjs";

// These pages are ours, not a model's, so they may run where Chromium cannot start its sandbox.
process.env.NANOODLE_CHROME_NO_SANDBOX ??= "1";

const GOOD = readFileSync(new URL("./fixtures/small-game.html", import.meta.url), "utf8");
const swap = (a, b) => { assert.ok(GOOD.includes(a), a); return GOOD.replace(a, () => b); };
const STUCK = swap("if (p.x >= GOAL)", "if (p.x >= 2 * GOAL && p.x < 0)");
const FIX = "```diff\n--- a/index.html\n+++ b/index.html\n@@ -20,3 +20,3 @@\n     left -= dt;\n-    if (p.x >= 2 * GOAL && p.x < 0) scene = \"won\"; else if (left <= 0) scene = \"lost\";\n+    if (p.x >= GOAL) scene = \"won\"; else if (left <= 0) scene = \"lost\";\n   }\n```";
// A tenth of a second of silence.
const WAV_DATA_URL = (() => {
  const wav = Buffer.alloc(44 + 1600);
  wav.write("RIFF"); wav.writeUInt32LE(36 + 1600, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(1600, 40);
  return "data:audio/wav;base64," + wav.toString("base64");
})();
const page = (html) => "Here it is.\n```html\n" + html + "\n```";
const reply = (text) => ({ json: { choices: [{ message: { content: text } }], cost: 0.01 } });
const graph = (extra = {}, nodes = [], links = []) => ({ v: 1, nodes: [{ id: "g", type: "game", x: 0, y: 0, fields: { model: "test/builder", prompt: "walk to the flag", ...extra } }, ...nodes], links });

/** Run a graph against scripted answers. Asking for more than that is a failure. */
async function run(t, json, answers) {
  const srv = await startMockServer(), asked = [];
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", (req) => { asked.push(req.json); const next = answers[asked.length - 1]; return next === undefined ? { status: 500, json: { error: "asked too often" } } : typeof next === "string" ? reply(next) : next; });
  const wf = Workflow.fromJSON(json, { ...mockOpts(srv) });
  const wrap = await wf.run({}).catch((error) => ({ error }));
  return { asked, wrap, out: wrap.nodes?.g.out };
}
const host = async (t) => { const h = await openGameHost(); t.after(() => h.close()); return h; };

test("a finished game passes every check, and each broken one fails the check meant for it", { timeout: 60000 }, async (t) => {
  const { play } = await host(t);
  const cases = [
    ["good", GOOD, []],
    ["throws", swap("function draw() {", "function draw() { if (t > 0.5) null.x;"), ["clean"]],
    ["stands still", swap("draw(); requestAnimationFrame(frame);\n}", "draw();\n}"), ["alive", "answers", "plays", "winnable"]],
    ["no way to win", STUCK, ["plays", "winnable"]],
    ["autopilot cheats", swap(': ["ArrowRight"], check', ': (scene = "won", []), check'), ["winnable"]],
    ["loads from the web", swap("<script>", "<script src=\"https://example.com/lib.js\"></script><script>"), ["clean"]],
    ["no game object", swap("window.game = {", "window.other = {"), ["map", "cast", "plays", "winnable"]],
  ];
  for (const [name, html, fails] of cases) await t.test(name, async () => {
    const result = await playtestGame(play, html);
    const failed = Object.keys(result.checks).filter((check) => !result.checks[check]);
    for (const check of fails) assert.ok(failed.includes(check), `${check} should fail, failed: ${failed}`);
    assert.equal(gameFinished(result), !fails.length, failed + " " + result.errors);
  });
});

/** The small game with its world in 3D, the hero from a wired file. The view is small and has no shadows, as CI draws it without a graphics card. */
const IN_3D = [["function draw() { world();", "function draw() { world3(p.x);"], ["let scene = ", `const { group, box, tube } = kit3d.build, view = kit3d.view(240, 135), fox = kit3d.model(window.art.model);
const land = kit3d.make(group({}, box([20, .2, 6], { color: "#5a9a48" }, { at: [8, -.1, 0] }), Array.from({ length: 12 }, (_, i) => group({ at: [i * 1.6 - 1, 0, -2] }, tube(.1, .1, .6, { color: "#765032" }, { at: [0, .3, 0] }), tube(0, .5, 1.2, { color: "#2f7d4a" }, { at: [0, 1.1, 0] })))));
function world3(px) { world(); x.drawImage(view.draw({ eye: [px / 60, 3, 7], look: [px / 60, .5, 0], fog: { color: "#99bbdd", near: 8, far: 30 }, shadows: false, things: [{ model: land }, { model: fox, at: [px / 60, 0, 0], turn: 90, scale: .012, clip: "Run", time: t, from: { clip: "Survey", time: t }, blend: held.ArrowRight ? 1 : 0 }] }), 0, 0, 960, 540); }
let scene = `]].reduce((page, [a, b]) => { assert.ok(page.includes(a), a); return page.replace(a, () => b); }, GOOD);
const FOX = "data:model/gltf-binary;base64," + readFileSync(new URL("./fixtures/fox/Fox.glb", import.meta.url)).toString("base64");

test("a game draws a wired 3D model with its clips, and is told when it leaves one out", { timeout: 120000 }, async (t) => {
  const h = await openGameHost({ three: true }); t.after(() => h.close());
  const good = await playtestGame(h.play, IN_3D, { art: { model: FOX } });
  assert.ok(gameFinished(good), JSON.stringify([good.checks, good.errors]));
  const left = await playtestGame(h.play, IN_3D, { art: { model: FOX, model2: FOX.replace("base64,", "base64, ") } });
  assert.match(left.errors.join(), /art\.model2 is there and no playtest saw it/);
});

test("a wired sound counts as played however the game plays it, and is missed when it is not", { timeout: 60000 }, async (t) => {
  const { play } = await host(t), art = { audio: WAV_DATA_URL };
  const cases = [
    ["an Audio element", 'const m = new Audio(art.audio); m.loop = true; addEventListener("keydown", () => m.play());', true],
    ["Web Audio", 'let on; addEventListener("keydown", async () => { if (on) return; on = new AudioContext(); const s = on.createBufferSource(); s.buffer = await on.decodeAudioData(Uint8Array.from(atob(art.audio.split(",")[1]), (c) => c.charCodeAt(0)).buffer); s.connect(on.destination); s.start(); });', true],
    ["only a beep", 'let on; addEventListener("keydown", () => { on ??= new AudioContext(); const o = on.createOscillator(); o.connect(on.destination); o.start(); });', false],
  ];
  for (const [name, code, plays] of cases) await t.test(name, async () => {
    const result = await playtestGame(play, swap("<script>", `<script>{ const art = window.art; ${code} }</script><script>`), { art });
    assert.equal(gameFinished(result), plays, String(result.errors));
    if (!plays) assert.match(String(result.errors), /art\.audio/);
  });
});

test("the same game played twice gives the same result", { timeout: 60000 }, async (t) => {
  const { play } = await host(t), html = gamePage(GOOD, { playtest: true });
  const [a, b] = await Promise.all([play(html, "play", [3]), play(html, "play", [3])]);
  assert.equal(a.after.scene, "won");
  assert.deepEqual([a.log, a.after], [b.log, b.after]);
});

test("the page cannot reach the network", { timeout: 60000 }, async (t) => {
  const srv = await startMockServer(), { play } = await host(t);
  t.after(() => srv.close());
  const html = swap("requestAnimationFrame(frame);\n</script>", `requestAnimationFrame(frame); fetch("${srv.url}/a").catch(() => {}); new Image().src = "${srv.url}/b"; setTimeout(() => { location.href = "${srv.url}/c"; }, 50);\n</script>`);
  await playtestGame(play, html);
  assert.equal(srv.requests.length, 0);
});

test("a finished first build asks the model once", { timeout: 60000 }, async (t) => {
  const { asked, wrap, out } = await run(t, graph(), [page(GOOD)]);
  assert.ifError(wrap.error);
  assert.equal(asked.length, 1);
  assert.match(out.report, /^finished/);
  for (const port of ["image", "map", "cast"]) assert.match(out[port], /^data:image\/jpeg;base64,/);
  const html = new TextDecoder().decode(dataUrlBytes(out.game).bytes);
  assert.equal(unpackGame(html).html, GOOD);
  assert.doesNotMatch(html, /playKit/);
});

test("a broken build is repaired with a diff, from the report and a picture", { timeout: 60000 }, async (t) => {
  const { asked, wrap, out } = await run(t, graph(), [page(STUCK), FIX]);
  assert.ifError(wrap.error);
  assert.equal(asked.length, 2);
  const [text, picture] = asked[1].messages[1].content;
  assert.match(text.text, /FAIL {2}play "win": stuck at/);
  assert.match(picture.image_url.url, /^data:image\/jpeg/);
  assert.match(out.report, /^finished/);
});

test("a repair that makes it worse is undone, and a failed repair request keeps the game", { timeout: 60000 }, async (t) => {
  const worse = "```diff\n--- a/index.html\n+++ b/index.html\n@@ -5,3 +5,3 @@\n-let scene = \"title\", p = { x: 80, y: 270 }, left = 30, t = 0, last;\n+let scene = , p = { x: 80, y: 270 }, left = 30, t = 0, last;\n const GOAL = 800, SPEED = 200;\n```";
  const { asked, wrap, out } = await run(t, graph(), [page(STUCK), worse, { status: 402, json: { error: "insufficient balance" } }]);
  assert.ifError(wrap.error);
  assert.match(asked[2].messages[1].content[0].text, /made it worse and was undone/);
  assert.match(out.report, /^not finished/);
  assert.match(out.report, /stopped early/);
  assert.equal(unpackGame(new TextDecoder().decode(dataUrlBytes(out.game).bytes)).html, STUCK);
});

test("a part of a diff that does not fit is asked for once more, and a refusal there keeps the game", { timeout: 60000 }, async (t) => {
  const lost = "```diff\n--- a/index.html\n+++ b/index.html\n@@ -90,3 +90,3 @@\n // the rule that ends the game\n-if (player.position.x > level.width * 2) return finish(level);\n+if (player.position.x > level.width) return finish(level);\n // and nothing else\n```";
  const { asked, wrap, out } = await run(t, graph({ rounds: "2" }), [page(STUCK), lost, { status: 400, json: { error: "no such setting" } }, FIX]);
  assert.ifError(wrap.error);
  assert.equal(asked[2].model, GAME_REPAIR_MODEL);
  assert.equal(asked[2].reasoning_effort, "none", "not the effort of the main model");
  assert.match(asked[3].messages[1].content[0].text, /match no lines of the file[\s\S]*level\.width/);
  assert.match(out.report, /^finished/);
});

test("the parts of a diff that fit go in, and the helper quotes the others again", async () => {
  const src = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n";
  const diff = "--- a/index.html\n+++ b/index.html\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n@@ -8,3 +8,3 @@\n the eighth\n-number nine\n+NINE\n ten\n";
  const asked = [], reply = (content) => async ({ messages }) => { asked.push(messages[0].content); return { choices: [{ message: { content } }] }; };
  const mended = await applyParts(diff, src, smartapply, reply("```diff\n@@ -8,3 +8,3 @@\n eight\n-nine\n+NINE\n ten\n```"));
  assert.deepEqual(mended, { html: src.replace("two", "TWO").replace("nine", "NINE"), missed: [] });
  assert.match(asked[0], /number nine/);
  assert.doesNotMatch(asked[0].split("PARTS THAT DO NOT FIT")[1], /TWO/, "only the open parts are asked for");
  const lost = await applyParts(diff, src, smartapply, reply("I cannot."));
  assert.equal(lost.html, src.replace("two", "TWO"));
  assert.equal(lost.missed.length, 1);
});

test("rounds 0 only builds and plays", { timeout: 60000 }, async (t) => {
  const { asked, out } = await run(t, graph({ rounds: "0" }), [page(STUCK)]);
  assert.equal(asked.length, 1);
  assert.match(out.report, /^not finished/);
});

test("wired pictures reach the model and the page", { timeout: 60000 }, async (t) => {
  const { asked, wrap, out } = await run(t, graph({}, [{ id: "u", type: "upload", x: 0, y: 0, fields: { image: PNG_DATA_URL } }], [{ from: { node: "u", port: "image" }, to: { node: "g", port: "image" } }]), [page(GOOD)]);
  assert.ifError(wrap.error);
  assert.equal(asked[0].messages[1].content[1].image_url.url, PNG_DATA_URL);
  assert.match(asked[0].messages[1].content[0].text, /art\.image/);
  assert.deepEqual(unpackGame(new TextDecoder().decode(dataUrlBytes(out.game).bytes)).art, { image: PNG_DATA_URL });
});

test("a wired game is changed, not rebuilt", { timeout: 60000 }, async (t) => {
  const srv = await startMockServer(), asked = [];
  t.after(() => srv.close());
  const faster = "```diff\n--- a/index.html\n+++ b/index.html\n@@ -6,1 +6,1 @@\n-const GOAL = 800, SPEED = 200;\n+const GOAL = 800, SPEED = 300;\n```";
  srv.script("POST /api/v1/chat/completions", (req) => { asked.push(req.json); return reply(asked.length === 1 ? page(GOOD) : faster); });
  const wf = Workflow.fromJSON(graph({}, [{ id: "h", type: "game", x: 1, y: 0, fields: { model: "test/builder", prompt: "walk faster" } }], [{ from: { node: "g", port: "game" }, to: { node: "h", port: "game" } }]), { ...mockOpts(srv) });
  const result = await wf.run({});
  assert.equal(asked.length, 2);
  assert.match(JSON.stringify(asked[1].messages), /REQUESTED CHANGE\\nwalk faster/);
  assert.match(new TextDecoder().decode(dataUrlBytes(result.nodes.h.out.game).bytes), /SPEED = 300/);
});

test("a reply without a page is an error that says what to do", { timeout: 60000 }, async (t) => {
  // An empty text, and the answer without any text that a request ends in when it is cut off while the model thinks.
  for (const answer of ["", { json: { choices: [{ message: { content: null } }] } }]) {
    const { wrap } = await run(t, graph(), [answer]);
    assert.match(String(wrap.error?.message), /reasoning effort/);
  }
  assert.equal(gamePageOf("Sorry, I cannot."), null);
  assert.equal(gamePageOf(page(GOOD)), GOOD);
});

test("a change or a repair that gets an empty answer also says what to do", { timeout: 60000 }, async (t) => {
  const empty = { json: { choices: [{ message: { content: null } }] } };
  const change = await run(t, graph({ game: GOOD, prompt: "add an area" }), [empty]);
  assert.equal(change.wrap.error?.code ?? change.wrap.error?.cause?.code, "empty-result");
  assert.match(String(change.wrap.error?.message), /another step/);
  const repair = await run(t, graph(), [page(STUCK), empty]);
  assert.ifError(repair.wrap.error);
  assert.match(repair.out.report, /stopped early: .*another step.*marked for games$/m);
});

test("a marked model gets the effort that worked, unless the step has its own", { timeout: 60000 }, async (t) => {
  GAME_BUILDERS["test/builder"] = { games: 2, repairs: 0, effort: "low" };
  t.after(() => { delete GAME_BUILDERS["test/builder"]; });
  for (const [extra, want] of [[{}, "low"], [{ reasoningEffort: "default" }, "low"], [{ reasoningEffort: "high" }, "high"]]) {
    const { asked, wrap } = await run(t, graph({ rounds: "0", ...extra }), [page(GOOD)]);
    assert.ifError(wrap.error);
    assert.equal(asked[0].reasoning_effort, want);
  }
});

test("the CLI saves the game with its pictures and report, and changes a saved game", { timeout: 60000 }, async (t) => {
  const srv = await startMockServer(), dir = mkdtempSync(join(tmpdir(), "nanoodle-game-")), asked = [];
  t.after(() => { srv.close(); rmSync(dir, { recursive: true, force: true }); });
  const faster = "```diff\n--- a/index.html\n+++ b/index.html\n@@ -6,1 +6,1 @@\n-const GOAL = 800, SPEED = 200;\n+const GOAL = 800, SPEED = 300;\n```";
  srv.script("POST /api/v1/chat/completions", (req) => { asked.push(req.json); return reply(asked.length === 1 ? page(GOOD) : faster); });
  writeFileSync(join(dir, "game.json"), JSON.stringify(graph({ prompt: "" })));
  // Not spawnSync: the mock server lives in this process.
  const cli = (...args) => new Promise((resolve) => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, NANOGPT_API_KEY: "test-key", NANOGPT_BASE_URL: srv.url, NANOODLE_CHROME_NO_SANDBOX: process.env.NANOODLE_CHROME_NO_SANDBOX };
    if (process.env.NANOODLE_CHROME) env.NANOODLE_CHROME = process.env.NANOODLE_CHROME;
    const p = spawn(process.execPath, [fileURLToPath(new URL("../bin/nanoodle.mjs", import.meta.url)), "run", join(dir, "game.json"), ...args], { env });
    let out = "", err = "";
    p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { err += d; });
    p.on("close", (code) => resolve({ code, err, report: out && JSON.parse(out) }));
  });
  const first = await cli("--input", "Game idea=walk to the flag", "--out", join(dir, "one"));
  assert.equal(first.code, 0, first.err);
  assert.deepEqual(readdirSync(join(dir, "one")).sort(), ["Game.html", "Game_cast.jpg", "Game_image.jpg", "Game_map.jpg"]);
  assert.match(JSON.stringify(first.report.extraOutputs), /finished: every check holds/);
  const second = await cli("--input", "Game to change=@" + join(dir, "one", "Game.html"), "--input", "Game idea=walk faster", "--out", join(dir, "two"));
  assert.equal(second.code, 0, second.err);
  assert.equal(asked.length, 2, "a saved game is not built again");
  assert.match(JSON.stringify(asked[1].messages), /REQUESTED CHANGE\\nwalk faster/);
  assert.match(readFileSync(join(dir, "two", "Game.html"), "utf8"), /SPEED = 300/);
});
