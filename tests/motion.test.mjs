import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import childProcess from "node:child_process";
import { findChromium } from "../src/chromium.mjs";
import { SETTING_SPECS } from "../src/io-specs.mjs";
import { checkMotion } from "../src/motion.mjs";
import { drawMotion } from "../src/motion-film.mjs";
import { blocked } from "../src/page-assets/motion/card.mjs";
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
  names.animate2d = [...names.particles, "path", "plan", "layout", "clip"];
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
  assert.equal(refusal("animate2d", { layout: "nonsense" }, { ...waits("layout"), has: () => false })[0], "missing-input");
  assert.equal(refusal("particles", { effect: "snow", cycles: 9 }, waits("effect"))[1], "Choose 1 to 4 whole particle loops.");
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
