import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import childProcess from "node:child_process";
import { findChromium } from "../src/chromium.mjs";
import { SETTING_SPECS } from "../src/io-specs.mjs";
import { checkMotion } from "../src/motion.mjs";
import { drawMotion } from "../src/motion-film.mjs";
import { animate, animatePreview, blocked } from "../src/page-assets/motion/card.mjs";
import { particleScenes } from "../src/page-assets/motion/particles.mjs";

// What the conformance cases can't see: that the check before a run says what the website's card says, for any value, and that the
// film is the same to the byte.

const sceneFilms = ["particles", "animate2d"];
const given = { known: () => true, has: () => true, sources: () => [] };
const refusal = (type, fields, more) => {
  try { checkMotion(type, fields, { ...given, ...more }); return null; }
  catch ({ code, message }) { return [message.startsWith("Connect ") ? "missing-input" : "invalid-setting", message, code]; }
};

test("the scenes are the website's", () => {
  for (const type of sceneFilms) {
    const { options } = SETTING_SPECS[type].find(({ f }) => f === "effect");
    assert.deepEqual(options.filter((id) => id !== "plan" && id !== "none"), Object.keys(particleScenes));
  }
});

test("a step is refused with the words of the editor's card, whatever its settings hold", async () => {
  const odd = [undefined, null, "", " ", 0, 1, 2.5, 31, -1, 1e400, true, false, "1", " 2 ", "1.5", "0x4", "abc", [], {}, ["1"], "16:9", "1:1", "Light", "light", " rain ", "NEON RAIN", "none", "plan", "sea", "Sea",
    "#aabbcc", "aabbcc", "#abc", "orbit", " Orbit ", "custom", "{", "[]", "{}", '{"effect":"rain"}', '{"trail":8}', '{"trail":"8"}', '```json\n{"x":0}\n```', { path: "still", x: 101 }, { points: [[0, 1, 2]] }, "x".repeat(16385),
    { cell: [8, 8], clips: { a: { row: 0, frames: 1, seconds: 1 } } }, '{"cell":[8,8],"clips":{"a":{"row":0,"frames":1,"seconds":1,"loop":"no"}}}', "null"];
  const names = { particles: ["effect", "density", "seed", "cycles", "aspect", "duration", "backdrop", "color"] };
  names.animate2d = [...names.particles, "path", "size", "travel", "plan", "layout", "clip"];
  const loadMedia = async () => ({ media: { animationReady() {} } });
  let refused = 0, seed = 7;
  const pick = (list) => list[(seed = (seed * 16807) % 2147483647) % list.length];
  for (const type of sceneFilms) {
    const all = [...names[type].flatMap((name) => odd.map((value) => ({ [name]: value }))),
      ...Array.from({ length: 1500 }, () => Object.fromEntries(Array.from({ length: 3 }, () => [pick(names[type]), pick(odd)])))];
    for (const fields of all) {
      // A picture on both sides. Without one a layout is refused, which the conformance cases have.
      const graph = { nodes: [{ id: "u", type: "upload", fields: {} }, { id: "n", type, fields }], links: [{ from: { node: "u", port: "image" }, to: { node: "n", port: "image" } }] };
      const theirs = await blocked(graph, new Set(["n"]), { loadMedia }), ours = refusal(type, fields);
      assert.equal(ours?.[1] ?? null, theirs?.message ?? null, JSON.stringify(fields).slice(0, 200));
      if (!ours) continue;
      refused++;
      assert.equal(ours[2], ours[0]);
    }
  }
  assert.ok(refused > 1000);
});

test("what is not known yet is not refused", () => {
  const waits = (...later) => ({ known: (field) => !later.includes(field) });
  assert.equal(refusal("animate2d", { plan: "nonsense", effect: "snow" }, waits("plan", "effect")), null);
  assert.equal(refusal("animate2d", { layout: "nonsense", clip: "walk" }, waits("layout")), null);
  const controls = { size: "0", travel: "3", path: "orbit" };
  assert.match(refusal("animate2d", { ...controls, plan: '{"travel":30}' })[1], /Set size/);
  assert.equal(refusal("animate2d", { ...controls, plan: '{"size":30}' }), null);
  assert.match(refusal("animate2d", controls, waits("plan"))[1], /Set size/);
  assert.equal(refusal("animate2d", controls, { ...waits("plan"), sources: () => [{ type: "motiondirector" }] }), null);
  assert.equal(refusal("animate2d", { layout: "nonsense" }, { ...waits("layout"), has: () => false })[0], "missing-input");
  assert.equal(refusal("particles", { effect: "snow", cycles: 9 }, waits("effect"))[1], "Choose 1 to 4 whole particle loops.");
});

test("a generated plan can still use any control unless all writers are directors", () => {
  const check = (fields, writers) => checkMotion("animate2d", fields, {
    ...given, known: (field) => field !== "plan",
    sources: (port) => port === "plan" ? writers.map(type => ({ type })) : [],
  });
  for (const fields of [{ path: "lost" }, { size: true }, { travel: " " }]) {
    check(fields, ["motiondirector"]);
    assert.throws(() => check(fields, ["llm"]), { code: "invalid-setting" });
    assert.throws(() => check(fields, ["motiondirector", "llm"]), { code: "invalid-setting" });
  }
  const pending = { ...given, known: field => field !== "path" };
  const points = [[0, 20, 70], [50, 40, 90]];
  checkMotion("animate2d", { plan: { points } }, pending);
  assert.throws(() => checkMotion("animate2d", { plan: { points: points.slice(1) } }, pending), /Use 2 to 16/);
  assert.throws(() => checkMotion("animate2d", { plan: { path: "still", points } }, pending), /Only a custom path/);
});

test("a partial plan keeps the same orbit, sprite size and travel in the preview and movie", async () => {
  const image = { naturalWidth: 160, naturalHeight: 80 };
  const fields = { path: " Orbit ", size: -1, travel: "12.5", plan: { size: 65 }, cycles: "4", duration: 1,
    layout: { cell: [80, 80], clips: { flutter: { row: 0, frames: 2, seconds: .5 } } } };
  checkMotion("animate2d", fields, given);
  const node = { type: "animate2d", fields };
  const positions = (size, draw) => {
    const frames = [];
    const ctx = {
      save() {}, restore() {}, fillRect() {}, rotate() {},
      translate(x, y) { frames.push([x / size.width, y / size.height]); },
      drawImage(sheet, sx, sy, sw, sh, dx, dy, width) { frames.at(-1).push(width / Math.min(size.width, size.height), sx); },
    };
    for (const phase of [0, .25, .5, .75]) draw(ctx, phase, phase);
    return frames;
  };
  const preview = animatePreview(node, { image });
  const frames = positions(preview.size, preview.build());
  assert.deepEqual(frames, [[.625, .5, .65, 0], [.5, .625, .65, 80], [.375, .5, .65, 0], [.5, .375, .65, 80]]);
  const media = {
    animationReady() {}, readPicture: () => image,
    animateFrames(size, draw, { recipe }) {
      assert.equal(recipe.plan.cycles, 1, "particle loops do not change path cycles");
      assert.deepEqual(positions(size, draw), frames);
      return "movie";
    },
  };
  assert.deepEqual(await animate(node, { image: "sheet" }, { media }), { video: "movie" });
});

test("equal settings give equal bytes, and a picture that ffmpeg doesn't take holds up the page", async (t) => {
  if (!(await findChromium())) return t.skip("no chromium discoverable");
  const film = async () => createHash("sha256").update(await drawMotion("animate2d", { duration: 1, aspect: "1:1", effect: "Fireflies", seed: 9 }, {})).digest("hex");
  const first = await film();
  // ffmpeg stands still for a while in the middle of the second film. No picture is lost.
  const { spawn } = childProcess;
  t.after(() => { childProcess.spawn = spawn; syncBuiltinESMExports(); });
  let paused = false;
  childProcess.spawn = (command, args, options) => {
    const program = spawn(command, args, options);
    if (args?.includes("rawvideo")) setTimeout(() => { paused = program.kill("SIGSTOP"); setTimeout(() => program.kill("SIGCONT"), 1500); }, 200);
    return program;
  };
  syncBuiltinESMExports();
  assert.equal(await film(), first);
  assert.ok(paused || process.platform === "win32");
});
