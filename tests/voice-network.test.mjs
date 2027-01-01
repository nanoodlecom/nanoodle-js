import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { voicePlayer, voicePreview } from "../src/voice/player.mjs";
import { networkScript, NETWORK_TAG } from "../src/game-networks.mjs";
import { readNetworks } from "../src/game-network-settings.mjs";
import { voiceSettings } from "../src/voice/settings.mjs";
import { particles, pulseBank, pulseProfile } from "../src/voice/network.mjs";
import { voicePlanner } from "../src/voice/plan.mjs";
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
    const length = delivery => ["Ready.", "Go to the next room.", "Find another key in the tower near the bridge."]
      .reduce((sum, text) => sum + phrase(text, delivery).duration, 0);
    const natural = length("natural");
    assert.ok(length("upbeat") < natural && natural < length("gentle"), speaker);
    const lastVowel = text => {
      const { segments, mouthCues } = phrase(text);
      const vowel = mouthCues.findLastIndex(({ id }) => /^[aeiou]/.test(PHONES.phones[id]));
      const center = vowel * VOICE.steps + (VOICE.steps >> 1);
      return segments[0].frames[center * (VOICE.frequencies + 10)];
    };
    for (const text of ["Ready", "You found the map", "You think we can win this round"])
      assert.ok(lastVowel(text + "?") > lastVowel(text + "."), speaker + " " + text);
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
  for (const name of ["pulses", "fricatives", "delivery"]) {
    const g = VOICE[name];
    const inferred = particles(g)();
    const n = g.mean.length;
    assert.ok(inferred.every(Number.isFinite));
    assert.ok(difference(inferred.slice(0, n), inferred.slice(n, 2*n)) > .0001, name);
    const disabled = { ...g, prior: Buffer.alloc(g.z * g.gain.length).toString("base64") };
    const edited = { ...VOICE, [name]: disabled };
    if (name === "delivery") {
      const alt = voicePlanner(edited, PHONES)(line, config);
      assert.notEqual(reference.duration, alt.duration);
      assert.ok(difference(reference.segments[0].frames, alt.segments[0].frames) > 1e-4);
    } else {
      assert.ok(difference(pcm, vocalFilter(edited)(reference)) > 1e-4, name);
    }
  }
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
  for (const group of ["pulses", "fricatives", "delivery"]) {
    const generate = particles(VOICE[group]);
    const values = VOICE.profiles.map((_, index) => generate(0, 32, index));
    for (let i = 0; i < values.length; i++) {
      assert.deepEqual(values[i], generate(0, 32, i));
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
