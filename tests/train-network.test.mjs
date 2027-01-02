import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { checkTrainedInputs, networkPreview, NODE_TYPES, RUNNERS, trainerSource } from "../src/browser.mjs";
import { Workflow } from "../src/index.mjs";
import { craftPage } from "../src/craft-kit.mjs";
import { craftFinished, inspectCraft } from "../src/craft.mjs";
import { estimateGraphCost } from "../src/estimate.mjs";
import { openGameHost } from "../src/game-host.mjs";
import { gamePage, unpackGame } from "../src/game-kit.mjs";
import { gameReferences } from "../src/game-references.mjs";
import { readNetworks } from "../src/game-network-settings.mjs";
import { playtestGame } from "../src/game.mjs";
import { materialize, wireIssue } from "../src/graph.mjs";
import { liveFraction } from "../src/live.mjs";
import { liveLine, liveStory } from "../src/live-panel.mjs";
import { trainInWorkers } from "../src/trainnet/crew.mjs";
import { examplesSetup } from "../src/trainnet/examples-kit.mjs";
import { GEMM } from "../src/trainnet/gemm-wasm.mjs";
import { packNetwork, planOf, readTrained, sourceOf } from "../src/trainnet/network.mjs";
import { trainedKit } from "../src/trainnet/player.mjs";
import { trainKit } from "../src/trainnet/trainer.mjs";
import { LOOP_PAGE, openLoop, runInLoop } from "./harness/loop-page.mjs";

// These pages are ours, not a model's, so they may run where Chromium cannot start its sandbox.
process.env.NANOODLE_CHROME_NO_SANDBOX ??= "1";

const fixture = (name) => readFile(new URL("fixtures/trainnet/" + name, import.meta.url), "utf8");
const OCEAN = await fixture("ocean.js"), FIRE = await fixture("fire.js"), TILES = await fixture("tiles.js"), SLIMES = await fixture("creature.js"), NETWORK = await fixture("ocean-network.json");
const swap = (code, from, to) => { assert.ok(code.includes(from), from); return code.replace(from, to); };
const inJs = (code) => "```js\n" + code + "\n```";
/** What the editor sends into a run: a chat with ready answers, and a training short enough for a test. */
function bench(answers, more = {}) {
  const asked = [], live = [];
  return { asked, live, ctx: {
    catalog: { chat: [{ id: "m", supports_vision: true }] }, chat: async (messages, model) => { asked.push({ messages, model }); return answers.shift() ?? "DONE"; }, live: (info) => live.push(info), progress() {},
    train: (job, tell, how) => trainInWorkers({ ...job, steps: 24, looks: 2 }, tell, how), ...more } };
}
const textOf = ({ messages }) => JSON.stringify(messages);

/** A small set of stripes: wide or narrow ones, at any place. */
function stripes(count, size = 32) {
  const rng = trainKit(GEMM).start().chance(5), data = new Int8Array(count * size * size);
  for (let n = 0; n < count; n++) { const k = 1 + Math.floor(rng.next() * 3), p = rng.next(); for (let i = 0; i < size * size; i++) data[n * size * size + i] = Math.round(127 * Math.sin(2 * Math.PI * (k * (i % size) / size + p))); }
  return data;
}
const FACTS = { title: "Stripes", summary: "Stripes.", use: "A wall.", values: ["height"], colors: ["#000000", "#ffffff"], frames: 1, seconds: 1, loop: true, size: 32, wrap: [true, true], smooth: true, traits: [{ name: "width", about: "narrow to wide" }] };

test("the gradients of both networks are right", () => {
  // Without the kink of the leaky units a numeric gradient is exact enough to compare.
  const source = swap(String(trainKit), "const LEAK = 0.2", "const LEAK = 1");
  for (const [wrap, smooth] of [[[true, true], true], [[false, true], false]]) {
    const k = new Function("return " + source)()(GEMM).start(), rng = k.chance(3), work = k.workspace(), plan = { code: 6, widths: [8, 7, 6], critic: [5, 7], channels: 3, size: 16, wrap, smooth }, n = 3, F = () => k.numbers();
    const G = k.generator(plan, n, rng, work), D = k.critic(plan, n, rng, work), dims = 3 * 256, z = k.room(n * 6), dz = k.room(n * 6), dx = k.room(n * dims);
    G.z = z;
    for (let i = 0; i < n * 6; i++) F()[z + i] = rng.normal();
    const loss = () => { G.run(z, n); return D.run(G.y, n).reduce((sum, v, s) => sum + v * (s + 1), 0); };
    loss(); G.own.clear(); D.own.clear(); F().fill(0, dx, dx + n * dims);
    D.back(G.y, n, [1, 2, 3], dx); F().copyWithin(G.dy, dx, dx + n * dims); G.back(n, dz);
    for (const [name, at, g, count] of [...[...G.own.parts, ...D.own.parts].map((p) => [p.name, p.w, p.g, p.n]), ["codes", z, dz, n * 6]]) for (let t = 0; t < 8; t++) {
      const i = Math.floor(rng.next() * count), was = F()[at + i], ours = F()[g + i];
      const off = Math.min(...[3e-2, 1e-2, 3e-3].map((h) => { F()[at + i] = was + h; const up = loss(), a = F()[at + i]; F()[at + i] = was - h; const down = loss(), b = F()[at + i]; F()[at + i] = was; const got = (up - down) / (a - b); return Math.abs(got - ours) / (Math.abs(got) + Math.abs(ours) + 0.05); }));
      assert.ok(off < 0.01, `${name}, wrap ${wrap}: off by ${off}`);
    }
  }
});

test("a network learns, the same on one thread and on several, and plays as it was trained", async () => {
  const data = stripes(160), plan = planOf(FACTS), job = { data, count: 96, held: 64, plan, steps: 120, looks: 4, seed: 3 }, news = [];
  const [one, two] = await Promise.all([trainInWorkers(job, (n) => news.push(n), { threads: 1 }), trainInWorkers(job, () => {}, { threads: 3 })]);
  const looks = news.filter((n) => n.samples);
  assert.equal(looks.length, 4);
  assert.ok(looks.at(-1).score < looks[0].score * 0.7, looks.map((n) => n.score.toFixed(2)).join());
  assert.equal(one.score, two.score);
  assert.ok(one.codes.every((v, i) => v === two.codes[i]));
  assert.ok(one.own > 3 / 64 && one.own <= 1, `own ${one.own}`); // chance gives 1 of 64

  const known = Uint8Array.from({ length: 96 }, (_, i) => i * 2), text = packNetwork({ facts: FACTS, plan, trained: one, known, score: { closeness: 0.5, own: 0.5 }, source: "window.examples = {}" }), net = readTrained(text), kit = trainedKit(net), last = looks.find((n) => n.step === one.step);
  assert.ok(text.length < 200_000, String(text.length));
  // What the trainer drew for a particle at its best look, and what the packed network draws for it.
  for (const s of [0, 3, 7]) {
    const drawn = kit.particle(last.shown[s]).numbers, want = last.samples.subarray(s * 1024, (s + 1) * 1024);
    const off = drawn.reduce((sum, v, i) => sum + Math.abs(v - (want[i] * 0.5 + 0.5)), 0) / 1024;
    assert.ok(off < 0.012, `sample ${s}: off by ${off}`);
  }
});

test("a training stops at once when the run is cancelled, and with plain words when it fails", async () => {
  const data = stripes(160), stop = new AbortController(), job = { data, count: 96, held: 64, plan: planOf(FACTS), steps: 5000 }, began = Date.now();
  await assert.rejects(trainInWorkers(job, () => stop.abort(new Error("cancelled")), { signal: stop.signal, threads: 2 }), /cancelled/);
  assert.ok(Date.now() - began < 20_000);
  await assert.rejects(trainInWorkers({ ...job, plan: null }, () => {}, { threads: 1 }), { code: "media-failed", message: /^the training stopped: / });
});

test("samples repeat with their seed, follow their traits and continue at the edges", () => {
  const net = readTrained(NETWORK), used = [], kit = trainedKit(net, () => used.push(1)), one = kit.make({ seed: 4, wind: 0.9 });
  assert.deepEqual(used, []);
  assert.deepEqual([...kit.make({ seed: 4, wind: 0.9 }).numbers], [...one.numbers]);
  assert.notDeepEqual([...kit.make({ seed: 5, wind: 0.9 }).numbers], [...one.numbers]);
  for (const wind of [0, 0.3, 1]) assert.ok(Math.abs(kit.make({ seed: 9, wind }).traits.wind - wind) < 0.12);
  const rough = (wind) => { let sum = 0; for (let seed = 0; seed < 6; seed++) { const { numbers } = kit.make({ seed, wind }), mean = numbers.reduce((a, b) => a + b, 0) / numbers.length; sum += numbers.reduce((a, b) => a + Math.abs(b - mean), 0) / numbers.length; } return sum / 6; };
  assert.ok(rough(1) > rough(0) * 1.5, `wind ${rough(0)} to ${rough(1)}`);
  assert.ok(one.numbers.every((v) => v >= 0 && v <= 1));
  assert.equal(one.at(0.25, 0.5, 0.3, "height"), one.at(1.25, -0.5, 1.3));
  assert.ok(Math.abs(one.at(0.9999, 0.4, 0) - one.at(0.0001, 0.4, 0)) < 0.01);
  assert.ok(used.length > 0);
  assert.throws(() => one.at(0, 0, 0, "foam"), /height/);
  const between = kit.mix(one, kit.make({ seed: 1, wind: 0.1 }), 0.5);
  assert.ok(between.traits.wind > 0.3 && between.traits.wind < 0.7);
  assert.throws(() => kit.mix(one, {}), /two samples/);
  // The palette of the examples, or one that the game brings.
  assert.deepEqual([...one.pixels(0, 8, ["#ff0000", "#ff0000"]).subarray(0, 4)], [255, 0, 0, 255]);
});

test("only a whole, plain network is taken", () => {
  const good = JSON.parse(NETWORK), change = (over) => JSON.stringify({ ...good, ...over }), layer = (over) => change({ layers: [{ ...good.layers[0], ...over }, ...good.layers.slice(1)] });
  readTrained(NETWORK);
  assert.ok(!Object.hasOwn(readTrained(NETWORK), "source"));
  assert.match(sourceOf(NETWORK).source, /window\.examples/);
  const huge = Buffer.from(Float32Array.from({ length: 1024 }, () => 1e9).buffer).toString("base64"), nan = Buffer.from(Float32Array.from({ length: 1024 }, () => NaN).buffer).toString("base64");
  for (const bad of ["", "{", "null", "[]", "{}", 7, null, change({ nanoodle: "x" }), change({ version: 2 }), change({ size: 4096 }), change({ frames: 7 }), change({ rows: 1e9 }), change({ rows: 511 }), change({ widths: [64, 48, 24] }), change({ widths: [64, 48, 24, 1e6] }), change({ code: 23 }),
    change({ values: ["constructor"] }), change({ values: ["red"] }), change({ values: ["a", "a"] }), change({ colors: ["red", "blue"] }), change({ colors: ["#fff"] }), change({ colors: ["url(x)", "#fff"] }), change({ wrap: [1, 1] }), change({ seconds: 1e9 }), change({ title: "" }), change({ title: "</script><script>x" }),
    change({ use: "a\nb" }), change({ use: "x".repeat(901) }), change({ summary: {} }), change({ traits: [{ name: "__proto__", about: "" }] }), change({ traits: [{ name: "wind", about: "`" }] }), change({ traits: "wind" }), change({ known: good.known.slice(4) }), change({ layers: good.layers.slice(1) }), change({ layers: {} }),
    layer({ data: good.layers[0].data.slice(8) }), layer({ data: good.layers[0].data.replace(/^..../, "<<<<") }), layer({ scale: huge }), layer({ bias: nan }), change({ particles: null }), " ".repeat(2e6)]) {
    assert.throws(() => readTrained(bad), { code: "invalid-input" }, String(bad).slice(0, 80));
  }
  assert.throws(() => sourceOf(change({ source: "" })), { code: "invalid-input" });
  assert.throws(() => readNetworks(Object.fromEntries(["trained", "trained2", "trained3", "trained4", "trained5"].map((k) => [k, NETWORK]))), /at most 4/);
  for (const port of ["trainedx", "Trained", "trained 2", "trained-1"]) assert.throws(() => readNetworks({ [port]: NETWORK }), { code: "invalid-input" });
});

test("browser preflight counts known inputs, replacements and pending training results without playing a game", () => {
  const networks = { trained: NETWORK, trained2: NETWORK, trained3: NETWORK, trained5: NETWORK };
  const page = gamePage("<!doctype html><body>play</body>", { networks });
  const check = (port, value) => checkTrainedInputs("game", page, new Map([[port, value]]));
  for (const value of [NETWORK, null]) {
    assert.doesNotThrow(() => check("trained5", value));
    assert.throws(() => check("trained4", value), { code: "invalid-input", message: /at most 4 trained networks/ });
  }
  assert.throws(() => check("trained2", "hello"), { code: "invalid-input" });
  const editing = value => checkTrainedInputs("trainnet", undefined, new Map([["network", value]]));
  const saved = JSON.stringify({ ...JSON.parse(NETWORK), source: undefined });
  assert.doesNotThrow(() => check("trained", saved));
  assert.throws(() => editing(saved), { code: "invalid-input" });
  assert.doesNotThrow(() => editing(NETWORK));
  assert.doesNotThrow(() => editing(null));
});

test("a game carries its trained networks, runs them and can be changed later", () => {
  const collision = '{"version":1,"kind":"collision","style":"rubber","strength":70,"seed":1}', hostile = JSON.stringify({ ...JSON.parse(NETWORK), title: "a; return 1; //", use: "const trained=1; }" }), networks = { collision, trained: NETWORK, trained2: hostile };
  const page = gamePage("<!doctype html><body>play</body>", { networks }), back = unpackGame(page);
  assert.ok(!page.includes("sample(random)"), "the program that made the examples stays out of the game");
  assert.equal(back.html, "<!doctype html><body>play</body>");
  assert.deepEqual(Object.keys(back.networks), ["collision", "trained", "trained2"]);
  assert.equal(gamePage(back.html, { networks: back.networks }), page);
  assert.equal(JSON.parse(back.networks.trained2).title, "a; return 1; //");
  const script = /<script id="nanoodle-files-networks">([\s\S]*?)<\/script>/.exec(page)[1], window = {};
  runInNewContext(script, { window, atob, Uint8Array, Int8Array, Float32Array, Uint8ClampedArray });
  const { kitNetwork } = window;
  assert.equal(kitNetwork.used.size, 0);
  const one = kitNetwork.trained2.make({ seed: 2 });
  assert.equal(kitNetwork.used.size, 0);
  assert.ok(one.at(0.5, 0.5) >= 0);
  assert.deepEqual([...kitNetwork.used], ["trained2"]);
  assert.equal(typeof kitNetwork.collision, "function");
  // One network alone, and a page somebody cut off.
  assert.deepEqual(Object.keys(unpackGame(gamePage("<p>x", { networks: { trained: NETWORK } })).networks), ["trained"]);
  assert.throws(() => unpackGame(page.replace('"rows":512', '"rows":513')), { code: "invalid-input" });
});

test("the Game model is told how to use a trained network", async () => {
  const { forCall } = await gameReferences({ art: {}, images: {}, three: null, videos: {}, clips: {}, networks: { trained: NETWORK }, sees: false, play: null });
  const { title, use } = JSON.parse(NETWORK);
  for (const phase of ["build", "repair", "change"]) {
    const { text } = forCall(phase);
    for (const part of ["TRAINED NETWORKS", "kitNetwork.trained", title, use, "wind", "net.make({ seed: 7, wind: 0.8 })", ".picture(", ".at(", "height", "net.mix("]) assert.ok(text.includes(part), part);
    assert.ok(!/[A-Za-z0-9+/]{200}/.test(text), "no weights in a prompt");
  }
});

test("the page names what is wrong with a program that makes examples", async (t) => {
  const host = await openGameHost({ step: "Train Network" });
  t.after(() => host.close());
  const look = (code) => inspectCraft(host.play, code, "trainnet"), failed = (r) => Object.keys(r.checks).filter((name) => !r.checks[name]);
  for (const [name, code] of Object.entries({ OCEAN, FIRE, TILES, SLIMES })) { const r = await look(code); assert.deepEqual([name, failed(r), r.errors], [name, [], []]); assert.ok(craftFinished(r)); assert.match(r.look, /^data:image\/jpeg/); }
  const cases = {
    steady: [swap(OCEAN, "const s = h / 1.6;", "const s = h / 1.6 + Math.random() * .1;"), /only from random/],
    inside: [swap(OCEAN, "return .5 + .5 * Math.tanh", "return .5 + 1.5 * Math.tanh"), /below 0 or above 1/],
    varied: [swap(OCEAN, "sample(random) {", "sample(chance) { const wide = chance(); let n = 0; const random = () => .3 + .05 * (n++ % 9);").replace("traits: { wind },", "traits: { wind: wide },"), /look the same|hardly differ/],
    learnable: [swap(TILES, "draw(ctx) {", "draw(ctx) { let q = 7; for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) { q = (q * 16807) % 2147483647; ctx.fillStyle = q % 2 ? '#fff' : '#000'; ctx.fillRect(x / 32, y / 32, 1 / 32, 1 / 32); } return;"), /noise/],
    wraps: [swap(OCEAN, "TAU * (kx * x + ky * y", "TAU * (kx * 1.37 * x + ky * 1.37 * y"), /edge does not meet/],
    free: [swap(swap(SLIMES, ', "alpha"]', "]"), "draw(ctx, t) {", "draw(ctx, t) { ctx.fillStyle = '#123'; ctx.fillRect(0, 0, 1, 1);"), /would be a box/],
    moves: [swap(OCEAN, "- w * t + p", "+ p"), /do not move/],
    loops: [swap(OCEAN, "- w * t + p", "- w * t * .45 + p"), /jumps back/],
    traits: [swap(OCEAN, "traits: { wind },", "traits: { wind: wind * .2 },"), /range from 0 to 1: wind/],
  };
  await Promise.all(Object.entries(cases).map(async ([name, [code, why]]) => { const r = await look(code); assert.ok(failed(r).includes(name), `${name}: ${failed(r)} ${r.errors}`); assert.match(r.why[name], why); }));
  for (const [code, why] of [["window.examples = { frames: 3 };", /title is missing/], [swap(OCEAN, 'values: ["height"]', 'values: ["a", "b", "c", "d", "e"]'), /1 to 4 different short names/], [swap(OCEAN, "return .5 + .5 *", "return 'x' + .5 *"), /must give one number/], [swap(OCEAN, "traits: { wind },", "traits: {},"), /trait wind/], ["window.examples = {", /Unexpected end/]]) {
    const r = await look(code);
    assert.equal(r.checks.runs, false);
    assert.match(r.errors.join("\n"), why);
  }
});

test("the step writes, repairs, trains and packs, and a later step changes the result", async () => {
  const torn = swap(OCEAN, "TAU * (kx * x + ky * y", "TAU * (kx * 1.37 * x + ky * 1.37 * y"), mend = "```diff\n--- a/art.js\n+++ b/art.js\n@@ @@\n-        for (const [kx, ky, w, a, p] of waves) h += a * Math.sin(TAU * (kx * 1.37 * x + ky * 1.37 * y - w * t + p));\n+        for (const [kx, ky, w, a, p] of waves) h += a * Math.sin(TAU * (kx * x + ky * y - w * t + p));\n```";
  const { ctx, asked, live } = bench([inJs(torn), mend, "DONE"]), out = await RUNNERS.trainnet({ type: "trainnet", fields: { model: "m", prompt: "waves for a boat game", training: "quick" } }, {}, ctx);
  assert.deepEqual(Object.keys(out), NODE_TYPES.trainnet.outputs.map((o) => o.name));
  assert.match(textOf(asked[0]), /waves for a boat game/);
  assert.match(textOf(asked[1]), /edge does not meet/);
  assert.match(out.report, /^finished: every check holds\n[\s\S]*learned from 512 examples in \d+ s and 24 steps[\s\S]*closeness to examples it never saw: \d+%/);
  assert.match(out.image, /^data:image\/png;base64,/);
  assert.match(out.sheet, /^data:image\/png;base64,/);
  assert.match(out.guide, /kitNetwork\.trained[\s\S]*net\.make\(\{ seed: 7, wind: 0\.8 \}\)/);
  const net = readTrained(out.network);
  assert.deepEqual([net.title, net.frames, net.traits[0].name, net.rows], ["Ocean swell", 8, "wind", 512]);
  const page = Buffer.from(out.preview.split(",")[1], "base64").toString();
  assert.match(page, /^<!doctype html>[\s\S]*Content-Security-Policy" content="default-src 'none'/);
  assert.ok(!page.includes("sample(random)"));
  // What a person sees meanwhile: every stage in order, steps that count up, real examples next to drawn ones.
  const stages = live.map((i) => i.stage).filter((s, i, all) => s !== all[i - 1]);
  assert.deepEqual(stages, ["write", "look", "repair", "again", "repair", "lessons", "train", "pack"]);
  assert.ok(live.some((i) => i.stage === "train" && i.step === 24 && i.closeness > 0 && /^data:image\/png/.test(i.picture || "")));
  const far = live.map((i) => liveFraction(i));
  assert.ok(far.every((v, i) => v >= 0 && v <= 1 && (i === 0 || live[i].stage !== "train" || v >= far[i - 1] - 1e-9)));

  const change = bench(["```diff\n--- a/art.js\n+++ b/art.js\n@@ @@\n-  title: \"Ocean swell\",\n+  title: \"Lava swell\",\n```"]), next = await RUNNERS.trainnet({ type: "trainnet", fields: { model: "m", prompt: "make it lava" } }, { network: out.network }, change.ctx);
  assert.equal(readTrained(next.network).title, "Lava swell");
  assert.match(textOf(change.asked[0]), /REQUESTED CHANGE\\nmake it lava/);
});

test("the loop page keeps a completed read alive until Chromium delivers it", { timeout: 60_000 }, async (t) => {
  const { evaluate, close } = await openLoop(LOOP_PAGE, t.signal, { exposeGc: true });
  t.after(close);
  assert.equal(await evaluate("typeof gc"), "function");
  // Train Network asks for its file immediately. Its request wakes next(), then collection
  // runs between the completed read and the DevTools callback that returns it to the driver.
  const batch = await evaluate(`setTimeout(() => {
    __makers.start({ type: "trainnet", ports: ["network"] });
    queueMicrotask(gc);
  }); __makers.next()`);
  assert.deepEqual(JSON.parse(batch), [{ type: "file", port: "network", id: 1 }]);
  await evaluate(`__makers.answer(1, '{"value":"{}"}', true)`);
  const end = JSON.parse(await evaluate("__makers.next()"));
  assert.equal(end.length, 1);
  assert.equal(end[0].type, "end");
  assert.equal(end[0].error.code, "invalid-input");
  assert.equal(await evaluate("__makers.next(false)"), "[]");
});

test("the step also runs in the loop page of the other executors, which may compile WebAssembly and nothing else", async () => {
  // The same page with a training short enough for a test. Its policy names the hash of its script.
  const short = swap(LOOP_PAGE, "quick: { steps: 700,", "quick: { steps: 20,"), hash = (page) => createHash("sha256").update(/<script>([\s\S]*)<\/script>\n$/.exec(page)[1]).digest("base64");
  const html = swap(short, hash(LOOP_PAGE), hash(short)), { ctx } = bench([inJs(FIRE)]);
  assert.match(html, /script-src 'sha256-[^']+' 'wasm-unsafe-eval'; require-trusted-types-for 'script'; trusted-types 'none'/);
  const out = await runInLoop("trainnet", { type: "trainnet", fields: { model: "m", prompt: "fire", training: "quick", rounds: "0" } }, {}, ctx, { html });
  assert.equal(readTrained(out.network).title, "Camp fire");
  assert.match(out.report, /learned from 512 examples in \d+ s and 20 steps/);
  const next = await runInLoop("trainnet", { type: "trainnet", fields: { model: "m", prompt: "blue fire", training: "quick", rounds: "1" } }, { network: out.network }, bench(["```diff\n--- a/art.js\n+++ b/art.js\n@@ @@\n-  title: \"Camp fire\",\n+  title: \"Ghost fire\",\n```"]).ctx, { html });
  assert.equal(readTrained(next.network).title, "Ghost fire");
});

test("nothing is asked of a model when the wired network is none, and nothing is trained on bad examples", async () => {
  const first = bench([]);
  await assert.rejects(RUNNERS.trainnet({ type: "trainnet", fields: { model: "m", prompt: "x" } }, { network: "{}" }, first.ctx), { code: "invalid-input" });
  assert.equal(first.asked.length, 0);
  let trained = 0;
  const same = swap(OCEAN, "sample(random) {", "sample(chance) { const wide = chance(); let n = 0; const random = () => .3 + .05 * (n++ % 9);").replace("traits: { wind },", "traits: { wind: wide },"), second = bench([inJs(same)], { train: async () => { trained++; } });
  await assert.rejects(RUNNERS.trainnet({ type: "trainnet", fields: { model: "m", prompt: "x", rounds: "0" } }, {}, second.ctx), /not good enough to learn from: /);
  assert.equal(trained, 0);
});

test("a game must really use its trained network in a playtest", async (t) => {
  const host = await openGameHost({ step: "Game" });
  t.after(() => host.close());
  const game = (draw) => `<!doctype html><canvas id="c" width="320" height="180"></canvas><script>
const ctx = document.getElementById("c").getContext("2d"), sea = kitNetwork.trained.make({ seed: 3, wind: 0.8 }); let x = 20, t = 0, on = false;
addEventListener("keydown", (e) => { on = true; if (e.key === "ArrowRight") x += 8; });
function frame() { t += 1 / 60; ctx.fillStyle = "#123"; ctx.fillRect(0, 0, 320, 180); ${draw} ctx.fillStyle = "#fc0"; ctx.fillRect(x, 80, 14, 14); requestAnimationFrame(frame); } frame();
window.game = { state: () => ({ phase: on ? "play" : "title", x }), plays: [] };
</script>`;
  const networks = { trained: NETWORK }, complaint = /no playtest used kitNetwork\.trained/;
  const without = await playtestGame(host.play, game(""), { networks }), using = await playtestGame(host.play, game("ctx.drawImage(sea.picture(t / 2 % 1), 0, 0, 320, 180);"), { networks });
  const said = (r) => JSON.stringify(r).match(complaint);
  assert.ok(said(without));
  assert.ok(!said(using), JSON.stringify(using.basics?.errors ?? using.errors));
});

test("a workflow hands a saved network to a game and to a step that changes it", async () => {
  const page = `<!doctype html><canvas id="c" width="320" height="180"></canvas><script>
const ctx = document.getElementById("c").getContext("2d"), sea = kitNetwork.trained2.make({ seed: 3, wind: 0.8 }); let t = 0;
function frame() { t += 1 / 60; ctx.drawImage(sea.picture(t / 2 % 1), 0, 0, 320, 180); requestAnimationFrame(frame); } frame();
window.game = { state: () => ({ phase: "play" }), plays: [] };
</script>`, asked = {};
  const wire = (id, node, port) => ({ id, from: { node: "saved", port: "text" }, to: { node, port } });
  const wf = Workflow.fromJSON({ nodes: [
    { id: "saved", type: "text", fields: { text: NETWORK } },
    { id: "g", type: "game", fields: { model: "game", prompt: "sail", rounds: "0" } },
    { id: "t", type: "trainnet", fields: { model: "learn", prompt: "higher waves", rounds: "0" }, onError: "skip" },
  ], links: [wire("1", "g", "trained2"), wire("2", "t", "network")] }, {
    apiKey: "k", catalog: { chat: [{ id: "game" }, { id: "learn" }] },
    fetch: async (url, { body } = {}) => {
      assert.match(String(url), /\/chat\/completions$/);
      const { model } = JSON.parse(body);
      asked[model] = String(body);
      return Response.json({ choices: [{ message: { content: model === "game" ? "```html\n" + page + "\n```" : "No change." } }], cost: 0 });
    },
  });
  const result = await wf.run().catch((error) => error.result ?? assert.fail(error));
  assert.match(asked.game, /kitNetwork\.trained2/);
  assert.match(asked.learn, /higher waves/);
  assert.equal(result.nodes.g.status, "done", JSON.stringify(result.errors));
  assert.ok(unpackGame(Buffer.from(result.nodes.g.out.game.split(",")[1], "base64").toString()).networks.trained2);
  assert.deepEqual(result.errors.map((e) => [e.nodeId, e.code]), [["t", "empty-result"]]);
});

test("the small preview runs in its frame and shows every trait", async (t) => {
  const host = await openGameHost({ step: "Preview" });
  t.after(() => host.close());
  // The player of the executor calls window.__kit, which a preview does not have. This adds one that looks at the page.
  const probe = `<script>window.__kit={async probe(){await new Promise(r=>setTimeout(r,600));const c=document.getElementById("view"),x=c.getContext("2d").getImageData(0,0,384,384).data,tones=new Set();for(let i=0;i<x.length;i+=404)tones.add(x[i]+","+x[i+1]+","+x[i+2]);const first=c.toDataURL();document.getElementById("next").click();await new Promise(r=>setTimeout(r,600));return{tones:tones.size,changed:first!==c.toDataURL(),sliders:[...document.querySelectorAll("label")].map(l=>l.textContent),next:document.getElementById("next").textContent,wide:document.documentElement.scrollWidth<=innerWidth}}}</script>`;
  const page = networkPreview(NETWORK, { another: "Noch eins" }), seen = await host.play(page + probe, "probe", []);
  assert.ok(seen.tones > 20, JSON.stringify(seen));
  assert.deepEqual([seen.changed, seen.sliders, seen.next, seen.wide], [true, ["wind"], "Noch eins", true]);
  assert.throws(() => networkPreview("{}"), { code: "invalid-input" });
  assert.match(trainerSource(), /^\(function desk/);
  new Function(trainerSource()); // a classic script without imports
  assert.match(networkPreview(NETWORK, { scheme: "dark" }), /:root\{color-scheme:dark\}/);
  assert.match(networkPreview(NETWORK, { scheme: "dark}<script>" }), /:root\{color-scheme:light dark\}/);
});

test("wires: a trained network goes into trained, and nothing else does", () => {
  const wire = (type, from, target, to) => wireIssue({ from: { node: "a", port: from }, to: { node: "b", port: to } }, new Map(materialize({ v: 1, nodes: [{ id: "a", type, fields: {} }, { id: "b", type: target, fields: {} }], links: [] }).nodes.map((n) => [n.id, n])));
  for (const [type, from, target, to] of [["trainnet", "network", "game", "trained"], ["trainnet", "network", "game", "trained2"], ["trainnet", "network", "trainnet", "network"], ["text", "text", "game", "trained"], ["text", "text", "trainnet", "network"], ["trainnet", "guide", "game", "prompt"], ["trainnet", "image", "game", "image"], ["trainnet", "report", "llm", "prompt"], ["image", "image", "trainnet", "image2"]])
    assert.equal(wire(type, from, target, to), undefined, `${type}.${from} to ${target}.${to}`);
  for (const [type, from, target, to] of [["trainnet", "network", "game", "collision"], ["trainnet", "network", "game", "game"], ["trainnet", "network", "game", "prompt"], ["trainnet", "preview", "game", "game"], ["trainnet", "report", "game", "trained"], ["trainnet", "preview", "game", "trained"], ["collisionnet", "network", "game", "trained"], ["trainnet", "network", "game", "trainedx"], ["effectsnet", "network", "trainnet", "network"], ["build3d", "model", "trainnet", "network"]])
    assert.equal(wire(type, from, target, to)?.code, "invalid-target-port", `${type}.${from} to ${target}.${to}`);
});

test("the progress says in words what the network is doing", () => {
  const line = (info) => liveLine(info, "trainnet");
  assert.equal(line({ stage: "write", lines: 12 }), "Writing the program that makes the examples · 12 lines");
  assert.equal(line({ stage: "lessons", examples: 704 }), "Making 704 examples");
  assert.equal(line({ stage: "train", step: 450, steps: 1500, closeness: 0.62 }), "Training · step 450 of 1500 · 62% of the way to the examples");
  const told = [{ stage: "write" }, { stage: "look" }, { stage: "repair" }, { stage: "lessons" }, { stage: "train", step: 0 }, { stage: "train", step: 9 }, { stage: "train", step: 900, fight: true }, { stage: "pack" }].map((i) => liveStory(i, "trainnet"));
  assert.equal(new Set(told).size, told.length);
  assert.ok(told.every((text) => text.length > 30 && !text.includes("{")));
  assert.equal(liveStory({ stage: "write" }, "build3d"), "");
});

test("the estimate counts the model only", () => {
  const catalog = { chat: [{ id: "m", pricing: { prompt: 1, completion: 4, unit: "per_million_tokens", currency: "USD" } }] }, usd = (type) => estimateGraphCost({ nodes: [{ id: "a", type, fields: { model: "m", prompt: "x" } }], links: [] }, catalog).usd;
  assert.ok(usd("trainnet") > 0);
  assert.equal(usd("trainnet"), usd("build3d"));
});
