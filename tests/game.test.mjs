/** The Game step: a scripted model builds and repairs a page that a real Chromium plays. */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Workflow } from "../src/index.mjs";
import { gameNetwork } from "../src/game-networks.mjs";
import { gamePage, unpackGame } from "../src/game-kit.mjs";
import { GAME_REPAIR_MODEL, applyParts, gameFinished, gamePageOf, inFence, playtestGame } from "../src/game.mjs";
import { smartapply } from "../src/patchling/index.js";
import { openGameHost } from "../src/game-host.mjs";
import { liveFraction } from "../src/live.mjs";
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

test("a Game dialogue actor must actually speak in the silent browser playtest", { timeout: 120000 }, async (t) => {
  const h = await openGameHost({ three: true }); t.after(() => h.close());
  const model = "data:model/gltf-binary;base64," + readFileSync(new URL("../conformance/cases/media/fixtures/jaw.glb", import.meta.url)).toString("base64");
  const options = { art: { model }, artInfo: { model: { face: { dialogue: true } } } };
  const faceOnly = await playtestGame(h.play, IN_3D, options);
  assert.equal("voice" in faceOnly.checks || "dialogue" in faceOnly.checks, false);
  options.networks = { voice: gameNetwork("voicenet").network };
  const speaks = IN_3D.replace("const land =", `const voice = kitNetwork.voice(fox);
addEventListener("keydown", () => voice.say("There are " + Math.floor(p.x) + " stars!"));
const land =`).replace("{ model: fox,", "{ model: fox, speech: voice,");
  const narration = speaks.replace('voice.say("There are "', 'kitNetwork.voice().say("There are "')
    .replace("const land =", 'addEventListener("keydown", () => voice.say("Shh", { muted: true })); const land =');
  const silent = await playtestGame(h.play, narration, options);
  assert.equal(silent.checks.voice, true);
  assert.equal(silent.checks.dialogue, false);
  assert.equal(gameFinished(silent), false);
  const result = await playtestGame(h.play, speaks, options);
  assert.equal(result.checks.voice, true);
  assert.equal(result.checks.dialogue, true, JSON.stringify([result.checks, result.errors]));
  assert.ok(gameFinished(result), JSON.stringify([result.checks, result.errors]));
});

test("a camera that loses the hero or looks at a wall is a fault, and one that follows is not", { timeout: 120000 }, async (t) => {
  const h = await openGameHost({ three: true }); t.after(() => h.close());
  // The state gives the hero's place in the world here, so the playtest can look for the hero in the picture.
  const seenFrom = (x) => [["eye: [px / 60, 3, 7], look: [px / 60, .5, 0], fog: { color: \"#99bbdd\", near: 8, far: 30 }", `eye: [${x}, 180, 420], look: [${x}, 30, 0], far: 2000`],
    ["at: [px / 60, 0, 0], turn: 90, scale: .012", "at: [px, 0, 0], turn: 90, scale: .72"], ["player: { ...p }", "player: { ...p, z: 0 }"]].reduce((page, [a, b]) => { assert.ok(page.includes(a), a); return page.replace(a, b); }, IN_3D);
  // A long wall in front of the way, on the camera's side. Seen through, it is no trouble.
  const wall = (alpha) => seenFrom("px").replace("things: [{ model: land }", `things: [{ model: land }, { model: wall, at: [600, 0, 60], alpha: ${alpha} }`).replace("function world3(px)", 'const wall = kit3d.make(group({}, box([500, 160, 10], { color: "#887766" }, { at: [0, 80, 0] })));\nfunction world3(px)');
  const [follows, stands, blocked, through] = await Promise.all([seenFrom("px"), seenFrom("80"), wall(1), wall(.3)].map((page) => playtestGame(h.play, page, { art: { model: FOX } })));
  for (const good of [follows, through]) assert.ok(gameFinished(good), JSON.stringify([good.checks, good.errors]));
  assert.match(blocked.errors.join(), /^something stood between the camera and the hero for [4-9]\d% of the play "win"/);
  assert.match(stands.errors.join(), /^the hero was outside the picture for [3-7]\d% of the play "win"/);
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

test("a playable game that ignored a connected Network gets one repair that uses it", { timeout: 60000 }, async (t) => {
  const workflow = graph({ rounds: 1 }, [{ id: "fx", type: "effectsnet", fields: { style: "bloom" } }],
    [{ from: { node: "fx", port: "network" }, to: { node: "g", port: "effects" } }]);
  const draw = GOOD.split("\n").find(line => line.startsWith("function draw()"));
  const use = "for(const dot of kitNetwork.effects(p)){ x.fillStyle=dot.color; x.fillRect(p.x+dot.vx*.18,p.y+dot.vy*.18,dot.size,dot.size); }";
  const patch = ["```diff", "--- a/index.html", "+++ b/index.html", "@@ -12,1 +12,1 @@",
    "-" + draw, "+" + draw.replace("world();", "world(); " + use), "```"].join("\n");
  const { asked, wrap, out } = await run(t, workflow, [page(GOOD), patch]);
  assert.ifError(wrap.error);
  assert.equal(asked.length, 2);
  assert.match(JSON.stringify(asked[1].messages), /no playtest used kitNetwork\.effects/);
  for (const { messages } of asked) {
    assert.doesNotMatch(JSON.stringify(messages), /function (gameBehaviors|unpackGenerator)|nanoodle-files-networks/);
  }
  assert.match(out.report, /^finished/);
  const saved = unpackGame(new TextDecoder().decode(dataUrlBytes(out.game).bytes));
  assert.ok(saved.html.includes(use));
  assert.equal(JSON.parse(saved.networks.effects).style, "bloom");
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

/** Applies hunks to a page that no model ever repairs, or with the given reply. → the result and what was asked. */
const HEADER = "--- a/index.html\n+++ b/index.html\n";
const apply = async (hunks, src, answer) => {
  const asked = [], ask = async ({ messages }) => { asked.push(messages[0].content); if (answer === undefined) throw new Error("no credits"); return { choices: [{ message: { content: answer } }] }; };
  return { ...await applyParts(HEADER + hunks.join("\n") + "\n", src, smartapply, ask), asked };
};
const being = (name) => `class ${name} {\n  constructor() {\n    this.hp = 3;\n  }\n  hit() {\n    this.hp -= 1;\n    if (this.hp <= 0) this.dead = true;\n  }\n}`;
const TWINS = `<script>\nlet speed = 1;\nlet lives = 3;\n${being("Hero")}\n\n${being("Goblin")}\n</script>`;
const STALE = "@@ -1,1 +1,1 @@\n-<script type=\"old\">\n+<script type=\"module\">";
const weaker = (name) => TWINS.replace(being(name), being(name).replace("-= 1", "-= 2"));

test("a hunk with any @@ line goes in beside one that does not fit, and the other is reported", async (t) => {
  const src = "<script>\nlet speed = 1;\nlet lives = 3;\nfunction jump(hero) {\n  // up is less\n  hero.y -= 2;\n\n  hero.air = true;\n}\n</script>\n";
  const faster = "-let speed = 1;\n+let speed = 9;\n let lives = 3;", higher = "-  hero.y -= 2;\n+  hero.y -= 3;";
  const cases = [
    ["a bare @@", "@@\n" + faster, "speed = 9"],
    ["@@ @@", "@@ @@\n" + faster, "speed = 9"],
    ["@@ ... @@", "@@ ... @@\n" + faster, "speed = 9"],
    ["the name of a function", "@@ function jump(hero) {\n" + higher, "hero.y -= 3"],
    ["a number that is wrong", "@@ -7,2 +7,2 @@\n" + faster, "speed = 9"],
    ["a comment left out", "@@ -4,3 +4,3 @@\n function jump(hero) {\n" + higher, "hero.y -= 3"],
    ["a blank line left out", "@@\n" + higher + "\n   hero.air = true;", "hero.y -= 3"],
    ["a blank line without its space", "@@\n" + higher + "\n\n   hero.air = true;", "hero.y -= 3"],
  ];
  const stale = ["@@ -40,3 +40,3 @@", "@@", "@@ ... @@"].map((head) => head + "\n const gone = 1;\n-const missing = 2;\n+const missing = 3;");
  for (const [name, hunk, has] of cases) await t.test(name, async () => {
    for (const other of stale) for (const hunks of [[hunk, other], [other, hunk]]) {
      const { html, missed, asked } = await apply(hunks, src);
      assert.ok(html.includes(has), hunks.join("\n"));
      assert.deepEqual(missed, [other]);
      assert.equal(asked.length, 1);
      assert.ok(asked[0].endsWith("PARTS THAT DO NOT FIT\n" + other));
    }
  });
  await t.test("the first hunk of a patch envelope", async () => {
    const ask = async () => { throw new Error("no credits"); };
    const { html, missed } = await applyParts(`*** Begin Patch\n*** Update File: index.html\n${faster}\n${stale[1]}\n*** End Patch`, src, smartapply, ask);
    assert.equal(html, src.replace("speed = 1", "speed = 9"));
    assert.deepEqual(missed, [stale[1]]);
  });
  await t.test("edits that are no hunks are reported too", async () => {
    const blocks = "index.html\n<<<<<<< SEARCH\nlet lifes = 3;\n=======\nlet lives = 5;\n>>>>>>> REPLACE";
    const { html, missed } = await applyParts(blocks, src, smartapply, async () => { throw new Error("no credits"); });
    assert.deepEqual([html, missed], [src, [blocks]]);
  });
});

test("blank lines past the end of the page do not cost a second request", async () => {
  const src = "<script>\nlet speed = 1;\n\nlet lives = 3;\n</script>\n", rows = " <script>\n let speed = 1;\n+let gold = 0;\n \n let lives = 3;\n+let level = 1;\n </script>";
  const want = { html: "<script>\nlet speed = 1;\nlet gold = 0;\n\nlet lives = 3;\nlet level = 1;\n</script>\n", missed: [], asked: [] };
  for (const [head, blank] of [["@@ -1,6 +1,8 @@", "\n "], ["@@ -1,7 +1,9 @@", "\n \n "], ["@@", "\n "]]) assert.deepEqual(await apply([`${head}\n${rows}${blank}`], src), want);
});

test("a complete diff must identify which copy of the same lines it changes", async () => {
  const row = (name) => TWINS.split("\n").indexOf(`class ${name} {`) + 5;
  const hit = "\n   hit() {\n-    this.hp -= 1;\n+    this.hp -= 2;\n     if (this.hp <= 0) this.dead = true;";
  const at = (n) => `@@ -${n},3 +${n},3 @@` + hit;
  for (const hunk of ["@@" + hit, at(row("Hero") + 4), at(90)]) {
    const { html, missed, asked } = await apply([hunk], TWINS);
    assert.deepEqual([html, missed, asked.length], [TWINS, [hunk], 1]);
    assert.ok(asked[0].endsWith("PARTS THAT DO NOT FIT\n" + hunk));
  }
  for (const name of ["Hero", "Goblin"]) for (const off of [0, 1]) {
    assert.deepEqual(await apply([at(row(name) + off)], TWINS), { html: weaker(name), missed: [], asked: [] });
  }
  const speed = "@@ -2,1 +2,1 @@\n-let speed = 1;\n+let speed = 9;";
  const mixed = await apply([speed, "@@" + hit], TWINS);
  assert.deepEqual([mixed.html, mixed.missed], [TWINS.replace("speed = 1", "speed = 9"), ["@@" + hit]]);
});

test("a numbered repair already in place never changes the other copy", async () => {
  const src = "function hero() {\n  hit();\n}\nfunction goblin() {\n  hit();\n}\n";
  const hit = "@@ -2 +2 @@\n-  hit();\n+  win();", changed = src.replace("hit();", "win();");
  const move = "@@ -1 +1,2 @@\n function hero() {\n+  ready();", moved = changed.replace("  win();", "  ready();\n  win();");
  const shifted = hit.replace("+2", "+3");
  const add = "@@ -2 +2,2 @@\n   hit();\n+  win();", added = src.replace("hit();", "hit();\n  win();");
  const remove = "@@ -2 +1,0 @@\n-  hit();", removed = src.replace("  hit();\n", "");
  for (const [page, edits, want] of [
    [changed, [hit], changed], [src, [hit, hit], changed], [changed, [move, shifted], moved],
    [src, [move, shifted, shifted], moved], [moved, [move, shifted], moved],
    [added, [add], added], [src, [add, add], added],
    [src, [remove, remove.replace("-2 ", "-2,1 ")], removed], [src, ["@@ -1,2 +1 @@\n function hero() {\n-  hit();"], removed],
    [src, [hit, hit.replace("-2 +2", "-5 +5")], src.replaceAll("hit();", "win();")],
  ]) for (const stale of [[], [STALE]]) {
    const { html, missed, asked } = await apply([...stale, ...edits], page);
    assert.deepEqual([html, missed, asked.length], [want, stale, stale.length], edits.join("\n"));
  }
  const answer = HEADER + hit + "\n" + hit + "\n";
  const helper = await apply([STALE], src, answer);
  assert.deepEqual([helper.html, helper.missed], [changed, [STALE]]);
});

test("a move keeps its insertion even if the same lines already stand there", async () => {
  const page = "A\nA\nB\nA\nB\nB\n", insert = "@@ -1 +1,2 @@\n+A\n A", remove = "@@ -3,3 +4,2 @@\n B\n-A\n B";
  assert.deepEqual(await apply([insert, remove], page), { html: "A\nA\nA\nB\nB\nB\n", asked: [], missed: [] });
  // Another copy of a context line can be intentional too.
  assert.equal((await apply([insert], page)).html, "A\n" + page);
});

test("a hunk goes where its number says after the lines before it have moved, and never to a twin of its place", async (t) => {
  const row = (name) => TWINS.slice(0, TWINS.indexOf("  hit() {", TWINS.indexOf("class " + name))).split("\n").length;
  const hit = (head) => head + "\n   hit() {\n-    this.hp -= 1;\n+    this.hp -= 2;\n     if (this.hp <= 0) this.dead = true;";
  const more = Array.from({ length: 12 }, (_, i) => `let added${i} = ${i};`), added = `@@ -3,1 +3,13 @@\n let lives = 3;\n${more.map((line) => "+" + line).join("\n")}`;
  const longer = (html) => html.replace("let lives = 3;", ["let lives = 3;", ...more].join("\n"));
  const fewer = "@@ -2,2 +2,1 @@\n-let speed = 1;\n let lives = 3;", shorter = (html) => html.replace("let speed = 1;\n", "");
  for (const name of ["Hero", "Goblin"]) await t.test("the right number of " + name, async () => {
    const head = (shift) => `@@ -${row(name)},3 +${row(name) + shift},3 @@`;
    const { html, missed } = await apply([STALE, added, hit(head(12))], TWINS);
    assert.deepEqual([html, missed], [longer(weaker(name)), [STALE]]);
    assert.equal((await apply([STALE, fewer, hit(head(-1))], TWINS)).html, shorter(weaker(name)));
    // A hunk further down moves nothing above it.
    assert.equal((await apply([STALE, hit(head(0)), added], TWINS)).html, longer(weaker(name)));
  });
  await t.test("both of them", async () => {
    const both = TWINS.replaceAll("-= 1", "-= 2");
    assert.equal((await apply([STALE, added, ...["Hero", "Goblin"].map((name) => hit(`@@ -${row(name)},3 +${row(name) + 12},3 @@`))], TWINS)).html, longer(both));
  });
  for (const head of ["@@", "@@ @@", `@@ -${row("Hero") + 4},3 +${row("Hero") + 4},3 @@`, "@@ -90,3 +90,3 @@"]) await t.test(`"${head}" could be either`, async () => {
    const lost = await apply([STALE, added, hit(head)], TWINS);
    assert.equal(lost.html, longer(TWINS));
    assert.deepEqual(lost.missed, [STALE, hit(head)]);
    assert.equal(lost.asked.length, 1);
  });
  await t.test("the helper shows which one is meant", async () => {
    const shown = HEADER + "@@ -1,1 +1,1 @@\n-<script>\n+<script type=\"module\">\n@@\n class Goblin {\n   constructor() {\n     this.hp = 3;\n   }\n" + hit("").slice(1);
    const { html, missed } = await apply([STALE, hit("@@")], TWINS, "```diff\n" + shown + "\n```");
    assert.deepEqual([html, missed], [weaker("Goblin").replace("<script>", "<script type=\"module\">"), []]);
  });
  await t.test("the same result elsewhere is no second place", async () => {
    const src = weaker("Hero"), { html, missed } = await apply([STALE, hit("@@")], src);
    assert.deepEqual([html, missed], [TWINS.replaceAll("-= 1", "-= 2"), [STALE]]);
  });
});

test("a number that is a little off means the nearest twin, unless the next one is hardly further away", async (t) => {
  const filler = (name) => Array.from({ length: 60 }, (_, i) => `const ${name}${i} = ${i};`).join("\n"), names = ["Hero", "Goblin", "Boss"];
  const src = `<script>\nlet speed = 1;\n${being("Hero")}\n${filler("a")}\n${being("Goblin")}\n${filler("b")}\n${being("Boss")}\n</script>\n`;
  const row = (name) => src.split("\n").indexOf(`class ${name} {`) + 5;
  const hit = (at) => `@@ -${at},3 +${at},3 @@\n   hit() {\n-    this.hp -= 1;\n+    this.hp -= 2;\n     if (this.hp <= 0) this.dead = true;`;
  const weak = (...list) => list.reduce((page, name) => page.replace(being(name), being(name).replace("-= 1", "-= 2")), src);
  for (const off of [0, 1, -1, 2, 5, -7, 12, 22]) await t.test(`off by ${off}`, async () => {
    for (const hunks of [[STALE, hit(row("Goblin") + off)], [hit(row("Goblin") + off), STALE]]) {
      const { html, missed } = await apply(hunks, src);
      assert.deepEqual([html, missed], [weak("Goblin"), [STALE]]);
    }
  });
  await t.test("between two of them", async () => {
    for (const off of [24, 34, 45]) { const lost = await apply([STALE, hit(row("Goblin") + off)], src); assert.deepEqual([lost.html, lost.missed], [src, [STALE, hit(row("Goblin") + off)]]); }
  });
  await t.test("all three are one off", async () => {
    const { html, missed } = await apply([STALE, ...names.map((name) => hit(row(name) + 1))], src);
    assert.deepEqual([html, missed], [weak(...names), [STALE]]);
  });
  await t.test("nothing is asked when only the order of the hunks is wrong", async () => {
    const { html, missed, asked } = await apply([hit(row("Boss") + 1), "@@ -2,1 +2,1 @@\n-let speed = 1;\n+let speed = 9;"], src);
    assert.deepEqual([html, missed, asked], [weak("Boss").replace("speed = 1", "speed = 9"), [], []]);
  });
  await t.test("the number in the answer of the helper is one off", async () => {
    const wrong = hit(row("Goblin")).replace("-    this.hp -= 1;", "-    this.hp -= one;");
    const { html, missed, asked } = await apply([wrong], src, "```diff\n" + HEADER + hit(row("Goblin") + 1) + "\n```");
    assert.deepEqual([html, missed, asked.length], [weak("Goblin"), [], 1]);
  });
  await t.test("the lines around the change have another name in the page", async () => {
    const wave = (name) => `function ${name}(wave) {\n  for (const enemy of wave) {\n    enemy.x -= 1;\n    enemy.age += 1;\n  }\n}`;
    const two = `<script>\n${wave("left")}\n${filler("a")}\n${wave("right")}\n</script>\n`, at = two.split("\n").lastIndexOf("    enemy.x -= 1;") + 1;
    const flash = (line) => `@@ -${line},2 +${line},3 @@\n     foe.x -= 1;\n+    flash(foe);\n     enemy.age += 1;`;
    const want = two.replace(wave("right"), wave("right").replace("-= 1;\n", "-= 1;\n    flash(enemy);\n"));
    for (const off of [0, 1, -1]) { const { html, missed } = await apply([STALE, flash(at + off)], two); assert.deepEqual([html, missed], [want, [STALE]]); }
    const lost = await apply([STALE, flash(at - 30)], two);
    assert.deepEqual([lost.html, lost.missed], [two, [STALE, flash(at - 30)]]);
  });
});

test("an empty line at the end of a hunk tells twins apart", async (t) => {
  const src = "<script>\nfunction f() {\n  return b;\n}\nfunction g() {\n  return b;\n}\n\nfunction h() {\n  return b;\n}\nlet end;\n</script>\n", lines = "\n   return b;\n }\n+let added;";
  const want = src.replace("}\n\n", "}\nlet added;\n\n");
  for (const [hunk, left = hunk] of [["@@ -6,3 +6,4 @@" + lines + "\n "], ["@@ -5,3 +5,4 @@" + lines + "\n"], ["@@ -9,3 +9,4 @@" + lines + "\n "], ["@@" + lines + "\n "]]) await t.test(JSON.stringify(left), async () => {
    for (const hunks of [[STALE, hunk], [hunk, STALE]]) { const { html, missed } = await apply(hunks, src); assert.deepEqual([html, missed], [want, [STALE]]); }
  });
  await t.test("an empty line between two hunks does not", async () => {
    const first = "@@ -3,2 +3,3 @@" + lines;
    assert.equal((await apply([first + "\n", STALE], src)).html, src.replace("}\nfunction g", "}\nlet added;\nfunction g"));
    assert.deepEqual((await apply(["@@" + lines + "\n", STALE], src)).missed, ["@@" + lines, STALE]);
  });
  await t.test("nor one that the page does not have", async () => {
    assert.equal((await apply(["@@ -10,3 +10,4 @@" + lines + "\n ", STALE], src.replace("}\n\n", "}\n"))).html, src.replace("}\n\n", "}\n").replace("}\nlet end", "}\nlet added;\nlet end"));
  });
});

test("every line keeps its ending, whichever way the page and the diff end theirs", async () => {
  const src = "<script>\nlet a = 1;\nlet b = 2;\n</script>\n", hunks = [STALE, "@@ -2,1 +2,2 @@\n-let a = 1;\n+let a = 3;\n+let c = 4;"], want = src.replace("let a = 1;", "let a = 3;\nlet c = 4;");
  const crlf = (text) => text.replaceAll("\n", "\r\n"), none = async () => { throw new Error("no credits"); };
  for (const page of [String, crlf]) for (const diff of [String, crlf]) {
    const { html, missed } = await applyParts(diff(HEADER + hunks.join("\n") + "\n"), page(src), smartapply, none);
    assert.deepEqual([html, missed.length], [page(want), 1]);
  }
});

test("a part that the helper leaves out or quotes wrong again is still reported", async (t) => {
  const src = "<script>\nlet speed = 1;\nlet lives = 3;\nlet score = 0;\nlet title = \"x\";\n</script>\n";
  const wrong = { speed: "@@ -2,1 +2,1 @@\n-let sped = 1;\n+let speed = 9;", score: "@@ -4,1 +4,1 @@\n-let scor = 0;\n+let score = 7;", title: "@@ -5,1 +5,0 @@\n-let titel = \"x\";" };
  const right = { speed: "@@ -2,1 +2,1 @@\n-let speed = 1;\n+let  speed = 9;", score: "@@ -4,1 +4,1 @@\n-let score = 0;\n+let score = 7;", title: "@@ -5,1 +5,0 @@\n-let title = \"x\";" };
  const reply = (...hunks) => "```diff\n" + HEADER + hunks.join("\n") + "\n```";
  const all = Object.values(wrong);
  const cases = [
    ["one of three", [right.score], [wrong.speed, wrong.title], "score = 7"],
    ["a line that is only removed", [right.title], [wrong.speed, wrong.score], "score = 0;\n</script>"],
    ["all of them", Object.values(right), [], "speed = 9"],
    ["in one hunk", ["@@ -2,3 +2,3 @@\n-let speed = 1;\n+let speed = 9;\n let lives = 3;\n-let score = 0;\n+let score = 7;"], [wrong.title], "score = 7"],
    ["one right, one wrong again", [right.speed, wrong.score], [wrong.score, wrong.title], "speed = 9"],
    ["something else", ["@@ -3,1 +3,1 @@\n-let lives = 3;\n+let lives = 5;"], all, "lives = 5"],
    ["nothing", [], all, "speed = 1"],
    ["a hunk that changes nothing", ["@@ -3,1 +3,1 @@\n-let lives = 3;\n+let lives = 3;"], all, "title = \"x\""],
    ["a hunk without a change", ["@@ -2,2 +2,2 @@\n let speed = 1;\n let lives = 3;"], all, "title = \"x\""],
  ];
  for (const [name, hunks, left, has] of cases) await t.test(name, async () => {
    const { html, missed, asked } = await apply(all, src, reply(...hunks));
    assert.deepEqual(missed, left);
    assert.ok(html.includes(has));
    assert.equal(asked.length, 1, "asked once only");
  });
  await t.test("two parts that add the same line need two", async () => {
    const wound = (near) => `@@\n ${near}\n-    this.hp -= one;\n+    this.hp -= 2;`, open = [wound("class Hero { // 1"), wound("class Goblin { // 2")];
    const mended = (name) => `@@\n class ${name} {\n   constructor() {\n     this.hp = 3;\n   }\n   hit() {\n-    this.hp -= 1;\n+    this.hp -= 2;`;
    const one = await apply(open, TWINS, reply(mended("Goblin")));
    assert.deepEqual([one.html, one.missed], [weaker("Goblin"), open]);
    const both = await apply(open, TWINS, reply(mended("Hero"), mended("Goblin")));
    assert.deepEqual([both.html, both.missed], [TWINS.replaceAll("-= 1", "-= 2"), []]);
  });
});

test("an edit is applied once, whole and in its own file, or it is reported", async (t) => {
  const src = "<script>\nlet a = 1;\nlet b = 2;\nlet c = 3;\nlet d = 4;\n</script>\n", good = "@@ -2 +2 @@\n-let a = 1;\n+let a = 9;", nine = src.replace("a = 1", "a = 9");
  const run = async (diff, page = src) => {
    const asked = [], ask = async ({ messages }) => { asked.push(messages[0].content.split("PARTS THAT DO NOT FIT\n")[1]); throw new Error("no credits"); };
    return { ...await applyParts(diff, page, smartapply, ask), asked };
  };
  await t.test("the reply ends within its last part", async () => {
    const cut = "@@ -4,2 +4,3 @@\n-let c = 3;\n+let c = 7;", reply = (end) => "```diff\n" + HEADER + good + "\n" + cut + end;
    const broken = await run(inFence(HEADER + good + "\n" + cut, reply("")));
    assert.deepEqual(broken, { html: nine, missed: [cut], asked: [] }, "no small model can know the rest");
    const miscounted = await run(inFence(HEADER + good + "\n" + cut, reply("\n```\n")));
    assert.deepEqual(miscounted, { html: nine.replace("c = 3", "c = 7"), missed: [], asked: [] });
  });
  await t.test("a part for a file that is not there", async () => {
    const css = "--- /dev/null\n+++ b/style.css\n@@ -0,0 +1,2 @@\n+p {}\n+q {}";
    const { html, missed, asked } = await run(HEADER + good + "\n" + css);
    assert.deepEqual([html, missed.length, asked], [nine, 1, []]);
    assert.match(missed[0], /\+p \{\}/);
  });
  await t.test("SEARCH blocks go in one by one", async () => {
    const block = (was, is) => `index.html\n<<<<<<< SEARCH\n${was}\n=======\n${is}\n>>>>>>> REPLACE\n`;
    const { html, missed, asked } = await run(block("let b = 2;", "let b = 5;") + block("let q = 2;", "let q = 5;"));
    assert.deepEqual([html, missed.length, asked.length], [src.replace("b = 2", "b = 5"), 1, 1]);
    assert.match(asked[0], /let q = 2;/);
    assert.doesNotMatch(asked[0], /let b = 2;/);
  });
  await t.test("a change that stands a line away from its number never goes to a twin", async () => {
    const hit = "@@ -7,3 +7,3 @@\n   hit() {\n-    this.hp -= 1;\n+    this.hp -= 2;\n     if (this.hp <= 0) this.dead = true;";
    assert.deepEqual(await run(HEADER + hit, weaker("Hero")), { html: weaker("Hero"), missed: [], asked: [] });
  });
  await t.test("lines that are gone already are not taken out of a twin", async () => {
    const gone = TWINS.replace(being("Hero"), being("Hero").replace("    this.hp = 3;\n", "")), cut = "@@ -6,5 +6,4 @@\n   constructor() {\n-    this.hp = 3;\n   }\n   hit() {\n     this.hp -= 1;";
    const { html, missed } = await run(HEADER + cut.replace(/^@@.*/, "@@"), gone);
    assert.deepEqual([html, missed.length], [gone, 1], "without a number");
    assert.equal((await run(HEADER + cut, gone)).html, gone, "with a number");
  });
  const blocks = (...names) => names.map((name) => `${name} {\n  x: 1;\n}\n`).join(""), two = (line, to = line) => `@@ -${line},2 +${to},2 @@\n-  x: 1;\n+  x: 2;\n }`;
  await t.test("a numbered part counts once, also below a second file header or in a second fence", async () => {
    const edit = HEADER + two(2), git = "diff --git a/index.html b/index.html\n" + edit, envelope = `*** Begin Patch\n*** Update File: index.html\n${two(2)}\n*** Update File: index.html\n${two(2)}\n*** End Patch`;
    for (const diff of [edit + "\n" + edit, git + "\n" + git, edit + "\n\n" + edit, envelope]) {
      assert.deepEqual(await run(inFence(diff, "```"), blocks("a", "b")), { html: "a {\n  x: 2;\n}\n" + blocks("b"), missed: [], asked: [] }, diff);
    }
    const both = await run(edit + "\n" + HEADER + two(5), blocks("a", "b"));
    assert.equal(both.html, blocks("a", "b").replaceAll("x: 1", "x: 2"), "another number is another part");
  });
  await t.test("the lines of a part that is there already count for the parts below it", async () => {
    for (const added of [["one", "two", "three"], ["one", "two"]]) {
      const first = `@@ -1,2 +1,${2 + added.length} @@\n top\n${added.map((line) => "+" + line).join("\n")}\n end`, page = `top\n${added.join("\n")}\nend\n${blocks("a", "b", "c", "d")}`, by = added.length;
      const want = page.replace("c {\n  x: 1;", "c {\n  x: 2;");
      assert.deepEqual(await run(HEADER + first + "\n" + two(10, 10 + by), page), { html: want, missed: [], asked: [] });
      // A part between them that is not there yet moves the new number, but not the line in this page.
      const grown = await run(HEADER + first + `\n@@ -3 +${3 + by},2 @@\n a {\n+  y: 1;\n` + two(10, 11 + by), page);
      assert.deepEqual(grown, { html: want.replace("a {\n", "a {\n  y: 1;\n"), missed: [], asked: [] });
    }
  });
  await t.test("SEARCH blocks with a path each, in one fence", async () => {
    const block = (was, is) => `index.html\n<<<<<<< SEARCH\n${was}\n=======\n${is}\n>>>>>>> REPLACE\n`, diff = block("let b = 2;", "let b = 5;") + block("let c = 3;", "let c = 6;");
    assert.deepEqual(await run(inFence(diff, "```diff\n" + diff + "```")), { html: src.replace("b = 2", "b = 5").replace("c = 3", "c = 6"), missed: [], asked: [] });
  });
  await t.test("a line count that is one too high, above an empty line or the end of the fence", async () => {
    const on = (name, more = "") => `on("${name}", () => {\n  sound();\n  flash();\n${more}});\n\n`, page = `<script>\n${on("A")}${on("B")}start();\n</script>\n`;
    const hunk = "@@ -8,5 +8,6 @@\n   sound();\n   flash();\n+  score();\n });\n ", want = page.replace(on("B"), on("B", "  score();\n"));
    for (const end of ["", "\n", "\n\n"]) assert.deepEqual(await run(inFence(HEADER + hunk + end, "```"), page), { html: want, missed: [], asked: [] }, JSON.stringify(end));
  });
  await t.test("the small model cannot replace or empty the page, and its SEARCH blocks count", async () => {
    const page = blocks("a", "b") + "c {\n  z: 1;\n}\n", lost = "@@\n-  x: 1;\n+  x: 2;\n }", kept = page.replace("z: 1", "z: 2");
    const answer = (text) => applyParts(HEADER + "@@ -8 +8 @@\n-  z: 1;\n+  z: 2;\n" + lost, page, smartapply, async () => ({ choices: [{ message: { content: text } }] }));
    const all = "--- a/index.html\n+++ /dev/null\n@@ -1,9 +0,0 @@\n" + kept.trimEnd().replace(/^/gm, "-");
    for (const text of ["index.html\n```html\nb {\n  x: 2;\n}\n```", "`index.html`\n```css\nb {\n  x: 2;\n}\n```", "index.html\n```html\n" + page + "```", "```diff\n" + all + "\n```"]) {
      assert.deepEqual(await answer(text), { html: kept, missed: [lost] }, text);
    }
    assert.deepEqual(await answer("index.html\n<<<<<<< SEARCH\nb {\n  x: 1;\n=======\nb {\n  x: 2;\n>>>>>>> REPLACE"), { html: kept.replace("b {\n  x: 1", "b {\n  x: 2"), missed: [] });
  });
  await t.test("lines without anything that tells their place", async () => {
    const lost = "@@\n+let n;", { html, missed, asked } = await run(HEADER + good + "\n" + lost);
    assert.deepEqual([html, missed, asked.length], [nine, [lost], 1]);
  });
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

test("wired videos reach the page, and the model sees pictures of them", { timeout: 120000 }, async (t) => {
  const clip = (name) => "data:video/mp4;base64," + readFileSync(new URL("./fixtures/" + name, import.meta.url)).toString("base64");
  const plain = swap('name !== "audio"', "!/^(?:audio|video)/.test(name)");
  const drawn = plain.replace("function draw() { world();", () => "const films = [kitVideo(art_.video), kitVideo(art_.video2)]; films[0].play({ loop: true });\nfunction draw() { world(); films.forEach((film, i) => x.drawImage(film.picture, 700 + i * 110, 20, 100, 56));").replaceAll("art_", "window.art");
  assert.notEqual(drawn, plain);
  const nodes = ["video-a.mp4", "video-b.mp4"].map((name, i) => ({ id: "v" + i, type: "vupload", x: 0, y: 0, fields: { video: clip(name) } }));
  const links = nodes.map((n, i) => ({ id: "l" + i, from: { node: n.id, port: "video" }, to: { node: "g", port: "vid" + (i + 1) } }));
  const { asked, out, wrap } = await run(t, graph({ rounds: "0" }, nodes, links), [page(drawn)]);
  assert.match(out.report, /^finished/, out.report);
  const { content } = asked[0].messages[1], text = content[0].text;
  assert.match(text, /art\.video: 2 s, 160 × 90, with sound/); assert.match(text, /art\.video2: 1 s, 90 × 160, without sound/);
  assert.equal(content.filter((part) => part.type === "image_url").length, 2);
  const saved = Buffer.from(dataUrlBytes(out.game).bytes).toString();
  assert.deepEqual(Object.keys(unpackGame(saved).art), ["video", "video2"]);
  assert.equal(unpackGame(saved).html, drawn);
  assert.ok(!saved.includes('"stills"'));
  // A page that ignores them is told so.
  const { play } = await host(t), videos = { video: { width: 160, height: 90, seconds: 2, stills: [out.image] } };
  const result = await playtestGame(play, plain, { art: { video: clip("video-a.mp4") }, videos });
  assert.ok(result.errors.some((error) => /art\.video is there and no playtest saw it/.test(error)));
  assert.equal(wrap.errors.length, 0);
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

/** A chat answer in pieces, as the provider streams it. */
const streamed = (text, { reasoning = "First I plan the pond.", tail = [{ choices: [{ delta: {}, finish_reason: "stop" }] }, { choices: [], usage: { completion_tokens: 9 }, x_nanogpt_pricing: { costUsd: 0.02 } }], done = true } = {}) => {
  const pieces = [{ choices: [{ delta: { reasoning } }] }, ...text.match(/[\s\S]{1,900}/g).map((content) => ({ choices: [{ delta: { content } }] })), ...tail];
  return { headers: { "content-type": "text/event-stream" }, body: ": hello\n\n" + pieces.map((piece) => `data: ${JSON.stringify(piece)}\n\n`).join("") + (done ? "data: [DONE]\n\n" : "") };
};

test("a streamed answer costs what its last piece says, and the run tells how the game is coming along", { timeout: 60000 }, async (t) => {
  const srv = await startMockServer(), events = [], asked = [];
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", (req) => { asked.push(req.json); return streamed(asked.length === 1 ? page(STUCK) : FIX); });
  const wrap = await Workflow.fromJSON(graph(), { ...mockOpts(srv) }).run({}, { onProgress: (e) => { if (e.type === "node-live") events.push(e); } });
  assert.match(wrap.nodes.g.out.report, /^finished/);
  assert.equal(asked[0].stream, true);
  assert.equal(wrap.costUsd, 0.04); assert.equal(wrap.costExact, true);
  assert.deepEqual([...new Set(events.map((e) => e.stage))], ["write", "look", "repair", "again"]);
  assert.ok(events.some((e) => e.stage === "write" && e.lines > 5 && e.code.includes("requestAnimationFrame")), JSON.stringify(events.filter((e) => e.stage === "write")));
  assert.deepEqual(events.filter((e) => e.picture && e.stage === "look").map((e) => e.label).sort(), ["cast", "map", "the edge stops you", "time runs out", "title", "walks right", "win"]);
  const repair = events.find((e) => e.stage === "repair");
  assert.deepEqual([repair.round, repair.rounds, repair.passed, repair.checks], [1, 3, 7, 9]);
  // The bar only ever moves forward, and never claims to be full.
  const bar = events.map((e) => liveFraction(e, 5000));
  assert.ok(Math.max(...bar) < 1); const starts = ["write", "look", "repair", "again"].map((stage) => liveFraction({ stage, round: 1, rounds: 3 }));
  assert.deepEqual(starts, starts.toSorted((a, b) => a - b)); assert.equal(starts[0], 0);
});

test("a stream that breaks off or ends in an error is an error, and its price still counts", { timeout: 60000 }, async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  const cases = [[{ done: false, tail: [{ choices: [], cost: 0.03 }] }, "network", /broke off/], [{ tail: [{ error: { message: "the model is overloaded" }, cost: 0.03 }] }, "http", /overloaded/]];
  for (const [how, code, words] of cases) {
    srv.script("POST /api/v1/chat/completions", () => streamed("half a page", how));
    const { error } = await Workflow.fromJSON(graph(), { ...mockOpts(srv) }).run({}).then(() => ({}), (error) => ({ error }));
    const step = error.result.nodes.g;
    assert.match(step.error, words); assert.equal(error.result.errors[0].code, code); assert.equal(step.costUsd, 0.03);
  }
});
