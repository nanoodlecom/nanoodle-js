import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { findChromium } from "../src/chromium.mjs";
import { findProgram } from "../src/ffmpeg.mjs";
import { checkDirector, runDirector } from "../src/motion-director.mjs";
import { drawMotion } from "../src/motion-film.mjs";
import { checkMotionTargets, wrongMotionWire } from "../src/motion-wires.mjs";
import { checkMotion } from "../src/motion.mjs";
import { animate, blocked, transitionProgress } from "../src/page-assets/motion/card.mjs";
import { directorPlan, readTransitionPlan } from "../src/page-assets/motion/plan.mjs";

const starts = {
  particlemorph: { scatter: 83, duration: 8, playback: "loop", hold: 10, seed: 1 },
  inktransition: { detail: 74, direction: "right", duration: 8, playback: "loop", hold: 6, seed: 42 },
};
const types = Object.keys(starts);
const given = { known: () => true, has: () => false, sources: () => [] };
const patchling = () => import("../src/patchling/index.js");
const edit = (key, from, to) => '--- a/motion.json\n+++ b/motion.json\n@@\n-  "' + key + '": ' + from + ',\n+  "' + key + '": ' + to + ',';

test("a transition plan overrides individual settings, and its numbers must be JSON numbers", () => {
  for (const type of types) {
    assert.deepEqual(directorPlan(type), starts[type]);
    const plan = readTransitionPlan(type, '{"seed":0,"hold":0}', { seed: "bad", duration: "1.5" });
    assert.deepEqual(plan, { ...starts[type], seed: 0, duration: 1.5, hold: 0 });
    assert.throws(() => readTransitionPlan(type, '{"duration":"1.5"}'), /animation length/);
    assert.throws(() => readTransitionPlan(type, { word: "art" }), /Use scatter|Use detail/);
    assert.throws(() => readTransitionPlan(type, { seed: 1.5 }), /whole number/);
    assert.throws(() => readTransitionPlan(type, { hold: 41 }), /hold at each end/);
    assert.throws(() => readTransitionPlan(type, { playback: "bounce" }), /return loop/);
  }
});

test("the film refuses the same transition settings as the editor before drawing", async () => {
  const odd = [undefined, null, false, true, 0, 1, 1.5, 30, -1, 41, 151, 9999, 10000, "", " ", "7", "0x10", "1:1", "once",
    "loop", "center", "cover", "solid", "#445566", "scatter", "night", "A\nB", "🚀".repeat(64), "🚀".repeat(65),
    " ".repeat(256) + "X", "[]", "{", '{"hold":0}', '{"seed":"2"}', { duration: 1 }, { fit: "cover" }, [], {}];
  const loadMedia = async () => ({ media: { animationReady() {} } });
  for (const type of types) {
    const names = [...Object.keys(starts[type]), "aspect", "color", "plan", ...(type === "particlemorph" ? ["mode", "word", "backdrop", "fit"] : ["fit"])];
    for (const name of names) for (const value of odd) for (const end of [true, false]) {
      const fields = { [name]: value };
      const links = end ? [{ from: { node: "p", port: "image" }, to: { node: "n", port: "image2" } }] : [];
      const nodes = [{ id: "p", type: "upload", fields: {} }, { id: "n", type, fields }];
      const problem = await blocked({ nodes, links }, new Set(["n"]), { loadMedia });
      const check = () => checkMotion(type, fields, { ...given, has: port => end && port === "image2" });
      if (problem) assert.throws(check, { code: "invalid-setting", message: problem.message });
      else check();
    }
  }
});

test("only a complete director plan can hide broken fallback values during preflight", () => {
  for (const type of types) {
    const fields = { hold: -1, plan: "{", word: "a\nb" };
    const pending = { ...given, known: field => !["plan", "word"].includes(field) };
    const check = writers => checkMotion(type, fields, { ...pending, sources: port => port === "plan" ? writers.map(type => ({ type })) : [] });
    check(["motiondirector"]);
    assert.throws(() => check(["llm"]), /hold at each end/);
    assert.throws(() => check(["motiondirector", "llm"]), /hold at each end/);
    assert.throws(() => checkMotion(type, { ...fields, plan: '{"hold":0}', color: "#abc" }, given), /background color/);
  }
});

test("a director edits only its target's settings with one chat call", async () => {
  for (const [target, key, value, expected] of [
    [undefined, "cycles", 2, /path is drift/], ["animate2d", "cycles", 3, /path is drift/],
    ["particlemorph", "scatter", 0, /Particle morph\. scatter controls/], ["inktransition", "detail", 150, /Ink transition\. detail controls/],
  ]) {
    const initial = starts[target] ?? directorPlan("animate2d"), sent = [];
    const fields = { target, prompt: " Change it. ", model: " model " };
    const answer = await runDirector(fields, { patchling, chat: async (messages, model, options) => {
      sent.push({ messages, model, options });
      return edit(key, initial[key], value);
    } });
    assert.equal(sent.length, 1);
    const [{ messages, model, options }] = sent;
    assert.deepEqual([model, options, messages.map(m => m.role)], ["model", { temperature: 0 }, ["system", "user"]]);
    assert.match(messages[0].content, expected);
    assert.equal(messages[1].content, "Change it.\nFile: motion.json\nContent:\n" + JSON.stringify(initial, null, 2));
    assert.equal(answer, JSON.stringify({ ...initial, [key]: value }, null, 2));
  }
});

test("bad targets stop before a request, bad replies stop after exactly one", async () => {
  const fields = { prompt: "move", model: "m" };
  for (const target of ["unknown", ["inktransition"], {}]) {
    assert.throws(() => checkDirector({ ...fields, target }, name => name !== "plan"), { code: "invalid-setting", message: /Choose Animate 2D/ });
    let calls = 0;
    await assert.rejects(runDirector({ ...fields, target }, { patchling, chat: async () => { calls++; } }), /Choose Animate 2D/);
    assert.equal(calls, 0);
  }
  for (const target of types) {
    assert.throws(() => checkDirector({ ...fields, target, plan: { path: "orbit" } }, () => true), { code: "invalid-setting" });
    const key = Object.keys(starts[target])[0], was = starts[target][key];
    for (const [reply, message] of [
      [edit(key, was, 151), /150 percent/],
      [edit(key, was, 33) + '\n+  "hold": 4,', /repeated a setting/],
      [edit(key, was, 33).split("\n+  ")[0], /removed a setting/],
      [edit(key, was, was), /did not change/],
    ]) {
      let calls = 0;
      await assert.rejects(runDirector({ ...fields, target }, { patchling, chat: async () => { calls++; return reply; } }), { code: "empty-result", message });
      assert.equal(calls, 1);
    }
  }
});

test("only pictures go into transition image ports and only text goes into motion settings", () => {
  for (const type of types) {
    const wire = (kind, port) => wrongMotionWire({ from: { port: kind }, to: { port } }, { type: kind }, { type }, [{ name: kind, type: kind }]);
    for (const port of ["image", "image2"]) {
      assert.equal(wire("image", port), undefined);
      assert.match(wire("text", port), /Connect a picture/);
    }
    assert.equal(wire("text", "plan"), undefined);
    assert.match(wire("image", "plan"), /Connect a text/);
  }
});

test("active directors can supply only the matching plan, including to another director", () => {
  const from = (at, target, conditional = false) => port => port === at ? [{ type: "motiondirector", target, conditional }] : [];
  for (const type of ["animate2d", ...types]) {
    checkMotionTargets(type, {}, from("plan", type));
    checkMotionTargets("motiondirector", { target: type }, from("plan", type));
    const other = type === "animate2d" ? "inktransition" : "animate2d";
    checkMotionTargets(type, {}, from("plan", other, true));
    assert.throws(() => checkMotionTargets(type, {}, from("plan", other)), { code: "invalid-setting", message: /matching animation/ });
    assert.throws(() => checkMotionTargets("motiondirector", { target: type }, from("plan", other)), /matching animation/);
  }
  checkMotionTargets("animate2d", {}, from("plan", undefined));
  for (const port of ["word", "effect", "layout", "clip"]) {
    const type = port === "word" ? "particlemorph" : "animate2d";
    checkMotionTargets(type, {}, from(port, type, true));
    assert.throws(() => checkMotionTargets(type, {}, from(port, type)), { code: "invalid-input", message: "Connect Motion director to Motion plan." });
  }
});

test("the last one-way frame reaches its destination and a loop turns at the nearest frame", () => {
  for (const frames of [24, 25]) {
    const turn = Math.round(frames / 2), sample = (i, playback, hold = 0) => transitionProgress(i / frames, frames, { playback, hold });
    assert.equal(sample(0, "once"), 0);
    assert.equal(sample(frames - 1, "once"), 1);
    assert.equal(sample(turn, "loop"), 1);
    assert.ok(sample(frames - 1, "loop") > 0);
    assert.equal(sample(frames - 1, "loop", 10), 0);
  }
});

const picture = color => "data:image/svg+xml;base64," + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="' + color + '"/></svg>'
).toString("base64");

test("Particle morph uses legacy framing unless an end image and auto fit both apply", async () => {
  const media = {
    animationReady() {}, readPicture: src => src,
    animateFrames(size, draw, { recipe }) { return recipe; },
  };
  const frame = async (fields, inp) => (await animate({ type: "particlemorph", fields }, inp, { media })).video;
  const both = { image: "start", image2: "end" };
  const legacy = await frame({}, both);
  assert.equal(legacy.fit, "original");
  assert.deepEqual(await frame({ fit: "original" }, both), legacy);
  assert.deepEqual(await frame({ fit: "auto" }, both), { ...legacy, fit: "auto" });
  assert.equal((await frame({ fit: "auto" }, { image2: "end" })).fit, "auto");
  assert.deepEqual(await frame({ fit: "auto" }, { image: "start" }), await frame({}, { image: "start" }));
});

test("one-way motion movies begin and end with the pictures supplied to image and image2", async t => {
  const ffmpeg = await findProgram("ffmpeg");
  if (!ffmpeg || !await findChromium()) return t.skip("needs ffmpeg and Chromium");
  const input = { image: picture("red"), image2: picture("blue") };
  for (const type of types) {
    // image2 replaces the word. The plan also overrides the saved length.
    const fields = { duration: 0, plan: { duration: 1, playback: "once", hold: 0 }, aspect: "1:1", word: "not\na word" };
    const film = await drawMotion(type, fields, input);
    assert.match(film, /^data:video\/mp4;base64,/);
    const pixels = execFileSync(ffmpeg, ["-v", "error", "-i", "pipe:0", "-vf", "crop=2:2", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"],
      { input: Buffer.from(film.split(",")[1], "base64") });
    assert.equal(pixels.length, 24 * 2 * 2 * 3);
    assert.ok(pixels[0] > 190 && pixels[2] < 50, type + " must start red");
    assert.ok(pixels.at(-3) < 50 && pixels.at(-1) > 190, type + " must end blue");
  }
});
