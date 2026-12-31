import test from "node:test";
import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { acousticPath } from "../src/face/acoustic.mjs";
import { voicePlayer } from "../src/voice/player.mjs";
import { voicePlanner } from "../src/voice/plan.mjs";
import { vocalFilter } from "../src/voice/wave.mjs";
import { voiceSettings } from "../src/voice/settings.mjs";
import { PHONES } from "../src/page-assets/face/phones.mjs";
import { VOICE } from "../src/page-assets/face/voice.mjs";
import { alignPath, pronounce } from "../src/face/align.mjs";
import { ACOUSTIC } from "../src/page-assets/face/acoustic.mjs";
import { GENERATORS } from "../src/page-assets/face/gestures.mjs";
import { faceFile } from "../src/face/file.mjs";
import { checkedPlan, fitFace, MOODS, MOUTHS, proposal, UNITS } from "../src/face/fit.mjs";
import { generate, retarget } from "../src/face/generate.mjs";
import { preview } from "../src/face/preview.mjs";
import { rigFace, readRig } from "../src/face/rig.mjs";
import { cueList, lipSettings } from "../src/face/settings.mjs";
import { bakeSpeech, faceInterface } from "../src/face/sync.mjs";
import { performanceOf } from "../src/face/timing.mjs";
import { gamePage, unpackGame } from "../src/game-kit.mjs";
import { gameReferences } from "../src/game-references.mjs";
import { chatLimit, make } from "../src/makers.mjs";
import { materialize, wireIssue } from "../src/graph.mjs";
import { stageKit } from "../src/stage-kit.mjs";
import * as patchling from "../src/patchling/index.js";

globalThis.Image ??= class {};
globalThis.window = {};
stageKit();
const kit = window.kit3d,
  b = kit.build;
delete globalThis.window;
const ball = (name, r, at = [0, 0, 0]) => b.ball(r, { color: "#32dcba" }, { name, at, detail: 10 });
const plain = kit.write(ball("Head", 1)).bytes;
const body = b.group(
  { name: "pilot" },
  ball("Head", 1),
  ball("Mouth", [0.34, 0.02, 0.05], [0, -0.27, 0.97]),
  ball("Tongue", [0.13, 0.01, 0.04], [0, -0.3, 0.98]),
  ball("LeftEye", 0.1, [0.25, 0.26, 0.98]),
  ball("RightEye", 0.1, [-0.25, 0.26, 0.98]),
  ball("LeftBrow", [0.12, 0.021, 0.04], [0.25, 0.48, 0.87]),
);
const original = kit.write(body, {
  extras: { nanoodle: { code: "PRIVATE_SCULPTURE" } },
  clips: { Idle: { seconds: 1, move: { pilot: (u) => ({ at: [0, u, 0] }) } } },
}).bytes;
const roundTrip = (file, plan = proposal(file)) => checkedPlan(JSON.stringify({ fit: plan }), file);
const fit = (file) => rigFace(file, roundTrip(file));
const fitted = fit(faceFile(original));
const track = (start, end, value) => ({ start, end, value });
const cues = JSON.stringify({
  duration: 1,
  mouthCues: [track(0.1, 0.3, "aa"), track(0.3, 0.45, "mbp"), track(0.45, 0.64, "ou")],
  expressions: [track(0.1, 0.8, "happy")],
});
const sound = new Float32Array(16000);
function bake(bytes, settings = { cues, blink: false }) {
  const file = faceFile(bytes),
    rig = readRig(file);
  return bakeSpeech(file, rig, performanceOf(rig, sound, lipSettings(settings)));
}
const voiced = bake(fitted.bytes);
const channel = (m, how, name) => {
  const [id, names] = m.json.asset.extras.nanoodleFace.bindings.find(([, keys]) => keys.includes(name));
  return kit.pose(m, how).morph.get(id)[names.indexOf(name)];
};
const url = (bytes) => "data:model/gltf-binary;base64," + Buffer.from(bytes).toString("base64");

test("the saved face preview starts the 3D player without any module imports", async () => {
  const play = async (html, method) => {
    const script = html.match(/<script>([\s\S]+?)<\/script>/)[1];
    const window = {};
    runInNewContext(script, { window, parent: window, TextDecoder, atob });
    assert.equal(typeof window.__kit[method], "function");
    const model = window.kit3d.model(window.art.model);
    assert.ok(model.parts.length > 0);
    return { sheet: "data:image/jpeg;base64,AA==", image: "data:image/png;base64,AA==" };
  };
  await preview(play, url(original), { survey: true });
  await preview(play, url(fitted.bytes), { poses: [{ label: "Rest" }] });
});

test("a missing or duplicate rig points to the 3D step, separate from video lip sync", () => {
  assert.throws(() => readRig(faceFile(original)), /Face Rig to Lip Sync 3D/);
  assert.throws(() => proposal(faceFile(fitted.bytes)), /already has a Face Rig.*Lip Sync 3D/);
});

test("only the declared inputs accept files and local speech has no model budget", () => {
  const { nodes } = materialize({
    nodes: [
      ["f", "facerig"],
      ["s", "lipsync3d"],
      ["g", "game"],
      ["b", "build3d"],
      ["a", "aupload"],
    ].map(([id, type]) => ({ id, type, fields: {} })),
    links: [],
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const wire = (from, to) => {
    const port = (s) => ({ node: s.split(".")[0], port: s.split(".")[1] });
    return wireIssue({ from: port(from), to: port(to) }, byId);
  };
  for (const pair of [
    ["b.model", "f.mesh"],
    ["f.model", "s.mesh"],
    ["a.audio", "s.audio"],
    ["s.model", "g.mesh"],
    ["s.audio", "g.audio"],
    ["s.controls", "g.prompt"],
  ]) {
    assert.equal(wire(...pair), undefined, String(pair));
  }
  for (const pair of [
    ["b.image", "f.mesh"],
    ["f.model", "s.cues"],
    ["f.controls", "s.mesh"],
    ["a.audio", "s.mesh"],
    ["b.model", "s.audio"],
  ])
    assert.equal(wire(...pair)?.code, "invalid-target-port", String(pair));
  assert.equal(chatLimit({ type: "facerig", rounds: 10 }), 1);
  assert.equal(chatLimit({ type: "lipsync3d", rounds: 10 }), 0);
});

test("guided English timing keeps both closures in map and leaves silence at the edges", () => {
  const { names } = ACOUSTIC,
    n = names.length;
  const levels = new Float32Array(60);
  levels.fill(0.15, 10, 50);
  const scores = new Float32Array(levels.length * n);
  for (let i = 0; i < levels.length; i++) {
    const k = !levels[i] ? "rest" : i < 18 || i >= 41 ? "mbp" : "aa";
    scores[i * n + names.indexOf(k)] = 6;
  }
  const shapes = pronounce("Map.");
  assert.deepEqual(
    shapes.map((k) => names[k]),
    ["rest", "mbp", "aa", "mbp", "rest"],
  );
  assert.deepEqual(pronounce("I’m Pip."), pronounce("I'm Pip."));
  const path = alignPath(scores, levels, shapes);
  assert.deepEqual(path, acousticPath(scores, levels));
  assert.throws(() => alignPath(scores, new Float32Array(60), shapes), { code: "invalid-setting" });
  assert.throws(() => pronounce("a".repeat(25)), { code: "invalid-setting" });
  assert.throws(() => pronounce("cat ".repeat(241)), { code: "invalid-setting" });
  assert.throws(() => lipSettings({ dialogue: "Find 3 moons" }), { code: "invalid-setting" });
  assert.throws(() => bake(fitted.bytes, { dialogue: "Map." }), { code: "invalid-setting" });
  assert.deepEqual(bake(fitted.bytes, { cues, blink: false, dialogue: "Map." }).bytes, voiced.bytes);
});

test("one trained generator handles each supported gesture", () => {
  assert.equal(GENERATORS.length, 18);
  assert.deepEqual(
    GENERATORS.map((m) => m.labels),
    [...MOUTHS, ...MOODS].map((k) => [k]),
  );
  assert.ok(GENERATORS.every((m) => m.takes === 8 && m.layers.length === 3));
});

test("one Patchling edit can bind named parts without the original source or mesh", async () => {
  const file = faceFile(original),
    plan = proposal(file);
  assert.equal(plan.anchor, null);
  assert.deepEqual(Object.keys(plan.parts).sort(), ["head", "leftBrow", "leftEye", "mouth", "rightEye", "tongue"]);
  let calls = 0;
  const host = {
    patchling: async () => patchling,
    chat: async (messages) => {
      const text = JSON.stringify(messages);
      assert.match(text, /LeftEye/);
      assert.doesNotMatch(text, /PRIVATE_SCULPTURE|data:model|positions|bufferViews/);
      calls++;
      return '--- a/motion.json\n+++ b/motion.json\n@@ -1 +1 @@\n-{"fit":null}\n+' + JSON.stringify({ fit: plan }) + "\n";
    },
  };
  assert.deepEqual(await fitFace(file, { model: "test", prompt: "Keep the eyes." }, host, null), plan);
  assert.equal(calls, 1);
  assert.throws(() => proposal(faceFile(fitted.bytes)), /already/);
  assert.throws(() => readRig(file), /Face Rig/);
  for (const change of [
    { extra: 1 },
    { front: "y" },
    { keys: [plan.parts.head] },
    { parts: { mouth: 9999 } },
    { parts: { mouth: plan.parts.head, head: plan.parts.head } },
    { parts: { nose: plan.parts.mouth } },
    { anchor: [3, 32, 50] },
    { anchor: [50, 30, 28] },
  ])
    assert.throws(() => roundTrip(file, { ...plan, ...change }), /Face Rig/);
  assert.throws(() => checkedPlan('{"fit":null,"fit":' + JSON.stringify(plan) + "}", file));
  await assert.rejects(fitFace(file, { model: "test" }, { ...host, chat: async () => "OK" }, null), {
    code: "empty-result",
  });
});

test("a solid neutral head gains a projected mouth aligned in its own space", () => {
  for (const front of ["+Z", "-Z", "+X", "-X"]) {
    const tree = b.group({ name: "parent", at: [1, 0.3, -2], scale: [1.2, 1, 0.85], turn: 90 }, ball("Head", 1));
    const file = faceFile(kit.write(tree).bytes);
    const plan = roundTrip(file, { ...proposal(file), front });
    assert.deepEqual(plan.anchor, [50, 32, 34]);
    const { bytes, rig } = rigFace(file, plan);
    const m = kit.model(bytes),
      exposed = faceInterface(rig);
    assert.ok(exposed.controls.includes("jawOpen") && exposed.gestures.includes("mbp"));
    assert.ok(!exposed.gestures.includes("blink") && !exposed.gestures.includes("wink"));
    assert.equal(m.face.front, front);
    assert.ok(channel(m, { face: { aa: 1 } }, "jawOpen") > 0.65);
    assert.ok([...kit.points(m, kit.pose(m, { face: { aa: 1 } }))].flat().every(Number.isFinite));
  }
});

test("all takes are reproducible, finite and constrained at contact", () => {
  const seen = new Set();
  for (let take = 1; take <= 8; take++) {
    const g = generate(take);
    assert.deepEqual(g, generate(take));
    assert.deepEqual(Object.keys(g).sort(), [...MOUTHS, ...MOODS].sort());
    for (const row of Object.values(g))
      assert.ok(Object.values(row).every((v) => Number.isFinite(v) && v >= 0 && v <= 1));
    const poses = retarget({ bindings: [[0, UNITS]] }, g);
    assert.equal(poses.mbp.jawOpen, 0);
    assert.equal(poses.mbp.mouthPress, 1);
    assert.equal(poses.blink.blinkLeft, 1);
    assert.equal(poses.blink.blinkRight, 1);
    assert.ok(poses.aa.jawOpen > poses.ih.jawOpen && poses.ou.mouthPucker > poses.ee.mouthPucker);
    seen.add(JSON.stringify(poses));
  }
  assert.equal(seen.size, 8);
  for (const take of [-1, 0, 0.2, 9]) assert.throws(() => generate(take));
});

test("take 1 follows the recording while fixed takes, silence and lip contact stay stable", () => {
  const samples = Float32Array.from({ length: 16000 }, (_, i) => Math.sin(i * 0.095) * (i < 8000 ? 0.02 : 0.35));
  const timing = JSON.stringify({
    mouthCues: [track(0.1, 0.3, "aa"), track(0.3, 0.5, "mbp"), track(0.5, 0.7, "aa"), track(0.7, 0.9, "mbp")],
  });
  const make = (take, pcm = samples) =>
    performanceOf(fitted.rig, pcm, lipSettings({ take, cues: timing, dialogue: "3", blink: false }));
  const live = make(1);
  assert.ok(live.frame(0.58).jawOpen - live.frame(0.18).jawOpen > 0.05);
  for (const t of [0.32, 0.78]) {
    assert.equal(live.frame(t).jawOpen, 0);
    assert.equal(live.frame(t).mouthPress, 1);
  }
  for (const stable of [make(2), make(1, sound)]) assert.deepEqual(stable.frame(0.18), stable.frame(0.58));
  assert.deepEqual(
    live.frame(0.18),
    make(
      1,
      samples.map((x) => 0.5 * x),
    ).frame(0.18),
  );
  assert.deepEqual(live.performance.mouthCues, make(2).performance.mouthCues);
  assert.deepEqual(
    performanceOf(fitted.rig, samples, lipSettings({ blink: false, cues: JSON.stringify(live.performance) })).frame(0.18),
    live.frame(0.18),
  );
});

test("Rhubarb cues, strict tracks and independent expressions", () => {
  const mouthCues = [..."ABCDEFGHX"].map((v, i) => track(i / 10, (i + 1) / 10, v));
  assert.deepEqual(
    cueList(JSON.stringify({ metadata: { duration: 1 }, mouthCues }), 1).mouthCues.map((c) => c.value),
    ["mbp", "ss", "ee", "aa", "oh", "ou", "fv", "l", "rest"],
  );
  for (const rows of [
    null,
    [track(0, 1, "happy")],
    [track(0, 0, "aa")],
    [track(0.2, 0.7, "ee"), track(0.6, 0.8, "ou")],
    [track(-0.1, 0.1, "aa")],
    [track(0.92, 1.2, "X")],
    [track("0", 1, "aa")],
  ])
    assert.throws(() => cueList(JSON.stringify({ mouthCues: rows }), 1), { code: "invalid-setting" });
  assert.throws(() => cueList(cues, 1.5), { code: "invalid-setting" });
  for (const settings of [
    { take: 0 },
    { take: 1.5 },
    { strength: 1.6 },
    { blink: "sometimes" },
    { expression: "wink" },
    { cues: "{}" },
  ])
    assert.throws(() => lipSettings(settings), { code: "invalid-setting" });
  assert.throws(() => performanceOf(fitted.rig, new Float32Array(799), lipSettings({})), { code: "invalid-input" });
  const line = performanceOf(fitted.rig, sound, lipSettings({ cues, blink: false }));
  assert.deepEqual(line.frame(0), {});
  assert.deepEqual(line.frame(1), {});
  assert.ok(line.frame(0.2).jawOpen > 0.65);
  assert.ok(line.frame(0.29).jawOpen < line.frame(0.24).jawOpen);
  assert.equal(line.frame(0.3).jawOpen, 0);
  assert.equal(line.frame(0.4).mouthPress, 1);
  assert.ok(line.frame(0.4).smile > 0.5);
  assert.deepEqual(line.frame(0.2), line.frame(0.2));
  const quiet = performanceOf(fitted.rig, sound, lipSettings({}));
  assert.deepEqual(quiet.performance.mouthCues, [track(0, 1, "rest")]);
  assert.equal(quiet.frame(0.5).jawOpen ?? 0, 0);
});

test("the baked clip closes on a short P between grid points", () => {
  const cue = JSON.stringify({
    mouthCues: [track(0.1, 0.273, "aa"), track(0.273, 0.289, "mbp"), track(0.289, 0.43, "ih")],
  });
  const m = kit.model(bake(fitted.bytes, { cues: cue }).bytes);
  assert.ok(channel(m, { speech: 0.273 }, "jawOpen") < 1e-5);
  assert.ok(channel(m, { speech: 0.273 }, "mouthPress") > 0.99999);
  assert.equal(channel(m, { speech: Math.fround(0.281) }, "mouthPress"), 1);
});

test("a portable speech clip preserves Idle and supports two actors, manual overrides and rewind", () => {
  const read = faceFile(voiced.bytes),
    m = kit.model(voiced.bytes);
  assert.deepEqual(read.g.animations[0], faceFile(original).g.animations[0]);
  assert.equal(read.g.animations[1].name, "Speech");
  assert.equal(read.g.animations[1].extras.loop, false);
  assert.equal(bake(voiced.bytes).rig.clip, "Speech 2");
  for (const c of read.g.animations[1].channels) {
    const sampler = read.g.animations[1].samplers[c.sampler];
    const { count, type } = read.g.accessors[sampler.output];
    assert.equal(c.target.path, "weights");
    assert.equal(type, "SCALAR");
    assert.equal(count, read.g.accessors[sampler.input].count * read.nodes.get(c.target.node).targets);
  }
  const open = { clip: "Idle", time: 0.17, speech: 0.2 },
    closed = { clip: "Idle", time: 0.17, speech: 0.39 };
  assert.equal(channel(m, closed, "jawOpen"), 0);
  assert.ok(channel(m, open, "jawOpen") > 0.65);
  assert.equal(channel(m, { ...open, face: { mbp: 1, aa: 1 } }, "jawOpen"), 0);
  assert.equal(channel(m, { ...closed, face: { jawOpen: 0.8 } }, "jawOpen"), 0.8);
  assert.equal(channel(m, { speech: 1.2 }, "jawOpen"), 0);
  assert.equal(channel(m, { clip: "Speech", time: 4 }, "jawOpen"), 0);
  const a = kit.pose(m, open),
    d = kit.pose(m, closed);
  const first = [...kit.points(m, a)],
    second = [...kit.points(m, d)];
  assert.notDeepEqual(first, second);
  assert.deepEqual(first, [...kit.points(m, a)]);
  assert.equal(channel(m, { face: { blink: 1 } }, "blinkRight"), 1);
  assert.equal(channel(m, { face: { wink: 1 } }, "blinkLeft"), 1);
  assert.equal(channel(m, { face: { blinkLeft: 1 } }, "blinkRight"), 0);
  const corrupt = faceFile(voiced.bytes);
  corrupt.g.asset.extras.nanoodleFace.bindings[0][1].push("unknown");
  assert.throws(() => readRig(corrupt), /no longer match/);
});

function native(bytes = plain, names = ["jawOpen", "mouthSmileLeft", "eyeBlinkLeft", "Hat tilt"]) {
  const file = faceFile(bytes),
    [id, part] = file.nodes.entries().next().value;
  part.mesh.extras = { targetNames: names };
  part.mesh.weights = names.map((name) => (name === "Hat tilt" ? 0.37 : 0));
  for (const { p, positions } of part.parts) {
    p.targets = names.map((_, j) => ({
      POSITION: file.append(
        positions.map((v, i) => (i % 3 === j % 3 ? v * 0.05 : 0)),
        3,
        34962,
      ),
    }));
  }
  return { file, id };
}

test("native targets derived from decoded coordinates are stored at glTF float precision", () => {
  const { file, id } = native();
  const out = faceFile(file.finish());
  const { p, positions } = out.nodes.get(id).parts[0];
  const pos = p.targets[0].POSITION;
  const target = out.accessor(pos, ["VEC3"]).data;
  assert.equal(out.g.bufferViews[out.g.accessors[pos].bufferView].byteLength, positions.length * 4);
  assert.deepEqual(
    [...target],
    Array.from(positions, (v, i) => (i % 3 === 0 ? Math.fround(v * 0.05) : 0)),
  );
});

test("named native keys keep an uploaded skin, its clips and unrelated controls intact", () => {
  const fox = readFileSync(new URL("./fixtures/fox/Fox.glb", import.meta.url));
  const { file, id } = native(fox),
    source = faceFile(file.finish());
  const plan = roundTrip(source);
  assert.deepEqual(plan.keys, [id]);
  const { bytes, rig } = rigFace(source, plan);
  assert.deepEqual(rig.bindings, [[id, ["jawOpen", "smile", "blinkLeft", null]]]);
  assert.deepEqual(faceInterface(rig).controls, ["jawOpen", "smile", "blinkLeft"]);
  assert.ok(!faceInterface(rig).gestures.includes("surprised"));
  const result = bake(bytes),
    m = kit.model(result.bytes);
  assert.deepEqual(m.json.skins, file.g.skins);
  assert.deepEqual(m.json.animations.slice(0, -1), file.g.animations);
  assert.deepEqual(m.json.meshes, file.g.meshes);
  const body = { clip: m.clips[0].name, time: 0.24 };
  const rest = kit.pose(m, body),
    moving = kit.pose(m, { ...body, speech: 0.2 });
  assert.equal(moving.morph.get(id)[3], 0.37);
  assert.ok(moving.morph.get(id)[0] > 0.65);
  assert.notDeepEqual([...kit.points(m, rest)], [...kit.points(m, moving)]);
  assert.deepEqual(moving[id], rest[id]);
  const drop = faceFile(bytes);
  drop.g.asset.extras.nanoodleFace.bindings[0][1][0] = "Hat tilt";
  assert.throws(() => readRig(drop));
});

test("nested eyelids are immune to importers broadcasting parent morph tracks to descendants", () => {
  const file = faceFile(fitted.bytes),
    { g } = file;
  const { bindings } = readRig(file);
  const [mouth, keys] = bindings.find(([i, labels]) => g.nodes[i].name === "Mouth" && labels.includes("jawOpen"));
  const [lid] = bindings.find(([, labels]) => labels.includes("blinkLeft"));
  const group = g.nodes.find((n) => n.children?.includes(lid));
  group.children = group.children.filter((i) => i !== lid);
  const spacer = g.nodes.push({ children: [lid] }) - 1;
  g.nodes[mouth].children = [spacer];
  const neutral = keys.map((_, i) => (i === 0 ? 0.125 : 0));
  g.nodes[mouth].weights = neutral;
  g.animations.push({
    name: "Existing",
    channels: [{ sampler: 0, target: { node: mouth, path: "weights" } }],
    samplers: [
      {
        input: file.append(new Float32Array([0, 1])),
        output: file.append(new Float32Array([...neutral, ...keys.map(() => 0.5)])),
      },
    ],
  });
  const input = file.finish(),
    before = kit.model(input);
  const result = bake(input),
    after = kit.model(result.bytes);
  const leaf = readRig(faceFile(result.bytes)).bindings[bindings.findIndex(([id]) => id === mouth)][0];
  assert.equal(leaf, g.nodes.length);
  const { nodes, animations } = after.json;
  assert.equal(nodes[mouth].mesh, undefined);
  assert.deepEqual(nodes[mouth].children, [leaf, spacer]);
  assert.deepEqual(nodes[leaf], { mesh: g.nodes[mouth].mesh, weights: neutral });
  assert.equal(animations.at(-2).channels[0].target.node, leaf);
  assert.ok(animations.at(-1).channels.every((c) => !nodes[c.target.node].children));
  for (const clip of ["Existing", "Idle"]) {
    const pose = { clip, time: 0.31 };
    const a = kit.pose(before, pose),
      b = kit.pose(after, pose);
    assert.deepEqual(a[mouth], b[leaf]);
    assert.deepEqual(a[lid], b[lid]);
    assert.deepEqual(a.morph.get(mouth), b.morph.get(leaf));
  }
  assert.ok(kit.pose(after, { speech: 0.2 }).morph.get(leaf)[keys.indexOf("jawOpen")] > 0.5);
  assert.equal(
    channel(after, { speech: 0.2 }, "blinkLeft"),
    channel(kit.model(voiced.bytes), { speech: 0.2 }, "blinkLeft"),
  );
  const again = bake(result.bytes);
  assert.equal(kit.model(again.bytes).json.nodes.length, nodes.length);
});

test("native visemes do not add a second jaw opening", () => {
  const { file } = native(plain, ["viseme_aa", "viseme_E", "viseme_I", "viseme_O", "viseme_U", "jawOpen", "viseme_PP"]);
  const result = fit(faceFile(file.finish()));
  assert.equal(result.rig.poses.aa.jawOpen, 0);
  assert.ok(result.rig.poses.aa.aa > 0.9);
  assert.ok(result.rig.poses.fv.ih > 0);
  assert.equal(result.rig.poses.mbp.jawOpen, 0);
  assert.equal(result.rig.poses.mbp.mbp, 1);
  assert.ok(!result.rig.poses.wink);
});

test("glTF weights sampled as SCALAR groups support linear, step and cubic interpolation", () => {
  for (const [interpolation, expected] of [
    ["LINEAR", 0.25],
    ["STEP", 0],
    ["CUBICSPLINE", 0.15625],
  ]) {
    const { file, id } = native(),
      zeros = [0, 0, 0, 0],
      last = [1, 0, 0.5, 0];
    const rows = interpolation === "CUBICSPLINE" ? [zeros, zeros, zeros, zeros, last, zeros] : [zeros, last];
    const input = file.append(Float32Array.of(0, 2)),
      output = file.append(Float32Array.from(rows.flat()));
    file.g.animations = [
      {
        name: "Talk",
        channels: [{ sampler: 0, target: { node: id, path: "weights" } }],
        samplers: [{ input, output, interpolation }],
      },
    ];
    const m = kit.model(file.finish());
    assert.deepEqual(kit.pose(m, { clip: "Talk", time: 0.5 }).morph.get(id), [expected, 0, expected * 0.5, 0]);
    assert.deepEqual(kit.pose(m, { clip: "Talk", time: 2, loop: false }).morph.get(id), last);
  }
});

test("Game and its Patchling repair get the interface alone, even when a playtest repeats asset contents", async () => {
  const file = faceFile(voiced.bytes),
    rig = readRig(file);
  Object.assign(rig, { private: "PRIVATE_WEIGHTS" });
  rig.poses.PRIVATE_POSE = { jawOpen: 0.123456789 };
  const assets = { mesh: url(file.finish()), mesh2: url(plain), audio: "data:audio/wav;base64,U09VTkQ=" };
  const look = "data:image/jpeg;base64,UFJJVkFURQ==";
  const chats = [];
  const play = async (page, method) => {
    if (method === "survey")
      return {
        look,
        models: {
          model: { parts: ["PRIVATE_PART"], clips: [{ name: "PRIVATE_CLIP" }], size: [111, 222, 333] },
          model2: { parts: ["ordinary_prop"], clips: [], size: [2, 3, 4], floor: 0, triangles: 12 },
        },
      };
    if (method === "info") return { plays: ["PRIVATE_PLAY"] };
    if (method === "play")
      return {
        ok: false,
        why: "PRIVATE_REASON",
        after: { secret: assets.mesh },
        errors: ["PRIVATE_ERROR"],
        picture: look,
      };
    if (method === "sheet") throw new Error("no face contact sheets for repairs");
    return { start: look, picture: look, shown: ["model", "model2"], sound: true };
  };
  const page = "<!doctype html>\n<canvas></canvas>\n<script>window.game = {};</script>";
  const host = {
    progress: () => {},
    live: () => {},
    file: async (key) => assets[key],
    patchling: async () => patchling,
    open: async () => ({ play, close: () => {} }),
    chat: async (messages) => {
      chats.push(JSON.stringify(messages));
      return chats.length === 1 ? page : "DONE";
    },
  };
  const job = {
    type: "game",
    model: "mock",
    ports: Object.keys(assets),
    prompt: "Find the planet",
    rounds: 1,
    sees: true,
  };
  const result = await make(job, host);
  assert.equal(chats.length, 2);
  assert.match(chats[1], /PLAYTEST/);
  assert.match(chats[1], /FAIL/);
  for (const message of chats) {
    assert.match(message, /jawOpen/);
    assert.match(message, /ordinary_prop/);
    assert.match(message, /voice.currentTime/);
    assert.doesNotMatch(
      message,
      /PRIVATE_|111 × 222|data:(model|audio|image)|base64|nanoodleFace|mouthCues|123456789|U09VTkQ=|UFJJVkFURQ==/,
    );
  }
  const full = Buffer.from(result.game.split(",")[1], "base64").toString("utf8");
  const { art, html } = unpackGame(full);
  assert.deepEqual(art, { model: assets.mesh, model2: assets.mesh2, audio: assets.audio });
  assert.ok(!html.includes("nanoodle-files"));
  const change = { ...job, ports: ["game"] };
  const first = chats.length;
  await assert.rejects(
    make(change, { ...host, file: async () => full.replace("nanoodle-files", "nanoodle-files-edited") }),
    { code: "invalid-input" },
  );
  assert.equal(chats.length, first);
  const fresh = gamePage(page, { art });
  await assert.rejects(make(change, { ...host, file: async () => fresh }), { code: "empty-result" });
  assert.equal(chats.length, first + 1);
  assert.match(chats.at(-1), /jawOpen/);
  assert.doesNotMatch(chats.at(-1), /PRIVATE_|data:(model|audio|image)|base64|nanoodleFace/);
});

test("a shared smile and eye pair keep the rest of a Build 3D mesh still", () => {
  // One dark material. The slot is above the face and the curved stroke is
  // below the eyes. Each tube has a seam. Neither the root nor the eyes
  // have separate left, right or lip nodes.
  function merged(name, pieces) {
    const pos = [],
      idx = [];
    for (const { geo, at = [0, 0, 0] } of pieces) {
      const off = pos.length / 3;
      idx.push(...geo.idx.map((i) => i + off));
      pos.push(...geo.pos.map((v, i) => v + at[i % 3]));
    }
    return b.mesh({ pos, idx }, { color: "#20142a" }, { name });
  }
  const slot = b.box([1, 0.05, 0.12], {}, { at: [0, 0.62, 0] });
  const smile = b.pipe(
    [
      [-0.2, 0, 0.14],
      [0, -0.11, 0.14],
      [0.2, 0, 0.14],
    ],
    0.025,
    {},
    { detail: 8 },
  );
  const parent = merged("Robot", [slot, smile]);
  const eyes = merged("Robot_eyes", [ball(null, 0.1, [0.38, 0.16, 0.14]), ball(null, 0.1, [-0.38, 0.16, 0.14])]);
  parent.kids = [eyes];
  const input = kit.write(parent).bytes;
  const file = faceFile(input),
    plan = roundTrip(file);
  assert.deepEqual(plan.parts.eyes, 1);
  assert.deepEqual(plan.parts.mouth.slice(0, 2), [0, 0]);
  assert.equal(plan.anchor, null);
  for (const mouth of [
    [0, 1, 0],
    [0, 0, 1e8],
    [-1, 0, 1],
    [0, 0.2, 3],
    [0, 0],
    [0, 0, 0, 0],
  ]) {
    assert.throws(() => roundTrip(file, { ...plan, parts: { ...plan.parts, mouth } }), /valid mouth/);
  }
  assert.throws(() => roundTrip(file, { ...plan, parts: { ...plan.parts, leftEye: 1 } }), /eye pair/);
  const { bytes } = fit(file),
    m = kit.model(bytes);
  const points = (face) => [...kit.points(m, kit.pose(m, { face }))];
  const rest = points({}),
    talking = points({ aa: 1 });
  let jaw = 0;
  for (const [i, p] of rest.entries()) {
    if (p[1] > 0.04) assert.deepEqual(talking[i], p);
    else if (talking[i][1] !== p[1]) jaw++;
  }
  assert.ok(jaw > 20);
  for (const side of ["blinkLeft", "blinkRight"]) {
    const closed = points({ [side]: 1 });
    let count = 0;
    for (const [i, p] of rest.entries()) {
      if (p[1] > 0.5 || p[1] < 0.04 || p[0] > 0 !== (side === "blinkLeft")) assert.deepEqual(closed[i], p);
      else if (closed[i][1] !== p[1]) count++;
    }
    assert.ok(count > 10);
  }
  const untouched = faceFile(input),
    z = untouched.zeros(7);
  assert.equal(z, untouched.zeros(7));
  assert.deepEqual([...faceFile(untouched.finish()).accessor(z, ["VEC3"]).data], Array(21).fill(0));
});

test("capture shape names bind split sides and avoid piling two full closures or pucker poses on top of one another", () => {
  const names = [
    "Face|jawOpen",
    "mouthClose",
    "mouthPress_L",
    "mouthPress_R",
    "mouthFunnel",
    "mouthPucker",
    "mouthSmile.L",
    "mouthSmile.R",
    "eyeBlink_L",
    "eyeBlink_R",
    "blendShape1.mouthStretch_L",
    "mouthStretchRight",
    "mouthUpperUpLeft",
    "mouthUpperUpRight",
    "mouthRollLower",
    "tongueOut",
    "browInnerUp",
    "browDown_L",
    "Hat tilt",
  ];
  const { file } = native(plain, names);
  const { rig, bytes } = fit(faceFile(file.finish()));
  assert.equal(rig.profile, "capture");
  assert.deepEqual(rig.bindings[0][1], [
    "jawOpen",
    null,
    "mouthPress",
    "mouthPress",
    null,
    "mouthPucker",
    "smile",
    "smile",
    "blinkLeft",
    "blinkRight",
    "mouthStretch",
    "mouthStretch",
    "upperLipRaise",
    "upperLipRaise",
    "lipBite",
    null,
    "browUp",
    "browDown",
    null,
  ]);
  const { aa, mbp, ou } = rig.poses;
  assert.equal(mbp.jawOpen, 0);
  assert.ok(mbp.mouthPress > 0 && mbp.mouthPress < 0.4);
  assert.ok(aa.jawOpen > 0.35 && aa.jawOpen < 0.6);
  assert.ok(ou.mouthPucker > 0.5);
  const m = kit.model(bake(bytes).bytes);
  const at = kit.pose(m, { speech: 0.36 }).morph.get(rig.bindings[0][0]);
  assert.equal(at[0], 0);
  assert.equal(at[1], 0);
  assert.ok(at[2] > 0.2 && at[2] === at[3]);
  assert.equal(channel(m, { face: { jawOpen: 1 } }, "jawOpen"), 1);
  assert.equal(channel(m, { face: { wink: 1 } }, "blinkLeft"), 1);
});

function skinnedHead(bending = false) {
  const file = faceFile(plain);
  const { g } = file,
    item = file.nodes.get(0),
    piece = item.parts[0];
  delete item.node.translation;
  delete item.node.rotation;
  delete item.node.scale;
  item.node.name = "Character";
  const bone = g.nodes.push({ name: "mixamorig:Head", translation: [1, 2, 0] }) - 1;
  const root = g.nodes.push({ name: "Hips", children: [bone] }) - 1;
  g.scenes[0].nodes.push(root);
  function array(data, n, type, target) {
    const i = file.append(data, 1, target);
    Object.assign(g.accessors[i], { count: data.length / n, type });
    delete g.accessors[i].min;
    delete g.accessors[i].max;
    return i;
  }
  const count = piece.positions.length / 3;
  const joints = new Uint16Array(count * 4);
  const weights = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    joints[4 * i] = 1;
    weights[4 * i] = bending ? 0.7 : 1;
    weights[4 * i + 1] = bending ? 0.3 : 0;
  }
  const mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const inv = mat.slice();
  inv[12] = -1;
  inv[13] = -2;
  const matrices = array(Float32Array.from([...mat, ...inv]), 16, "MAT4");
  g.skins = [{ joints: [root, bone], inverseBindMatrices: matrices, skeleton: root }];
  item.node.skin = 0;
  piece.p.attributes.JOINTS_0 = array(joints, 4, "VEC4", 34962);
  piece.p.attributes.WEIGHTS_0 = array(weights, 4, "VEC4", 34962);
  const input = file.append(Float32Array.of(0, 1)),
    output = file.append(Float32Array.of(1, 2, 0, 2, 3, 0), 3);
  g.animations = [
    {
      name: "Move",
      samplers: [{ input, output }],
      channels: [{ sampler: 0, target: { node: bone, path: "translation" } }],
    },
  ];
  return file.finish();
}
test("attach a projected mouth to a rigid Head joint without editing the skinned mesh or its animation", () => {
  const bytes = skinnedHead(),
    input = faceFile(bytes),
    exact = structuredClone(input.g);
  const plan = roundTrip(input);
  assert.deepEqual(plan.parts, { head: 0 });
  const fitted = fit(input);
  assert.ok(fitted.rig.bindings.every(([id]) => id >= 3));
  const speech = bake(fitted.bytes);
  const m = kit.model(speech.bytes);
  assert.deepEqual(m.json.skins, exact.skins);
  assert.deepEqual(m.json.meshes[0], exact.meshes[0]);
  assert.deepEqual(m.json.nodes[0], exact.nodes[0]);
  assert.deepEqual(m.json.animations[0], exact.animations[0]);
  assert.equal(m.json.nodes[1].children.length, 3);
  const points = (time, speech) => [...kit.points(m, kit.pose(m, { clip: "Move", time, speech }))];
  const rest = points(0, 0.2),
    moved = points(0.5, 0.2),
    closed = points(0, 0.34);
  assert.notDeepEqual(rest, closed);
  const base = m.json.accessors[exact.meshes[0].primitives[0].attributes.POSITION].count;
  assert.deepEqual(rest.slice(0, base), closed.slice(0, base));
  for (const [i, p] of moved.entries()) {
    assert.ok(Math.abs(p[0] - rest[i][0] - 0.5) < 1e-5);
    assert.ok(Math.abs(p[1] - rest[i][1] - 0.5) < 1e-5);
    assert.ok(Math.abs(p[2] - rest[i][2]) < 1e-5);
  }
  assert.throws(() => fit(faceFile(skinnedHead(true))), { code: "invalid-input" });
});

test("measured jaw motion changes spacing within a pose, preserving contact, edits and fixed takes", () => {
  const pcm = Float32Array.from(
    { length: 16000 },
    (_, i) => Math.sin((2 * Math.PI * 184 * i) / 16000) * (0.2 + 0.1 * Math.sin(i * 0.003)),
  );
  const cues = JSON.stringify({
    mouthCues: [
      track(0.09, 0.16, "mbp"),
      track(0.16, 0.35, "ih"),
      track(0.35, 0.5, "l"),
      track(0.5, 0.65, "aa"),
      track(0.65, 0.82, "mbp"),
    ],
  });
  const settings = lipSettings({ blink: false, take: 1, cues });
  const adapted = performanceOf(fitted.rig, pcm, settings);
  const original = performanceOf(fitted.rig, pcm, settings, undefined, () => undefined);
  assert.deepEqual(adapted.performance, original.performance);
  let differences = 0;
  for (let i = 0; i <= 100; i++) {
    const a = adapted.frame(i / 100),
      b = original.frame(i / 100);
    if (Math.abs(a.jawOpen - b.jawOpen) > 0.005) differences++;
    assert.ok(Object.values(a).every((x) => x >= 0 && x <= 1));
    delete a.jawOpen;
    delete b.jawOpen;
    assert.deepEqual(a, b);
  }
  assert.ok(differences > 10);
  assert.equal(adapted.frame(0.65).jawOpen, 0);
  assert.equal(adapted.frame(0.7).mouthPress, 1);
  assert.equal(adapted.frame(0.9).jawOpen ?? 0, 0);
  assert.equal(adapted.frame(0.9).mouthPress ?? 0, 0);
  const hardStop = () => assert.fail("No voice analysis for a fixed pose or a silent line");
  performanceOf(fitted.rig, pcm, { ...settings, take: 2 }, undefined, hardStop);
  performanceOf(fitted.rig, sound, settings, undefined, hardStop);
});

test("Game keeps a separate sound effect independent of dialogue in a second model slot", async () => {
  const art = { model: url(plain), model2: url(fitted.bytes), audio: "data:audio/wav;base64,U09VTkQ=" };
  const refs = await gameReferences({
    art, images: {}, videos: {}, clips: {}, kit3d: "", sees: true, networks: { voice: JSON.stringify(voiceSettings()) },
    three: { face: true, words: "", info: { model: {}, model2: { face: { dialogue: true } } } },
    play: () => assert.fail("no voice timeline for a game sound"),
  });
  for (const phase of ["build", "repair"]) {
    const { text } = refs.forCall(phase);
    assert.match(text, /kitNetwork\.voice/);
    assert.match(text, /dialogue character \(art\.model2\)/);
    assert.match(text, /Use art\.audio separately as game sound/);
    assert.doesNotMatch(text, /currentTime|character's voice|data:(audio|model)|base64/);
  }
});

const speechPlan = voicePlanner(VOICE, PHONES);
const schedule = (text, rate = 1) => speechPlan(text, voiceSettings(), rate);
const speakers = (view, silent) => {
  const player = voicePlayer(view, VOICE, PHONES, silent);
  return (model) => player.speaker(voiceSettings(), model);
};

test("game scores and commands use the right sounds in context, even on the same line", () => {
  const sounds = text => {
    const plan = schedule(text, 1);
    return plan.words.map(({ index, start }, i) => {
      const end = plan.words[i + 1]?.start ?? plan.duration;
      const word = plan.spoken.slice(index).match(/^[a-z]+/i)[0].toLowerCase();
      const phones = plan.mouthCues.filter(c => c.id && c.start >= start && c.start < end)
        .map(c => PHONES.phones[c.id]).join(" ");
      return [word, phones];
    });
  };
  const readings = (text, target) => sounds(text).filter(([word]) => word === target).map(([, phones]) => phones);
  assert.deepEqual(readings("Pip lives here. 2 lives left!", "lives"), ["l ih v z", "l ay v z"]);
  assert.deepEqual(readings("Pick up a bow. Take a bow.", "bow"), ["b ow", "b aw"]);
  assert.deepEqual(readings("Record the score. New record!", "record"), ["r ax k ao r d", "r eh k er d"]);
  assert.deepEqual(readings("Read the map. You've read it.", "read"), ["r iy d", "r eh d"]);
  assert.deepEqual(sounds("Sword, 9th, climb, tie."), [
    ["sword", "s ao r d"], ["ninth", "n ay n th"], ["climb", "k l ay m"], ["tie", "t ay"],
  ]);
  assert.deepEqual(sounds("A cat. Press A or B.").filter(([word]) => word.length === 1),
    [["a", "ax"], ["a", "ey"], ["b", "b iy"]]);
  assert.deepEqual(sounds("WASD. F1. 3D.").filter(([word]) => word.length === 1),
    [["w", "d ah b ax l y uw"], ["a", "ey"], ["s", "eh s"], ["d", "d iy"], ["f", "eh f"], ["d", "d iy"]]);
  const game = schedule("WIN! 20XP and 5 HP. Press F1.", 1);
  assert.equal(game.spoken, "WIN! twenty X P and five H P. Press F one.");
  assert.equal(game.spoken.slice(game.words.at(-2).index), "F one.");
  const gap = (word, line) => {
    const at = line.words.find(w => w.index === line.spoken.indexOf(word)).start;
    const pause = line.mouthCues.find(c => !c.id && c.start >= at);
    return pause.end - pause.start;
  };
  assert.ok(gap("F", game) > gap("X", game));
  assert.ok(gap("F", game) > gap("H", game));
});

test("an actor can speak English chosen at play time without a recording or a call to a speech service", () => {
  const m = kit.model(fitted.bytes), other = kit.model(voiced.bytes);
  const view = {
    now: 0,
    performance: { now: () => view.now },
    get speechSynthesis() { assert.fail("playtests are silent"); },
    get AudioContext() { assert.fail("playtests are silent"); },
  };
  const speaker = speakers(view, true);
  assert.throws(() => speaker(kit.model(plain)), /Face Rig/);
  const actor = speaker(m), twin = speaker(m);
  actor.say("Map.");
  assert.equal(actor.text, "Map.");
  assert.equal(twin.active, false);
  const live = { clip: "Idle", speech: actor };
  view.now = 85;
  assert.equal(channel(m, live, "jawOpen"), 0);
  const vowel = schedule("Map.").mouthCues.find(c => c.id === PHONES.phones.indexOf("ae"));
  view.now = (vowel.start + vowel.end) * 500;
  assert.ok(channel(m, live, "jawOpen") > 0.6);
  assert.equal(channel(m, { ...live, face: { jawOpen: 0.25 } }, "jawOpen"), 0.25);
  assert.equal(channel(m, { speech: twin }, "jawOpen"), 0);
  assert.equal(channel(other, live, "jawOpen"), 0);
  view.now = vowel.end * 1000 + 30;
  assert.equal(channel(m, live, "jawOpen"), 0);
  twin.say("You won 12 coins!");
  actor.say("Rest.");
  assert.equal(actor.text, "Rest.");
  actor.stop();
  assert.equal(actor.weights, undefined);
  assert.equal(twin.text, "You won 12 coins!");
  twin.say("  ");
  assert.equal(twin.active, false);
  actor.say("Penguins!", { rate: 2 });
  view.now = 4000;
  assert.equal(actor.active, false);
  assert.equal(actor.text, "");
});

test("the offline voice keeps the first consonant audible in blue and press", () => {
  const render = vocalFilter(VOICE);
  for (const word of ["blue", "press"]) {
    const plan = schedule(word, 1), samples = render(plan);
    const power = plan.mouthCues.filter(c => c.id).slice(0, 2).map(({ start, end }) => {
      const span = samples.subarray(Math.round(start * VOICE.hz), Math.round(end * VOICE.hz));
      return span.reduce((sum, x) => sum + x ** 2, 0) / span.length;
    });
    // Keep the initial stop within 25 dB of the following L or R.
    assert.ok(10 * Math.log10(power[0] / power[1]) > -25, word);
  }
});

test("an offline voice renders distinct, bounded waveforms and follows the audio clock", () => {
  const m = kit.model(fitted.bytes), sources = [];
  let now = 0, ctx;
  const view = {
    performance: { now: () => now },
    get speechSynthesis() { assert.fail("Never use a system voice"); },
    AudioContext: class {
      state = "running";
      currentTime = 1;
      constructor() { ctx = this; }
      createBuffer(_, length, hz) {
        assert.equal(hz, 16000);
        const y = new Float32Array(length);
        return { getChannelData: () => y };
      }
      createBufferSource() {
        const s = { connect() {}, start() {}, stop() { this.stopped = true; } };
        sources.push(s);
        return s;
      }
    },
  };
  const actor = speakers(view)(m);
  actor.say("Map");
  assert.equal(sources.length, 1);
  const y = sources[0].buffer.getChannelData(0);
  assert.ok(y.length > 1600 && y.length < 16000);
  assert.ok(y.every(x => Math.abs(x) <= 1));
  assert.ok(y.reduce((sum, x) => sum + x ** 2, 0) > 3);
  now = 750;
  const vowel = schedule("Map").mouthCues.find(c => c.id === PHONES.phones.indexOf("ae"));
  ctx.currentTime = 1 + (vowel.start + vowel.end) * 0.5;
  assert.ok(channel(m, { speech: actor }, "jawOpen") > 0.6);
  const end = sources[0].onended;
  actor.say("Bap");
  assert.equal(sources[0].stopped, true);
  assert.notDeepEqual(y.slice(1000, 2000), sources[1].buffer.getChannelData(0).slice(1000, 2000));
  end();
  assert.equal(actor.active, true);
  sources[1].onended();
  assert.equal(actor.active, false);
  actor.say("Quiet", { muted: true });
  assert.equal(sources.length, 2);
  assert.equal(actor.text, "Quiet");
});

test("only the explicit wire installs voice data, with or without a face", () => {
  const art = { model: url(fitted.bytes) };
  const page = "<!doctype html><body>Hello, speaker!</body>";
  const opts = { art, artInfo: { model: { face: { dialogue: true } } } };
  const full = gamePage(page, { ...opts, networks: { voice: JSON.stringify(voiceSettings()) } });
  assert.match(full, /window\.kitNetwork=/);
  assert.match(full, /Copyright \(C\) 1993-2015 Carnegie Mellon University/);
  assert.doesNotMatch(gamePage(page, opts), /nanoodle-voice|voicePlayer|CMUdict|worker-src/);
  assert.doesNotMatch(full, /speechSynthesis|SpeechSynthesisUtterance/);
  const plain = gamePage(page, { networks: { voice: JSON.stringify(voiceSettings()) } });
  assert.match(plain, /window\.kitNetwork=/);
  assert.doesNotMatch(plain, /nanoodle-3d|Math\.random/);
  assert.deepEqual(unpackGame(full), { html: page, art });
  assert.deepEqual(unpackGame(plain), { html: page, art: {} });
});
