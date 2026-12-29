import test from "node:test";
import assert from "node:assert/strict";
import { openGameHost } from "../src/game-host.mjs";
import { makePng, makeWav } from "../conformance/lib/media.mjs";
import { bytesToDataUrl, dataUrlBytes } from "../src/media.mjs";
import { gamePage, unpackGame } from "../src/game-kit.mjs";
import { describeModel } from "../src/asset-references.mjs";
import { gameReferences } from "../src/game-references.mjs";

process.env.NANOODLE_CHROME_NO_SANDBOX ??= "1";

function soundWithMarkers() {
  const wav = makeWav({ seconds: 1, rate: 16000, channels: 2, level: [0, 0] });
  for (let s = 0; s < 16000; s++) {
    if (!(s >= 1600 && s < 4800 || s >= 9600 && s < 12800)) continue;
    const v = Math.round(14000 * Math.sin(s * Math.PI / 20));
    wav.writeInt16LE(v, 44 + 4 * s); wav.writeInt16LE(-v, 46 + 4 * s);
  }
  const cue = Buffer.alloc(36);
  cue.write("cue "); cue.writeUInt32LE(28, 4); cue.writeUInt32LE(1, 8);
  cue.writeUInt32LE(7, 12); cue.write("data", 20); cue.writeUInt32LE(5600, 32);
  const names = Buffer.alloc(30);
  names.write("LIST"); names.writeUInt32LE(22, 4); names.write("adtllabl", 8);
  names.writeUInt32LE(10, 16); names.writeUInt32LE(7, 20); names.write("swing", 24);
  const file = Buffer.concat([wav, cue, names]);
  file.writeUInt32LE(file.length - 8, 4);
  return bytesToDataUrl(file, "audio/wav");
}

test("the local survey distinguishes markers, abrupt sounds, activity, silence and large visual changes", async t => {
  const { play, close } = await openGameHost();
  t.after(close);
  const image = bytesToDataUrl(makePng(32, 24, "#ff000080"), "image/png");
  const blue = bytesToDataUrl(makePng(32, 24, "#0000ff"), "image/png");
  const video = { width: 32, height: 24, seconds: 4, sound: false, stills: [image, image, blue, blue] };
  const audio = soundWithMarkers();
  const art = { image, audio, video: "data:video/mp4;base64,AAAA" };
  const refs = await gameReferences({ art, images: { image }, three: null, videos: { video }, clips: {}, sees: true, play });
  const { artInfo, forCall } = refs;
  assert.deepEqual(artInfo.image.bounds, [0, 0, 32, 24]);
  assert.equal(artInfo.image.alpha, true);
  assert.deepEqual(artInfo.image.palette, ["#ff0000"]);
  assert.equal(artInfo.audio.seconds, 1);
  assert.equal(artInfo.audio.channels, 2);
  assert.deepEqual(artInfo.audio.cues, [{ id: 7, label: "swing", time: .35 }]);
  assert.deepEqual(artInfo.audio.onsets, [.1, .6]);
  assert.deepEqual(artInfo.audio.activity, [[.1, .3], [.6, .8]]);
  assert.equal(artInfo.audio.energy.length, 16);
  assert.equal(artInfo.video.changes.length, 1);
  assert.equal(artInfo.video.changes[0][0], 2);
  for (const phase of ["build", "change", "repair"]) {
    const { text, urls } = forCall(phase);
    assert.match(text, /window\.artInfo/);
    assert.match(text, /#ff0000/);
    assert.match(text, /swing.*0\.35|0\.35.*swing/);
    assert.match(text, /onsets.*0\.1.*0\.6/i);
    assert.match(text, /visual change.*2/i);
    assert.doesNotMatch(text, /base64|RIFF|IDAT|frameData/);
    assert.deepEqual(urls, phase === "repair" ? [] : [image]);
  }
  const body = "<!doctype html><canvas></canvas>";
  const page = gamePage(body, { art, artInfo, videos: { video } });
  assert.deepEqual(unpackGame(page), { html: body, art });
  assert.doesNotMatch(page, /function assetSurvey|function levels/);
  assert.ok(!page.includes(blue));
  const probe = gamePage('<script>window.__kit.probe = () => window.artInfo</script>', { art, artInfo, playtest: true });
  assert.deepEqual(await play(probe, "probe", []), artInfo);

  const silent = bytesToDataUrl(makeWav({ level: [0] }), "audio/wav");
  const quiet = await play(gamePage("", { art: { audio: silent }, playtest: true, survey: true }), "survey", []);
  assert.deepEqual(quiet.audio.activity, []);
  assert.deepEqual(quiet.audio.onsets, []);
  assert.ok(quiet.audio.energy.every(v => v === 0));
  const damaged = await play(gamePage("", { art: { audio: "data:audio/mpeg;base64,AAAA" }, playtest: true, survey: true }), "survey", []);
  assert.deepEqual(damaged.audio, {});
});

test("measured timelines stay bounded and the full file stays local when a readable timing is unavailable", async () => {
  const audio = soundWithMarkers();
  const refs = await gameReferences({ art: { audio }, images: {}, videos: {}, clips: {}, sees: true, play: async () => ({
    audio: { seconds: 60, channels: 1, energy: [8], onsets: Array.from({ length: 200 }, (_, i) => i / 4),
      activity: [[.2, 1]], cues: Array.from({ length: 80 }, (_, i) => ({ id: i, time: i / 2 })), raw: audio }
  }) });
  const { text } = refs.forCall("repair");
  assert.ok(text.length < 1250);
  assert.ok(!text.includes(audio));
  assert.ok(!JSON.stringify(refs.artInfo).includes(audio));
  assert.equal(refs.artInfo.audio.cues.length, 80);
  assert.ok(text.includes("49.75"));
  const empty = await gameReferences({ art: { audio }, images: {}, videos: {}, clips: {}, sees: true, play: async () => { throw Error("bad codec"); } });
  assert.match(empty.forCall("build").text, /art\.audio/);
  assert.ok(!empty.forCall("build").text.includes("onsets"));
  assert.ok(dataUrlBytes(audio).bytes.length > 60000);
  const timed = await gameReferences({ art: { audio }, images: {}, videos: {}, clips: {}, sees: true,
    play: async () => ({ audio: { seconds: 800 } }) });
  assert.match(timed.forCall("build").text, /art\.audio: 800 s\./);
  assert.doesNotMatch(timed.forCall("build").text, /undefined/);
});

test("model descriptions distinguish off-centre rest bounds, joint counts and timed animation poses", () => {
  const words = describeModel("model", { min: [-3, -1, 2], max: [-1, 4, 5], size: [2, 5, 3], floor: -1, triangles: 24,
    joints: 6, clips: [{ name: "jump", seconds: 2, loop: false, poses: [.4, 1.6] }], parts: ["hero"] });
  assert.match(words, /bounds.*\[-3,-1,2\].*\[-1,4,5\]/i);
  assert.match(words, /6 joints/i);
  assert.match(words, /jump.*2 s, once.*0\.4.*1\.6/);
});

test("a large library groups repetitions while a game can read the timing and stride of every take", async () => {
  const clips = Array.from({ length: 8 }, (_, n) => ["Walk", "Run", "Sneak", "Limp", "Jump", "Look"].map((name) => ({
    name: name + (n ? " " + (n + 1) : ""), seconds: n ? .75 : 1, moveset: true, travel: [0, 0, n / 10], loop: name !== "Jump",
  }))).flat();
  clips.push({ name: "Look 9", seconds: 2.5, loop: false, keyTimes: [0, 1, 2.5] });
  const m = { size: [1, 2, 1], triangles: 1200, floor: 0, clips, parts: [] };
  const three = { info: { model: m }, words: describeModel("model", m) };
  const { artInfo, forCall } = await gameReferences({ art: {}, images: {}, videos: {}, three, clips: {}, sees: false });
  const { text } = forCall("build");
  assert.match(text, /"Walk" .*travel \[0,0,0\].*suffixes 2\/3\/4\/5\/6\/7\/8/);
  assert.match(text, /"Look 9" \(2.5 s, once\) keys at 0\/1\/2\.5 s/);
  assert.doesNotMatch(text, /"Walk 8"/);
  assert.match(text, /displacement per cycle/);
  assert.equal(artInfo.model.clips.length, 49);
  assert.deepEqual(artInfo.model.clips.find((c) => c.name === "Walk 8"), { name: "Walk 8", seconds: .75, loop: true, moveset: true, travel: [0, 0, .7] });
});
