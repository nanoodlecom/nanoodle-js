import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { voicePlayer, voicePreview } from "../src/voice/player.mjs";
import { networkScript, NETWORK_TAG } from "../src/game-networks.mjs";
import { readNetworks } from "../src/game-network-settings.mjs";
import { voiceSettings } from "../src/voice/settings.mjs";
import { particles, pulseBank, pulseProfile, sequenceLayers, voiceLayers } from "../src/voice/network.mjs";
import { voicePlanner } from "../src/voice/plan.mjs";
import { voiceSources, transforms } from "../src/voice/source.mjs";
import { vocalFilter } from "../src/voice/wave.mjs";
import { VOICE } from "../src/page-assets/face/voice.mjs";
import { PHONES } from "../src/page-assets/face/phones.mjs";
import { gamePage, unpackGame } from "../src/game-kit.mjs";

const config = voiceSettings();
const networks = { voice: JSON.stringify(config) };
const readVoice = voice => readNetworks({ voice }).voice;
const plan = voicePlanner(VOICE, PHONES);
const line = "Catch three stars!";
const rms = a => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length);
const difference = (a, b) => rms(a.map((x, j) => x - b[j]));
const phones = (text, word) => plan(text, config).words.find(w => w.word === word).sounds.map(([id]) => PHONES.phones[id]).join(" ");

test("a voice value selects local settings and cannot provide code, a URL or a waveform", () => {
  assert.deepEqual(readNetworks({}), {});
  const json = JSON.stringify({ ...config, html: "<script>oops", url: "https://invalid.invalid" });
  assert.throws(() => readVoice(json), { code: "invalid-input" });
  for (const value of ["", "file:voice.mp3", "data:audio/wav;base64,AAA=", "null", "{", null, undefined, config,
    JSON.stringify({ ...config, version: 2 }), JSON.stringify({ ...config, network: "remote" })])
    assert.throws(() => readVoice(value), { code: "invalid-input" });
  for (const pace of [74, 125.01, "fast", {}, true, "Infinity"]) assert.throws(() => voiceSettings({ pace }));
  for (const key of ["speaker", "delivery"]) assert.throws(() => voiceSettings({ [key]: "other" }));
  assert.deepEqual(voiceSettings({ speaker: "unknown" }, k => k !== "speaker"), config);
  assert.equal(voiceSettings({ pace: " 75 " }).pace, 75);
});

test("speech expands controls, ordinals and changing counters, keeping stresses and phrase marks", () => {
  const score = plan("Use WASD. 21st place, 2/3 stars. 1,250 XP! 92.5% HP.", config);
  assert.equal(score.spoken, "Use W A S D. twenty first place, two out of three stars. one thousand two hundred fifty X P! ninety two point five percent H P.");
  assert.ok(score.words.every((w, i) => w.start >= 0 && (!i || w.start > score.words[i-1].start)));
  assert.ok(score.words.some(w => w.sounds.some(([, stress]) => stress === 1)));
  assert.equal(phones("Press A to jump", "a"), "ey");
  assert.notEqual(phones("Press a button", "a"), "ey");
  assert.equal(plan("Lvl. 8: +15 HP. 01:05 left!", config).spoken, "level eight: plus fifteen H P. one minute five seconds left!");
  assert.equal(plan("Press Esc. Code 005. 0:00", config).spoken, "Press escape. Code zero zero five. zero seconds");
  assert.equal(plan("1:00:01", config).spoken, "one hour one second");
  assert.notEqual(phones("3 lives left", "lives"), phones("She lives here", "lives"));
  assert.ok(Math.abs(plan(line, voiceSettings({ pace: 125 })).duration * 1.25 - plan(line, config).duration) < 1e-6);
  assert.notEqual(plan(line, config).segments[0].row, plan(line.slice(0,-1) + "?", config).segments[0].row);
});

test("close distinguishes a nearby object from an action", () => {
  for (const text of ["We're close.", "You're getting close.", "Are we too close?", "That was a close call!", "It's close by."]) {
    assert.equal(phones(text, "close"), "k l ow s", text);
  }
  for (const text of ["Close the gate.", "Please close it.", "We close at five."]) {
    assert.equal(phones(text, "close"), "k l ow z", text);
  }
});

test("pronunciations follow the voice wire, leaving names in captions and other voices alone", () => {
  const prefs = voiceSettings({ pronunciations: "  Nyx=nicks\r\nXP = experience\tpoints \n" });
  assert.equal(prefs.pronunciations, "nyx = nicks\nxp = experience points");
  assert.deepEqual(readVoice(JSON.stringify(prefs)), prefs);
  assert.deepEqual(voiceSettings({ pronunciations: " \n" }), config);
  assert.deepEqual(voiceSettings({ pronunciations: "bad" }, key => key !== "pronunciations"), config);
  const line = "Nyx earned 5 XP!";
  const score = plan(line, prefs);
  assert.equal(score.spoken, "nicks earned five experience points!");
  assert.deepEqual(score.words[0].sounds, plan("nicks", config).words[0].sounds);
  assert.equal(plan(line, config).spoken, "Nyx earned five X P!");
  assert.equal(plan("NYX on Onyx", prefs).spoken, "nicks on Onyx");
  assert.equal(plan("Nyx", voiceSettings({ pronunciations: "nyx = nicks\nnicks = nyx" })).spoken, "nicks");
  const b = browser(), speaker = voicePreview(b.view, prefs);
  speaker.say(line);
  assert.equal(speaker.text, line);
  assert.deepEqual(b.sources[0].buffer.getChannelData(0), vocalFilter(VOICE)(score));
  b.ctx.currentTime = score.words[0].start + 0.01;
  assert.equal(speaker.word.text, "nicks");
  for (const pronunciations of ["Nyx", "A = b=C", "XP=1", "n=".padEnd(27, "a"), "n=a\nN=b", "x = a b c d e"])
    assert.throws(() => voiceSettings({ pronunciations }), { code: "invalid-setting" });
  const long = "a".repeat(24), rule = " = " + [long, long, long, long].join(" ");
  const max = voiceSettings({ pronunciations: "abcdefgh".split("").map(s => s + rule).join("\n") });
  assert.deepEqual(readVoice(JSON.stringify(max)), max);
  assert.ok(plan("a ".repeat(160), max).spoken.length <= 640);
});

test("delivery particles change pace and a question can rise before a final consonant", () => {
  for (const speaker of VOICE.profiles) {
    const phrase = (text, delivery) => plan(text, voiceSettings({ speaker, delivery }));
    // The delivery cue conditions the same particle. Check the direction
    // over multiple texts, since an individual reading can be slower.
    const length = delivery => [
      "Ready.", "Go to the next room.", "Find another key in the tower near the bridge.",
      "You win!", "Do you see the light?", "Just one more try.", "We have a key.",
      "The train is leaving!", "Save your strength.", "Are they coming back?", "Open the gate.",
      "I can see the tower from here.", "Walk across the bridge.", "How far can we go?", "Watch your left!",
    ]
      .reduce((sum, text) => sum + phrase(text, delivery).duration, 0);
    const natural = length("natural");
    assert.ok(length("upbeat") < 0.99 * natural && 1.01 * natural < length("gentle"), speaker);
    const lastVowel = text => {
      const { segments, mouthCues } = phrase(text);
      const vowel = mouthCues.findLastIndex(({ id }) => /^[aeiou]/.test(PHONES.phones[id]));
      // A contour can still be flat at the vowel centre. Measure the
      // closing third, just before the final consonant cuts off voicing.
      assert.ok(vowel >= 0 && segments.length === 1);
      const end = (vowel + 1) * VOICE.steps;
      const last = [end - 3, end - 2, end - 1];
      return last.reduce((sum, k) => sum + segments[0].frames[k * (VOICE.frequencies + 10)], 0) / last.length;
    };
    for (const text of ["Ready", "You found the map", "You think we can win this round"])
      assert.ok(lastVowel(text + "?") > lastVowel(text + ".") + 0.5, speaker + " " + text);
  }
});

test("fast lines preserve brief consonants, phrase duration and the shared cue clock", () => {
  const text = "The red key opens the door. Follow me!";
  const regular = plan(text, config);
  const fast = plan(text, voiceSettings({ pace: 125 }));
  assert.equal(fast.segments.length, 2);
  assert.ok(Math.abs(fast.duration * 1.25 - regular.duration) < 1e-6);
  const at = regular.mouthCues.findIndex(c => PHONES.phones[c.id] === "k");
  const span = cue => cue.end - cue.start;
  assert.ok(span(fast.mouthCues[at]) > span(regular.mouthCues[at]) / 1.25);
  assert.equal(fast.words.find(w => w.word === "key").start, fast.mouthCues[at].start);
  assert.equal(fast.mouthCues.at(-1).end, fast.duration);
  assert.deepEqual(fast.words, plan(text, config, 1.25).words);
});

test("each learned ParticleGAN prior affects the sound of the line", () => {
  const reference = plan(line, config);
  const pcm = vocalFilter(VOICE)(reference);
  assert.ok(rms(pcm) > .02);
  for (const name of ["pulses", "fricatives", "delivery", "accents", "phonation"]) {
    const g = VOICE[name];
    const inferred = particles(g)();
    const n = g.mean.length;
    assert.ok(inferred.every(Number.isFinite));
    assert.ok(difference(inferred.slice(0, n), inferred.slice(n, 2*n)) > .0001, name);
    const disabled = { ...g, prior: Buffer.alloc(g.z * g.gain.length).toString("base64") };
    const edited = { ...VOICE, [name]: disabled };
    if (name === "delivery" || name === "accents") {
      const alt = voicePlanner(edited, PHONES)(line, config);
      if (name === "delivery") assert.notEqual(reference.duration, alt.duration);
      assert.ok(difference(reference.segments[0].frames, alt.segments[0].frames) > 1e-4);
    } else {
      assert.ok(difference(pcm, vocalFilter(edited)(reference)) > 1e-4, name);
    }
  }
});

function nextParticle(model) {
  const { z, prior } = model.latent;
  const table = Buffer.from(prior, "base64");
  assert.equal(table.length, 64 * z);
  const moved = Buffer.concat([table.subarray(z), table.subarray(0, z)]).toString("base64");
  return { ...model, latent: { ...model.latent, prior: moved } };
}

test("each temporal ParticleGAN changes the played result when only its particle changes", () => {
  const score = plan(line, config);
  const pcm = vocalFilter(VOICE)(score);
  for (const group of ["render", "subband", "stability"]) {
    const changed = { ...VOICE, [group]: nextParticle(VOICE[group]) };
    assert.ok(difference(pcm, vocalFilter(changed)(score)) > 1e-5, group);
  }
  const forecast = voicePlanner({ ...VOICE, filter: nextParticle(VOICE.filter) }, PHONES);
  assert.ok(difference(score.segments[0].frames, forecast(line, config).segments[0].frames) > 1e-5);
  // Preference is a discrete path choice. It need not move on every line.
  const accents = { ...VOICE.accents, affinity: nextParticle(VOICE.accents.affinity) };
  const choose = voicePlanner({ ...VOICE, accents }, PHONES);
  const prompts = ["Did you get the key?", "If I throw you the rope, can you catch it?",
    "The morning train arrived in silence.", "What happened to the engine?", "You have three lives left.",
    "We can land at the next station.", "Careful! The next platform is moving."];
  assert.ok(VOICE.profiles.some(speaker => prompts.some(text => {
    const settings = voiceSettings({ speaker });
    return choose(text, settings).duration !== plan(text, settings).duration;
  })));
  assert.deepEqual(vocalFilter(VOICE)(plan(line, config)), pcm);
});

test("spelling uses a learned table by word and stays stable across actors and takes", () => {
  const onlyNetwork = { ...PHONES, common: {} };
  // Bypass both dictionaries. Compare full phonemes before phrase reductions.
  const voice = { ...VOICE, common: "" };
  const standard = voicePlanner(voice, onlyNetwork);
  const shifted = voicePlanner(voice, nextParticle(onlyNetwork));
  // The best phoneme can stay the same when its score changes. Include
  // words with close competing vowels as well as ones with stable sounds.
  const words = ["abaco", "abbeville", "abelard", "aberdeen", "aberration", "absorb",
    "asteroid", "accomplish", "accomplished", "accomplishing"];
  const read = (engine, word, settings, take) => engine(word, settings, 1, take).words[0].sounds;
  const expected = words.map(word => read(standard, word, config, 1));
  const actor = voiceSettings({ speaker: "deep" });
  assert.deepEqual(words.map(word => read(standard, word, actor, 4)), expected);
  const layers = voiceLayers(PHONES.counts)(PHONES.layers);
  const select = sequenceLayers(PHONES, layers);
  assert.notDeepEqual(select(0)[0].bias, select(1)[0].bias);
  assert.equal(select(0), select(64));
  assert.notEqual(select(0)[0], layers[0]);
  assert.equal(select(0)[1], layers[1]);
  assert.throws(() => sequenceLayers({ latent: { ...PHONES.latent, lift: "" } }, layers), /particles/);
  assert.notDeepEqual(words.map(word => read(shifted, word, config, 1)), expected);
});

function browser(initial = "running") {
  let now = 0, ctx;
  const sources = [], timers = [];
  const view = {
    performance: { now: () => now },
    setTimeout(fn) { timers.push(fn); },
    get speechSynthesis() { throw new Error("No system voices"); },
    AudioContext: class extends EventTarget {
      constructor() { super(); ctx = this; }
      state = initial;
      currentTime = 0;
      resume() { this.resumed = true; return Promise.resolve(); }
      set(state) { this.state = state; this.dispatchEvent(new Event("statechange")); }
      createBuffer(channels, length, rate) {
        assert.equal(channels, 1);
        assert.equal(rate, 16000);
        const samples = new Float32Array(length);
        return { getChannelData: () => samples };
      }
      createBufferSource() {
        const source = { connect() {}, start() { sources.push(this); }, stop() { this.stopped = true; } };
        return source;
      }
    },
  };
  return { view, sources, get ctx() { return ctx; }, tick(ms) { now += ms; }, expire() { timers.splice(0).forEach(f => f()); } };
}

test("captions start immediately, audio waits briefly for a gesture and never replays stale lines", () => {
  const b = browser("suspended");
  const voice = voicePreview(b.view);
  voice.say(line);
  assert.ok(b.ctx.resumed);
  assert.equal(voice.text, line);
  assert.equal(b.sources.length, 0);
  b.tick(400);
  b.ctx.set("running");
  assert.equal(b.sources.length, 0, "a later unlock must not replay the first line");
  b.expire();
  b.ctx.set("suspended");
  voice.say(line);
  b.tick(12);
  b.ctx.set("running");
  assert.equal(b.sources.length, 1);
  b.ctx.set("suspended");
  assert.equal(b.sources[0].stopped, true);
  b.ctx.set("running");
  assert.equal(b.sources.length, 1);
  b.tick(8000);
  assert.equal(voice.active, false);
  voice.say("Time out!", { muted: true });
  assert.equal(voice.text, "Time out!");
  assert.equal(b.sources.length, 1);
  voice.stop();
  assert.equal(voice.text, "");
});

function coldBrowser() {
  const b = browser("suspended");
  b.view.navigator = { userActivation: { isActive: true, hasBeenActive: true } };
  const events = new EventTarget();
  for (const name of ["addEventListener", "removeEventListener", "dispatchEvent"])
    b.view[name] = events[name].bind(events);
  return b;
}

test("a cold audio device after a gesture starts a cached line and its mouth together", () => {
  const b = coldBrowser(), actor = voicePreview(b.view);
  actor.say(line);
  actor.stop();
  actor.say(line);
  b.tick(780);
  assert.equal(actor.text, line);
  assert.equal(actor.word, null);
  assert.equal(actor.viseme, "rest");
  assert.equal(b.sources.length, 0);
  b.ctx.set("running");
  assert.equal(b.sources.length, 1);
  b.expire();
  b.view.dispatchEvent(new Event("pointerdown"));
  assert.ok(!b.sources[0].stopped);
  b.ctx.currentTime = .19;
  assert.equal(actor.word.text, "Catch");
  actor.stop();
  assert.ok(b.sources[0].stopped);
});

test("a later gesture, hidden page, timeout or stop cannot unlock a stale line", () => {
  for (const action of ["keydown", "pointerdown", "visibilitychange", "pagehide", "timeout", "late", "stop"]) {
    const b = coldBrowser(), actor = voicePreview(b.view);
    actor.say(line);
    b.tick(600);
    if (action === "timeout") b.expire();
    else if (action === "late") b.tick(3000);
    else if (action === "stop") actor.stop();
    else b.view.dispatchEvent(new Event(action));
    b.ctx.set("running");
    assert.equal(b.sources.length, 0, action);
    if (action !== "stop") {
      b.tick(190);
      assert.equal(actor.word.text, "Catch", action);
    }
    b.tick(8000);
    assert.equal(actor.active, false);
  }
});

test("the device can resume or lose its gesture before the worker replies", () => {
  for (const cancel of [true, false]) {
    const b = coldBrowser();
    let worker, id;
    b.view.Blob = Blob;
    b.view.URL = { createObjectURL() { return "blob:audio"; }, revokeObjectURL() {} };
    b.view.Worker = class {
      constructor() { worker = this; }
      postMessage(data) { id = data.id; }
    };
    const actor = voicePreview(b.view);
    actor.say(line);
    if (cancel) b.view.dispatchEvent(new Event("keydown"));
    b.tick(550);
    b.ctx.set("running");
    assert.equal(b.sources.length, 0);
    b.tick(140);
    worker.onmessage({ data: { id, result: { duration: 1, words: [], mouthCues: [], samples: new Float32Array(64) } } });
    assert.equal(b.sources.length, cancel ? 0 : 1);
    assert.equal(actor.text, line);
  }
});

test("a 2D game can follow the spoken words and sprite mouth with audio or muted", () => {
  const text = "You won 3 stars! Press A.";
  const { words, mouthCues, duration } = plan(text, config, 1.15);
  const spoken = ["You", "won", "three", "stars", "Press", "A"];
  assert.equal(words.length, spoken.length);
  for (const muted of [true, false]) {
    const b = browser(), actor = voicePreview(b.view);
    actor.say(text, { muted, rate: 1.15 });
    assert.equal(!!b.ctx, !muted);
    assert.equal(actor.text, text);
    let elapsed = 0;
    // With sound enabled, hold wall time at zero and advance only the audio clock.
    for (const { start, end, value } of mouthCues) {
      const t = (start + end) / 2;
      if (muted) b.tick((t - elapsed) * 1000);
      else b.ctx.currentTime = t;
      elapsed = t;
      assert.equal(actor.viseme, value);
      const index = words.findIndex(w => w.start <= t && t < w.end);
      if (index < 0) {
        assert.equal(actor.word, null);
        assert.equal(value, "rest");
      } else {
        const { start, end } = words[index];
        assert.equal(Object.isFrozen(actor.word), true);
        assert.deepEqual(actor.word, { text: spoken[index], index, start, end });
      }
    }
    if (muted) b.tick(1000 * duration);
    else b.ctx.currentTime = duration;
    assert.equal(actor.active, false);
    assert.equal(actor.word, null);
    assert.equal(actor.viseme, "rest");
    actor.say(text, { muted, rate: 1.15 });
    actor.stop();
    assert.equal(actor.word, null);
    assert.equal(actor.viseme, "rest");
  }
});

test("rapid score changes supersede queued worker jobs and discard stale replies", () => {
  const b = browser(), sent = [];
  let port, file;
  b.view.Blob = Blob;
  b.view.URL = { createObjectURL(f) { file = f; return "blob:speech"; }, revokeObjectURL() {} };
  b.view.Worker = class {
    constructor() { port = this; }
    postMessage(data) { sent.push(data); }
    terminate() { this.closed = true; }
  };
  const a = voicePreview(b.view), c = voicePreview(b.view, { speaker: "warm" });
  assert.equal(file, undefined, "rendering a preview card by itself is free");
  a.say("Ready?");
  assert.equal(sent.length, 2);
  for (let j = 1; j <= 50; j++) c.say(j + " points");
  assert.equal(a.active, false);
  assert.equal(c.text, "50 points");
  assert.equal(sent.length, 2);
  port.onmessage({ data: { id: sent[1].id, result: { duration: 1 } } });
  assert.equal(sent.length, 3);
  assert.equal(sent[2].text, "50 points");
  assert.equal(b.sources.length, 0);
  port.onerror({ preventDefault() {} });
  assert.ok(port.closed);
  assert.equal(b.sources.length, 1);
  const pcm = b.sources[0].buffer.getChannelData(0);
  assert.deepEqual(pcm, vocalFilter(VOICE)(plan("50 points", voiceSettings({ speaker: "warm" }))));
  c.say("51 points");
  assert.equal(b.sources.length, 2);
  assert.equal(b.sources[0].stopped, true);
});

test("prepared lines are silent, bounded and lower priority than live game events", () => {
  const b = browser(), sent = [];
  let worker;
  b.view.Blob = Blob;
  b.view.URL = { createObjectURL() { return "blob:voice"; }, revokeObjectURL() {} };
  b.view.Worker = class {
    constructor() { worker = this; }
    postMessage(data) { if (data.id) sent.push(data); }
    terminate() {}
  };
  const player = voicePlayer(b.view, VOICE, PHONES), actor = player.speaker(config);
  const answer = () => worker.onmessage({ data: { id: sent.at(-1).id,
    result: { duration: 1, words: [], mouthCues: [], samples: new Float32Array([0.2, 0.1]) } } });
  actor.prepare("Ready?");
  actor.prepare("Ready?");
  actor.prepare("Next");
  actor.prepare("Win!");
  assert.equal(sent.length, 1);
  assert.equal(b.ctx, undefined);
  assert.equal(actor.active, false);
  assert.equal(actor.text, "");
  assert.equal(player.spoken, false);
  answer();
  assert.equal(player.spoken, false);
  assert.equal(b.ctx, undefined);
  actor.say("Ready?");
  assert.equal(b.sources.length, 1, "cache hit in the user gesture");
  actor.prepare("Extra");
  assert.equal(actor.text, "Ready?");
  actor.say("Win!");
  answer();
  assert.equal(sent.at(-1).text, "Win!");
  answer();
  assert.equal(sent.at(-1).text, "Extra");
  assert.equal(b.sources.length, 2);
  actor.say("Extra");
  answer();
  assert.equal(b.sources.length, 3, "promote a hint that is already rendering");
  assert.deepEqual(sent.map(x => x.text), ["Ready?", "Next", "Win!", "Extra"]);
  actor.prepare("Ready?");
  assert.equal(sent.length, 4);
  for (let i = 0; i < 50; i++) actor.prepare("Round " + i);
  actor.say("A surprise!");
  answer();
  assert.equal(sent.at(-1).text, "A surprise!");
  answer();
  for (let i = 0; i < 8; i++) answer();
  assert.equal(sent.filter(x => x.text.startsWith("Round")).length, 6);
  assert.equal(b.sources.length, 4);
  actor.prepare("Next", { rate: 0.85 });
  assert.equal(sent.at(-1).rate, 0.85);
  worker.onerror();
  assert.equal(b.sources.length, 4, "a failed worker never plays a hint");
  assert.equal(actor.text, "A surprise!");
});

test("the actual exported worker and inline engine agree without any host speech or randomness", async () => {
  const b = browser();
  let file, worker;
  const sent = [];
  b.view.Blob = Blob;
  b.view.URL = { createObjectURL(f) { file = f; return "blob:voice"; }, revokeObjectURL() {} };
  b.view.Worker = class { constructor() { worker = this; } postMessage(data) { sent.push(data); } };
  const engine = voicePlayer(b.view, VOICE, PHONES);
  const actor = engine.speaker(config);
  actor.say(line);
  assert.equal(actor.word, null);
  assert.equal(actor.viseme, "rest");
  assert.equal(b.sources.length, 0);
  const self = { postMessage: data => worker.onmessage({ data }) };
  const math = Object.create(Math, { random: { value: () => assert.fail("No random draws in a voice") } });
  runInNewContext(await file.text(), { self, atob, Math: math });
  sent.forEach(data => self.onmessage({ data }));
  assert.equal(b.sources.length, 1);
  assert.deepEqual(b.sources[0].buffer.getChannelData(0), vocalFilter(VOICE)(plan(line, config)));
  b.ctx.currentTime = plan(line, config).words[1].start + 0.001;
  assert.equal(actor.word.text, "three");
  assert.equal(actor.word.index, 1);
  assert.ok(Object.isFrozen(actor.word));
});

test("alternate performances use whole rows from one actor and keep their own clock", () => {
  const slots = [1, 2, 3, 4];
  const perActor = VOICE.delivery.gain.length / VOICE.profiles.length;
  assert.equal(perActor, 204);
  const again = voicePlanner(VOICE, PHONES);
  for (const [i, speaker] of VOICE.profiles.entries()) {
    const cfg = voiceSettings({ speaker });
    const options = slots.map(take => plan("You win!", cfg, 1, take));
    const rows = options.map(a => a.segments[0].row);
    assert.equal(new Set(rows).size, 4);
    assert.deepEqual(plan("You win!", cfg), options[0]);
    for (const take of [0, 5, 2.3, null, "2", NaN]) assert.deepEqual(plan("You win!", cfg, 1, take), options[0]);
    for (const [j, x] of options.entries()) {
      assert.equal(Math.floor(rows[j] / perActor), i);
      assert.equal(x.speaker, i);
      assert.deepEqual(x.timbre, options[0].timbre);
      assert.deepEqual(x.words.map(w => w.sounds), options[0].words.map(w => w.sounds));
      assert.deepEqual(x, plan("You win!", cfg, 1, slots[j]));
      assert.equal(x.mouthCues.at(-1).end, x.duration);
    }
    const repeat = again("You win! You win! You win! You win! You win!", cfg);
    assert.deepEqual(repeat.segments.map(s => s.row), [...rows, rows[0]]);
    assert.deepEqual(again("You win! You win!", cfg, 1, 3).segments.map(s => s.row), rows.slice(2));
    assert.deepEqual(again("You win!", cfg), options[0]);
  }
});

test("prepared takes are cached separately and delivered by the actual worker", async () => {
  const b = browser(), sent = [];
  let file, worker;
  b.view.Blob = Blob;
  b.view.URL = { createObjectURL(f) { file = f; return "blob:voice"; }, revokeObjectURL() {} };
  b.view.Worker = class { constructor() { worker = this; } postMessage(data) { sent.push(data); } };
  const actor = voicePlayer(b.view, VOICE, PHONES).speaker(config);
  const self = { postMessage(data) { worker.onmessage({ data }); } };
  runInNewContext(await file.text(), { self, atob });
  self.onmessage({ data: sent.shift() });
  const phrase = "You win!";
  actor.prepare(phrase, { take: 3 });
  actor.prepare(phrase, { take: 3 });
  actor.prepare(phrase);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].take, 3);
  self.onmessage({ data: sent.shift() });
  self.onmessage({ data: sent.shift() });
  assert.equal(sent.length, 0);
  for (const take of [3, 1, 3, 70]) {
    actor.say(phrase, { take });
    assert.equal(sent.length, 0);
    assert.deepEqual(b.sources.at(-1).buffer.getChannelData(0), vocalFilter(VOICE)(plan(phrase, config, 1, take)));
  }
  assert.notDeepEqual(b.sources[0].buffer.getChannelData(0), b.sources[1].buffer.getChannelData(0));
});

test("a muted line or one before interaction cannot pass the voice playtest", () => {
  const view = new EventTarget();
  view.performance = { now: () => 0 };
  const script = networkScript(networks, true);
  runInNewContext(script.slice(NETWORK_TAG.length, -9), { window: view, atob });
  assert.equal(view.kitVoice, undefined);
  const actor = view.kitNetwork.voice();
  actor.say("Ready?");
  assert.equal(actor.spoken, false);
  assert.equal(view.kitNetwork.voice.spoken, false);
  view.dispatchEvent(new Event("keydown"));
  actor.prepare("Start!");
  assert.equal(actor.text, "Ready?");
  assert.equal(view.kitNetwork.voice.spoken, false);
  actor.say("Hello", { muted: true });
  assert.equal(view.kitNetwork.voice.spoken, false);
  const other = view.kitNetwork.voice();
  other.say("Go!");
  assert.equal(view.kitNetwork.voice.spoken, true);
  assert.deepEqual([...view.kitNetwork.used], ["voice"]);
  assert.equal(actor.active, true);
  assert.equal(actor.spoken, false);
  actor.say("Well done!");
  assert.equal(actor.spoken, true);
  assert.equal(other.active, false);
  assert.equal(actor.text, "Well done!");
  actor.stop();
  assert.equal(actor.spoken, false);
});

test("editing a voiced game removes the runtime until the new graph supplies a voice", () => {
  const original = "<!doctype html><canvas id='game'></canvas>";
  const page = gamePage(original, { networks });
  const { html, art } = unpackGame(page);
  assert.equal(html, original);
  assert.deepEqual(art, {});
  assert.doesNotMatch(gamePage(html, { art }), /kitVoice|nanoodle-voice|worker-src blob:|particlegan/i);
  assert.match(gamePage(html, { networks }), /nanoodle-files-networks/);
});

const roster = "Pip = Bright\r\n Sol = warm\nLux = clear\nMoss = deep";
const members = ["pip", "sol", "lux", "moss"];
function castPage(b, cast = roster, playtest = false) {
  const script = networkScript({ voice: JSON.stringify(voiceSettings({ cast })) }, playtest);
  runInNewContext(script.slice(NETWORK_TAG.length, -9), { window: b.view, atob });
  return b.view.kitNetwork.voice;
}

test("a saved game can direct one line and return to its Voice Network delivery on the next", () => {
  const b = browser();
  const settings = voiceSettings({ speaker: "warm", delivery: "upbeat", pace: 95 });
  const script = networkScript({ voice: JSON.stringify(settings) }, false);
  runInNewContext(script.slice(NETWORK_TAG.length, -9), { window: b.view, atob });
  const host = b.view.kitNetwork.voice();
  const read = delivery => {
    host.say(line, { take: 2, delivery });
    return b.sources.at(-1).buffer.getChannelData(0);
  };
  const filter = vocalFilter(VOICE);
  const original = read();
  assert.deepEqual(original, filter(plan(line, settings, 1, 2)));
  for (const delivery of ["gentle", "natural"]) {
    const samples = read(delivery);
    assert.deepEqual(samples, filter(plan(line, { ...settings, delivery }, 1, 2)));
    assert.notDeepEqual(samples, original);
    assert.deepEqual(read(), original);
  }
  assert.equal(b.view.kitNetwork.settings.voice.delivery, "upbeat");
});

test("cast is optional, canonical, finite and safe to put in a saved game", () => {
  const settings = voiceSettings({ cast: roster });
  assert.equal(settings.cast, "pip = bright\nsol = warm\nlux = clear\nmoss = deep");
  assert.deepEqual(readVoice(JSON.stringify(settings)), settings);
  assert.deepEqual(voiceSettings({ cast: "\t\n " }), config);
  assert.deepEqual(voiceSettings({ cast: [] }, key => key !== "cast"), config);
  for (const cast of ["5 = deep", "a = deep = deep", "A = clear\na = deep", "A = /a.wav", "A = http://bad",
    "X".repeat(25) + " = bright", "<x> = warm", roster + "\nX = clear", ["a = bright"], false, {}])
    assert.throws(() => voiceSettings({ cast }), { code: "invalid-setting" });
  const maxName = "a".repeat(24);
  const max = voiceSettings({
    cast: members.map((_, j) => maxName.slice(0, 23) + j + " = bright").join("\n"),
    pronunciations: Array.from("abcdefgh", x => x + " = " + Array(4).fill(maxName).join(" ")).join("\n"),
  });
  assert.deepEqual(readVoice(JSON.stringify(max)), max);
  const unnamed = castPage(browser(), "");
  assert.throws(() => unnamed("pip"), /Cast/);
});

test("the same prior rows sound different under the four speaker conditions", () => {
  assert.deepEqual(VOICE.profiles, ["bright", "warm", "clear", "deep"]);
  for (const group of ["pulses", "fricatives", "delivery", "accents", "phonation"]) {
    const generate = particles(VOICE[group]);
    const values = VOICE.profiles.map((_, index) => generate(0, 32, group === "accents" ? 4 * index : index));
    for (let i = 0; i < values.length; i++) {
      assert.deepEqual(values[i], generate(0, 32, group === "accents" ? 4 * i : i));
      for (let j = 0; j < i; j++) assert.ok(difference(values[i], values[j]) > 0.00001, group + " " + i + "/" + j);
    }
  }
});

test("the generated pulses drive the character's pitch and filter even with the other conditions fixed", () => {
  const bank = pulseBank(VOICE);
  const fixed = voicePlanner(VOICE, PHONES, () => bank(0));
  const outputs = [];
  for (const [i, speaker] of VOICE.profiles.entries()) {
    const { hz, timbre, waves } = bank(i);
    assert.equal(bank(i), bank(i), "reuse the character's generated bank");
    assert.deepEqual(pulseProfile(VOICE.readout, waves), { hz, timbre });
    assert.equal(timbre.indexOf(Math.max(...timbre)), i);
    assert.equal(fixed(line, voiceSettings({ speaker })).hz, bank(0).hz);
    // Keep the text, delivery, air and the settings' speaker at Bright.
    const select = () => bank(i);
    const result = voicePlanner(VOICE, PHONES, select)(line, config);
    assert.equal(result.hz, hz);
    const frames = result.segments[0].frames;
    for (const previous of outputs) assert.ok(difference(previous, frames) > 1e-4);
    outputs.push(frames);
  }
});

test("one connected model keeps independent captions, sound and interruptions for each name", () => {
  const b = browser();
  const changes = [];
  b.view.AudioContext.prototype.createGain = () => ({
    connect() {}, gain: { setTargetAtTime(level) { changes.push(level); } },
  });
  const voice = castPage(b);
  assert.deepEqual(Array.from(voice.names), members);
  assert.ok(Object.isFrozen(voice.names));
  const pip = voice("Pip"), moss = voice("moss");
  assert.equal(voice(" PIP "), pip);
  assert.equal(pip.id, "pip");
  assert.equal(moss.speaker, "deep");
  assert.throws(() => voice("constructor"), /Cast/);
  assert.throws(() => voice("pip", {}), /already bound/);
  assert.throws(() => voice("sol", {}), /Face Rig/);
  const actor = { face: true, json: { asset: { extras: { nanoodleFace: { poses: {} } } } } };
  assert.equal(voice("sol", actor), voice("sol"));
  pip.say(line);
  moss.say("Hello there.");
  assert.equal(b.sources.length, 2);
  assert.equal(pip.text, line);
  assert.equal(moss.text, "Hello there.");
  assert.ok(pip.active && moss.active);
  assert.equal(changes.at(-1), .5);
  b.ctx.currentTime = .16;
  assert.equal(pip.word.text, "Catch");
  assert.equal(moss.word.text, "Hello");
  pip.say("Next!", { delivery: "upbeat" });
  assert.ok(b.sources[0].stopped);
  assert.ok(!b.sources[1].stopped);
  assert.equal(moss.text, "Hello there.");
  b.sources[1].onended();
  assert.equal(changes.at(-1), 1);
  assert.equal(moss.active, false);
  assert.equal(moss.viseme, "rest");
  assert.equal(pip.text, "Next!");
  pip.stop();
  assert.equal(pip.active, false);
  assert.ok(b.sources[2].stopped);
});

test("two named 3D speakers keep their own model, mouth weights and audio clock", () => {
  const b = browser(), voice = castPage(b);
  function rig(key) {
    const poses = Object.fromEntries(["aa", "ee", "ou", "mbp", "fv", "ch", "etc", "th", "oh", "ih"]
      .map(pose => [pose, { [key]: 0.8 }]));
    return { face: true, json: { asset: { extras: { nanoodleFace: { poses } } } } };
  }
  const cat = rig("catJaw"), frog = rig("frogJaw");
  const pip = voice("Pip", cat), moss = voice("Moss", frog);
  assert.equal(voice("Pip", cat), pip);
  assert.equal(pip.model, cat);
  assert.equal(moss.model, frog);
  pip.say("Map, map, map.");
  b.ctx.currentTime = 0.12;
  moss.say("My name is Moss.");
  let found = false;
  for (let i = 0; i < 70; i++) {
    b.ctx.currentTime += 0.01;
    assert.ok(!("frogJaw" in pip.weights));
    assert.ok(!("catJaw" in moss.weights));
    if (pip.weights.catJaw > 0.1 && moss.weights.frogJaw > 0.1) {
      found = true;
      break;
    }
  }
  assert.ok(found, "both talking faces have animated jaws");
  const shape = moss.weights.frogJaw;
  pip.stop();
  assert.equal(pip.weights, undefined);
  assert.equal(moss.weights.frogJaw, shape);
  assert.equal(moss.active, true);
  b.ctx.currentTime += 10;
  assert.equal(moss.active, false);
  assert.equal(moss.weights, undefined);
});

test("identities survive new games, reversed call order, different delivery and cache reuse", () => {
  const reload = (cast, order) => {
    const b = browser(), voice = castPage(b, cast);
    const audio = {};
    for (const id of order) {
      const actor = voice(id);
      actor.say(line);
      audio[id] = b.sources.at(-1).buffer.getChannelData(0);
      actor.say("You won!", { delivery: "gentle", rate: 0.88 });
      actor.say(line);
      assert.deepEqual(b.sources.at(-1).buffer.getChannelData(0), audio[id]);
      assert.equal(actor, voice(id));
      actor.stop();
    }
    return audio;
  };
  const first = reload(roster, members);
  assert.deepEqual(first, reload(roster.split("\n").reverse().join("\n"), [...members].reverse()));
  for (const [i, id] of members.entries()) {
    for (const other of members.slice(0, i)) assert.notDeepEqual(first[id], first[other]);
    const selected = voiceSettings({ speaker: VOICE.profiles[i] });
    const expected = vocalFilter(VOICE)(plan(line, selected));
    assert.deepEqual(first[id], expected);
  }
});

test("a cast never duplicates the worker and a stale result cannot silence another name", () => {
  const b = browser(), sent = [];
  let port, workers = 0;
  b.view.Blob = Blob;
  b.view.URL = { createObjectURL() { return "blob:voice"; }, revokeObjectURL() {} };
  b.view.Worker = class {
    constructor() { port = this; workers++; }
    postMessage(job) { sent.push(job); }
    terminate() {}
  };
  const voice = castPage(b), pip = voice("pip"), sol = voice("sol");
  pip.prepare("Go!");
  sol.say("Stop!");
  pip.say("Go!");
  pip.say("New!");
  assert.equal(workers, 1);
  assert.equal(sent.filter(job => job.model).length, 1);
  const answer = () => port.onmessage({ data: { id: sent.at(-1).id, result: {
    samples: Float32Array.of(0, .01, 0), words: [], mouthCues: [], duration: 1,
  } } });
  assert.equal(sent.at(-1).settings.speaker, "bright");
  answer();
  assert.equal(b.sources.length, 0);
  assert.equal(sent.at(-1).settings.speaker, "warm");
  answer();
  assert.equal(b.sources.length, 1);
  assert.equal(sent.at(-1).text, "New!");
  answer();
  pip.stop();
  assert.ok(!b.sources[0].stopped);
  assert.equal(sol.text, "Stop!");
  assert.equal(b.sources[1].stopped, true);
});

test("connected pronunciation keeps word boundaries, captions and keys intact", () => {
  const linked = voicePlanner({ ...VOICE, connected: true,
    reductions: ["the", "your", "for", "are", "was", "can", "of"] }, PHONES);
  const reading = (s, target, p = linked) => {
    const found = p(s, config);
    const w = found.words.find(x => x.word === target);
    assert.ok(w.start >= 0 && w.start < w.end && w.end < found.duration);
    return w.sounds.map(([i]) => PHONES.phones[i]).join(" ");
  };
  for (const [s, w] of [["Go to", "to"], ["To", "to"], ["To bed.", "to"],
    ["Wait, to bed!", "to"], ["Go to A.", "to"], ["Go to XP.", "to"], ["Go to, then wait.", "to"],
    ["Move to orange.", "to"], ["Walk to Exit.", "to"], ["Go for it!", "for"], ["Can I?", "can"]]) {
    assert.equal(reading(s, w), reading(s, w, plan), s);
  }
  assert.equal(reading("Time to go.", "to"), "t ax");
  assert.equal(reading("Wait for me.", "for"), "f er");
  assert.equal(reading("You can jump.", "can"), "k ax n");
  assert.equal(reading("Go to the exit.", "the"), "dh iy");
  assert.equal(reading("Go to the bridge.", "the"), "dh ax");
  // After using a reduction the same word still has its full standalone reading.
  assert.equal(reading("Can.", "can"), reading("Can.", "can", plan));
  const text = "I was ready to go.";
  assert.equal(linked(text, config).spoken, text);
  assert.equal(reading(text, "was"), "w ax z");
});

test("packed weights decode exactly and detect truncation or surplus bytes", () => {
  const counts = Array(256).fill(0);
  counts[0] = 1593; counts[1] = 1365; counts[255] = 1138;
  const raw = Uint8Array.of(0, 1, 255, 0, 0, 255, 255, 1, 0, 255, 0, 1, 255, 0, 1, 1, 1, 0);
  const layer = [3, 2, [0.5, 0.25], [0, 1]];
  const expected = voiceLayers()([[...layer, raw]]);
  const decode = voiceLayers(counts);
  assert.deepEqual(decode([[...layer, [18, "CcRQXV6FKQ=="]]]), expected);
  assert.throws(() => decode([[...layer, [18, "CcRQXV6F"]]]), /Truncated/);
  assert.throws(() => decode([[...layer, [18, "CcRQXV6FKQA="]]]), /Invalid/);
  assert.throws(() => decode([[...layer, [1e9, "CcRQXV6FKQ=="]]]), /length/);
  assert.throws(() => voiceLayers(counts.slice(0, 255)), /table/);
  assert.throws(() => voiceLayers(counts.map(n => n || 0.1)), /frequency/);
  counts[1]--;
  assert.throws(() => voiceLayers(counts), /frequencies/);
});

// Isolate one control at a time from the calibrated release. Keep the
// shipped neural weights. Drop post-processing, learned boundaries and
// per-actor overrides so the zero condition has no hidden treatment.
const flat = { ...VOICE, performance: {}, tuning: undefined, subband: undefined,
  colour: undefined, breaks: undefined, pauses: undefined, stability: undefined,
  phonation: undefined, render: undefined };
const plain = voicePlanner(flat, PHONES);

test("speaker calibration remains local when alternating lines through one network", () => {
  const roles = { ...flat, tuning: [{ sibilance: -4, brightness: -0.25, pitchScale: 1.19 }, {}, {}, {}] };
  const creator = voicePlanner(roles, PHONES), render = vocalFilter(roles, pulseBank(roles));
  const compare = vocalFilter(flat, pulseBank(flat));
  const a = voiceSettings({ speaker: "bright" }), b = voiceSettings({ speaker: "warm" });
  const first = render(creator(line, a));
  const other = render(creator(line, b));
  assert.ok(difference(first, compare(plain(line, a))) > .01);
  assert.deepEqual(other, compare(plain(line, b)));
  assert.deepEqual(render(creator(line, a)), first);
  assert.deepEqual(creator(line, a).mouthCues, plain(line, a).mouthCues);
});

test("phrase controls keep one clock and the same caption vocabulary", () => {
  const full = { ...flat, performance: { phrasing: 0.88, linkage: 0.34, landing: 0.58, dynamics: 0.22, accentGain: 0.025 } };
  const speak = voicePlanner(full, PHONES);
  const render = vocalFilter(full, pulseBank(full));
  for (const s of ["One!", "Over here, jump past the block.", "Nice save. Still there?", "Try X."]) {
    const score = speak(s, config);
    assert.equal(score.spoken, plain(s, config).spoken);
    assert.equal(score.words.length, plain(s, config).words.length);
    assert.equal(score.mouthCues.at(-1).end, score.duration);
    const frames = render(score);
    assert.ok(frames.every(Number.isFinite));
    assert.ok(Math.abs(score.duration - frames.length / full.hz) <= 0.00501);
    for (const [i, cue] of score.mouthCues.entries()) {
      assert.ok(cue.end > cue.start);
      if (i) assert.equal(cue.start, score.mouthCues[i-1].end);
    }
  }
});

test("a learned short comma keeps one phrase and the same caption and mouth timing", () => {
  const make = bias => voicePlanner({ ...flat, pauses: [bias, ...Array(24).fill(0)] }, PHONES);
  const carry = make(-12), breathe = make(12);
  const s = "Wait, I can see it.";
  const a = carry(s, config), b = breathe(s, config);
  for (const score of [a, b]) {
    assert.equal(score.spoken, plain(s, config).spoken);
    assert.deepEqual(score.words.map(w => [w.word, w.mark]), plain(s, config).words.map(w => [w.word, w.mark]));
    assert.equal(score.mouthCues.at(-1).end, score.duration);
    assert.equal(score.mouthCues.filter(c => c.id > 0).length,
      score.words.reduce((n, w) => n + w.sounds.length, 0));
  }
  assert.equal(a.words[1].start, a.words[0].end);
  assert.ok(b.words[1].start > b.words[0].end + 0.08);
  for (const text of ["Wait. Look!", "Wait! Look.", "Wait?", "Press X, then turn.", "All clear,"]) {
    assert.deepEqual(carry(text, config).mouthCues, plain(text, config).mouthCues, text);
  }
  const long = carry("Quick, " + "go, ".repeat(65) + "stop.", config);
  assert.equal(long.words.length, 67);
  assert.ok(long.mouthCues.filter(c => !c.id).length > 2);
  assert.equal(long.mouthCues.at(-1).end, long.duration);
});

test("joining frication grains keeps power even and removes the hard 4 ms repeat", () => {
  const bank = grainOverlap => voiceSources({ ...flat, performance: { grainOverlap } }, transforms(512), 512);
  const base = bank(0), overlap = bank(0.5), size = flat.fricatives.mean.length;
  const hz = new Float64Array(3840).fill(144);
  // Measure equal-power output even at the new, shorter hop. Look at the
  // old 250 Hz component too, in case the change just moved the joins.
  function measure(noise, hop) {
    const bins = new Float64Array(hop);
    for (let i = 0; i < noise.length; i++) bins[i % hop] += noise[i] ** 2;
    let sum = 0, re = 0, im = 0;
    for (let j = 0; j < hop; j++) {
      const angle = j * 2 * Math.PI / hop;
      sum += bins[j];
      re += bins[j] * Math.cos(angle);
      im += bins[j] * Math.sin(angle);
    }
    return { span: 10 * Math.log10(Math.max(...bins) / Math.min(...bins)),
      power: sum / noise.length, repeat: Math.hypot(re, im) / sum };
  }
  for (const i of flat.profiles.keys()) {
    const ref = base(i).excite(hz, 80), joined = overlap(i).excite(hz, 80);
    assert.deepEqual(joined.source, ref.source);
    assert.deepEqual(joined.noise, overlap(i).excite(hz, 80).noise);
    const before = measure(ref.noise, size), after = measure(joined.noise, size);
    const moved = measure(joined.noise, size * 0.75);
    assert.ok(Math.abs(moved.power - 1) < 0.025);
    assert.ok(moved.span < 0.65 && moved.repeat < 0.015);
    assert.ok(after.repeat < 0.02 && after.repeat < before.repeat * 0.2);
    assert.ok(overlap(i).air.every(Number.isFinite));
  }
});

test("subsample timing keeps the pulse timbre steady between integer and half-sample delays", () => {
  const pulses = interpolation => voiceSources({ ...flat, performance: { interpolation, variation: 0 } },
    transforms(512), 512);
  const linear = pulses(0), bandlimited = pulses(1);
  // A half-integer period alternates between the two extreme fractional
  // delays. Compare high-frequency energy at even and odd pulse indices.
  function modulation(bank) {
    const period = 132.5;
    const { source } = bank.excite(new Float64Array(175).fill(flat.hz / period), 80);
    const energy = [0, 0];
    for (let k = 1; k <= 100; k++) {
      for (let j = -50; j < 54; j++) {
        const t = Math.round(period * k) + j;
        energy[k % 2] += (source[t] - source[t - 1]) ** 2;
      }
    }
    return Math.abs(10 * Math.log10(energy[0] / energy[1]));
  }
  for (const i of flat.profiles.keys()) {
    const a = modulation(linear(i)), b = modulation(bandlimited(i));
    assert.ok(Number.isFinite(b) && b < 0.25 && b < 0.1 * a);
  }
});

test("pulse tone compensation restores average linear-delay power in the speech band", () => {
  const bank = (interpolation, timingTone) => voiceSources(
    { ...flat, performance: { interpolation, timingTone } }, transforms(512), 512)(0);
  const raw = bank(1, 0), adjusted = bank(1, 1);
  assert.deepEqual(bank(0, 1).fold, bank(0, 0).fold);
  assert.deepEqual(raw.air, adjusted.air);
  for (let j = 0; j <= 192; j++) {
    // From DC to 6 kHz the short delay is close to all-pass. Higher bands
    // also need the measured roll-off near Nyquist.
    const power = Math.exp(2 * (raw.fold[j] - adjusted.fold[j]));
    const reference = (2 + Math.cos(Math.PI * j / 256)) / 3;
    assert.ok(Math.abs(power / reference - 1) < 0.016);
  }
  const hz = new Float64Array(42).fill(138);
  assert.deepEqual(raw.excite(hz, 80), adjusted.excite(hz, 80));
});

test("a fitted duration adjustment follows its speaker and preserves keys and clock", () => {
  const size = PHONES.phones.length;
  const rhythm = [size, 4 * size, 2 * size, 2 * size, 8, 12].map(n => Array(n).fill(0));
  rhythm[1].fill(250, 0, size);
  rhythm[4].fill(150, 4);
  const text = "Hold A to start.";
  const calibrated = voicePlanner({
    ...flat, rhythm, performance: { vowelTiming: 0.7, consonantTiming: 0.35 }
  }, PHONES);
  for (const index of [0, 1]) {
    const opt = voiceSettings({ speaker: flat.profiles[index] });
    const standard = plain(text, opt), reading = calibrated(text, opt);
    assert.deepEqual(voicePlanner({ ...flat, rhythm }, PHONES)(text, opt), standard);
    assert.equal(reading.words[1].key, true);
    const key = reading.words[1];
    for (const [i, current] of reading.mouthCues.entries()) {
      const original = standard.mouthCues[i];
      const vowel = /^[aeiou]/.test(PHONES.phones[current.id]);
      const fixed = current.start >= key.start && current.end <= key.end;
      const motion = Math.min(0.28, (index ? 0 : 0.25) + (vowel ? 0.15 : 0));
      const stretch = !current.id || fixed ? 1 : Math.exp(motion * (vowel ? 0.7 : 0.35));
      const ratio = (current.end - current.start) / (original.end - original.start);
      assert.ok(Math.abs(stretch - ratio) < 1e-6);
    }
    assert.equal(reading.mouthCues.at(-1).end, reading.duration);
    assert.equal(reading.spoken, standard.spoken);
  }
});

test("delivery labels, scales and gated layers agree before sampling a voice", () => {
  const cue = VOICE.delivery.direction;
  const decode = patch => particles({ ...VOICE.delivery, direction: { ...cue, ...patch } });
  assert.throws(() => decode({ width: 0 }), /delivery dimensions/);
  assert.throws(() => decode({ labels: ["gentle", "natural", "upbeat"] }), /delivery dimensions/);
  assert.throws(() => decode({ up: cue.input }), /delivery dimensions/);
  assert.throws(() => decode({ gate: [NaN, cue.gate[1]] }), /delivery scale/);
});

test("changing the delivery input is the only way the game selects a reading", () => {
  const { direction } = VOICE.delivery;
  assert.deepEqual(direction.labels, ["natural", "upbeat", "gentle"]);
  const withCue = cue => voicePlanner({ ...VOICE, delivery: { ...VOICE.delivery, direction: cue } }, PHONES);
  const disabled = withCue(undefined);
  // Keep every learned weight except the incoming Upbeat and Gentle columns.
  // Swapping just these two columns must exchange the entire performances.
  const [scale, blob] = direction.input;
  const input = Buffer.from(blob, "base64"), stride = input.length / direction.width;
  assert.equal(stride, VOICE.delivery.z + VOICE.profiles.length + direction.labels.length);
  for (let i = stride; i <= input.length; i += stride) {
    [input[i - 1], input[i - 2]] = [input[i - 2], input[i - 1]];
  }
  const switched = withCue({ ...direction, input: [scale, input.toString("base64")] });
  const [gain, packed] = direction.out;
  const zeros = Buffer.alloc(Buffer.from(packed, "base64").length);
  const ablated = withCue({ ...direction, out: [gain, zeros.toString("base64")] });
  const filter = vocalFilter(VOICE);
  for (const [i, speaker] of VOICE.profiles.entries()) {
    const text = ["Go!", "I found the key.", "Can you see me?", "Go! Go!"][i];
    const reading = (planner, delivery) => planner(text, voiceSettings({ speaker, delivery }), 1, i + 1);
    const natural = reading(plan, "natural");
    assert.deepEqual(natural, reading(disabled, "natural"));
    const rows = natural.segments.map(s => s.row);
    for (const [cue, other] of [["upbeat", "gentle"], ["gentle", "upbeat"]]) {
      const selected = reading(plan, cue);
      assert.deepEqual(selected.segments.map(s => s.row), rows);
      assert.equal(selected.key, natural.key);
      assert.equal(selected.hz, natural.hz);
      assert.deepEqual(selected.timbre, natural.timbre);
      assert.deepEqual(selected, reading(switched, other));
      assert.deepEqual(reading(disabled, cue), natural);
      const silentCue = reading(ablated, cue);
      assert.deepEqual(silentCue, natural);
      assert.deepEqual(filter(silentCue), filter(natural));
      assert.ok(difference(selected.segments[0].frames, natural.segments[0].frames) > 1e-4);
      assert.notDeepEqual(selected.segments[0].frames, reading(plan, other).segments[0].frames);
    }
  }
});

test("projection responds to an exclamation equally for each delivery input", () => {
  const acting = voicePlanner({ ...flat, performance: { projection: 0.73 } }, PHONES);
  const statement = "I can see the gate.";
  const stride = 10 + flat.frequencies;
  for (const delivery of ["natural", "upbeat", "gentle"]) {
    const profile = voiceSettings({ delivery });
    assert.deepEqual(acting(statement, profile), plain(statement, profile));
    const a = plain(line, profile), b = acting(line, profile);
    assert.deepEqual(a.mouthCues, b.mouthCues);
    assert.equal(a.duration, b.duration);
    const peak = segment => Math.max(...segment.frames.filter((_, i) => i % stride === 0));
    assert.equal(a.segments[0].row, b.segments[0].row);
    assert.ok(peak(b.segments[0]) - peak(a.segments[0]) > 0.1);
  }
});

test("a neural preference ranks complete generated takes and reads the optional register coordinate", () => {
  const channels = PHONES.phones.length + flat.profiles.length + 16;
  const zero = n => Array(n).fill(0), one = n => Array(n).fill(1);
  const cues = {
    center: zero(19), expansion: one(19), scale: one(19), sigma: 0.5,
    layers: [[1, 1, one(3), [1, 0, 0], new Uint8Array(3 * channels)]],
  };
  // Keep one small uncompressed 19-output generator for the legacy path.
  // The live delivery model is already packed and has 20 outputs.
  const d = {
    gain: one(144), z: 1, condition: 1, mean: zero(19), scale: one(19),
    prior: Uint8Array.from({ length: 144 }, (_, i) => i % 36),
    layers: [[1, 1, one(19).map(() => .01), zero(19), Buffer.alloc(19 * 5, 1).toString("base64")]],
  };
  const ordinary = { ...d, cues };
  const [k, dilation, scale, bias, text] = d.layers.at(-1);
  const bytes = Buffer.from(text, "base64");
  const registered = {
    ...ordinary, mean: [...d.mean, 1.25], scale: [...d.scale, 1],
    layers: [...d.layers.slice(0, -1), [k, dilation, [...scale, 1], [...bias, 0],
      Buffer.concat([bytes, Buffer.alloc(bytes.length / bias.length)]).toString("base64")]],
  };
  const speak = (delivery, register = 0) => voicePlanner({ ...flat, delivery, performance: { register } }, PHONES);
  const short = speak(ordinary), extra = speak(registered), raised = speak(registered, 0.5);
  for (const [i, speaker] of ["bright", "warm", "clear", "deep"].entries()) {
    const profile = voiceSettings({ speaker });
    const a = short(line, profile), b = extra(line, profile), c = raised(line, profile);
    assert.deepEqual(a, b);
    assert.deepEqual(a.mouthCues, c.mouthCues);
    const before = a.segments[0], after = c.segments[0];
    assert.equal(Math.floor(before.row / 36), i);
    assert.equal(before.row, after.row);
    assert.deepEqual(before.times, after.times);
    const n = 10 + flat.frequencies;
    const shift = after.frames.filter((_, j) => j % n === 0).map((v, j) => v - before.frames[j * n]);
    assert.ok(shift.some(v => Math.abs(v - 0.625) < 0.0001));
    assert.deepEqual(raised(line, profile), c);
  }
});

test("the two attack bands are independent, repeatable, optional and local to a voice", () => {
  const bank = pulseBank(flat);
  const line = plain("Six silver stars.", config);
  const normal = vocalFilter(flat, bank)(line);
  const render = performance => vocalFilter({ ...flat, performance }, bank)(line);
  assert.deepEqual(render({ lowAttack: 0, highAttack: 0 }), normal);
  const low = render({ lowAttack: 0.6 });
  const high = render({ highAttack: 0.4 });
  assert.notDeepEqual(low, high);
  for (const signal of [low, high, render({ lowAttack: 0.9, highAttack: 0.75 })]) {
    assert.equal(signal.length, normal.length);
    assert.ok(signal.every(v => Number.isFinite(v) && Math.abs(v) <= 1));
    assert.notDeepEqual(signal, normal);
  }
  const tuning = Array.from({ length: 4 }, () => ({}));
  const other = (line.speaker + 1) % 4;
  tuning[other].lowAttack = 0.6;
  assert.deepEqual(vocalFilter({ ...flat, tuning }, bank)(line), normal);
  tuning[line.speaker].lowAttack = 0.6;
  const tuned = vocalFilter({ ...flat, tuning }, bank);
  assert.deepEqual(tuned(line), low);
  assert.deepEqual(tuned(line), low);
});

test("adaptive consonant balance leaves the playing clock alone", () => {
  const data = { ...flat, performance: { balance: 0.64 } };
  const line = plain("Six silver stars.", config), bank = pulseBank(data);
  const normal = vocalFilter(flat, bank)(line), changed = vocalFilter(data, bank)(line);
  assert.equal(changed.length, normal.length);
  assert.ok(changed.every(Number.isFinite));
  assert.notDeepEqual(changed, normal);
  assert.deepEqual(changed, vocalFilter(data, bank)(line));
});

test("phone colours are tied to the labelled sounds and never move words or pitch", () => {
  const phrase = "Zoe sees seven seals.";
  const original = plain(phrase, config);
  const centers = [270, 970, 2050, 3740, 5790];
  const offsets = Array.from({ length: 4 }, () => Array(PHONES.phones.length * 18).fill(0));
  const z = PHONES.phones.indexOf("z"), row = offsets[original.speaker];
  row.fill(-275, z * 18, (z + 1) * 18);
  const hear = performance => voicePlanner({ ...flat, performance, colour: { centers, offsets } }, PHONES)(phrase, config);
  assert.deepEqual(hear({}), original);
  assert.deepEqual(hear({ vowelColour: 1 }), original);
  const result = hear({ consonantColour: 1 });
  assert.deepEqual(result.mouthCues, original.mouthCues);
  assert.deepEqual(result.words, original.words);
  assert.equal(result.duration, original.duration);
  const n = flat.frequencies + 10;
  let changes = 0;
  for (const [j, segment] of result.segments.entries()) {
    const previous = original.segments[j];
    assert.deepEqual(segment.times, previous.times);
    assert.equal(segment.row, previous.row);
    for (let i = 0; i < segment.times.length; i++) {
      const t = segment.times[i];
      const phone = original.mouthCues.find(c => c.start <= t && t < c.end);
      assert.equal(segment.frames[i * n], previous.frames[i * n]);
      if (phone?.id === z) {
        assert.ok(segment.frames[i * n + 1] < previous.frames[i * n + 1]);
        changes++;
      } else {
        assert.deepEqual(segment.frames.subarray(i * n, i * n + n), previous.frames.subarray(i * n, i * n + n));
      }
    }
  }
  assert.ok(changes > 0);
});

test("subband gains preserve the dry take, timing and broadband normalization", () => {
  const phrase = plain("Six silver stars.", config);
  const bank = pulseBank(flat), dry = vocalFilter(flat, bank)(phrase);
  const centers = [2, 5, 9, 15, 24, 35, 52], bias = centers.map(() => 0);
  const layer = [1, 1, centers.map(() => 1), bias, new Uint8Array(7 * 28)];
  const subband = { centers, limit: 0.86, layers: [layer] };
  const render = equalization => vocalFilter({ ...flat, subband, performance: { equalization } }, bank)(phrase);
  assert.deepEqual(render(), dry);
  bias.fill(0.45);
  assert.ok(difference(render(), dry) < 1e-6);
  bias.fill(-0.5, 4);
  const filtered = render(), partial = render(0.5);
  assert.deepEqual(render(0), dry);
  assert.equal(filtered.length, dry.length);
  assert.ok(filtered.every(v => Number.isFinite(v) && Math.abs(v) <= 1));
  assert.ok(difference(partial, dry) > 0.001);
  assert.ok(difference(partial, dry) < difference(filtered, dry));
  assert.deepEqual(render(1), filtered);
  subband.rotation = 1.4;
  subband.layers = [[1, 1, Array(14).fill(1), [...bias.fill(0), ...Array(7).fill(0.3)], new Uint8Array(14 * 28)]];
  const rotated = render(1);
  assert.equal(rotated.length, dry.length);
  assert.ok(rotated.every(Number.isFinite));
  assert.ok(difference(dry, rotated) > 0.001);
  assert.deepEqual(render(0), dry);
  assert.deepEqual(render(1), rotated);
});

test("pulse coupling follows vocal pitch, leaves unvoiced air alone and preserves pulse identity", () => {
  const sources = breathPulse => voiceSources({
    ...flat, performance: { grainOverlap: 1, breathPulse, breathPhase: -0.0625 }
  }, transforms(512), 512)(1);
  const plain = sources(0), coupled = sources(0.6), hop = 80;
  const notes = new Float64Array(1800);
  const mask = new Float32Array(notes.length);
  function energy(noise, hz) {
    let power = 0, re = 0, im = 0;
    for (let j = 0; j < noise.length; j++) {
      const theta = 2 * Math.PI * j * hz / flat.hz, p = noise[j] ** 2;
      power += p;
      re += p * Math.cos(theta);
      im += p * Math.sin(theta);
    }
    return { power, depth: Math.hypot(re, im) / power };
  }
  for (const f of [108, 193]) {
    notes.fill(f);
    const basic = plain.excite(notes, hop);
    assert.deepEqual(coupled.excite(notes, hop, null, mask.fill(0)), basic);
    const voiced = coupled.excite(notes, hop, null, mask.fill(1));
    assert.deepEqual(basic.source, voiced.source);
    const { depth, power } = energy(voiced.noise, f);
    assert.ok(depth > 0.47 && depth < 0.61);
    assert.ok(Math.abs(power / energy(basic.noise, f).power - 1) < 0.035);
    assert.ok(energy(voiced.noise, 250).depth < 0.03);
  }
});

test("calibrating pitch movement inside vowels keeps their centres and the same ParticleGAN take", () => {
  const actor = voicePlanner({ ...flat, tuning: [{ vowelTurn: 0.72 }, {}, {}, {}] }, PHONES);
  const stride = 10 + flat.frequencies;
  for (let i = 0; i < 2; i++) {
    const options = voiceSettings({ speaker: flat.profiles[i] });
    const text = "I really believe you. Are you okay?";
    const a = plain(text, options), b = actor(text, options);
    assert.deepEqual(a.mouthCues, b.mouthCues);
    if (i) { assert.deepEqual(a, b); continue; }
    let changed = 0;
    let slot = 0;
    for (const [j, { frames, row, times }] of a.segments.entries()) {
      const after = b.segments[j];
      assert.equal(row, after.row);
      assert.deepEqual(times, after.times);
      for (let k = 0; k < times.length; k++) {
        const first = k * stride;
        assert.deepEqual(frames.subarray(first + 1, first + stride), after.frames.subarray(first + 1, first + stride));
        const cue = a.mouthCues[slot + Math.floor(k / flat.steps)];
        const d = Math.abs(frames[first] - after.frames[first]);
        assert.ok(d <= 1.8 * 0.72 + 1e-6);
        if (/^[aeiou]/.test(PHONES.phones[cue.id]) && k % flat.steps === (flat.steps >> 1)) {
          assert.equal(d, 0);
        }
        if (d > 0.02) changed++;
      }
      slot += times.length / flat.steps;
    }
    assert.ok(changed > 12);
  }
});


test("a long delivery keeps the last few words together and scores interior word boundaries", () => {
  const breaks = { values: Array(9).fill(0), words: { before: [0, 0, 9, 0] } };
  const say = voicePlanner({ ...flat, breaks }, PHONES);
  const short = "The hunters were still arguing and roaring like some semi-human amphibious breed.";
  const original = plain(short, config), joined = say(short, config);
  assert.equal(original.segments.length, 2);
  assert.equal(joined.segments.length, 1);
  assert.deepEqual(joined.words.map(w => w.word), original.words.map(w => w.word));
  const long = "We need to take the trail along the river before we try to get all the way back to the house at the very top of that hill.";
  const reading = say(long, config);
  const cut = reading.words.findIndex(w => w.word === "before");
  assert.equal(reading.segments.length, 2);
  assert.ok(reading.words[cut].start > reading.words[cut - 1].end + .05);
  const sentence = "Take the red key. Press X now!";
  assert.deepEqual(say(sentence, config), plain(sentence, config));
  const many = say("Walk through the gate and ".repeat(12) + "press X.", config);
  assert.ok(many.segments.length > 2);
  for (const result of [reading, joined, many]) {
    assert.equal(result.mouthCues.at(-1).end, result.duration);
    const cues = result.mouthCues.filter(c => c.id).map(c => c.id);
    assert.deepEqual(cues, result.words.flatMap(w => w.sounds.map(([id]) => id)));
    for (const segment of result.segments) assert.ok(segment.times.length <= 66 * flat.steps);
  }
});


test("a syllable preference selects a generated row without writing the desired pitch to the frames", () => {
  const width = PHONES.phones.length + flat.profiles.length + 16;
  const zeros = n => Array(n).fill(0), ones = n => Array(n).fill(1);
  const prior = Uint8Array.from({ length: 32 }, (_, i) => i % 2 ? 1 : 255);
  const weights = new Uint8Array(17 * 15);
  for (const k of [2, 4, 6]) weights[17 * k] = 1;
  const accents = {
    z: 1, condition: 1, prior, gain: ones(32), syllables: 2, movement: 0.8,
    mean: zeros(15), scale: ones(15), layers: [[1, 1, ones(15), zeros(15), weights]],
  };
  function perform(offset, amount, rows = prior, observe) {
    const rank = {
      scale: ones(5), gain: ones(5), radius: 5,
      layers: [[1, 1, ones(5), [offset, offset, offset, 0, 0], new Uint8Array(5 * width)]],
    };
    const voice = { ...flat, accents: { ...accents, rank, prior: rows }, performance: { accentPitch: amount } };
    return voicePlanner(voice, PHONES, undefined, observe)("Bring the blue key home.", config);
  }
  const trace = [];
  const high = perform(10, 1), low = perform(-10, 1);
  assert.deepEqual(perform(10, 1, prior, (...row) => trace.push(row)), high);
  assert.equal(trace.length, high.mouthCues.filter(c => /^[aeiou]/.test(PHONES.phones[c.id])).length);
  assert.ok(trace.every(([group, slot, n], i) => n === 2 && (slot === 0 || slot === 1)
    && (group >= 2) === (i === trace.length - 1)));
  assert.deepEqual(high.words, low.words);
  assert.deepEqual(high.mouthCues, low.mouthCues);
  assert.ok(difference(high.segments[0].frames, low.segments[0].frames) > 0.01);
  assert.deepEqual(perform(-10, 0), perform(10, 0));
  // No change is possible if all the served particles have the same code.
  const one = new Uint8Array(32).fill(1);
  assert.deepEqual(perform(-10, 1, one), perform(10, 1, one));
  function fit(value, gain, rows = prior, offsets) {
    const preference = {
      scale: ones(12), center: zeros(12), plain: true, offsets,
      layers: [[1, 1, ones(12), [value, ...zeros(11)], new Uint8Array(12 * width)]],
    };
    const voice = { ...flat, accents: { ...accents, prior: rows, affinity: preference }, performance: { affinity: gain } };
    return voicePlanner(voice, PHONES)("Bring the blue key home.", config);
  }
  // The learned score can only select one of the available rows.
  assert.deepEqual(fit(8, 0), perform(0, 0));
  const prefer = side => Array.from({ length: 16 }, () => [side, -side]);
  assert.deepEqual(fit(0, 0, prior, prefer(1)), fit(8, 0));
  assert.deepEqual(fit(0, 4, one, prefer(-1)), fit(0, 4, one, prefer(1)));
  assert.ok(difference(fit(0, 4, prior, prefer(1)).segments[0].frames,
    fit(0, 4, prior, prefer(-1)).segments[0].frames) > 0.01);
  assert.deepEqual(fit(8, 4), fit(-8, 4, one));
  assert.deepEqual(fit(-8, 4), fit(8, 4, new Uint8Array(32).fill(255)));
  assert.deepEqual(fit(-8, 4, one), fit(8, 4, one));
  assert.ok(difference(fit(-8, 4).segments[0].frames, fit(8, 4).segments[0].frames) > 0.01);
});

test("a shared s can last longer without duplicating a word, a sound or a mouth cue", () => {
  const make = (sLength, sValley) => voicePlanner({
    ...flat, performance: { ...flat.performance, sLength, sValley }
  }, PHONES);
  const lengthen = make(1.8, 0), dip = make(0, 1.35), both = make(1.8, 1.35);
  for (const text of ["The next round cost seven coins.", "Costs. Seven!", "Pass it."]) {
    assert.deepEqual(both(text, config), plain(text, config));
  }
  const text = "The next round costs seven coins.";
  const original = plain(text, config), held = lengthen(text, config), emphasized = dip(text, config);
  const result = both(text, config);
  assert.deepEqual(emphasized.mouthCues, original.mouthCues);
  assert.notDeepEqual(emphasized.segments[0].frames, original.segments[0].frames);
  assert.deepEqual(result.mouthCues, held.mouthCues);
  assert.notDeepEqual(result.segments[0].frames, held.segments[0].frames);
  assert.equal(result.spoken, original.spoken);
  const ids = score => score.mouthCues.map(c => c.id);
  assert.deepEqual(ids(result), ids(original));
  assert.deepEqual(result.words.map(w => w.sounds), original.words.map(w => w.sounds));
  const end = result.words[3].end;
  assert.equal(end, result.words[4].start);
  const j = result.mouthCues.findIndex(c => c.start === end);
  assert.ok(j > 0);
  assert.equal(result.mouthCues[j - 1].id, result.mouthCues[j].id);
  const span = score => score.mouthCues[j].end - score.mouthCues[j - 1].start;
  assert.ok(span(result) > span(original));
  assert.ok(Math.abs(span(result) - span(original) - (result.duration - original.duration)) < 1e-6);
  assert.equal(result.mouthCues.at(-1).end, result.duration);
});

test("a clear final stop affects the right cluster and emits no extra vowel", () => {
  const clearer = voicePlanner({ ...flat, performance: { ...flat.performance, stopRelease: 1 } }, PHONES);
  for (const text of ["I walk twice.", "I walked alone.", "They walked. Turn right.", "It took time."]) {
    assert.deepEqual(clearer(text, config), plain(text, config));
  }
  for (const text of ["I walked twice.", "I moved there.", "I asked twice and turned to run."]) {
    const a = plain(text, config), b = clearer(text, config);
    assert.equal(b.spoken, a.spoken);
    assert.deepEqual(b.words.map(w => w.sounds), a.words.map(w => w.sounds));
    assert.deepEqual(b.mouthCues.map(c => c.id), a.mouthCues.map(c => c.id));
    assert.equal(b.duration, b.mouthCues.at(-1).end);
    assert.ok(b.duration >= a.duration);
    const { frames } = b.segments[0], before = a.segments[0].frames;
    assert.notDeepEqual(frames, before);
    assert.equal(frames.length, before.length);
    const width = flat.frequencies + 10;
    for (let i = 0; i < frames.length; i += width) {
      assert.equal(frames[i], before[i]);
      const cue = b.mouthCues[Math.floor(i / (flat.steps * width))];
      if (!["t", "d"].includes(PHONES.phones[cue.id])) {
        assert.deepEqual(frames.subarray(i, i + width), before.subarray(i, i + width));
      }
    }
  }
});

test("quiet endings and closure duration can be tuned independently", () => {
  const make = controls => voicePlanner({
    ...flat, performance: { ...flat.performance, stopRelease: 1, ...controls }
  }, PHONES);
  const full = make({}), guided = make({ stopFocus: 1 }), fixed = make({ stopHold: 0 });
  let attenuated = false;
  for (const line of ["We kicked the ball.", "I helped them.", "Wind turned the ship.", "They warned us."]) {
    const base = plain(line, config), a = full(line, config), b = guided(line, config), c = fixed(line, config);
    assert.deepEqual(c.mouthCues, base.mouthCues);
    assert.deepEqual(c.segments[0].frames, a.segments[0].frames);
    assert.equal(b.spoken, base.spoken);
    assert.ok(base.duration <= b.duration && b.duration <= a.duration);
    if (difference(a.segments[0].frames, b.segments[0].frames) > 1e-4) attenuated = true;
  }
  assert.ok(attenuated);
});
