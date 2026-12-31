import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { gamePage } from "../src/game-kit.mjs";
import { NODE_TYPES } from "../src/graph.mjs";
import { SETTING_SPECS } from "../src/io-specs.mjs";
import { unpackGlb, xform } from "../src/gltf-scene.mjs";
import { stageKit } from "../src/stage-kit.mjs";
import * as patchling from "../src/patchling/index.js";
import { bind } from "../src/humanoid/bind.mjs";
import { clipSpec, checkFitFields, MOVE_LIST, MOVE_PACKS, moveOptions } from "../src/humanoid/catalog.mjs";
import { modelFile } from "../src/humanoid/file.mjs";
import { checkedFit, landmarks, NAMES, PARENTS, survey } from "../src/humanoid/fit.mjs";
import { FRAMES, generate } from "../src/humanoid/generate.mjs";
import { makeHumanoid } from "../src/humanoid/maker.mjs";
import { addMoves } from "../src/humanoid/motions.mjs";
import { glbURL } from "../src/humanoid/preview.mjs";
import { readRig } from "../src/humanoid/rig.mjs";

const asset = (name) => readFileSync(new URL("../conformance/cases/media/fixtures/" + name + ".glb", import.meta.url));
const standing = asset("standing"),
  rig = asset("standing-rig");
const { fit } = survey(modelFile(standing));
const line = (f) => JSON.stringify({ fit: f });
const edit = (f) => ["--- a/motion.json", "+++ b/motion.json", "@@ -1 +1 @@", '-{"fit":null}', "+" + line(f)].join("\n");
const kit = (() => {
  const before = globalThis.window;
  globalThis.window = {};
  try {
    stageKit();
    return window.kit3d;
  } finally {
    if (before) globalThis.window = before;
    else delete globalThis.window;
  }
})();
const change = (bytes, fn) => {
  const file = modelFile(bytes, bytes !== standing);
  fn(file.g);
  return file.finish();
};
const run = (moves, take = 1, speed = 1, data = rig) => addMoves(modelFile(data, true), moveOptions({ moves, take, speed }));

test("only Skeleton needs a provider and Moveset offers the same take choices as the editor", () => {
  for (const type of ["localskeleton", "moveset"]) {
    assert.equal(NODE_TYPES[type].local, true);
    assert.ok(!NODE_TYPES[type].network);
  }
  assert.equal(NODE_TYPES.skeleton.network, true);
  assert.ok(!NODE_TYPES.skeleton.local);
  const take = SETTING_SPECS.moveset.find((s) => s.f === "take");
  assert.equal(take.kind, "select");
  assert.deepEqual(take.options, [..."123456780"]);
});

test("Skeleton preserves the surface at rest, transforms the joints and drops stale source", () => {
  const ground = kit.model(standing);
  assert.equal(checkedFit(line(fit)).facing, fit.facing);
  for (const turn of ["+Z", "-X", "-Z", "+X"]) {
    const n = ["+Z", "+X", "-Z", "-X"].indexOf(turn);
    const inFile = change(standing, (g) => {
      g.scenes[0].nodes = [
        g.nodes.push({
          children: g.scenes[0].nodes,
          rotation: [0, Math.sin((n * Math.PI) / 4), 0, Math.cos((n * Math.PI) / 4)],
          translation: [-6, 9, 7],
          scale: [1.7, 1.7, 1.7],
        }) - 1,
      ];
    });
    const { bytes, pivots } = bind(modelFile(inFile), { ...fit, facing: turn });
    const file = modelFile(bytes, true),
      saved = readRig(file),
      model = kit.model(bytes);
    assert.equal(saved.ids.length, 19);
    assert.equal(saved.soles.length, 2);
    assert.equal(file.g.asset.extras?.nanoodle, undefined);
    const input = modelFile(inFile);
    for (const [i, { parts }] of file.pieces.entries()) {
      for (const [j, { pos, idx }] of parts.entries()) {
        assert.deepEqual(pos, input.pieces[i].parts[j].pos);
        assert.deepEqual(idx, input.pieces[i].parts[j].idx);
      }
    }
    assert.equal(model.triangles, ground.triangles);
    assert.ok(Math.abs(model.min[1]) < 1e-4);
    assert.ok(model.size.every((v, i) => Math.abs(v - 1.7 * ground.size[i]) < 1e-4));
    for (const [i, p] of pivots.entries()) assert.ok(p.every((v, k) => Math.abs(v - saved.pivots[i][k] * saved.height) < 1e-4));
    for (const { weights } of model.parts) {
      for (let i = 0; i < weights.length; i += 4)
        assert.ok(Math.abs(weights.subarray(i, i + 4).reduce((x, y) => x + y, 0) - 1) < 1e-6);
    }
  }
});

test("an imported standing mesh keeps its original binary data", () => {
  const input = change(standing, (g) => {
    g.asset.generator = "Imported";
    delete g.asset.extras;
  });
  const { bytes } = bind(modelFile(input), fit);
  const bin = unpackGlb(input).bin;
  assert.ok(Buffer.from(unpackGlb(bytes).bin).subarray(0, bin.length).equals(bin));
});

function workshopFigure(details = [], spread = 0) {
  const { box, group } = kit.build;
  const block = (x, y, z, w, h, d, round) => box([w, h, d], {}, { at: [x, y, z], round });
  const actor = group(
    { at: [4, 7, 8] },
    block(0, 60, 0, 24, 32, 16),
    block(0, 89, 0, 21, 22, 20),
    ...details,
    // The tiny scale makes even a nonzero cofactor vector shorter than 1e-7.
    box([40000, 40000, 20000], {}, { name: "Pin", at: [2, 64, 8], turn: [0, 0, 90], scale: [1e-4, 0.5e-4, 1e-4] }),
    ...[-1, 1].flatMap((s) => [
      block(9 * s, 2, 3, 12, 4, 20, 1.85),
      block(9 * s, 14, 0, 8, 22, 10),
      block(8 * s, 36, 0, 11, 26, 11),
      block((16 + spread * 0.5) * s, 66, 0, 9, 21, 11),
      block((18 + spread) * s, 47, 0, 8, 18, 9),
      block((19 + spread) * s, 34, 0, 8, 9, 10),
    ]),
  );
  return kit.write(actor, { clips: {}, extras: { nanoodle: { code: "Unused Build 3D source" } } }).bytes;
}

test("all faces of a small belt buckle share corner weights even when each has its own normals", () => {
  const buckle = kit.build.box([2.8, 1.2, 0.6], {}, { name: "Clasp", at: [0, 52, 8.5], round: 0 });
  const file = modelFile(workshopFigure([buckle], 12));
  const output = modelFile(bind(file, survey(file).fit).bytes, true);
  const { p, pos } = output.pieces.find(({ node }) => node.name === "Clasp").parts[0];
  const joints = output.read(p.attributes.JOINTS_0, "VEC4");
  const weights = output.read(p.attributes.WEIGHTS_0, "VEC4");
  const corners = new Map();
  assert.equal(pos.length, 24 * 3);
  for (let i = 0; i < 24; i++) {
    const key = pos.subarray(3 * i, 3 * i + 3).join();
    const data = [joints, weights].map((a) => a.slice(4 * i, 4 * i + 4));
    if (corners.has(key)) assert.deepEqual(data, corners.get(key));
    else corners.set(key, data);
  }
  assert.equal(corners.size, 8);
});

test("Build 3D solids share one skin while keeping their transforms, surface directions and materials", () => {
  const bytes = workshopFigure();
  const before = Uint8Array.from(bytes);
  const original = modelFile(bytes);
  const { fit: plan } = survey(original);
  const rigged = bind(modelFile(bytes), plan).bytes;
  assert.ok(before.every((v, i) => v === bytes[i]));
  const out = modelFile(rigged, true);
  // Positions and normals have dedicated views. Keep one copy of each.
  assert.equal(out.g.accessors.length, original.g.accessors.length + 1 + 2 * out.pieces.length);
  assert.equal(out.g.skins.length, 1);
  assert.equal(out.g.asset.extras?.nanoodle, undefined);
  assert.equal(out.pieces.length, original.pieces.length);
  for (const [i, { node, parts }] of out.pieces.entries()) {
    assert.equal(node.skin, 0);
    const src = original.pieces[i];
    assert.equal(node.name, src.node.name);
    for (const [j, { p, pos }] of parts.entries()) {
      const old = src.parts[j];
      assert.deepEqual(pos, old.pos);
      assert.equal(p.indices, old.p.indices);
      assert.deepEqual(out.read(p.indices, "SCALAR"), original.read(old.p.indices, "SCALAR"));
      assert.equal(p.attributes.POSITION, old.p.attributes.POSITION);
      assert.equal(p.attributes.NORMAL, old.p.attributes.NORMAL);
      assert.equal(p.material, old.p.material);
      assert.equal(p.attributes.TEXCOORD_0, old.p.attributes.TEXCOORD_0);
      if (node.name !== "Pin") continue;
      const a = original.read(old.p.attributes.NORMAL, "VEC3");
      const b = out.read(p.attributes.NORMAL, "VEC3");
      for (let k = 0; k < b.length; k += 3) {
        const expected = [-2 * a[k + 1], a[k], a[k + 2]];
        const length = Math.hypot(...expected);
        assert.ok(expected.every((x, q) => Math.abs(b[k + q] - x / length) < 1e-5));
      }
    }
  }
  assert.ok(out.pieces.some(({ node }) => node.name === "Pin"));
  assert.ok(Buffer.from(bind(modelFile(bytes), plan).bytes).equals(rigged));
  const expected = kit.model(bytes).size,
    after = kit.model(rigged);
  assert.ok(Math.abs(after.min[1]) < 1e-5);
  assert.ok(after.size.every((v, k) => Math.abs(v - expected[k]) < 1e-5));
  assert.deepEqual(run("Walk, Punch", 1, 1, rigged).names, ["Walk", "Punch"]);
});

test("mirrored Build 3D parts retain their original vertex attributes and inverse binds", () => {
  const raw = modelFile(workshopFigure());
  raw.g.nodes.find((n) => n.name === "Pin").scale[0] *= -1;
  const bytes = raw.finish();
  const file = modelFile(bytes);
  const ids = file.pieces.map(({ parts }) => parts[0].p.attributes.POSITION);
  const rigged = bind(file, survey(file).fit).bytes;
  assert.ok(Buffer.from(unpackGlb(rigged).bin).subarray(0, unpackGlb(bytes).bin.length).equals(unpackGlb(bytes).bin));
  const out = modelFile(rigged, true);
  assert.ok(out.g.skins.length > 1);
  assert.deepEqual(
    out.pieces.map(({ parts }) => parts[0].p.attributes.POSITION),
    ids,
  );
});

test("a repeated Build 3D mesh at two offsets keeps both sets of world positions", () => {
  const file = modelFile(workshopFigure());
  const pin = file.g.nodes.findIndex((n) => n.name === "Pin");
  const first = file.g.nodes[pin];
  const other = file.g.nodes.push({ ...first, name: "Clip", translation: [-2, 64, 8] }) - 1;
  file.g.nodes.find((n) => n.children?.includes(pin)).children.push(other);
  const input = modelFile(file.finish());
  const output = modelFile(bind(input, survey(input).fit).bytes, true);
  const position = (m, label) => m.pieces.find(({ node }) => node.name === label).parts[0].pos;
  assert.notDeepEqual(position(input, "Pin"), position(input, "Clip"));
  for (const name of ["Pin", "Clip"]) assert.deepEqual(position(output, name), position(input, name));
});

test("flat boots with rounded sides keep all four corners at floor level", () => {
  const file = modelFile(workshopFigure());
  const saved = readRig(modelFile(bind(file, survey(file).fit).bytes, true));
  for (const [i, points] of saved.soles.entries()) {
    const altitude = saved.pivots[10 + i * 7][1];
    const flat = points.filter((p) => Math.abs(p[1] + altitude) < 1e-6);
    assert.ok(flat.length >= 4, JSON.stringify(flat));
    const span = (k) => Math.max(...flat.map((p) => p[k])) - Math.min(...flat.map((p) => p[k]));
    assert.ok(Math.abs(span(0) - 0.083) < 1e-5);
    assert.ok(Math.abs(span(2) - 0.163) < 1e-5);
  }
});

test("the fit has exactly six numeric or axis fields and never accepts model code", () => {
  for (const f of [
    null,
    {},
    { ...fit, facing: "Y" },
    { ...fit, hips: "43" },
    { ...fit, neck: fit.shoulders },
    { ...fit, reach: Infinity },
    { ...fit, code: "run()" },
    { ...fit, hips: fit.shoulders },
    { ...fit, wrists: -2 },
  ])
    assert.throws(() => checkedFit(line(f)));
  assert.throws(() => checkedFit(line(fit).replace('{"fit":', '{"fit":0,"fit":')));
  for (const prompt of [1, ["text"], "data:text/plain,hello", "See this data:model/gltf-binary;base64,AAAA", "try blob:object"])
    assert.throws(() => checkFitFields({ prompt }), { code: "invalid-setting" });
});

test("input and saved rig errors are reported before trying to generate", () => {
  assert.throws(() => modelFile(standing, true), /Skeleton/);
  assert.throws(() => modelFile(rig), /static/);
  const wrongMagic = Buffer.from(standing);
  wrongMagic[0] = 0;
  assert.throws(() => modelFile(wrongMagic), /binary/);
  for (const bad of [
    (g) => (g.nodes[0].children = [0]),
    (g) => (g.buffers[0].uri = "other.bin"),
    (g) => (g.images = [{ uri: "outside.png" }]),
    (g) => (g.extensionsRequired = ["EXT_meshopt_compression"]),
    (g) => (g.bufferViews[0].byteOffset = 90000000),
    (g) => (g.skins = [null]),
    (g) => (g.nodes[0].children = 3),
    (g) => (g.nodes[0].scale = [1, 1e250, 1]),
    (g) => (g.accessors[g.meshes[0].primitives[0].attributes.POSITION].componentType = 5125),
    (g) => (g.accessors[g.meshes[0].primitives[0].attributes.POSITION].normalized = true),
    (g) => (g.accessors[0].count = 2 ** 40),
    (g) => (g.meshes[0].primitives[0].mode = 0),
    (g) => (g.accessors[g.meshes[0].primitives[0].indices].componentType = 5126),
  ])
    assert.throws(() => modelFile(change(standing, bad)), { code: "invalid-input" });
  for (const bad of [
    (g) => (g.skins[0].extras.height = 0),
    (g) => (g.nodes[9].translation = [0, 0, 0]),
    (g) => (g.skins[0].skeleton = 4),
    (g) => (g.skins[0].joints[10] = 0),
    (g) => (g.nodes[11].name = "toe"),
    (g) => (g.meshes[0].primitives[0].attributes.JOINTS_0 = null),
  ])
    assert.throws(() => run("Walk", 1, 1, change(rig, bad)), { code: "invalid-input" });
});

function host(bytes, answer) {
  const counters = { opened: 0, closed: 0, patched: 0, chats: 0, previews: 0 };
  const h = {
    file: async () => glbURL(bytes),
    progress() {},
    patchling: async () => {
      counters.patched++;
      return patchling;
    },
    chat: async (messages) => {
      counters.chats++;
      assert.ok(!JSON.stringify(messages).includes("model/gltf-binary"));
      assert.ok(!JSON.stringify(messages).includes("ignore the source"));
      assert.match(JSON.stringify(messages), /Measured candidate/);
      return answer(messages);
    },
    open: async () => {
      counters.opened++;
      return {
        play: async (html, kind) => {
          assert.equal(kind, "humanoid");
          // The host may query the kit as soon as the first script ends.
          // A large art object can delay a later script by several frames.
          const first = html.split("</script>")[0];
          assert.match(first, /window\.__kit = kit/);
          assert.match(first, /window\.__kit\.humanoid = async/);
          assert.match(first, /function stageKit/);
          counters.previews++;
          return { image: "data:image/png;base64,AAAA", sheet: "data:image/jpeg;base64,AAAA" };
        },
        close: async () => {
          counters.closed++;
        },
      };
    },
  };
  return { h, counters };
}

test("each fit uses a new Patchling plan, one chat and two local previews", async () => {
  const step = { type: "skeleton", ports: ["mesh"], model: "model", sees: true };
  let request = fit;
  const { h, counters } = host(standing, (messages) => {
    assert.match(JSON.stringify(messages), /image\/jpeg/);
    return edit(request);
  });
  for (const hips of [fit.hips, fit.hips - 2]) {
    request = { ...fit, hips };
    const { model } = await makeHumanoid(step, h);
    const { json } = unpackGlb(Buffer.from(model.split(",")[1], "base64"));
    assert.equal(Math.round(json.nodes[0].translation[1]), hips);
  }
  assert.deepEqual(counters, { opened: 2, closed: 2, patched: 2, chats: 2, previews: 4 });
});

test("Local Skeleton asks Patchling for one complete new edit per run and never uses the provider", async () => {
  const { h, counters } = host(standing);
  const plans = [];
  const load = h.patchling;
  h.patchling = async () => ({
    ...(await load()),
    async smartapply(diff, files, options) {
      assert.deepEqual(files, { "motion.json": '{"fit":null}' });
      assert.match(diff, /^--- a\/motion.json\n\+\+\+ b\/motion.json\n@@ /);
      const out = await patchling.smartapply(diff, files, options);
      plans.push(JSON.parse(out["motion.json"]).fit);
      return out;
    },
  });
  // A stale model field from a different card cannot enable remote fitting.
  const local = { type: "localskeleton", model: "some/provider", sees: true, ports: ["mesh"] };
  for (const [prompt, plan] of [
    ["", fit],
    ["lower wrists 2 points", { ...fit, wrists: fit.wrists - 2 }],
    ["neck=81, hips=48.25", { ...fit, neck: 81, hips: 48.25 }],
    ["reverse facing", { ...fit, facing: "-Z" }],
  ]) {
    const { model, report } = await makeHumanoid({ ...local, prompt }, h);
    assert.deepEqual(plans.at(-1), plan);
    assert.match(report, /Patchling fit from measurements/);
    assert.match(report, /Local Skeleton/);
    const rigged = modelFile(Buffer.from(model.split(",")[1], "base64"), true);
    assert.equal(rigged.g.skins[0].joints.length, 19);
  }
  assert.equal(plans.length, 4);
  assert.deepEqual(counters, { opened: 4, closed: 4, patched: 4, chats: 0, previews: 8 });
});

test("Local Skeleton refuses invalid or contradictory corrections before binding", async () => {
  const step = { type: "localskeleton", ports: ["mesh"] };
  const { h, counters } = host(standing);
  for (const prompt of [
    "wrists=99",
    "facing=right",
    "neck=81, neck=80",
    "neck=76 shoulders=77",
    "neck=..",
    "hips=40.005",
    "reach=",
    "hips=49 wrists=49 shoulders=77 neck=84 reach=15 facing=+Z",
  ]) {
    await assert.rejects(makeHumanoid({ ...step, prompt }, h), { code: "empty-result" }, prompt);
  }
  assert.deepEqual(counters, { opened: 8, closed: 8, patched: 8, chats: 0, previews: 8 });
});

test("Local Skeleton fails if Patchling refuses a diff, with no repair or provider request", async () => {
  const { h, counters } = host(standing);
  const load = h.patchling;
  h.patchling = async () => ({
    ...(await load()),
    smartapply() {
      throw Error("edit rejected");
    },
  });
  await assert.rejects(makeHumanoid({ type: "localskeleton", ports: ["mesh"] }, h), { code: "empty-result" });
  assert.deepEqual(counters, { opened: 1, closed: 1, patched: 1, chats: 0, previews: 1 });
});

test("Patchling sees the two views across the shins and decides which faces forward", async () => {
  const labels = ["+Z", "+X", "-Z", "-X"];
  for (let i = 0; i < labels.length; i++) {
    const angle = (Math.PI * (90 * i + 11)) / 360;
    const source = change(standing, (g) => {
      const root = g.nodes.push({ children: g.scenes[0].nodes, rotation: [0, Math.sin(angle), 0, Math.cos(angle)] });
      g.scenes[0].nodes = [root - 1];
    });
    const plan = survey(modelFile(source)).fit;
    assert.equal(plan.facing, labels[i]);
    const other = labels[(i + 2) % labels.length];
    const { h, counters } = host(source, (messages) => {
      const prompt = messages.at(-1).content.find((c) => c.type === "text").text;
      const views = i % 2 ? "2 (+X) and 4 (-X)" : "1 (+Z) and 3 (-Z)";
      assert.ok(prompt.includes(views), prompt);
      assert.ok(prompt.includes("toes suggest " + labels[i]));
      assert.ok(prompt.includes("Fitting notes: Use " + other));
      assert.ok(prompt.includes("--- a/motion.json and +++ b/motion.json"));
      return edit({ ...plan, facing: other });
    });
    const result = await makeHumanoid(
      { type: "skeleton", ports: ["mesh"], model: "model", sees: true, prompt: "Use " + other },
      h,
    );
    assert.ok(result.report.includes("Facing " + other + " → +Z"));
    const expected = bind(modelFile(source), { ...plan, facing: other });
    assert.equal(result.model, glbURL(expected.bytes));
    assert.equal(counters.chats, 1);
  }
});

test("a broken patch cannot cause a repair charge or silently use a guessed rig", async () => {
  const step = { type: "skeleton", ports: ["mesh"], model: "model", sees: false };
  for (const answer of ["not a diff", edit(fit).replaceAll("motion.json", "other.json"), edit({ ...fit, neck: 2 })]) {
    const { h, counters } = host(standing, () => answer);
    await assert.rejects(makeHumanoid(step, h), { code: "empty-result" });
    assert.deepEqual(counters, { opened: 1, closed: 1, patched: 1, chats: 1, previews: 1 });
  }
  const { h, counters } = host(rig, () => edit(fit));
  await assert.rejects(makeHumanoid(step, h), { code: "invalid-input" });
  assert.equal(counters.chats, 0);
  assert.equal(counters.opened, 0);
});

test("local choices combine packs, de-duplicate labels in order and reject bad settings", () => {
  assert.deepEqual(moveOptions({}).names, MOVE_LIST);
  assert.deepEqual(moveOptions({ moves: " wave,Travel, walk, WAVE " }).names, ["Wave", ...MOVE_PACKS.Travel]);
  for (const f of [
    { moves: "missing" },
    { moves: ["Walk"] },
    { take: -1 },
    { take: 1.5 },
    { take: 9 },
    { speed: 0.2 },
    { speed: 3.1 },
    { speed: Infinity },
  ])
    assert.throws(() => moveOptions(f), { code: "invalid-setting" });
});

test("a saved Skeleton file is enough to run Moveset, with no chat, credentials or Patchling", async () => {
  const { h, counters } = host(rig, () => {
    throw Error("unexpected");
  });
  const step = { type: "moveset", ports: ["mesh"], moves: "Walk, Kick", speed: 1.5, take: 3 };
  const out = await makeHumanoid(step, h);
  assert.deepEqual(Object.keys(out).sort(), ["image", "model", "report", "sheet"]);
  assert.deepEqual(counters, { opened: 1, closed: 1, patched: 0, chats: 0, previews: 1 });
  assert.equal(out.model, glbURL(run(step.moves, 3, 1.5).bytes));
  const signal = AbortSignal.abort();
  await assert.rejects(makeHumanoid(step, { ...h, signal }), { name: "AbortError" });
  assert.equal(counters.opened, 1);
});

test("a Stop click during a large Moveset can interrupt generation before the preview opens", async () => {
  const { h, counters } = host(rig, () => {
    throw Error("unexpected");
  });
  const controller = new AbortController();
  const reason = new Error("Stopped during generation");
  const step = { type: "moveset", ports: ["mesh"], moves: "All", take: 0 };
  const messages = [];
  let timer;
  h.progress = (text) => {
    messages.push(text);
    if (messages.length === 1) timer = setTimeout(() => controller.abort(reason), 0);
  };
  try {
    await assert.rejects(makeHumanoid(step, { ...h, signal: controller.signal }), (e) => e === reason);
    assert.match(messages[0], /192/);
    assert.equal(counters.opened, 0);
    assert.equal(counters.chats, 0);
    assert.equal(counters.patched, 0);
  } finally {
    clearTimeout(timer);
  }
});

test("batching work between UI updates leaves the generated GLB byte for byte identical", async () => {
  const { h } = host(rig, () => {
    throw Error("unexpected");
  });
  const completed = [];
  h.progress = (text) => {
    const match = text.match(/(\d+) of 32/);
    if (match) completed.push(Number(match[1]));
  };
  const moves = "Walk, Kick, Idle, Jump";
  const out = await makeHumanoid({ type: "moveset", ports: ["mesh"], moves, take: 0, speed: 0.7 }, h);
  assert.ok(completed.length >= 1);
  assert.ok(completed.every((value, i) => value > (completed[i - 1] ?? 0) && value < 32));
  assert.equal(out.model, glbURL(run(moves, 0, 0.7).bytes));
});

test("new clips keep existing tracks intact, assign unambiguous names and only retime with speed", () => {
  const a = run("Walk, Punch"),
    b = run("Walk", 1, 2, a.bytes);
  const before = kit.model(a.bytes),
    after = kit.model(b.bytes);
  assert.deepEqual(
    after.clips.map((c) => c.name),
    ["Walk 2", "Walk", "Punch"],
  );
  assert.deepEqual(after.clips.slice(1), before.clips);
  assert.equal(after.clips[0].seconds * 2, before.clips[0].seconds);
  assert.deepEqual(
    after.clips[0].tracks.map((t) => t.values),
    before.clips[0].tracks.map((t) => t.values),
  );
  assert.equal(after.clips[0].travel[2] > 0, true);
  assert.equal(after.clips[2].loop, false);
  assert.deepEqual(run("Walk, Punch").bytes, a.bytes);
  assert.throws(() => addMoves(modelFile(rig, true), moveOptions({}), AbortSignal.abort()), { name: "AbortError" });
});

test("individual takes keep the names and order, including when packs overlap", () => {
  const selected = "Jump@7, Starter, WALK@3, idle@5, Walk, jump@7, Walk@3";
  const expected = { Jump: 7, Walk: 3, Idle: 5 };
  const mixed = kit.model(run(selected, 2, 1.5).bytes);
  const names = ["Jump", ...MOVE_PACKS.Starter.filter((name) => name !== "Jump")];
  assert.deepEqual(mixed.clips.map((c) => c.name), names);
  assert.deepEqual(mixed.json.skins, kit.model(rig).json.skins);
  for (const [index, name] of names.entries()) {
    const take = expected[name] ?? 2;
    assert.equal(mixed.json.animations[index].extras.take, take);
    assert.deepEqual(mixed.clips[index], kit.model(run(name, take, 1.5).bytes).clips[0]);
  }
  const existing = run("Walk", 4);
  const next = kit.model(run("Walk@7", 1, 1, existing.bytes).bytes);
  assert.deepEqual(next.json.animations.map((a) => [a.name, a.extras.take]), [["Walk 2", 7], ["Walk", 4]]);
  assert.deepEqual(next.clips[1], kit.model(existing.bytes).clips[0]);
  assert.deepEqual(moveOptions({ moves: selected, take: 0 }, (key) => key !== "take").picks, expected);
  assert.deepEqual(moveOptions({ moves: selected, take: 0 }, (key) => key !== "moves").picks, {});
  for (const moves of ["All@3", "Walk@1, walk@3", "Walk@", "Walk @2", "Walk@ 1", "Walk@03", "Walk@1.0", "Walk@0", "Walk@9", "Walk@@3"])
    assert.throws(() => moveOptions({ moves }), { code: "invalid-setting" });
  assert.throws(() => moveOptions({ moves: selected, take: 0 }), { code: "invalid-setting" });
});

test("one run exports all eight takes with the same tracks and one copy of the rig", () => {
  const all = kit.model(run("All", "0", 1.5).bytes);
  assert.equal(all.clips.length, 192);
  for (const { travel } of all.clips) {
    if (travel)
      assert.deepEqual(
        travel,
        travel.map((x) => +x.toPrecision(8)),
      );
  }
  assert.deepEqual(all.json.skins, kit.model(rig).json.skins);
  assert.deepEqual(all.json.nodes, kit.model(rig).json.nodes);
  for (let i = 0; i < 8; ++i) {
    const one = kit.model(run("All", i + 1, 1.5).bytes);
    assert.deepEqual(
      all.clips.slice(i * 24, (i + 1) * 24),
      one.clips.map((c) => ({ ...c, name: i ? c.name + " " + (i + 1) : c.name })),
    );
    for (const a of all.json.animations.slice(i * 24, (i + 1) * 24)) assert.equal(a.extras.take, i + 1);
  }
  const prior = run("Walk", 5);
  const result = run("Walk, Kick", 0, 1, prior.bytes);
  const next = kit.model(result.bytes);
  assert.deepEqual(result.names.slice(-2), ["Walk 9", "Kick 8"]);
  assert.deepEqual(next.clips.at(-1), kit.model(prior.bytes).clips[0]);
});

test("Game keeps the blended boots above ground without stretching the limbs or changing a clip", () => {
  const model = kit.model(run("Recoil, Jab, Kick, Stagger, Jump, Dodge, Walk, Run").bytes);
  const H = model.size[1];
  const ids = model.skins[0].joints;
  const rest = ids.map((i) => Math.hypot(...model.nodes[i].t));
  const snapshot = structuredClone(model.clips);
  const check = (source, destination) => {
    const from = { clip: source, time: model.clips.find((c) => c.name === source).seconds };
    for (let frame = 0; frame <= 16; frame++) {
      const blend = frame / 16;
      const options = { clip: destination, time: blend / 7.4, from, blend };
      const world = kit.pose(model, options);
      const bottom = kit.bounds(model, options).min[1] / H;
      assert.ok(bottom > -0.002, source + " to " + destination + " at " + blend + " sank " + -bottom);
      for (let i = 1; i < ids.length; i++) {
        const a = world[ids[i]],
          b = world[ids[PARENTS[i]]];
        assert.ok(Math.abs(Math.hypot(a[12] - b[12], a[13] - b[13], a[14] - b[14]) - rest[i]) < 1e-6 * H);
      }
      if (frame === 0 || frame === 16) {
        const endpoint = kit.pose(model, frame ? { clip: destination, time: options.time } : from);
        for (const j of ids) assert.ok(world[j].every((v, i) => Math.abs(v - endpoint[j][i]) < 1e-6 * H));
      }
    }
  };
  check("Recoil", "Kick");
  check("Recoil", "Jab");
  check("Stagger", "Jump");
  check("Dodge", "Recoil");
  check("Run", "Walk");
  assert.deepEqual(model.clips, snapshot);
});

test("An exported Game can blend a bent elbow through a half turn offline", () => {
  const shared = run("Limp, Throw", 6).bytes;
  const html = gamePage("<canvas id=game></canvas>", { art: { model: glbURL(shared) } });
  const script = html.match(/<script id="nanoodle-3d">([\s\S]+?)<\/script>/)[1];
  const window = {};
  runInNewContext(script, { window, TextDecoder, atob });
  const player = window.kit3d;
  const sample = player.model(shared);
  const direct = kit.model(shared);
  const from = { clip: "Limp", time: sample.clips[0].seconds / 2 };
  let last = null;
  for (let i = 0; i <= 12; i++) {
    const blend = i / 12;
    const options = { clip: "Throw", time: blend / 7.4, from, blend };
    const right = sample.skins[0].joints[14];
    const hand = Array.from(player.pose(sample, options)[right].slice(12, 15));
    assert.deepEqual(hand, kit.pose(direct, options)[right].slice(12, 15));
    if (last) {
      const distance = Math.hypot(...hand.map((x, k) => x - last[k]));
      assert.ok(distance < sample.size[1] * 0.1, "wrist jumped at frame " + i);
    }
    last = hand;
  }
});

test("a punch interrupted by a dodge keeps the glove clear of a broad chest", () => {
  const file = modelFile(asset("standing-gloves"));
  const { bytes } = bind(file, survey(file).fit);
  const { bounds, ids, height } = readRig(modelFile(bytes, true));
  const model = kit.model(run("Punch, Dodge", 0, 1, bytes).bytes);
  const from = { clip: "Punch 4", time: 0.24146 };
  const torso = bounds.body.filter((b) => b.bone < 4);
  let last,
    gap = Infinity;
  for (let i = 0; i <= 96; i++) {
    const blend = i / 96;
    const world = kit.pose(model, { from, clip: "Dodge 7", time: blend * 0.240095, blend });
    const hand = world[ids[7]].slice(12, 15);
    const distance = (a, b) => Math.hypot(...a.map((v, k) => v - b[k])) / height;
    if (last) assert.ok(distance(hand, last) < 0.014, "wrist jumped at " + i);
    last = hand;
    // Endpoints are the source and destination poses. Check clearance
    // where the forearm crosses the vest in the interior of the blend.
    if (i < 15 || i > 81) continue;
    const point = ({ bone, c }) => xform(world[ids[bone]], ...c.map((v) => v * height));
    for (const a of bounds.arms[0]) {
      const center = point(a);
      for (const b of torso) gap = Math.min(gap, distance(center, point(b)) - a.r - b.r);
    }
  }
  assert.ok(Number.isFinite(gap) && gap > 0.01, "glove clearance " + gap);
});

test("Game can interrupt a dodge mid-stride and enter an already playing crouch", () => {
  const model = kit.model(run("Dodge, Duck, Bow", 7).bytes);
  const ids = model.skins[0].joints;
  const H = model.size[1];
  for (const [first, second, time, offset, duration] of [
    ["Dodge", "Duck", 0.345, 0.55, 0.255],
    ["Bow", "Dodge", 1, 0.66, 0.12],
    ["Duck", "Dodge", 0.71, 0.2, 0.23],
  ]) {
    const from = { clip: first, time };
    const firstPose = kit.pose(model, from);
    const lastPose = kit.pose(model, { clip: second, time: offset + duration });
    let last;
    for (let i = 0; i <= 48; i++) {
      const blend = i / 48;
      const world = kit.pose(model, { from, clip: second, time: offset + blend * duration, blend });
      for (const j of [6, 7, 13, 14]) {
        const id = ids[j];
        const point = world[id].slice(12, 15);
        const distance = (pose) => Math.hypot(...point.map((v, k) => v - pose[id][12 + k])) / H;
        if (last) assert.ok(distance(last) < 0.035, first + " to " + second + " at " + i + " moved " + distance(last));
        if (i === 0 || i === 48) assert.ok(distance(i === 0 ? firstPose : lastPose) < 1e-6);
      }
      last = world;
    }
  }
});

test("Blending duplicate poses does not add a gesture, even on a restored model", () => {
  const model = structuredClone(kit.model(run("Walk, Dodge, Throw").bytes));
  for (const c of model.clips) {
    const options = { clip: c.name, time: 0.27 * c.seconds };
    const a = kit.pose(model, options);
    const b = kit.pose(model, { ...options, from: options, blend: 0.5 });
    for (const i of model.skins[0].joints) {
      for (let q = 0; q < 12; q++) assert.ok(Math.abs(a[i][q] - b[i][q]) < 1e-6, "unexpected turn in " + c.name);
    }
  }
});

test("Game preserves the original interpolation for an ordinary or mixed pair of animations", () => {
  const model = kit.model(run("Recoil, Kick").bytes);
  const from = { clip: "Recoil", time: model.clips[0].seconds };
  const start = kit.pose(model, from)[0][13];
  const end = kit.pose(model, { clip: "Kick", time: 0.06 })[0][13];
  const options = { clip: "Kick", time: 0.06, from, blend: 0.5 };
  const raw = (start + end) / 2;
  assert.ok(kit.pose(model, options)[0][13] > raw + model.size[1] * 0.04);
  for (const index of [0, 1]) {
    const copy = structuredClone(model);
    delete copy.clips[index].moveset;
    assert.equal(kit.pose(copy, options)[0][13], raw);
  }
  delete model.json.skins[0].extras;
  assert.equal(kit.pose(model, options)[0][13], raw);
});

test("a blocky standing character keeps its wrists clear of the body without shortening punches", () => {
  const model = kit.model(run("Idle, Walk, Duck, Dodge, Punch, Jab").bytes);
  const joints = model.skins[0].joints;
  const h = model.size[1];
  for (const clip of model.clips) {
    let closest = Infinity,
      reach = 0;
    for (let i = 0; i <= 62; i++) {
      const pose = kit.pose(model, { clip: clip.name, time: (clip.seconds * i) / 62, loop: false });
      const at = (name) => pose[joints[NAMES.indexOf(name)]];
      // Check the guard against the head and the low swing against
      // the belt. Include positions interpolated by the real player.
      for (const hand of [at("LeftHand"), at("RightHand")]) {
        const center = at(clip.name === "Idle" || clip.name === "Walk" ? "Hips" : "Head");
        closest = Math.min(closest, Math.hypot(hand[12] - center[12], hand[13] - center[13], hand[14] - center[14]) / h);
      }
      reach = Math.max(reach, at("RightHand")[14] / h);
    }
    if (clip.name === "Idle" || clip.name === "Walk") assert.ok(closest > 0.125, clip.name + " belt clearance " + closest);
    if (clip.name === "Duck" || clip.name === "Dodge") assert.ok(closest > 0.098, clip.name + " head clearance " + closest);
    if (clip.name === "Punch" || clip.name === "Jab") assert.ok(reach > 0.3, clip.name + " reach " + reach);
  }
});

test("all particle rows yield distinct finite poses in Game, rigid bone lengths and seamless loops", () => {
  const seen = new Set();
  for (let take = 1; take <= 8; take++) {
    const result = run("All", take);
    const model = kit.model(result.bytes);
    assert.deepEqual(
      model.clips.map((c) => c.name),
      MOVE_LIST,
    );
    for (const c of model.clips) {
      const input = generate(c.name, take);
      assert.equal(input.length, FRAMES * 18 * 3);
      const code = Buffer.from(input.buffer).toString("base64");
      assert.equal(seen.has(code), false, c.name + " " + take);
      seen.add(code);
      assert.equal(c.loop, clipSpec(c.name).loop);
      assert.equal(c.tracks.length, 1 + NAMES.length);
      const rest = model.nodes.map((n) => Math.hypot(...n.t));
      for (const t of c.tracks) {
        assert.ok(t.values.every(Number.isFinite));
        if (c.loop) assert.deepEqual(t.values.slice(0, t.w), t.values.slice(-t.w));
        for (let i = 0; t.w === 4 && i < t.values.length; i += 4)
          assert.ok(Math.abs(1 - Math.hypot(...t.values.subarray(i, i + 4))) < 1e-5);
      }
      for (const fraction of [0, 0.2, 0.5, 0.73, 1]) {
        const pose = kit.pose(model, { clip: c.name, time: fraction * c.seconds });
        for (let j = 1; j < NAMES.length; j++) {
          const length = Math.hypot(...[12, 13, 14].map((k) => pose[j][k] - pose[PARENTS[j]][k]));
          assert.ok(Math.abs(rest[j] - length) < 1e-4);
        }
      }
      if (["Walk", "Run", "Sneak", "Limp"].includes(c.name)) assert.ok(c.travel[2] > 0, c.name);
      if (c.name === "Sidestep") assert.ok(c.travel[0] > 0, c.name);
      if (c.name === "Backpedal") assert.ok(c.travel[2] < 0, c.name);
    }
  }
});

test("wide boots stay apart at the keys and halfway through each sidestep interval", () => {
  const { soles, ids, height } = readRig(modelFile(rig, true));
  const model = kit.model(run("Sidestep", 0).bytes);
  const intervals = 2 * (FRAMES - 1);
  for (const { name, seconds, travel } of model.clips) {
    assert.ok(travel[0] > 0.09 * height, name + " must still move sideways");
    for (let i = 0; i <= intervals; i++) {
      const pose = kit.pose(model, { clip: name, time: (seconds * i) / intervals, loop: false });
      const [left, right] = soles.map((points, k) =>
        points.map((point) => xform(pose[ids[k ? 17 : 10]], ...point.map((v) => v * height), false)[0]),
      );
      const gap = (Math.min(...left) - Math.max(...right)) / height;
      assert.ok(gap > 0.01, name + " clearance at sample " + i + " was " + gap);
    }
  }
});

test("walking cycles lift the free boot and keep stance contacts steady at Game speed", () => {
  const { soles, ids, height } = readRig(modelFile(rig, true));
  const model = kit.model(run("Walk, Sneak, Backpedal, Limp, Sidestep", 0).bytes);
  let speed = 0,
    count = 0,
    intervals = 0;
  for (const { name, seconds, travel } of model.clips) {
    const steps = FRAMES - 1;
    const above = [0, 0];
    let last;
    for (let i = 0; i <= steps; i++) {
      const pose = kit.pose(model, { clip: name, time: (seconds * i) / steps, loop: false });
      const now = soles.map((points, j) => points.map((p) => xform(pose[ids[j ? 17 : 10]], ...p.map((v) => v * height), false)));
      if (last)
        for (let j = 0; j < 2; j++) {
          intervals++;
          // Follow the same shoe vertex at both ends. Leave out the swing phase.
          const gaps = now[j].map((p, k) => Math.max(Math.abs(p[1]), Math.abs(last[j][k][1])) / height);
          const gap = Math.min(...gaps);
          if (gap > 0.01) {
            above[j]++;
            continue;
          }
          const k = gaps.indexOf(gap);
          const delta = now[j][k].map((v, d) => (v - last[j][k][d]) * steps + travel[d]);
          speed += Math.hypot(delta[0], delta[2]) / (height * seconds);
          count++;
        }
      last = now;
    }
    assert.ok(
      above.every((n) => n > 2),
      name + " must lift each foot",
    );
  }
  assert.ok(count > intervals * 0.4 && count < intervals * 0.73, count + " near-ground samples in " + intervals);
  assert.ok(speed / count < 0.075, "mean drift in body heights per second " + speed / count);
});

test("whole-character animation pivots are allowed when they cancel at rest", () => {
  function wrapped(value) {
    return change(rig, (g) => {
      const inner = g.nodes.push({ translation: [0, 0, -0.05], children: [0] }) - 1;
      g.scenes[0].nodes[0] = g.nodes.push({ translation: [0, 0, value], children: [inner] }) - 1;
    });
  }
  const bytes = run("Walk", 1, 1, wrapped(0.05)).bytes;
  assert.deepEqual(kit.model(bytes).clips, kit.model(run("Walk").bytes).clips);
  assert.throws(() => run("Walk", 1, 1, wrapped(0.08)), { code: "invalid-input" });
});
test("a diagonal stance still yields an upright, centered character facing +Z", () => {
  for (const angle of [-159, -90, -75, -47, -18, 21, 42, 74, 113, 177]) {
    const a = (angle * Math.PI) / 360;
    const source = change(standing, (g) => {
      const root = g.nodes.push({
        children: g.scenes[0].nodes,
        rotation: [0, Math.sin(a), 0, Math.cos(a)],
        translation: [3, -2, 1],
        scale: [1.4, 1.4, 1.4],
      });
      g.scenes[0].nodes = [root - 1];
    });
    const file = modelFile(source);
    const { fit: plan, yaw } = survey(file);
    const facing = ["+Z", "+X", "-Z", "-X"].indexOf(plan.facing) * 90 + yaw;
    assert.ok(Math.abs(((facing - angle + 900) % 360) - 180) <= 6, "facing at " + angle);
    const saved = bind(file, plan);
    const { pivots } = readRig(modelFile(saved.bytes, true));
    assert.ok(pivots[10][0] > 0 && pivots[17][0] < 0);
    assert.ok(Math.abs(pivots[10][2] - pivots[17][2]) < 0.015);
    assert.ok(pivots[11][2] > pivots[10][2]);
    const { min, size } = kit.model(saved.bytes);
    assert.ok(Math.abs(min[1]) < 1e-4 && Math.abs(size[1] - 140) < 1e-3);
  }
});

test("a hanging glove stays on its own arm all the way past the cuff", () => {
  const box = (x, y, z, w, h, d) => kit.build.box([w, h, d], {}, { at: [x, y, z] });
  const figure = kit.build.group(
    {},
    box(0, 60, 0, 20, 32, 12),
    box(0, 87, 0, 25, 26, 21),
    ...[1, -1].flatMap((s) => [
      box(6 * s, 34, 0, 8, 24, 10),
      box(6 * s, 14, 0, 8, 22, 10),
      box(6 * s, 3, 4, 9, 6, 19),
      box(15 * s, 70, 0, 14, 8, 8),
      box(20 * s, 60, 0, 8, 12, 8),
      box(20 * s, 48, 0, 8, 12, 8),
      box(20 * s, 38, 0, 8, 8, 8),
      box(20 * s, 30, 0, 8, 8, 8),
    ]),
  );
  const file = modelFile(kit.write(figure).bytes);
  const { bytes } = bind(file, { facing: "+Z", hips: 45, shoulders: 71, neck: 78, wrists: 42, reach: 20 });
  const { parts } = kit.model(bytes);
  // Each box has separate face vertices. The glove touches the cuff
  // across a material seam, and ends at 26% of the figure's height.
  for (const [k, start] of [
    [2, 5],
    [10, 12],
  ]) {
    const check = ({ joints, weights }, begin, end) => {
      for (let i = 0; i < joints.length; i++) if (weights[i]) assert.ok(joints[i] >= begin && joints[i] <= end, NAMES[joints[i]]);
    };
    check(parts[k + 2], start + 3, start + 6);
    check(parts[k + 7], start, start + 2);
  }
});

test("a palm wider than both the fingers and sleeve moves the proposed wrist up", () => {
  const box = (x, y, z, w, h, d) => kit.build.box([w, h, d], {}, { at: [x, y, z] });
  const model = kit.build.group(
    {},
    box(0, 58, 0, 20, 36, 12),
    box(0, 87, 0, 25, 26, 21),
    ...[1, -1].flatMap((s) => [
      box(6 * s, 34, 0, 8, 24, 10),
      box(6 * s, 14, 0, 8, 22, 10),
      box(6 * s, 3, 4, 9, 6, 19),
      box(15 * s, 70, 0, 14, 8, 8),
      box(21 * s, 54, 0, 6, 24, 8),
      box(21 * s, 39, 0, 10, 6, 8),
      box(21 * s, 31, 0, 5, 10, 8),
    ]),
  );
  const { fit } = survey(modelFile(kit.write(model).bytes));
  assert.ok(Math.abs(fit.wrists - 42) <= 1, JSON.stringify(fit));
  assert.ok(Math.abs(fit.reach - 21) < 1);
});

test("foreground hands and horizontal arms need different measurements", () => {
  const block = (x, y, z, w, h, d) => kit.build.box([w, h, d], {}, { at: [x, y, z] });
  for (const horizontal of [false, true]) {
    const figure = kit.build.group(
      {},
      block(0, 60, 0, 18, 32, 12),
      block(0, 87, 0, 21, 26, 19),
      ...[1, -1].flatMap((s) => [
        block(5 * s, 36, 0, 7, 22, 10),
        block(5 * s, 15, 0, 7, 22, 10),
        block(5 * s, 3, 4, 8, 6, 19),
        block(11 * s, 73, 0, 7, 7, 10),
        ...(horizontal
          ? [block(28 * s, 73, 0, 32, 6, 7), block(47 * s, 73, 0, 8, 6, 8)]
          : [block(11 * s, 61, 9, 5, 25, 6), block(11 * s, 45, 9, 5, 8, 6)]),
      ]),
    );
    const file = modelFile(kit.write(figure).bytes);
    const { fit: plan } = survey(file);
    const { bytes } = bind(file, plan);
    const { pivots } = readRig(modelFile(bytes, true));
    if (horizontal) {
      assert.ok(plan.wrists > 65 && plan.reach > 40);
    } else {
      assert.ok(plan.wrists < 52 && plan.reach < 15);
      assert.ok(pivots[7][2] > 0.06 && pivots[14][2] > 0.06);
    }
    assert.deepEqual(run("Punch", 1, 1, bytes).names, ["Punch"]);
  }
});

test("a zero tangent on a generated surface is repaired without touching its source bytes", () => {
  const f = modelFile(standing),
    p = f.g.meshes[0].primitives[0];
  const n = f.g.accessors[p.attributes.POSITION].count;
  const a = new Float32Array(4 * n);
  for (let i = 1; i < n; i++) a.set([1, 0, 0, -1], i * 4);
  p.attributes.TANGENT = f.append(a, "VEC4", {}, 34962);
  const input = f.finish();
  const { bytes, tangentFixes } = bind(modelFile(input), fit);
  assert.equal(tangentFixes, 1);
  const result = modelFile(bytes, true),
    attrs = result.g.meshes[0].primitives[0].attributes;
  const t = result.read(attrs.TANGENT, "VEC4"),
    normal = result.read(attrs.NORMAL, "VEC3");
  assert.ok(Math.abs(Math.hypot(...t.slice(0, 3)) - 1) < 1e-5);
  assert.ok(Math.abs(normal[0] * t[0] + normal[1] * t[1] + normal[2] * t[2]) < 1e-5);
  assert.deepEqual(t.slice(4), a.slice(4));
  assert.deepEqual(unpackGlb(bytes).bin.slice(0, unpackGlb(input).bin.length), unpackGlb(input).bin);
});

test("Game can pick a clip from a large Moveset without receiving the same timings eight times", async () => {
  const { make } = await import("../src/makers.mjs");
  const clips = Array.from({ length: 8 }, (_, i) =>
    MOVE_LIST.map((label) => ({
      name: label + (i ? " " + (i + 1) : ""),
      moveset: true,
      seconds: clipSpec(label).seconds,
      loop: clipSpec(label).loop,
      ...(label === "Run" && { travel: [0, 0, 1.3] }),
    })),
  ).flat();
  clips.push({ name: "Look 9", seconds: 3.2 }, { name: "Jump 10", moveset: true, seconds: 0.9, loop: false });
  const inspect = async (list) => {
    let request,
      closed = false;
    const model = { size: [1, 2, 1], floor: 0, triangles: 500, parts: [], clips: list };
    const h = {
      file: async () => glbURL(rig),
      progress() {},
      live() {},
      open: async () => ({
        play: async (_html, kind) => {
          assert.equal(kind, "survey");
          return { models: { model } };
        },
        close: async () => {
          closed = true;
        },
      }),
      chat: async (messages) => {
        if (list.some((c) => c.moveset)) {
          assert.match(messages[0].content, /Check displacement in metres/);
          assert.ok(messages[0].content.includes("k.view(960,540,{antialias:false})"));
          assert.doesNotMatch(messages[0].content, /x < 400/);
        } else {
          assert.doesNotMatch(messages[0].content, /Check displacement in metres/);
        }
        request = messages.at(-1).content;
        throw Error("Read the game brief");
      },
    };
    await assert.rejects(
      make({ type: "game", ports: ["mesh"], model: "test", prompt: "Run", sees: false, rounds: 0 }, h),
      /Read the game brief/,
    );
    assert.equal(closed, true);
    assert.ok(!request.includes("model/gltf-binary"));
    return request;
  };
  const brief = await inspect(clips);
  assert.ok(brief.includes("Choose only the clips"));
  assert.ok(brief.includes('"Run" (0.71 s, loop, travel [0,0,1.3], suffixes 2/3/4/5/6/7/8)'));
  assert.ok(brief.includes('"Jump" (1.15 s, once, suffixes 2/3/4/5/6/7/8/10)'));
  assert.ok(!brief.includes('"Walk 8"'));
  assert.ok(brief.includes('"Look 9" (3.2 s)'));
  const small = await inspect(clips.slice(0, 26));
  assert.ok(small.includes('"Walk 2" (1.08 s, loop)'));
  assert.ok(!small.includes("suffixes"));
  const other = await inspect([{ name: "Jump", seconds: 1 }]);
  assert.ok(!other.includes("Moveset"));
});
test("the arms end below the collar and the wrists stay down beside a belt pouch", () => {
  const { fit, armGaps } = survey(modelFile(asset("standing-collar")));
  assert.ok(armGaps);
  assert.deepEqual(fit, { facing: "+Z", hips: 36, shoulders: 58, neck: 65, wrists: 34, reach: 19 });
});

test("a deep armpit on a broad character does not drag the shoulder down to the bottom of the sleeve", () => {
  const file = modelFile(asset("standing-broad"));
  const { fit: plan } = survey(file);
  assert.ok(plan.shoulders >= 56 && plan.shoulders <= 59, JSON.stringify(plan));
  assert.ok(plan.wrists >= 34 && plan.wrists <= 37);
  const { pivots, bounds } = readRig(modelFile(bind(file, plan).bytes, true));
  assert.ok(bounds.broad);
  assert.equal(readRig(modelFile(rig, true)).bounds.broad, false);
  assert.ok(Math.abs(pivots[5][1] - plan.shoulders / 100) < 1e-5);
});

test("long gloves stay on the hands even when the sleeves meet the vest below the elbows", () => {
  const file = modelFile(asset("standing-gloves"));
  const { fit: plan } = survey(file);
  assert.equal(plan.shoulders, 67);
  assert.equal(plan.wrists, 38);
  const { local } = landmarks(file, plan);
  const { bytes } = bind(file, plan);
  const { pivots, bounds } = readRig(modelFile(bytes, true));
  // One elbow is farther back. The fingers must all follow the hand,
  // even though they are level with the knees.
  assert.ok(pivots[6][2] - pivots[13][2] > 0.05);
  const tips = [0, 0];
  for (const { pos, joints, weights } of kit.model(bytes).parts) {
    for (let i = 0; i < pos.length / 3; i++) {
      const [x, y] = local(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
      if (Math.abs(x) < 0.238 || y > 0.268 || y < 0.197) continue;
      const side = x > 0 ? 0 : 1;
      let grip = 0;
      for (let j = 4 * i; j < 4 * i + 4; j++) if (joints[j] === 7 + 7 * side) grip += weights[j];
      assert.ok(grip > 0.95, String(grip));
      tips[side]++;
    }
  }
  assert.ok(tips.every((n) => n >= 15));
  for (const boot of [10, 17]) assert.ok(bounds.body.some((b) => b.bone === boot && b.c[2] > 0 && b.r > 0));
  assert.deepEqual(run("Bow", 4, 1, bytes).names, ["Bow"]);
});

test("separate cuffs leave the trousers on the hips and the shared seam follows the pelvis", () => {
  const file = modelFile(asset("standing-trousers"));
  const { fit: plan } = survey(file);
  const { local } = landmarks(file, plan);
  const { bytes } = bind(file, plan);
  let trousers = 0,
    gloves = 0,
    seam = 0;
  for (const { pos, joints, weights } of kit.model(bytes).parts) {
    for (let i = 0; i < pos.length / 3; i++) {
      const [x, y] = local(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
      if (y < 0.41 || y > 0.515) continue;
      let arms = 0,
        hips = 0;
      for (let j = 4 * i; j < 4 * i + 4; j++) {
        if ([5, 6, 7, 12, 13, 14].includes(joints[j])) arms += weights[j];
        if (joints[j] === 0) hips += weights[j];
      }
      if (Math.abs(x) < 0.136) {
        assert.ok(arms < 0.05, "trouser arm weight " + arms);
        trousers++;
      } else if (Math.abs(x) > 0.148 && y > 0.42 && y < 0.48) {
        assert.ok(arms > 0.95, "glove arm weight " + arms);
        gloves++;
      }
      // The fabric joining the thighs should stay near the pelvis as
      // the legs spread. Binding it to either leg stretches the seam.
      if (Math.abs(x) < 0.016 && y > 0.425 && y < 0.455) {
        assert.ok(hips > 0.65, "shared seam weight " + hips);
        seam++;
      }
    }
  }
  assert.ok(trousers > 40 && gloves >= 4 && seam >= 4, [trousers, gloves, seam].join(", "));
});

test("long triangles across the thigh share hip weight without spreading it down to the boots", () => {
  const file = modelFile(asset("standing-gloves"));
  const { fit: plan } = survey(file);
  const { local, pts } = landmarks(file, plan);
  const { bytes } = bind(file, plan);
  let edges = 0,
    soles = 0;
  for (const { pos, joints, weights, idx } of kit.model(bytes).parts) {
    const hip = [];
    for (let i = 0; i < pos.length / 3; i++) {
      const [x, y] = local(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
      let w = 0;
      for (let j = 4 * i; j < 4 * i + 4; j++) if (joints[j] === 0) w += weights[j];
      if (y < 0.05) {
        assert.equal(w, 0);
        soles++;
      }
      if (Math.abs(x) < 0.13 && y > pts[9][1] - 0.017 && y < pts[0][1] + 0.01) hip[i] = { y, w };
    }
    for (let i = 0; i < idx.length; i++) {
      const a = hip[idx[i]],
        b = hip[idx[i % 3 === 2 ? i - 2 : i + 1]];
      if (!a || !b || Math.abs(a.y - b.y) < 0.045) continue;
      assert.ok(Math.abs(a.w - b.w) < 0.55, "discontinuous hip weight");
      edges++;
    }
  }
  assert.ok(edges >= 20 && soles >= 10);
});

test("the tops of long boots follow the toes when the shin bends", () => {
  const file = modelFile(asset("standing-broad"));
  const boots = [
    [file.g.nodes[6].mesh, 9],
    [file.g.nodes[12].mesh, 16],
  ];
  const result = modelFile(bind(file, survey(file).fit).bytes, true);
  for (const [i, shin] of boots) {
    const attr = result.g.meshes[i].primitives[0].attributes;
    const pos = result.read(attr.POSITION, "VEC3");
    const joints = result.read(attr.JOINTS_0, "VEC4");
    const weights = result.read(attr.WEIGHTS_0, "VEC4");
    let tested = 0;
    for (let v = 0; v < pos.length / 3; v++) {
      if (pos[3 * v + 1] <= 0 || pos[3 * v + 2] <= 0) continue;
      let foot = 0;
      for (let k = 4 * v; k < 4 * v + 4; k++) {
        if (joints[k] === shin + 1 || joints[k] === shin + 2) foot += weights[k];
      }
      assert.ok(foot > 0.98, String(foot));
      tested++;
    }
    assert.ok(tested >= 2);
  }
});

test("recover zero normals from local triangles and use them to fill missing tangents", () => {
  const source = modelFile(asset("standing-collar"));
  const attrs = source.g.meshes[0].primitives[0].attributes;
  const n = source.read(attrs.NORMAL, "VEC3");
  assert.deepEqual([...n.slice(0, 9)], Array(9).fill(0));
  n[9] *= 3;
  attrs.NORMAL = source.append(n, "VEC3", {}, 34962);
  attrs.TANGENT = source.append(new Float32Array((n.length / 3) * 4), "VEC4", {}, 34962);
  const input = source.finish();
  const f = modelFile(input);
  const { bytes, normalFixes, tangentFixes } = bind(f, survey(f).fit);
  assert.equal(normalFixes, 4);
  assert.equal(tangentFixes, n.length / 3);
  const result = modelFile(bytes, true);
  const p = result.g.meshes[0].primitives[0];
  const fixed = result.read(p.attributes.NORMAL, "VEC3");
  const tangent = result.read(p.attributes.TANGENT, "VEC4");
  for (let i = 0, j = 0; i < fixed.length; i += 3, j += 4) {
    const a = fixed.subarray(i, i + 3),
      b = tangent.subarray(j, j + 3);
    assert.ok(Math.abs(Math.hypot(...a) - 1) < 1e-5);
    assert.ok(Math.abs(Math.hypot(...b) - 1) < 1e-5);
    assert.ok(Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) < 1e-5);
  }
  // The first four corners are on one flat face.
  for (let j = 0; j < 12; j += 3) assert.equal(fixed[j], 1);
  assert.deepEqual(fixed.slice(12), n.slice(12));
  assert.deepEqual(unpackGlb(bytes).bin.slice(0, unpackGlb(input).bin.length), unpackGlb(input).bin);
});

test("two materials share the skin along a seam, even across transformed nodes", () => {
  const source = asset("standing-seam");
  for (const split of [false, true]) {
    const file = modelFile(source);
    if (split) {
      const other = file.g.meshes[0].primitives.pop();
      const pos = file.read(other.attributes.POSITION, "VEC3");
      for (let i = 0; i < pos.length; i += 3) pos[i] -= 4;
      other.attributes.POSITION = file.append(
        pos,
        "VEC3",
        { min: [-7.5, -5, Math.fround(6.025)], max: [-0.5, 0, Math.fround(6.025)] },
        34962,
      );
      file.g.nodes[0].children.push(file.g.nodes.length);
      file.g.nodes.push({ mesh: file.g.meshes.length, translation: [4, 60, 0] });
      file.g.meshes.push({ primitives: [other] });
    }
    const fresh = modelFile(file.finish());
    const out = bind(fresh, fit);
    const mesh = kit.model(out.bytes);
    const a = mesh.parts[1],
      b = split ? mesh.parts.at(-1) : mesh.parts[2];
    assert.notDeepEqual(a.look, b.look);
    for (const key of ["weights", "joints"]) assert.deepEqual(a[key].slice(-8 * 4), b[key].slice(0, 8 * 4), key);
    if (!split) assert.ok(Buffer.from(out.bytes).equals(asset("standing-seam-rig")));
  }
});

test("hands below the gap between the sleeves and torso can overlap the thighs in projection", () => {
  const box = (x, y, z, w, h, d) => kit.build.box([w, h, d], {}, { at: [x, y, z] });
  const figure = kit.build.group(
    {},
    box(0, 64, 0, 18, 30, 10),
    box(0, 89, 0, 17, 22, 17),
    ...[-1, 1].flatMap((s) => [
      box(6 * s, 3, 3, 8, 6, 17),
      box(6 * s, 16, 0, 7, 24, 9),
      box(7 * s, 41, 0, 11, 26, 10),
      box(12 * s, 74, 3, 10, 10, 13),
      box(14 * s, 61, 10, 5, 20, 5),
      box(14 * s, 47, 10, 5, 8, 6),
    ]),
  );
  const file = modelFile(kit.write(figure).bytes);
  const { fit: plan } = survey(file);
  assert.ok(Math.abs(plan.wrists - 52) <= 1, JSON.stringify(plan));
  assert.ok(Math.abs(plan.reach - 14) < 1);
  const { bytes } = bind(file, plan);
  assert.deepEqual(run("Walk, Punch", 1, 1, bytes).names, ["Walk", "Punch"]);
  // Both hands should stay on their own arms, clear of the thighs behind them.
  const { parts } = kit.model(bytes);
  for (const [thigh, hand, arm] of [
    [4, 7, 12],
    [10, 13, 5],
  ]) {
    for (const i of [thigh, hand]) {
      const { joints, weights } = parts[i];
      for (let j = 0; j < joints.length; j++) {
        if (!weights[j]) continue;
        const joint = joints[j];
        const onArm = (joint >= 5 && joint <= 7) || (joint >= 12 && joint <= 14);
        assert.equal(onArm, i === hand, NAMES[joint]);
        if (i === hand) assert.ok(joint >= arm && joint <= arm + 2, NAMES[joint]);
      }
    }
  }
  // A structurally valid patch can confuse wrist height and horizontal reach.
  assert.throws(() => bind(file, { ...plan, wrists: 14.5, reach: 10 }), /wrists fall on the legs/);
});
