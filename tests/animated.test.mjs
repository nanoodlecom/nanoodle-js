import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findChromium } from "../src/chromium.mjs";
import { animationKit } from "../src/animation-kit.mjs";
import { animationSettings } from "../src/animation-settings.mjs";
import { animationSource, checkedMoves } from "../src/animated.mjs";
import { bytesToDataUrl, dataUrlBytes } from "../src/media.mjs";
import { chatLimit } from "../src/makers.mjs";
import { materialize, wireIssue } from "../src/graph.mjs";
import { RUNNERS } from "../src/nodes.mjs";
import { stageKit } from "../src/stage-kit.mjs";
import { render3dMedia } from "../src/render3d.mjs";
import { unpackGlb } from "../src/gltf-scene.mjs";
import { readStackApng } from "../src/sprite-sequence.mjs";
import { decodePng } from "../src/local-media.mjs";
import { PNG_DATA_URL } from "./harness/mock-server.mjs";

process.env.NANOODLE_CHROME_NO_SANDBOX ??= "1";
globalThis.Image ??= class {};
globalThis.window = {};
stageKit();
const kit = window.kit3d, b = kit.build, anim = animationKit(kit);
delete globalThis.window;
const fox = readFileSync(new URL("./fixtures/fox/Fox.glb", import.meta.url));
const body = b.group({ name: "body" }, b.box([1, 2, .4], { color: "#ce7530" }, { at: [3, 1, 0] }));
const original = kit.write(body, { extras: { nanoodle: { code: "never load me" } },
  clips: { Motion: { seconds: 1, move: { body: (u) => ({ turn: 360 * u }) } } } }).bytes;
const glb = (bytes) => bytesToDataUrl(bytes, "model/gltf-binary");
const fields = { model: "mock", prompt: "Jump" };
const turn = (amount) => ({ turn: [[0, [0, 0, 0]], [1, [0, amount, 0]]] });
const diff = (move) => '--- a/motion.json\n+++ b/motion.json\n@@ -1,3 +1,3 @@\n {\n-  "move": {}\n+  "move": ' + JSON.stringify(move) + '\n }';
const job = (f = {}) => ({ id: "a", type: "animated", fields: { ...fields, ...f } });
const run = (f, ctx) => RUNNERS.animated(job(f), { mesh: glb(original) }, ctx);

test("the loop flag is explicit and known settings fail before a chat", () => {
  assert.deepEqual(animationSettings({}), { clip: "Motion", duration: 2, loop: true });
  for (const loop of ["false", false, 0, "off"]) assert.equal(animationSettings({ loop }).loop, false);
  for (const f of [{ duration: -1 }, { duration: 31 }, { clip: "a\nb" }, { loop: "maybe" }, { rounds: 1.5 }, { rounds: 7 }, { rounds: [] }, { duration: true }, { loop: [false] }])
    assert.throws(() => animationSettings(f), { code: "invalid-setting" });
  assert.throws(() => animationSettings({ prompt: "data:model/gltf-binary;base64,AAAA" }), { code: "invalid-input" });
  assert.equal(chatLimit({ type: "animated", rounds: 0 }), 1);
  assert.equal(chatLimit({ type: "animated", rounds: 2 }), 3);
  const file = unpackGlb(original);
  file.json.images = [{ uri: "https://example.invalid/a.png" }];
  assert.throws(() => animationSource(file), { code: "invalid-input" });
});

test("only a 3D output can feed mesh, only text can set motion, and pictures can guide it", () => {
  const { nodes } = materialize({ v: 1, nodes: [job(), { id: "b", type: "build3d", fields }], links: [] });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const wire = (from, to) => wireIssue({ from: { node: "b", port: from }, to: { node: "a", port: to } }, byId);
  for (const [from, to] of [["model", "mesh"], ["image", "image2"], ["report", "prompt"]]) assert.equal(wire(from, to), undefined);
  for (const [from, to] of [["model", "prompt"], ["image", "loop"], ["report", "mesh"]]) assert.equal(wire(from, to).code, "invalid-target-port");
});

test("a plan is numeric data for existing controls only", () => {
  const motion = { whole: turn(360) };
  assert.deepEqual(checkedMoves(JSON.stringify({ move: motion }), []), motion);
  for (const plan of [{ move: {} }, { move: motion, loop: false }, { move: { n42: turn(5) } },
    { move: { whole: { code: "move()" } } }, { move: { whole: { scale: [[0, [1, -1, 2]]] } } },
    { move: { whole: { at: [[0, [1, 2, 3]], [0, [1, 2, 4]]] } } }, { move: { whole: { turn: [[0, [0, "20", 3]]] } } }])
    assert.throws(() => checkedMoves(JSON.stringify(plan), []));
  assert.throws(() => checkedMoves('{"move":{},"move":' + JSON.stringify(motion) + "}", []), /only once/);
});

test("a rigged upload keeps its skin, original mesh bytes, textures and clips, and the new joint moves its surface", () => {
  const source = kit.model(fox), targets = anim.targets(source);
  const head = targets.find(({ name }) => name === "b_Head_05");
  assert.equal(head.kind, "joint");
  const bytes = anim.add(source, { clip: "Shake", loop: true, duration: 1, move: { [head.id]: turn(30) } });
  const result = kit.model(bytes);
  assert.ok(anim.movement(result) > 0);
  assert.deepEqual(result.json.animations.slice(1), source.json.animations);
  for (const key of ["nodes", "skins", "meshes", "textures", "materials", "images", "scenes"]) assert.deepEqual(result.json[key], source.json[key]);
  assert.deepEqual(result.bin.slice(0, source.bin.length), source.bin);
  assert.throws(() => anim.movement(kit.model(anim.add(source, { clip: "Still", duration: 2, loop: false, move: { [head.id]: turn(0) } }))), /No surface moved/);
});

test("a joint on a small detail counts even when the fast pose survey misses every vertex it controls", () => {
  const source = kit.model(fox);
  const tip = anim.targets(source).find(({ name }) => name === "b_Tail03_014");
  const result = kit.model(anim.add(source, { clip: "Flick", duration: 1, loop: false,
    move: { [tip.id]: { at: [[0, [0, 0, 0]], [1, [0, 10, 0]]] } } }));
  // Give the tip only the last triangle of the skinned primitive. The
  // rest of the mesh follows the root and does not move in this clip.
  const part = result.parts[0], joints = result.skins[result.nodes[part.node].skin].joints;
  const control = joints.indexOf(Number(tip.id.slice(1)));
  part.weights.fill(0);
  part.joints.fill(0);
  for (let i = 0; i < part.weights.length; i += 4) part.weights[i] = 1;
  for (const vertex of part.idx.slice(-3)) part.joints[vertex * 4] = control;
  assert.equal(anim.movement(result), 1);
  part.joints.fill(0);
  assert.throws(() => anim.movement(result), /No surface moved/);
});

test("a whole-model jump moves a skeleton once and keeps a skinned mesh at scene level", () => {
  const source = kit.model(fox);
  const mesh = source.json.nodes.findIndex((n) => n.skin != null);
  const edited = kit.model(anim.add(source, { clip: "Jump", loop: true, duration: 2, move: {
    whole: { at: [[0, [0, 0, 0]], [.5, [0, 70, 0]], [1, [0, 0, 0]]] },
  } }));
  assert.ok(edited.json.scenes[0].nodes.includes(mesh));
  assert.equal(edited.nodes[mesh].parent, -1);
  const height = (t) => kit.bounds(edited, { clip: "Jump", time: t, loop: false }).min[1];
  assert.ok(Math.abs(height(0) - source.min[1]) < .001);
  assert.ok(Math.abs(height(1) - height(0) - 70) < .001);
  assert.ok(Math.abs(height(2) - height(0)) < .001);
  assert.equal(anim.movement(edited), .5);
});

test("whole-model motion pivots around the footprint, keeps full turns and closes the seam", () => {
  const input = kit.model(original);
  const out = kit.model(anim.add(input, { clip: "Spin", duration: 2, loop: true, move: { whole: turn(360) } }));
  const sample = (time) => kit.pose(out, { clip: "Spin", time, loop: false })[0];
  assert.ok(Math.abs(sample(.5)[0]) < .001);
  assert.ok(Math.abs(sample(1)[0] + 1) < .001);
  assert.ok(Math.abs(kit.bounds(out, { clip: "Spin", time: 1 }).min[0] - 2.5) < .001);
  assert.ok(sample(0).every((x, i) => Math.abs(x - sample(2)[i]) < .0001));
  assert.ok(Math.abs(sample(.02)[2] + sample(1.98)[2]) < .001, "angular velocity matches at the seam");
  assert.deepEqual(out.json.nodes.slice(0, input.json.nodes.length), input.json.nodes);
  assert.deepEqual(out.json.asset, input.json.asset);
});

test("a scene sharing only some roots keeps its own contents and valid glTF roots", () => {
  const m = kit.model(original);
  const a = m.json.nodes.push({ name: "another", mesh: 0 }) - 1;
  const b = m.json.nodes.push({ name: "elsewhere", mesh: 0 }) - 1;
  m.json.scenes = [{ nodes: [0, a] }, { nodes: [0, b] }];
  const out = kit.model(anim.add(m, { clip: "Spin", duration: 2, loop: true, move: { whole: turn(360) } }));
  const { scenes, nodes, animations } = out.json;
  const [shared, own] = scenes[0].nodes;
  assert.deepEqual(scenes[1].nodes, [shared, b]);
  const children = new Set(nodes.flatMap((node) => node.children || []));
  for (const scene of scenes) assert.ok(scene.nodes.every((i) => !children.has(i)));
  assert.deepEqual(animations[0].channels.map((c) => c.target.node), [shared, own]);
  assert.deepEqual(animations[0].channels.map((c) => c.sampler), [0, 0]);
  assert.deepEqual(nodes[nodes[own].children[0]].children, [a]);
  assert.deepEqual(nodes[nodes[shared].children[0]].children, [0]);
  assert.deepEqual(m.json.scenes, [{ nodes: [0, a] }, { nodes: [0, b] }]);
});

test("an unnamed earlier clip stays selectable when its display label collides with the new name", () => {
  const m = kit.model(original);
  delete m.json.animations[0].name;
  const out = kit.model(anim.add(m, { clip: "clip2", duration: 2, loop: true, move: { whole: turn(360) } }));
  assert.deepEqual(out.clips.map((c) => c.name), ["clip2", "clip2 2"]);
  assert.equal(out.json.animations[1].name, undefined);
});

test("matrix-authored parts retain their rest transform when targeted, including a mirrored half turn", () => {
  for (const matrix of [
    [0, 2, 0, 0, -3, 0, 0, 0, 0, 0, 4, 0, 1, 2, 3, 1],
    [2, 0, 0, 0, 0, -3, 0, 0, 0, 0, 4, 0, 1, 2, 3, 1],
  ]) {
    const src = kit.model(original);
    Object.assign(src.nodes[1], { name: "Block", matrix });
    src.json.nodes[1] = { mesh: 0, matrix, name: "Block" };
    const part = anim.targets(src).find((p) => p.name === "Block");
    assert.equal(part.id, "n1");
    assert.deepEqual(part.pivot, [1, 2, 3]);
    const edited = kit.model(anim.add(src, { clip: "Tip", duration: 1.7, loop: false, move: { n1: turn(90) } }));
    assert.ok(kit.pose(edited)[1].every((v, i) => Math.abs(v - matrix[i]) < .00001));
    assert.equal(edited.json.nodes[1].matrix, undefined);
    assert.equal(src.json.nodes[1].matrix, matrix);
    assert.ok(anim.movement(edited) > 0);
  }
});

test("a quick gesture between nominal frames reaches its exact pose and returns", () => {
  const keys = [[0, [0, 0, 0]], [.015, [0, 0, 0]], [.025, [0, .12, 0]], [.035, [0, 0, 0]]];
  const m = kit.model(anim.add(kit.model(original), { clip: "Bounce", duration: .25, loop: true, move: { whole: { at: keys } } }));
  const times = Array.from(m.clips[0].tracks[0].times);
  const input = m.json.accessors[m.json.animations[0].samplers[0].input];
  assert.equal(input.count, times.length);
  assert.deepEqual(input.max, [times.at(-1)]);
  assert.ok(times.every((v, i) => i === 0 || times[i - 1] < v));
  const peak = anim.movement(m);
  assert.ok(Math.abs(peak - .025) < 1e-5);
  for (const loop of [true, false]) {
    const times = anim.sheetTimes(loop, peak);
    assert.equal(times[0], 0);
    assert.ok(times.includes(peak));
    assert.ok(times.every((t, i) => !i || t > times[i - 1]));
    assert.equal(times.at(-1) === 1, !loop);
  }
  assert.ok(m.clips[0].peaks.some((t) => Math.abs(t - .025) < 1e-5), "the camera samples the brief movement");
  assert.ok(Math.abs(kit.bounds(m, { clip: "Bounce", time: .025 * .25 }).min[1] - .12) < 1e-5);
});

test("two successive edits keep the first motion and rest pose, including with distinct clip names", () => {
  const m = kit.model(original);
  const bow = kit.model(anim.add(m, { clip: "Bow", duration: .7, loop: false, move: { whole: turn(45) } }));
  const jump = kit.model(anim.add(bow, { clip: "Bow 2", duration: 2, loop: true, move: { whole: { at: [[0, [0, 0, 0]], [.5, [0, 1, 0]]] } } }));
  assert.deepEqual(jump.clips.map((c) => c.name), ["Bow 2", "Bow", "Motion"]);
  assert.deepEqual(jump.json.animations.slice(1), bow.json.animations);
  for (const how of [{}, { clip: "Bow", time: .45 }, { clip: "Motion", time: .2 }])
    assert.deepEqual(kit.bounds(jump, how), kit.bounds(bow, how));
  assert.ok(Math.abs(kit.bounds(jump, { clip: "Bow 2", time: 1 }).min[1] - 1) < 1e-5);
});

test("Slice 3D includes the last pose only for a one-shot and exports its play count", async () => {
  for (const loop of [false, true]) {
    const model = glb(anim.add(kit.model(original), { clip: "Slide", loop, duration: 2,
      move: { whole: { at: [[0, [0, 0, 0]], [1, [4, 0, 0]]] } } }));
    const fields = { frames: 3, resolution: 24, slices: 16, palette: 0 };
    const { sheet, layout } = await RUNNERS["slice-3d"]({ type: "slice-3d", fields }, { model }, {});
    const { animation, bounds } = JSON.parse(layout);
    assert.equal(animation.clip, "Slide");
    assert.deepEqual(animation.times, loop ? [0, 2 / 3, 4 / 3] : [0, 1, 2]);
    const sequence = readStackApng(dataUrlBytes(sheet).bytes);
    assert.equal(sequence.loop, loop);
    if (!loop) {
      assert.equal(animation.loop, false);
      assert.equal(bounds.max[0], 7.5);
    }
  }
});

test("Patchling gets the pose reference after a picture of the model, never the model file", async () => {
  const look = "data:image/jpeg;base64,AAAA";
  const stop = new Error("pictured");
  let content;
  await assert.rejects(RUNNERS.animated(job(), { mesh: glb(original), image: PNG_DATA_URL }, {
    playGame: async () => ({ targets: [], size: [1, 1, 1], triangles: 3, clips: [], look }),
    chat: async (messages) => {
      content = messages.flatMap((m) => m.content);
      throw stop;
    },
  }), (error) => error === stop);
  assert.deepEqual(content.filter((part) => part.type === "image_url").map((part) => part.image_url.url), [look, PNG_DATA_URL]);
  assert.match(JSON.stringify(content), /pose references/);
  assert.doesNotMatch(JSON.stringify(content), /data:model|never load me/);
});

test("a rejected animation still needs the pose, a valid plan with a failed check needs only a correction", async () => {
  const look = "data:image/jpeg;base64,AAAA", calls = [];
  const info = { min: [-1, 0, 0], max: [1, 1, 1], size: [2, 1, 1], triangles: 3, look,
    targets: [{ id: "n1", name: "Body", parent: "whole", pivot: [0, 0, 0], kind: "mesh" }],
    clips: [{ name: "Bow", seconds: .75, loop: false }] };
  let checks = 0;
  const stop = new Error("done");
  await assert.rejects(RUNNERS.animated(job({ rounds: 2 }), { mesh: glb(original), image: PNG_DATA_URL }, {
    playGame: async (_html, method, args) => {
      if (method === "survey") return Array.isArray(args[0]) ? info : { image: { width: 50, height: 25 } };
      checks++;
      return { problem: "stood still" };
    },
    chat: async (messages) => {
      calls.push(messages.flatMap((m) => m.content));
      if (calls.length === 1) return diff({ unknown: turn(90) });
      if (calls.length === 2) return diff({ whole: turn(0) });
      throw stop;
    },
  }), (error) => error === stop);
  assert.equal(checks, 1);
  assert.deepEqual(calls.map((parts) => parts.filter((p) => p.type === "image_url").map((p) => p.image_url.url)),
    [[look, PNG_DATA_URL], [look, PNG_DATA_URL], []]);
  for (const parts of calls) {
    const text = JSON.stringify(parts);
    assert.match(text, /Rest bounds XYZ min \[-1,0,0\]/);
    assert.match(text, /Bow.*0\.75 s, once/);
    assert.match(text, /Reference 1: 50 × 25 px/);
    assert.doesNotMatch(text, /never load me|gltf-binary/);
  }
  assert.match(JSON.stringify(calls[2]), /stood still/);
  assert.doesNotMatch(JSON.stringify(calls[2]), /picture \d/);
});

test("a paid error, a stop, a missing browser or rejected plan never triggers an unrequested retry", async () => {
  const playGame = async (_page, method) => {
    assert.equal(method, "survey");
    return { targets: [], size: [1, 1, 1], triangles: 3, clips: [], look: "data:image/jpeg;base64,AAAA" };
  };
  let calls = 0;
  const provider = new Error("stopped by provider");
  await assert.rejects(run({}, { playGame, chat: async () => { calls++; throw provider; } }), (e) => e === provider);
  const stop = new AbortController();
  await assert.rejects(run({}, { playGame, signal: stop.signal, chat: async () => { calls++; stop.abort(provider); return "bad"; } }), (e) => e === provider);
  await assert.rejects(run({ rounds: 0 }, { playGame, chat: async () => { calls++; return diff({ whole: turn(30) }).replaceAll("motion.json", "other.json"); } }), /motion.json alone/);
  await assert.rejects(run({}, { playGame: async () => { throw provider; }, chat: () => assert.fail() }), /could not open/);
  assert.equal(calls, 3);
});

test("a moving subject stays in frame without the camera following it", { timeout: 120000 }, async (t) => {
  if (!(await findChromium())) return t.skip("no chromium discoverable");
  const model = glb(anim.add(kit.model(original), { clip: "Travel", duration: 2, loop: false,
    move: { whole: { at: [[0, [0, 0, 0]], [.025, [6, 0, 0]], [.04, [0, 0, 0]], [1, [1, 0, 0]]] } } }));
  const bounds = async (animTime) => {
    const { image } = await render3dMedia(model, { animClip: "Travel", width: 128, height: 192,
      background: "transparent", azimuth: 0, elevation: 0, animTime });
    const { rgba, w } = await decodePng(dataUrlBytes(image).bytes);
    let min = w, max = -1;
    for (let i = 0; i < rgba.length; i += 4) if (rgba[i + 3] >= 128) {
      const x = (i / 4) % w;
      min = Math.min(min, x);
      max = Math.max(max, x);
    }
    assert.ok(min > 0 && max < w - 1 && max - min > 4, "the whole subject is visible");
    return [min, max];
  };
  const start = await bounds(0), jump = await bounds(.05), end = await bounds(2);
  assert.ok(start[1] < 64 && jump[0] > 64);
  assert.ok(end[0] > start[0] && end[1] < 64);
});

test("a subsequent Build 3D extends the animated file and retains its clips instead of rerunning the old script", { timeout: 120000 }, async (t) => {
  if (!(await findChromium())) return t.skip("no chromium discoverable");
  const bow = anim.add(kit.model(original), { clip: "Bow", duration: 1, loop: false, move: { whole: turn(50) } });
  const plus = { id: "b", type: "build3d", fields: { ...fields, prompt: "Add a hat", rounds: 0 } };
  const calls = [];
  const result = await RUNNERS.build3d(plus, { mesh: glb(bow) }, {
    chat: async (messages) => {
      calls.push(JSON.stringify(messages));
      return '```js\nwindow.sculpture = { build({ base, box, group }) { return group({}, base(), box([1, .3, .4], { color:"#276e52" }, { name:"hat", at:[3,2,0] })); } };\n```';
    },
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /THE WIRED MODEL/);
  assert.match(calls[0], /Bow/);
  assert.doesNotMatch(calls[0], /never load me/);
  const out = kit.model(dataUrlBytes(result.model).bytes);
  assert.ok(out.names.includes("hat"));
  assert.deepEqual(out.clips.map((c) => [c.name, c.loop]), [["Bow", false], ["Motion", true]]);
  assert.ok(anim.movement(out) > 0);
});

test("a real Patchling repair adds a named one-shot, and Render 3D holds the exact last pose", { timeout: 120000 }, async (t) => {
  if (!(await findChromium())) return t.skip("no chromium discoverable");
  const log = [], stages = [];
  const out = await run({ loop: false, rounds: 1, duration: 1.25 }, {
    chat: async (messages, model) => {
      assert.equal(model, "mock");
      log.push(JSON.stringify(messages));
      return diff({ [log.length === 1 ? "n999" : "whole"]: turn(90) });
    },
    live: ({ stage }) => stages.push(stage),
  });
  assert.equal(log.length, 2);
  assert.match(log[1], /n999/);
  assert.match(log[0], /Play once/);
  assert.doesNotMatch(log[0], /data:model|never load me/);
  assert.ok(stages.includes("repair"));
  assert.match(out.report, /Motion 2, 1.25 s, plays once/);
  assert.match(out.image, /^data:image\/png/);
  assert.match(out.sheet, /^data:image\/jpeg/);
  const m = kit.model(dataUrlBytes(out.model).bytes);
  assert.deepEqual(m.clips.map((c) => [c.name, c.seconds, c.loop]), [["Motion 2", 1.25, false], ["Motion", 1, true]]);
  const at = (animTime) => render3dMedia(out.model, { animClip: "0", width: 128, height: 128, animTime }).then((r) => r.image);
  const start = await at(0), end = await at(1.25);
  assert.notEqual(start, end);
  assert.equal(await at(2.5), end);
});
