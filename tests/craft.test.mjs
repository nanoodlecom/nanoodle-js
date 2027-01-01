import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Workflow } from "../src/index.mjs";
import { openGameHost } from "../src/game-host.mjs";
import { craft, craftCodeOf, craftFinished, craftReport, inspectCraft } from "../src/craft.mjs";
import { craftPage } from "../src/craft-kit.mjs";
import { GAME_REPAIR_MODEL, buildGame } from "../src/game.mjs";
import { describeModel } from "../src/asset-references.mjs";
import { gamePage, unpackGame } from "../src/game-kit.mjs";
import { NanoodleError } from "../src/errors.mjs";
import { stageKit } from "../src/stage-kit.mjs";
import { readNote, writeNote } from "../src/png-note.mjs";
import { trianglePoses } from "../src/sprite-model.mjs";
import { unpackGlb } from "../src/gltf-scene.mjs";
import { bytesToDataUrl, dataUrlBytes } from "../src/media.mjs";
import { startMockServer, mockOpts, PNG_DATA_URL } from "./harness/mock-server.mjs";

// These pages are ours, not a model's, so they may run where Chromium cannot start its sandbox.
process.env.NANOODLE_CHROME_NO_SANDBOX ??= "1";

// The kit runs in a page. Its shapes and its files need nothing else from one.
globalThis.Image ??= class {};
const patchling = () => import("../src/patchling/index.js");
const kit = (() => { const window = globalThis.window; globalThis.window = {}; stageKit(); const made = globalThis.window.kit3d; if (window === undefined) delete globalThis.window; else globalThis.window = window; return made; })();
const b = kit.build;

const WALKER = `const look = { color: "#cc4422" };
const leg = (name, x) => ({ name, at: [x, 1, 0] });
window.sculpture = {
  build({ group, ball, tube }) {
    return group({ name: "walker" }, ball(0.4, look, { name: "body", at: [0, 1.3, 0] }),
      group(leg("legL", -0.2), tube(0.1, 0.1, 1, look, { at: [0, -0.5, 0] })),
      group(leg("legR", 0.2), tube(0.1, 0.1, 1, look, { at: [0, -0.5, 0] })));
  },
  clips: { walk: { seconds: 1, move: { legL: { turn: [[0, [20, 0, 0]], [0.5, [-20, 0, 0]], [1, [20, 0, 0]]] } } } }
};`;
const BALL = `window.drawing = {
  width: 64, height: 64,
  clips: { bounce: { frames: 4, seconds: 0.5 } },
  draw(ctx, clip, t) {
    ctx.fillStyle = "#e05020"; ctx.beginPath(); ctx.arc(32, 32 - 14 * Math.sin(t * Math.PI * 2), 12, 0, 7); ctx.fill();
    ctx.fillStyle = "#ffffff"; ctx.fillRect(28, 34, 5, 5);
  }
};`;
const swap = (code, from, to) => { assert.ok(code.includes(from), from); return code.replace(from, to); };

const host = async (t, three = false) => { const h = await openGameHost({ three }); t.after(() => h.close()); return h; };

test("every solid is closed, faces outward and has the volume it should", () => {
  const solids = { box: [b.box([1, 2, 3], {}), 6], sharp: [b.box([1, 2, 3], {}, { round: 0 }), 6], ball: [b.ball(1, {}), 4.19], post: [b.tube(1, 1, 2, {}), 6.28], cone: [b.tube(0, 1, 2, {}), 2.09],
    capsule: [b.tube(.5, .5, 1, {}, { round: true }), 1.31], lathe: [b.lathe([[1, 0], [.5, 1], [1, 2]], {}), 3.67], ell: [b.extrude([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]], 1, {}), 3],
    clockwise: [b.extrude([[0, 2], [1, 2], [1, 1], [2, 1], [2, 0], [0, 0]], 1, {}), 3], pipe: [b.pipe([[0, 0, 0], [0, 1, 0], [0, 2, 0]], .5, {}), 1.57], ring: [b.ring(1, .25, {}), 1.23] };
  for (const [name, [solid, volume]] of Object.entries(solids)) {
    const { pos, idx, nor } = kit.model(kit.write(b.group({}, solid)).bytes).parts[0], p = (i) => [...pos.subarray(i * 3, i * 3 + 3)], edges = new Map(), id = (i) => p(i).map((v) => Math.round(v * 1e4)).join();
    let sum = 0;
    for (let i = 0; i < idx.length; i += 3) {
      const [x, y, z] = [p(idx[i]), p(idx[i + 1]), p(idx[i + 2])], n = [0, 1, 2].map((k) => { const [u, v] = [(k + 1) % 3, (k + 2) % 3]; return (y[u] - x[u]) * (z[v] - x[v]) - (y[v] - x[v]) * (z[u] - x[u]); });
      sum += (x[0] * n[0] + x[1] * n[1] + x[2] * n[2]) / 6;
      assert.ok(n.reduce((d, v, k) => d + v * nor[idx[i] * 3 + k], 0) > 0, name + ": a normal points inward");
      for (const [s, e] of [[0, 1], [1, 2], [2, 0]]) { const key = id(idx[i + s]) + ">" + id(idx[i + e]); edges.set(key, (edges.get(key) || 0) + 1); }
    }
    for (const [key, count] of edges) assert.equal(edges.get(key.split(">").reverse().join(">")), count, name + " has a hole");
    assert.ok(Math.abs(sum - volume) < volume * .06, `${name}: ${sum} for ${volume}`);
  }
});

test("a mesh written with faces turned both ways comes out facing outward, and an open one shows both sides", () => {
  const cube = b.box([2, 2, 2], {}, { round: 0 }).geo, mixed = cube.idx.map((_, i) => cube.idx[(i / 3 | 0) % 3 ? i : i - i % 3 + [0, 2, 1][i % 3]]), made = (data) => kit.model(kit.write(b.mesh(data, {})).bytes).parts[0];
  const good = made({ pos: cube.pos, idx: mixed }), sheet = made({ pos: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1], idx: [0, 2, 1, 0, 2, 3] });
  for (let i = 0; i < good.pos.length; i += 3) assert.ok([0, 1, 2].reduce((d, k) => d + good.pos[i + k] * good.nor[i + k], 0) > .9);
  assert.equal(good.look.both, false);
  assert.equal(sheet.look.both, true);
  assert.equal(new Set([1, 4, 7, 10].map((i) => sheet.nor[i])).size, 1, "both halves of the sheet face the same way");
  assert.throws(() => b.mesh({ pos: [0, 0, 0], idx: [0, 1, 2] }), /points that exist/);
  const down = kit.model(kit.write(b.lathe([[0, 2], [1, 1], [0, 0]], {})).bytes).parts[0];
  assert.ok(down.pos.reduce((d, v, i) => d + (i % 3 === 1 ? 0 : v * down.nor[i]), 0) > 0, "an outline from top to bottom is not inside out");
});

test("a model that the kit wrote reads back the same, also in the executor's own reader", async () => {
  const leg = b.group({ name: "leg", at: [0, 1, 0] }, b.tube(.1, .1, 1, { color: "#ffffff" }, { at: [0, -.5, 0] }));
  const { bytes, missing } = kit.write(b.group({ name: "all" }, leg, b.box([1, .2, 1], {}, { at: [0, 1.1, 0] })), { clips: { kick: { seconds: 2, move: { leg: { turn: [[0, 0], [.5, [90, 0, 0]], [1, 0]] }, ghost: { at: [[0, [0, 0, 0]]] } } } }, extras: { nanoodle: { code: "x" } } });
  assert.deepEqual(missing, ["ghost"]);
  assert.equal(unpackGlb(bytes).json.asset.extras.nanoodle.code, "x");
  const made = kit.model(bytes), half = kit.bounds(made, { clip: "kick", time: 1 });
  assert.deepEqual(made.clips.map((c) => [c.name, c.seconds]), [["kick", 2]]);
  assert.ok(Math.abs(made.min[1]) < 1e-6 && half.min[1] > .85 && Math.abs(half.min[2]) > .95, "the leg lies flat in the middle of the clip");
  assert.equal((await trianglePoses(bytes, async () => null, { clip: "kick", frames: 3 })).clip, "kick");
});

test("new parts follow a bone of a wired model, and its clips stay", async () => {
  const fox = await readFile(new URL("./fixtures/fox/Fox.glb", import.meta.url)), old = kit.model(fox);
  const { bytes } = kit.write(b.group({}, b.base(), b.box([2, 2, 2], {}, { name: "gem", on: "b_Head_05", at: [0, 80, 60] })), { base: fox });
  const made = kit.model(bytes), gem = (m, how) => { const world = kit.pose(m, how)[m.nodes.findIndex((n) => n.name === "gem")]; return [world[12], world[13], world[14]].map(Math.round); };
  assert.deepEqual(made.clips.map((c) => c.name), old.clips.map((c) => c.name));
  assert.deepEqual(gem(made), [0, 80, 60]);
  assert.notDeepEqual(gem(made, { clip: "Run", time: .3 }), [0, 80, 60]);
  assert.equal(made.triangles, old.triangles + kit.model(kit.write(b.box([2, 2, 2], {})).bytes).triangles);
  assert.throws(() => kit.write(b.group({}, b.base(), b.ball(1, {}, { on: "nose" })), { base: fox }), /no part called nose/);
});

test("parts that nothing moves are drawn as one piece, and moving ones stay apart", () => {
  const post = (x, name) => b.group({ name, at: [x, 0, 0], scale: x > 2 ? [-1, 1, 1] : 1 }, b.box([1, 1, 1], { color: "#112233" }, { at: [0, .5, 0] })), root = b.group({}, post(0, "a"), post(2, "b"), post(4, "c"));
  assert.equal(kit.make(root).parts.length, 1);
  const made = kit.make(root, { hop: { seconds: 1, move: { b: { at: [[0, [0, 0, 0]], [.5, [0, 3, 0]], [1, [0, 0, 0]]] } } } });
  assert.equal(made.parts.length, 2);
  assert.ok(Math.abs(kit.bounds(made, { clip: "hop", time: .5 }).max[1] - 4) < .01);
  assert.deepEqual(made.size.map((v) => +v.toFixed(3)), [5, 1, 1]);
});

test("a PNG keeps one note, and stays the picture it was", () => {
  const png = dataUrlBytes(PNG_DATA_URL).bytes;
  const once = writeNote(png, "nanoodle", "first ünï"), twice = writeNote(once, "nanoodle", "second");
  assert.equal(readNote(once, "nanoodle"), "first ünï");
  assert.equal(readNote(twice, "nanoodle"), "second");
  assert.equal(readNote(png, "nanoodle"), null);
  assert.equal(readNote(new Uint8Array([1, 2, 3]), "nanoodle"), null);
  assert.equal(twice.length, once.length - Buffer.byteLength("first ünï") + 6);
  assert.deepEqual([...twice.subarray(0, png.length - 12)], [...png.subarray(0, png.length - 12)]);
});

test("the code is found in a reply", () => {
  assert.equal(craftCodeOf("Here:\n```js\nconst a = 1;\n```\n```js\n" + BALL + "\n```", "draw2d"), BALL);
  assert.equal(craftCodeOf(BALL, "draw2d"), BALL);
  assert.equal(craftCodeOf("I cannot draw that.", "draw2d"), null);
  assert.equal(craftCodeOf("```js\n" + BALL + "\n```", "build3d"), null);
});

test("each broken drawing fails the check meant for it", { timeout: 60000 }, async (t) => {
  const { play } = await host(t);
  const cases = [
    ["good", BALL, []],
    ["throws", swap(BALL, "ctx.fillStyle", "null.x; ctx.fillStyle"), ["clean", "painted"]],
    ["paints nothing", swap(BALL, "ctx.fillStyle = \"#e05020\"", "return; ctx.fillStyle = \"#e05020\""), ["painted", "moves"]],
    ["is cut off", swap(BALL, "32 - 14", "56 - 1"), ["inside"]],
    ["stands still", swap(BALL, "32 - 14", "32 - 0"), ["moves"]],
    ["jumps", swap(swap(BALL, "32 - 14 * Math.sin(t * Math.PI * 2)", "50 - 34 * t"), "frames: 4", "frames: 12"), ["loops"]],
    ["is different each time", swap(BALL, "32, 32", "20 + 7 * ((window.count = (window.count || 0) + 1) % 5), 32"), ["steady"]],
    ["loads from the web", "fetch('https://example.com');" + BALL, ["clean"]],
    ["has no object", "window.other = 1;", ["runs", "clean"]],
  ];
  for (const [name, code, fails] of cases) await t.test(name, async () => {
    const r = await inspectCraft(play, code, "draw2d"), failed = Object.keys(r.checks).filter((c) => !r.checks[c]);
    for (const check of fails) assert.ok(failed.includes(check), `${check} should fail, failed: ${failed}`);
    assert.equal(craftFinished(r), !fails.length, craftReport(r, "draw2d"));
    if (!fails.length) assert.deepEqual(r.layout, { cell: [64, 64], clips: { bounce: { row: 0, frames: 4, seconds: .5 } } });
  });
});

test("each broken model fails the check meant for it", { timeout: 60000 }, async (t) => {
  const { play } = await host(t, true);
  const cases = [
    ["good", WALKER, []],
    ["throws", swap(WALKER, "return group(", "null.x; return group("), ["runs", "clean"]],
    ["sinks into the ground", swap(WALKER, "at: [x, 1, 0]", "at: [x, 0, 0]"), ["grounded"]],
    ["moves a part that is not there", swap(WALKER, "move: { legL", "move: { tail"), ["parts", "moves"]],
    ["uses a name twice", swap(WALKER, 'leg("legR"', 'leg("legL"'), ["parts"]],
    ["stands still", swap(swap(WALKER, "[0, [20", "[0, [0"), "[-20, 0, 0]], [1, [20, 0, 0]]", "[0, 0, 0]], [1, [0, 0, 0]]"), ["moves"]],
    ["jumps", swap(WALKER, "[1, [20, 0, 0]]", "[1, [-20, 0, 0]]"), ["loops"]],
  ];
  for (const [name, code, fails] of cases) await t.test(name, async () => {
    const r = await inspectCraft(play, code, "build3d", { extras: { nanoodle: { code } } }), failed = Object.keys(r.checks).filter((c) => !r.checks[c]);
    for (const check of fails) assert.ok(failed.includes(check), `${check} should fail, failed: ${failed}`);
    assert.equal(craftFinished(r), !fails.length, craftReport(r, "build3d"));
    if (!fails.length) assert.equal(unpackGlb(new Uint8Array(Buffer.from(r.model, "base64"))).json.asset.extras.nanoodle.code, code);
  });
});

/** A play that needs no browser: what it finds depends on the code. */
const fake = (judge) => async (page) => { const code = page.slice(page.lastIndexOf("<script>") + 8), bad = judge(code); return { image: "data:image/png;base64,AAAA", sheet: "data:image/png;base64,AAAA", look: "data:image/jpeg;base64,AAAA", layout: { cell: [1, 1], clips: {} }, errors: bad ? [bad] : [], found: Object.fromEntries(["painted", "steady", "inside", "moves", "loops"].map((c) => [c, { ok: !bad }])) }; };
const diffOf = (from, to) => `\`\`\`diff\n--- a/art.js\n+++ b/art.js\n@@ @@\n-${from}\n+${to}\n\`\`\``;
const SMALL = "const size = 1;\nwindow.drawing = { size };";

test("the model improves its own code with a diff, and a worse one is undone", async () => {
  const asked = [], replies = ["```js\n" + SMALL + "\n```", diffOf("const size = 1;", "const size = 2;"), diffOf("const size = 2;", "const size = 13;")];
  const chat = async (messages) => { asked.push(JSON.stringify(messages)); return replies[asked.length - 1] ?? "DONE"; };
  const play = fake((code) => (/size = 1;/.test(code) ? "too small" : /size = 13/.test(code) ? "unlucky" : ""));
  const { code, result } = await craft({ kind: "draw2d", brief: "a dot", rounds: 3, chat, play, patchling });
  assert.match(code, /size = 2;/);
  assert.ok(craftFinished(result));
  assert.match(asked[1], /too small/);
  assert.match(asked[1], /data:image\/jpeg;base64,AAAA|"AAAA"/, "the model sees its own picture");
  assert.match(asked[3] ?? asked[2], /art\.js/);
});

test("a repair keeps the result and names without repeating references, then compares when improving", async () => {
  const image = "data:image/png;base64,BBBB";
  const saved = { name: "image", description: "a 32 px cat" };
  const fresh = { name: "image3", description: "8 × 8 px", picture: image };
  const calls = [], replies = ["```js\n" + SMALL + "\n```", diffOf("const size = 1;", "const size = 2;"), "DONE"];
  const chat = async (messages) => {
    calls.push(messages.flatMap(({ content }) => content));
    return replies.shift();
  };
  const play = fake((code) => /size = 1;/.test(code) ? "too small" : "");
  await craft({ kind: "draw2d", brief: "cat", rounds: 2, references: [saved, fresh, { ...fresh, name: "image4" }], chat, play, patchling });
  const look = "data:image/jpeg;base64,AAAA";
  assert.deepEqual(calls.map((parts) => parts.filter((p) => p.type === "image_url").map((p) => p.image_url.url)),
    [[image], [look], [look, image]]);
  for (const call of calls) {
    assert.match(JSON.stringify(call), /art\.image: a 32 px cat/);
    assert.match(JSON.stringify(call), /art\.image3: 8 × 8 px/);
  }
  assert.match(JSON.stringify(calls[2]), /art\.image4: 8 × 8 px, picture 2/);
  assert.doesNotMatch(JSON.stringify(calls[1]), /picture 2/);
});

test("text-only calls keep the visual description without sending an attachment", async () => {
  const chat = async (messages) => {
    assert.doesNotMatch(JSON.stringify(messages), /image_url|base64|picture \d/);
    assert.match(JSON.stringify(messages), /art\.image3: 32 × 32 px/);
    return "```js\n" + SMALL + "\n```";
  };
  await craft({ kind: "draw2d", brief: "cat", sees: false, rounds: 0,
    references: [{ name: "image3", description: "32 × 32 px", picture: "data:image/png;base64,AAAA" }],
    chat, play: fake(() => ""), patchling });
});

test("drawing edits preserve inline media through a rejected token deletion and an error echo", async () => {
  const src = "data:image/png;base64," + "QUJD".repeat(65536);
  const code = "const texture = '" + src + "';\n" + SMALL;
  const requests = [], replies = [diffOf("const texture = 'NANOODLE_MEDIA_1__';", "const texture = '';"),
    diffOf("const size = 1;", "const size = 9;")];
  const chat = async (messages) => { requests.push(JSON.stringify(messages)); return replies.shift(); };
  const played = [];
  const play = fake((code) => { played.push(code); return code.includes("size = 1;") ? "error with " + src : ""; });
  const changed = await craft({ kind: "draw2d", brief: "larger", start: code, rounds: 2, chat, play, patchling });
  assert.equal(changed.code, code.replace("size = 1;", "size = 9;"));
  assert.equal(played.length, 2);
  assert.ok(played.every((page) => page.includes(src) && !page.includes("NANOODLE_MEDIA")));
  assert.equal(requests.length, 2);
  for (const req of requests) {
    assert.match(req, /Inline media in art\.js/);
    assert.match(req, /NANOODLE_MEDIA_1__/);
    assert.doesNotMatch(req, /QUJDQUJD/);
  }
  assert.match(requests[1], /changed an inline media token/);
});

test("a change edits the wired code, and says so when it cannot", async () => {
  const play = fake(() => "");
  const { code } = await craft({ kind: "draw2d", brief: "make it larger", start: SMALL, rounds: 1, chat: async () => diffOf("const size = 1;", "const size = 9;"), play, patchling });
  assert.match(code, /size = 9;/);
  await assert.rejects(craft({ kind: "draw2d", brief: "make it larger", start: SMALL, rounds: 1, chat: async () => "I like it as it is. DONE", play, patchling }), /could not be made/);
});

for (const kind of ["draw2d", "build3d"]) test(kind + " asks for context before changing either matching part", async () => {
  const start = "const tree = {\n  size: 1,\n};\nconst tower = {\n  size: 1,\n};", asked = [];
  const chat = async (messages, model) => {
    asked.push(model);
    return "```diff\n--- a/art.js\n+++ b/art.js\n@@\n" + (model ? " const tower = {\n" : "") + "-  size: 1,\n+  size: 2,\n };\n```";
  };
  const play = async () => ({ image: "data:image/png;base64,AAAA", sheet: "data:image/png;base64,AAAA", model: "AAAA" });
  const { code } = await craft({ kind, brief: "enlarge the tower", start, rounds: 1, chat, play, patchling });
  assert.equal(code, start.replace("tower = {\n  size: 1", "tower = {\n  size: 2"));
  assert.deepEqual(asked, [undefined, GAME_REPAIR_MODEL]);
});

test("a diff goes in without the parts that do not fit, and the next request names what is still open", async () => {
  const start = "const size = 1;\nconst tone = 1;\nconst edge = 1;\nwindow.drawing = { size, tone, edge };", asked = [];
  const part = (from, to) => `@@\n-${from}\n+${to}`, answer = (...parts) => "```diff\n--- a/art.js\n+++ b/art.js\n" + parts.join("\n") + "\n```";
  const replies = [
    answer(part("const size = 1;", "const size = 9;"), part("const tones = 1;", "const tone = 9;"), part("const edges = 1;", "const edge = 9;")),
    answer(part("const tone = 1;", "const tone = 9;")),
    answer(part("const edge = 1;", "const edge = 9;")),
  ];
  const chat = async (messages, model) => { asked.push({ model, text: JSON.stringify(messages) }); return replies[asked.length - 1] ?? "DONE"; };
  const { code } = await craft({ kind: "draw2d", brief: "bolder", start, rounds: 2, chat, play: fake((page) => (/edge = 1;/.test(page) ? "thin edge" : "")), patchling });
  assert.equal(code, start.replaceAll("= 1", "= 9"));
  assert.deepEqual(asked.map(({ model }) => model), [undefined, GAME_REPAIR_MODEL, undefined]);
  const open = asked[2].text.split("parts of your last diff")[1];
  assert.match(open, /const edges = 1/);
  assert.doesNotMatch(open, /const tones = 1|const size = 1/);
});

test("a failed improvement keeps the drawing that is paid for", async () => {
  let calls = 0;
  const chat = async () => { if (calls++) throw new Error("no credits"); return "```js\n" + SMALL + "\n```"; };
  const { code, stopped } = await craft({ kind: "draw2d", brief: "a dot", chat, play: fake(() => ""), patchling });
  assert.equal(code, SMALL);
  assert.match(stopped, /no credits/);
});

test("no repair is paid for once the browser has ended", async (t) => {
  const gone = () => Promise.reject(new NanoodleError("game: Chromium disconnected", { code: "media-failed" }));
  const answers = (...list) => { const asked = []; return { asked, chat: async (messages) => { asked.push(messages); return list[asked.length - 1]; } }; };
  await t.test("a drawing that was never seen", async () => {
    const { asked, chat } = answers("```js\n" + SMALL + "\n```");
    await assert.rejects(craft({ kind: "draw2d", brief: "a dot", chat, play: gone, patchling }), { code: "media-failed", message: /Chromium disconnected/ });
    assert.equal(asked.length, 1);
  });
  await t.test("a drawing whose repair was not seen", async () => {
    const { asked, chat } = answers("```js\n" + SMALL + "\n```", diffOf("const size = 1;", "const size = 2;"));
    const seen = fake(() => "too small");
    let plays = 0;
    const { code, stopped } = await craft({ kind: "draw2d", brief: "a dot", chat, play: (...how) => (plays++ ? gone() : seen(...how)), patchling });
    assert.deepEqual([code, asked.length, plays], [SMALL, 2, 2]);
    assert.match(stopped, /Chromium disconnected/);
  });
  await t.test("a change", async () => {
    const { asked, chat } = answers();
    await assert.rejects(craft({ kind: "draw2d", brief: "bigger", start: SMALL, chat, play: gone, patchling }), { code: "media-failed", message: /the change could not be made: .*Chromium disconnected/ });
    assert.equal(asked.length, 0);
  });
  await t.test("a game", async () => {
    const { asked, chat } = answers("```html\n<canvas></canvas>\n```");
    const { html, stopped } = await buildGame({ brief: "walk", chat, play: gone, patchling });
    assert.deepEqual([html, asked.length], ["<canvas></canvas>", 1]);
    assert.match(stopped, /Chromium disconnected/);
  });
});

test("a survey respects private models, skips their pictures and keeps ordinary clip timing", async (t) => {
  const { play } = await host(t, true);
  const model = (name) => {
    const extras = { nanoodle: { code: "private" } };
    const clips = { nod: { seconds: 2, loop: false, move: { [name]: { turn: [[0, 0], [1, [20, 0, 0]]] } } } };
    return bytesToDataUrl(kit.write(b.box([1, 1, 1], {}, { name }), { extras, clips }).bytes, "model/gltf-binary");
  };
  const art = { model: model("private"), model2: model("head") };
  const { models, look } = await play(craftPage("", { art, three: true }), "survey", [Object.keys(art), ["model"], ["model"]]);
  assert.equal(look, null);
  assert.deepEqual(models.model, { loaded: true });
  assert.deepEqual(models.model2.min, [-.5, -.5, -.5]);
  assert.deepEqual(models.model2.max, [.5, .5, .5]);
  assert.equal(models.model2.clips[0].loop, false);
  assert.doesNotMatch(JSON.stringify(models), /bindings|tracks|private|base64/);
  assert.match(describeModel("model2", models.model2), /art\.model2: .*"nod" \(2 s, once\)/);
});

test("a game with a 3D model carries the kit, and comes apart again", () => {
  const html = "<!doctype html><canvas></canvas>", art = { model: "data:model/gltf-binary;base64,AAAA", image: "data:image/png;base64,AAAA" }, page = gamePage(html, { art });
  assert.match(page, /window\.kit3d = /);
  assert.deepEqual(unpackGame(page), { html, art });
  assert.doesNotMatch(gamePage(html, { art: { image: art.image } }), /kit3d/);
});

test("wired files that cannot work are refused before anything is paid for", async (t) => {
  const srv = await startMockServer(); t.after(() => srv.close());
  let chats = 0;
  srv.script("POST /api/v1/chat/completions", () => { chats++; return { status: 500, json: { error: "nothing should be asked" } }; });
  const run = (nodes, links) => Workflow.fromJSON({ v: 1, nodes, links }, mockOpts(srv)).run({});
  await assert.rejects(run([{ id: "u", type: "upload", fields: { image: PNG_DATA_URL } }, { id: "d", type: "draw2d", fields: { model: "m", prompt: "bigger" } }], [{ from: { node: "u", port: "image" }, to: { node: "d", port: "drawing" } }]), /holds no code to change/);
  for (const type of ["build3d", "game"]) await assert.rejects(run([{ id: "u", type: "mupload", fields: { model: bytesToDataUrl(new Uint8Array(40), "model/gltf-binary") } }, { id: "d", type, fields: { model: "m", prompt: "a hat" } }], [{ from: { node: "u", port: "model" }, to: { node: "d", port: "mesh" } }]), /not a GLB file/);
  assert.equal(chats, 0);
});

test("a drawing goes through a whole run, and a second step changes it", { timeout: 60000 }, async (t) => {
  const srv = await startMockServer(); t.after(() => srv.close());
  const answers = ["```js\n" + BALL + "\n```", "DONE", diffOf('    ctx.fillStyle = "#e05020"; ctx.beginPath(); ctx.arc(32, 32 - 14 * Math.sin(t * Math.PI * 2), 12, 0, 7); ctx.fill();', '    ctx.fillStyle = "#2050e0"; ctx.beginPath(); ctx.arc(32, 32 - 14 * Math.sin(t * Math.PI * 2), 12, 0, 7); ctx.fill();'), "DONE"];
  let asked = 0;
  srv.script("POST /api/v1/chat/completions", () => ({ json: { choices: [{ message: { content: answers[asked++] } }], cost: 0.01 } }));
  const graph = { v: 1, nodes: [{ id: "a", type: "draw2d", fields: { model: "test/artist", prompt: "a bouncing ball" } }, { id: "b", type: "draw2d", fields: { model: "test/artist", prompt: "make it blue" } }], links: [{ from: { node: "a", port: "image" }, to: { node: "b", port: "drawing" } }] };
  const { nodes } = await Workflow.fromJSON(graph, mockOpts(srv)).run({}), [a, second] = [nodes.a.out, nodes.b.out];
  assert.match(a.report, /^finished/);
  assert.deepEqual(JSON.parse(a.layout), { cell: [64, 64], clips: { bounce: { row: 0, frames: 4, seconds: .5 } } });
  assert.match(JSON.parse(readNote(dataUrlBytes(second.image).bytes, "nanoodle")).code, /#2050e0/);
  assert.notEqual(second.sheet, a.sheet);
});

test("a wired model is described and built upon, and the result is changed as code or as a base", { timeout: 60000 }, async (t) => {
  const srv = await startMockServer(); t.after(() => srv.close());
  const fox = bytesToDataUrl(new Uint8Array(await readFile(new URL("./fixtures/fox/Fox.glb", import.meta.url))), "model/gltf-binary"), asked = [];
  const hat = 'window.sculpture = {\n  build({ group, base, tube }) { return group({}, base(), tube(8, 10, 12, { color: "#403080" }, { name: "hat", on: "b_Head_05", at: [0, 82, 50] })); },\n  clips: {}\n};';
  srv.script("POST /api/v1/chat/completions", (req) => { asked.push(JSON.stringify(req.json)); return { json: { choices: [{ message: { content: asked.length === 1 ? "```js\n" + hat + "\n```" : "DONE" } }], cost: 0.01 } }; });
  const graph = { v: 1, nodes: [{ id: "u", type: "mupload", fields: { model: fox } }, { id: "b", type: "build3d", fields: { model: "test/artist", prompt: "give it a hat" } }], links: [{ from: { node: "u", port: "model" }, to: { node: "b", port: "mesh" } }] };
  const { out } = (await Workflow.fromJSON(graph, mockOpts(srv)).run({})).nodes.b, { json } = unpackGlb(dataUrlBytes(out.model).bytes);
  assert.match(out.report, /^finished/);
  assert.match(asked[0], /b_Head_05/);
  assert.match(asked[0], /Survey/);
  assert.deepEqual(json.animations.map((a) => a.name), ["Survey", "Walk", "Run"]);
  assert.equal(json.asset.extras?.nanoodle ?? null, null, "its code needs the first file, so a later step builds on the result instead");
});

test("the command line saves the pictures of a drawing as files, and its layout as text", { timeout: 60000 }, async (t) => {
  const srv = await startMockServer(), dir = mkdtempSync(join(tmpdir(), "craft-")); t.after(() => { srv.close(); rmSync(dir, { recursive: true, force: true }); });
  let asked = 0;
  srv.script("POST /api/v1/chat/completions", () => ({ json: { choices: [{ message: { content: asked++ ? "DONE" : "```js\n" + BALL + "\n```" } }], cost: 0.01 } }));
  writeFileSync(join(dir, "graph.json"), JSON.stringify({ v: 1, nodes: [{ id: "a", type: "draw2d", fields: { model: "test/artist", prompt: "a ball" } }], links: [] }));
  for (const more of [[], ["--save-step", "a"]]) {
    asked = 0;
    const child = spawn(process.execPath, [fileURLToPath(new URL("../bin/nanoodle.mjs", import.meta.url)), "run", join(dir, "graph.json"), "--out", dir, ...more], { env: { ...process.env, NANOGPT_API_KEY: "test-key", NANOGPT_BASE_URL: srv.url } });
    let out = "", said = ""; child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { said += d; });
    assert.equal(await new Promise((done) => child.once("close", done)), 0, said);
    const text = JSON.stringify(JSON.parse(out));
    assert.match(text, /Draw_2D_sheet(_2)?\.png/);
    assert.match(text, /\\"cell\\":\[64,64\]/);
  }
});
