import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { gameKit, gameNetwork, gamePage, RUNNERS } from "../src/browser.mjs";
import { gameBehaviors } from "../src/game-behaviors.mjs";
import { unpackGenerator } from "../src/atelier/particle-generator.mjs";
import { unpackGame } from "../src/game-kit.mjs";
import { gameReferences } from "../src/game-references.mjs";
import { makerJob } from "../src/nodes.mjs";
import { make } from "../src/makers.mjs";
import { COLLISION_NET } from "../src/atelier/networks/collision.mjs";
import { EFFECTS_NET } from "../src/atelier/networks/effects.mjs";
import { STEERING_NET } from "../src/atelier/networks/steering.mjs";

const models = { collision: COLLISION_NET, effects: EFFECTS_NET, steering: STEERING_NET };
const kinds = Object.keys(models);
const recipes = Object.fromEntries(kinds.map(k => [k, gameNetwork(k + "net").network]));
const kit = gameKit(recipes);
const ball = Object.freeze({ x: 0, y: 0, r: 6, vx: 160, vy: 22 });
const wall = Object.freeze({ x: 10, y: 0, r: 6, mass: 0 });
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-8, `${x} != ${y}`);
const finite = o => Object.values(o).every(x => Number.isFinite(x) || (x && typeof x === "object" && finite(x)));

test("canonical defaults and wired settings use the same validation in browser runners", async () => {
  for (const kind of kinds) {
    const type = kind + "net";
    const node = { type, fields: { seed: -3, strength: 50 } };
    const output = await RUNNERS[type](node, { seed: " 0001 ", strength: "70" });
    assert.deepEqual(output, { network: recipes[kind] });
    assert.equal(node.fields.seed, -3);
    assert.ok(output.network.length < 100);
    for (const seed of [false, { toString: 1 }, [], 2.5, 10000, "1e2", "0x12", "4.0", "02x"]) {
      await assert.rejects(RUNNERS[type](node, { seed }), { code: "invalid-input" });
    }
  }
  assert.equal(JSON.parse(gameNetwork("collisionnet", { strength: " 0 " }).network).strength, 0);
  assert.deepEqual(gameNetwork("effectsnet", { style: null, strength: "", seed: " " }), { network: recipes.effects });
});

test("the Game bridge sends text separately from files and the prompt", () => {
  const build = inputs => makerJob("game", { type: "game", fields: { model: "m", prompt: "test" } }, inputs, {}).job;
  assert.deepEqual(build({ ...recipes, image: "x" }).networks, recipes);
  assert.deepEqual(build({ ...recipes, image: "x" }).ports, ["image"]);
  assert.equal(build({ ...recipes }).prompt, "test");
  assert.ok(!Object.hasOwn(build({ collision: "" }), "networks"));
});

test("foreign recipes fail before files, browser or chat are requested", async () => {
  const base = JSON.parse(recipes.effects);
  for (const networks of [
    { effects: recipes.steering }, { rogue: recipes.effects }, { effects: "https://invalid.test/weights" },
    { effects: ["bad"] }, { effects: "{bad" }, { effects: " ".repeat(4097) },
    ...[{ ...base, code: "1" }, { ...base, version: 2 }, { ...base, seed: "19" }, { ...base, style: "</script>" },
      { ...base, seed: undefined }].map(obj => ({ effects: JSON.stringify(obj) })),
    { effects: recipes.effects.replace("{", '{"seed":2,') }, JSON.parse('{"__proto__":1}'),
  ]) {
    assert.throws(() => gameKit(networks), { code: "invalid-input" });
    await assert.rejects(make({ type: "game", model: "m", networks, ports: [] }, {}), { code: "invalid-input" });
  }
});

test("collision separates a contact, preserves momentum and spends no extra kinetic energy", () => {
  assert.equal(kit.collision(ball, { ...wall, x: 12.001 }), null);
  assert.equal(kit.collision(ball, { ...wall, x: 12 }).depth, 0);
  const hit = kit.collision(ball, wall);
  assert.ok(hit.a.vx < 0 && hit.impulse > 0);
  assert.deepEqual(hit.b, { x: 10, y: 0, vx: 0, vy: 0 });
  near(hit.a.vx, -ball.vx * hit.restitution);
  near(hit.a.x, -2);
  near(hit.x, 4);
  assert.equal(kit.collision({ ...ball, vx: -50 }, wall).impulse, 0);
  const fixed = kit.collision(wall, wall);
  assert.ok(finite(fixed));
  assert.equal(fixed.impulse, 0);
  assert.equal(kit.collision(ball, wall, { strength: 0 }).a.vx, 0);
  const energy = p => p.vx**2 + p.vy**2;
  for (let i = 1; i <= 256; i++) {
    const a = { ...ball, mass: .5 + i % 13, vx: Math.sin(i) * 300, vy: Math.cos(3 * i) * 200 };
    const b = { ...wall, mass: 2 + i % 5, x: i % 9, y: i % 3, vx: i - 128, vy: i % 17 };
    const h = kit.collision(a, b, { event: i });
    assert.ok(finite(h));
    near(Math.hypot(h.a.x - h.b.x, h.a.y - h.b.y), a.r + b.r);
    for (const k of ["vx", "vy"]) near(a.mass * a[k] + b.mass * b[k], a.mass * h.a[k] + b.mass * h.b[k]);
    assert.ok(a.mass * energy(a) + b.mass * energy(b) + 1e-7 >= a.mass * energy(h.a) + b.mass * energy(h.b));
  }
});

test("centered boxes and circles share one contact solver, including corners and containment", () => {
  const block = Object.freeze({ x: 8, y: 0, w: 8, h: 16, mass: 0 });
  const hit = kit.collision(ball, block);
  near(hit.nx, -1); near(hit.x, 4); near(hit.y, 0); near(hit.depth, 2);
  const swapped = kit.collision(block, ball);
  assert.deepEqual(hit.a, swapped.b);
  near(hit.nx, -swapped.nx);
  const inner = kit.collision({ x: 9, y: 0, r: 2 }, block);
  near(inner.a.x, 14); near(inner.depth, 5); near(inner.x, 12);
  const box = kit.collision({ x: 10, y: -11, w: 4, h: 8, vy: 200 }, block);
  near(box.ny, -1); near(box.a.y, -12); near(box.y, -8); near(box.x, 10);
  assert.equal(kit.collision({ x: 2, y: -10, r: 2 }, block), null);
  const corner = kit.collision({ x: 1, y: -12, r: 5 }, block);
  near(corner.nx, -.6); near(corner.ny, -.8); near(corner.depth, 0);
});

test("sweeps stop at the first true hit without sticking to an expanded box corner", () => {
  const dt = 1 / 30;
  const pellet = { x: 0, y: 0, r: 1, vx: 3000 };
  const tile = { x: 45, y: 0, w: 4, h: 30, mass: 0 };
  assert.equal(kit.collision(pellet, tile), null);
  assert.equal(kit.collision(pellet, tile, { dt: .01 }), null);
  const stop = kit.collision(pellet, tile, { dt });
  near(stop.time, .014); near(stop.a.x, 42); near(stop.x, 43); near(stop.depth, 0);
  assert.ok(stop.a.vx < 0);
  const moving = kit.collision(pellet, { x: 60, y: 0, r: 3, vx: -1000 }, { dt });
  near(moving.time, .014); near(moving.b.x, 46); near(moving.x, 43);
  near(kit.collision({ x: 0, y: 0, w: 6, h: 4, vx: 3000 }, tile, { dt }).time, 40 / 3000);
  const graze = { ...pellet, y: -15.8 };
  assert.equal(kit.collision(graze, tile, { dt: 42.1 / 3000 }), null);
  near(kit.collision(graze, tile, { dt }).time, 42.4 / 3000);
  assert.equal(kit.collision({ ...pellet, vx: -3000 }, tile, { dt }), null);
  assert.equal(kit.collision({ ...pellet, y: -17 }, tile, { dt }), null);
  assert.equal(kit.collision({ ...pellet, vx: 0 }, tile, { dt }), null);
});

test("box corners that are tangent or separating give no impulse, including during a sweep", () => {
  const box = { x: 0, y: 0, w: 2, h: 2, vx: 10, vy: -1 };
  const block = { x: 2, y: 2, w: 2, h: 2, mass: 0 };
  for (const [a, b, time] of [
    [box, block, 0], [{ ...box, vy: 0 }, block, 0],
    [box, { ...block, x: 3, y: 1.9 }, .1],
    [{ ...box, vx: -1, vy: 10 }, { ...block, x: 1.9, y: 3 }, .1],
  ]) {
    const hit = kit.collision(a, b, { dt: .2 });
    near(hit.time, time); near(hit.impulse, 0); near(hit.a.vx, a.vx); near(hit.a.vy, a.vy);
    near(kit.collision(b, a, { dt: .2 }).impulse, 0);
  }
  assert.ok(kit.collision({ ...box, vy: 2 }, block).impulse > 0);
});

test("a circular hit right on the frame boundary is included without stepping ahead", () => {
  const moving = { x: 0, y: 0, vx: 60, r: 6 }, target = { x: 6, y: 12, r: 7, mass: 0 };
  const dt = 1 / 60;
  const hit = kit.collision(moving, target, { dt });
  assert.equal(hit.time, dt);
  near(hit.a.x, 1);
  assert.equal(kit.collision(moving, target, { dt: dt - 1e-9 }), null);
});

test("bursts inherit the contact and vary reproducibly by event", () => {
  const hit = kit.collision(ball, wall);
  const burst = kit.effects(hit, { event: 7 });
  assert.ok(burst.length > 0 && burst.length <= 64);
  for (const p of burst) {
    const { color, ...numbers } = p;
    assert.ok(finite(numbers));
    assert.match(color, /^#[a-f0-9]{6}$/);
    assert.ok(p.life > 0 && p.size > 0 && p.delay >= 0);
    assert.deepEqual([p.x, p.y], [hit.x, hit.y]);
  }
  assert.notDeepEqual(kit.effects(hit, { event: 8 }), burst);
  assert.deepEqual(kit.effects(hit, { event: 7 }), burst);
  assert.deepEqual(kit.effects(hit, { strength: 0 }), []);
  assert.deepEqual(kit.effects({ ...hit, energy: 0 }), []);
  assert.throws(() => kit.effects({ x: NaN, y: 10 }), /finite/);
});

test("individual sparks follow learned Effects rows and retain their paired controls", () => {
  // Keep the burst itself fixed. Reversing the learned details must change
  // the particles even though the event, style and seed are identical.
  const settings = { effects: { style: "sparks", strength: 100, seed: 0 } };
  const tables = { effects: { styles: ["sparks", "dust"], net: { rows: 5 } } };
  const event = [4, 1, 100, .4, 0, 0, 1, .2, 2, .2, 0, .25];
  const rows = [];
  const local = gameBehaviors(settings, tables, () => key => {
    rows.push(key);
    if (key === 0) return [...event, ...event];
    const detail = n => [n, 0, n, 0, 0, 0, -n, 0, n, n, n, n];
    return [...detail(key), ...detail(-key)];
  });
  const origin = { x: 10, y: 15, nx: 1, ny: 0 };
  assert.deepEqual(rows, []);
  const sparks = local.effects(origin);
  assert.equal(sparks.length, 4);
  const dust = local.effects(origin, { style: "dust" });
  assert.deepEqual(local.effects(origin), sparks);
  assert.deepEqual(rows, [0, 1, 2, 3, 4]);
  const first = sparks[0], last = sparks.at(-1);
  near(Math.atan2(first.vy, first.vx), -.9375);
  near(Math.hypot(first.vx, first.vy), 70);
  near(Math.hypot(last.vx, last.vy), 130 * .68);
  assert.ok(first.life > last.life && first.size < last.size && first.delay < last.delay);
  assert.equal(new Set(sparks.map(p => p.color)).size, 4);
  assert.ok(dust[0].life < dust.at(-1).life && dust[0].size > dust.at(-1).size);
  near(dust[0].delay, last.delay);
});

test("Effects wraps the prior, reuses its rows and replays after cache eviction", () => {
  const seen = new Map();
  const local = gameBehaviors({ effects: JSON.parse(recipes.effects) },
    { effects: { styles: ["sparks", "dust", "bloom"], net: EFFECTS_NET } }, (...args) => {
      const draw = unpackGenerator(...args);
      return key => {
        seen.set(key, (seen.get(key) ?? 0) + 1);
        return draw(key);
      };
    });
  const hit = { x: 0, y: 0 }, seed = EFFECTS_NET.rows - 1;
  const first = local.effects(hit, { seed });
  assert.ok(first.length > 1 && seen.has(0));
  for (let i = 0; i < EFFECTS_NET.rows; i++) local.effects(hit, { seed: i });
  assert.equal(seen.size, EFFECTS_NET.rows);
  assert.equal(Math.max(...seen.values()), 1);
  assert.deepEqual(local.effects(hit, { seed }), first);
  const single = local.effects({ ...hit, energy: 1e-8 }, { seed: 9999 });
  assert.equal(single.length, 1);
  assert.match(single[0].color, /^#[a-f0-9]{6}$/);
});

test("seek closes, evade retreats and orbit holds its radius", () => {
  function run(style, dt, seed = 1, speed = 92, radius = 70) {
    const actor = { x: 185, y: 0 }, target = { x: 0, y: 0 };
    for (let i = 0; i < 8 / dt; i++) {
      const v = kit.steering(actor, target, { dt, time: i * dt, speed, style, radius, seed });
      assert.ok(finite(v) && Math.hypot(v.vx, v.vy) <= speed + 1e-9);
      Object.assign(actor, v);
      actor.x += v.vx * dt;
      actor.y += v.vy * dt;
    }
    return Math.hypot(actor.x, actor.y);
  }
  for (const dt of [1/30, 1/60, 1/120]) {
    assert.ok(run("seek", dt) < 1);
    assert.ok(run("evade", dt) > 450);
    for (const seed of [0, 1, 511, 512, 733, 9999]) {
      assert.ok(Math.abs(run("orbit", dt, seed) - 70) < 6);
      assert.ok(Math.abs(run("orbit", dt, seed, 320, 30) - 30) < 6);
    }
  }
  const v = kit.steering(ball, ball, { dt: 0, speed: 200 });
  assert.deepEqual(v, { vx: ball.vx, vy: ball.vy });
  assert.equal(kit.settings.steering.style, "seek");
});

test("repeated steering of a large flock reuses profiles and respects new styles, events and seeds", () => {
  const defaults = { steering: JSON.parse(recipes.steering) };
  const models = { steering: { net: STEERING_NET, styles: ["seek", "orbit", "evade"] } };
  let samples = 0;
  const local = gameBehaviors(defaults, models, (...args) => {
    const generate = unpackGenerator(...args);
    return key => { samples++; return generate(key); };
  });
  const flock = Array.from({ length: 256 }, (_, x) => Object.freeze({ x, y: 90 }));
  const target = { x: 40, y: 0 };
  for (const style of ["seek", "orbit", "evade"]) {
    for (const [seed, actor] of flock.entries()) {
      const opts = { seed, style, time: 4.1 };
      assert.deepEqual(local.steering(actor, target, opts), kit.steering({ ...actor }, target, opts));
    }
  }
  assert.equal(samples, flock.length);
  for (const opts of [{ seed: 800 }, { seed: 800, event: 1 }]) {
    assert.deepEqual(local.steering(flock[0], target, opts), kit.steering({ ...flock[0] }, target, opts));
  }
  assert.equal(samples, flock.length + 2);
});

test("a saved Game can keep both a Moveset model and its networks across edits", () => {
  const html = "<!doctype html><canvas>Jump</canvas>";
  const art = { model: "data:model/gltf-binary;base64,Z2xURg==" };
  const artInfo = { model: { clips: [{ name: "Jump", moveset: true, seconds: .75, loop: false }] } };
  const first = gamePage(html, { art, artInfo, networks: recipes });
  const saved = unpackGame(first);
  assert.deepEqual(saved, { html, art, networks: recipes });
  const edited = gamePage(saved.html, { ...saved, artInfo, networks: { collision: recipes.collision } });
  for (const id of ["nanoodle-3d", "nanoodle-files-networks"]) {
    assert.equal(edited.split('id="' + id + '"').length, 2);
  }
  assert.deepEqual(unpackGame(edited), { html, art, networks: { collision: recipes.collision } });
  assert.ok(!edited.includes(models.effects.data));
});

test("disconnecting speech leaves every combination of Game behaviors and sound files intact", async () => {
  const html = '<!doctype html><canvas id="game">Café · 水</canvas>';
  const art = { audio: "data:audio/wav;base64,UklGRg==" };
  const voice = gameNetwork("voicenet", { speaker: "warm", pronunciations: "Nyx = nicks" }).network;
  for (let bits = 0; bits < 8; bits++) {
    const networks = Object.fromEntries(kinds.filter((_, i) => bits & (1 << i)).map(k => [k, recipes[k]]));
    const all = { ...networks, voice };
    const spoken = gamePage(html, { art, networks: all });
    assert.match(spoken.slice(0, 1024), /<meta charset="utf-8">/);
    assert.equal(spoken.split('id="nanoodle-files-networks"').length, 2);
    assert.doesNotMatch(spoken, /window\.kitVoice|id="nanoodle-voice"/);
    const live = gameKit(all);
    assert.deepEqual(live.settings.voice, JSON.parse(voice));
    assert.ok(Object.isFrozen(live.settings.voice));
    assert.equal(typeof live.voice, "function");
    assert.equal(gameKit(networks).voice, undefined);
    assert.match(spoken, /function voicePlayer/);
    const saved = unpackGame(spoken);
    assert.deepEqual(saved, { html, art, ...(bits && { networks }) });
    const silent = gamePage(saved.html, saved);
    assert.equal(silent, gamePage(html, { art, networks }));
    assert.doesNotMatch(silent, /withVoice|nanoodle-voice|worker-src blob:|nicks/);
    assert.equal(gamePage(saved.html, { ...saved, networks: all }), spoken);
  }
  const files = { art: {}, videos: {}, networks: recipes };
  const wired = (await gameReferences({ ...files, networks: { ...recipes, voice } })).forCall("change").text;
  const unwired = (await gameReferences(files)).forCall("change").text;
  assert.match(wired, /kitNetwork\.voice\(\)/);
  assert.doesNotMatch(unwired, /kitNetwork\.voice/);
  assert.match(unwired, /Use captions/);
  for (const text of [wired, unwired]) {
    for (const name of kinds) assert.ok(text.includes("kitNetwork." + name));
    assert.doesNotMatch(text, /nicks|nanoodle-voice|nanoodle-files-networks/);
  }
});

test("a connected cast guides generation and repair but never carries a voice grant into an edit", async () => {
  const voice = gameNetwork("voicenet", { cast: "Sky-1 = clear\nBee = deep", pronunciations: "Bee = be" }).network;
  const html = "<!doctype html><canvas id=game></canvas>";
  const networks = { voice };
  const saved = unpackGame(gamePage(html, { networks }));
  assert.deepEqual(saved, { html, art: {} });
  const files = { art: {}, videos: {}, networks };
  const refs = await gameReferences(files);
  const actor = await gameReferences({ ...files, kit3d: "", three: { face: true, info: {}, words: "" } });
  for (const phase of ["build", "repair", "change"]) {
    const prompt = refs.forCall(phase).text;
    assert.match(prompt, /sky-1 = clear\nbee = deep/);
    assert.match(prompt, /pilot = kitNetwork\.voice\("sky-1"\)/);
    assert.match(actor.forCall(phase).text, /pilot = kitNetwork\.voice\("sky-1", hero\)/);
    assert.doesNotMatch(prompt, /bee = be|pronunciations|pilot = kitNetwork\.voice\(\)/i);
  }
  const edit = (await gameReferences({ ...files, networks: saved.networks })).forCall("change").text;
  assert.doesNotMatch(edit, /sky-1|kitNetwork\.voice/);
  assert.match(edit, /Use captions/);
  assert.doesNotMatch(gamePage(html, saved), /sky-1|function voicePlayer/);
});

test("one exported Network kit runs all four methods and never restores speech from saved settings", () => {
  const html = "<!doctype html><canvas></canvas>";
  const voice = gameNetwork("voicenet", { speaker: "warm", pace: 90 }).network;
  const networks = { voice, ...recipes };
  const page = gamePage(html, { networks, playtest: true });
  const tag = '<script id="nanoodle-files-networks">';
  assert.equal(page.split(tag).length, 2);
  const view = new EventTarget();
  view.performance = { now: () => 0 };
  runInNewContext(page.split(tag)[1].split("</script>")[0], { window: view, atob });
  const kit = view.kitNetwork;
  assert.equal(view.kitVoice, undefined);
  assert.equal(kit.settings.voice.pace, 90);
  assert.ok(Object.isFrozen(kit));
  const actor = kit.voice();
  const hit = kit.collision(ball, wall);
  kit.effects(hit);
  kit.steering(ball, wall);
  assert.deepEqual([...kit.used].sort(), [...kinds].sort());
  view.dispatchEvent(new Event("keydown"));
  actor.say("You have three stars.");
  assert.equal(kit.voice.spoken, true);
  assert.deepEqual([...kit.used].sort(), [...kinds, "voice"].sort());
  const saved = gamePage(html, { networks });
  assert.deepEqual(unpackGame(saved), { html, art: {}, networks: recipes });
  const forged = saved.replace("const settings={", 'const settings={"voice":' + voice + ",");
  assert.throws(() => unpackGame(forged), { code: "invalid-input" });
  for (const bad of [voice.replace('{"version":1', '{"version":1,"version":1'),
      voice.replace('"pace":90', '"pace":"90"'), recipes.effects]) {
    assert.throws(() => gameKit({ voice: bad }), { code: "invalid-input" });
  }
});

test("all seven combinations survive an HTML round trip without other models", () => {
  const html = '<!doctype html>\n<canvas id="game">水</canvas>';
  const inputs = [ball, wall], target = { x: 5, y: 6 };
  for (let bits = 0; bits < 8; bits++) {
    const networks = Object.fromEntries(kinds.filter((_, i) => bits & (1 << i)).map(k => [k, recipes[k]]));
    const str = gamePage(html, { networks });
    assert.deepEqual(unpackGame(str), { html, art: {}, ...(bits && { networks }) });
    if (!bits) {
      assert.equal(str, gamePage(html));
      assert.ok(!str.includes("kitNetwork"));
      continue;
    }
    assert.ok(str.indexOf('charset="utf-8"') < 1024);
    // Older Game makers reject any leftover nanoodle-files block. They
    // must decline an edit instead of including the weights in a prompt.
    assert.match(str.slice(str.indexOf("</script>") + 9), /<script\b[^>]*\bid\s*=\s*["']?nanoodle-files\b/i);
    const context = { window: {}, atob };
    const script = str.split('<script id="nanoodle-files-networks">')[1].split("</script>")[0];
    runInNewContext(script, context);
    const embedded = context.window.kitNetwork;
    for (const k of kinds) {
      assert.equal(typeof embedded[k] === "function", k in networks);
      assert.equal(str.includes(models[k].data), k in networks);
      if (!(k in networks)) continue;
      const args = k === "effects" ? [target] : inputs;
      assert.equal(JSON.stringify(embedded[k](...args)), JSON.stringify(kit[k](...args)));
    }
  }
  assert.throws(() => unpackGame(gamePage(html, { networks: recipes }).replace('"version":1', '"version":2')), { code: "invalid-input" });
});

test("a damaged network export never reaches a browser or edit model", async () => {
  const page = gamePage("<!doctype html><script>play()</script>", { networks: recipes });
  const noID = page.replace(' id="nanoodle-files-networks"', "");
  for (const start of [
    noID, noID.replace("window.kitNetwork=", "window . kitNetwork = "),
    noID.replace("window.kitNetwork", "window.renamed"),
    page.replace(";})();</script>", ""),
    page.replace('id="nanoodle-files-networks"', 'id="nanoodle-files-networks" type="text/javascript"'),
  ]) {
    let called = false;
    const forbidden = () => { called = true; throw new Error("unexpected host call"); };
    await assert.rejects(make({ type: "game", model: "m", ports: ["game"] },
      { file: () => start, open: forbidden, chat: forbidden, progress: forbidden }), { code: "invalid-input" });
    assert.equal(called, false);
  }
});

test("both build and repair get only connected instructions", async () => {
  const { forCall } = await gameReferences({ art: {}, images: {}, videos: {}, clips: {}, networks: { effects: recipes.effects } });
  for (const turn of ["build", "repair"]) {
    const { text, urls } = forCall(turn);
    assert.match(text, /kitNetwork\.effects/);
    assert.doesNotMatch(text, /kitNetwork\.(collision|steering)|unpackGenerator|gameBehaviors|[a-zA-Z0-9+/]{100}/);
    assert.deepEqual(urls, []);
  }
});
