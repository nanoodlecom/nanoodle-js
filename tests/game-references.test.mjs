import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildGame, GAME_REPAIR_MODEL } from "../src/game.mjs";
import { patchPictures } from "../src/asset-references.mjs";
import { gameReferences, previewSheet } from "../src/game-references.mjs";
import { editableSource } from "../src/edit-source.mjs";
import { bytesToDataUrl, dataUrlBytes } from "../src/media.mjs";
import { writeNote } from "../src/png-note.mjs";
import { spriteKit } from "../src/sprite-kit.mjs";
import { PNG_DATA_URL } from "./harness/mock-server.mjs";

const apng = bytesToDataUrl(readFileSync(new URL("./fixtures/sprite-images/first.apng", import.meta.url)), "image/png");
const jpeg = (text) => "data:image/jpeg;base64," + Buffer.from(text).toString("base64");
const screenshot = jpeg("the playtest"), preview = jpeg("an animation preview");
const data = (name) => "data:" + name + ";base64," + "YWJj".repeat(65536);
const references = (options) => gameReferences({ art: {}, images: {}, clips: {}, videos: {}, sees: true, ...options });

test("the model sees named, numbered views of files, with only the playtest repeated for a repair", async () => {
  const art = { image: PNG_DATA_URL, image3: apng, audio: data("audio/mpeg"), model: data("model/gltf-binary"), video: data("video/mp4") };
  const job = {
    art, images: { image3: apng }, videos: { video: { seconds: 4, width: 300, height: 120, sound: true, stills: [data("image/jpeg")] } },
    clips: { video: jpeg("stills") }, three: { words: '- art.model: "Blink" (0.5 s, once)', look: jpeg("poses") }, kit3d: "Use kit3d.",
    play: async (html, method) => {
      assert.equal(method, "survey");
      assert.ok(!html.includes(art.model) && !html.includes(art.video));
      if (html.includes(art.audio)) {
        assert.ok(!html.includes(art.image3), "sound runs separately from picture analysis");
        return {};
      }
      return { image: { width: 1, height: 1 }, image3: { width: 16, height: 16, preview } };
    },
  };
  const { forCall: present, artInfo } = await references(job);
  assert.deepEqual(artInfo.image3.animation.durations, [.1, .1, .1]);
  const change = present("change", screenshot);
  assert.deepEqual(change.urls, [screenshot, preview, job.clips.video, job.three.look]);
  assert.equal(change.playtest, "picture 1");
  assert.match(change.text, /art\.image: 1 × 1 px\n/);
  assert.match(change.text, /art\.image3: 16 × 16 px. Animated PNG, 3 frames, 0.3 s, loop, picture 2/);
  assert.match(change.text, /art\.video: 4 s, 300 × 120, with sound, picture 3/);
  assert.match(change.text, /picture 4[\s\S]*"Blink" \(0.5 s, once\)/);
  assert.doesNotMatch(JSON.stringify(change), /YWJjYWJj|iVBOR/);
  for (const repair of [present("repair", screenshot), (await references({ ...job, sees: false })).forCall("change", screenshot)]) {
    assert.doesNotMatch(repair.text, /picture \d|attached/);
    assert.match(repair.text, /art\.audio/);
    assert.match(repair.text, /art\.model/);
    assert.match(repair.text, /art\.video/);
  }
  assert.deepEqual(present("repair", screenshot).urls, [screenshot]);
  assert.deepEqual(present("repair").urls, []);
  assert.deepEqual((await references({ ...job, sees: false })).forCall("change", screenshot).urls, []);
});

test("a missing, invalid or larger preview falls back to the whole picture, once, with its real MIME type", async () => {
  const original = data("image/webp"), images = { image: original, image2: original, image3: PNG_DATA_URL };
  for (const preview of [null, "https://example.org/no.jpg", "data:image/jpeg;base64," + original.slice(22) + "AAAA"]) {
    const { forCall: present } = await references({ art: images, images, play: async () => ({ image: { preview }, image2: { preview } }) });
    const { text, urls } = present("build");
    assert.match(text, /art\.image: .*picture 1\n- art\.image2: .*picture 1\n- art\.image3: .*picture 2/);
    assert.deepEqual(urls, [original, PNG_DATA_URL]);
    assert.deepEqual(patchPictures(urls), [
      { media_type: "image/webp", data: original.split(",")[1] },
      { media_type: "image/png", data: PNG_DATA_URL.split(",")[1] },
    ]);
  }
});

test("GIF and WebP timing follows the playable file even when the provider accepts only a still", async () => {
  const fixture = (path) => readFileSync(new URL("./fixtures/" + path, import.meta.url));
  const gif = bytesToDataUrl(fixture("sprite-images/animation.gif"), "image/gif");
  const still = bytesToDataUrl(fixture("sprite-images/interlaced.gif"), "image/gif");
  const animated = fixture("sprite-webp/anim-webp-0.webp");
  const webp = bytesToDataUrl(animated, "image/webp");
  const cut = bytesToDataUrl(animated.subarray(0, -8), "image/webp");
  const art = { image: gif, image2: webp, image3: still, image4: cut };
  const images = { image: PNG_DATA_URL, image2: webp, image3: PNG_DATA_URL, image4: cut };
  const play = async (_, method, [previews]) => {
    assert.equal(method, "survey");
    assert.deepEqual(Object.keys(previews), ["image", "image2"]);
    return { image: { width: 23, height: 17 }, image2: { width: 8, height: 8, preview } };
  };
  const { forCall, artInfo } = await references({ art, images, play });
  assert.deepEqual(artInfo.image.animation.durations, [.1, .1]);
  assert.deepEqual(artInfo.image2.animation.durations, [.1, .1]);
  const build = forCall("build");
  assert.deepEqual(build.urls, [PNG_DATA_URL, preview, cut]);
  for (const { text } of [build, forCall("repair")]) {
    assert.match(text, /art\.image: 23 × 17 px\. Animated GIF, 2 frames, 0\.2 s, once/);
    assert.match(text, /art\.image2: 8 × 8 px\. Animated WebP, 2 frames, 0\.2 s, loop/);
    assert.doesNotMatch(text, /art\.image[34]: .*Animated/);
  }
});

test("failed preview rendering keeps the original images and stills but cannot hide host failures or cancellation", async () => {
  const art = { image: PNG_DATA_URL.replace(";base64", ";name=ball.png;base64"), image2: "data:image/jpeg,%00%01%ff" };
  const fail = async () => { throw Error("no canvas"); };
  const job = { art, images: art, play: fail };
  const stills = [["start", screenshot], ["end", preview]];
  const frames = await previewSheet(fail, stills);
  const { text, playtest, urls } = (await references(job)).forCall("change", frames);
  assert.deepEqual(urls, [screenshot, preview, PNG_DATA_URL, "data:image/jpeg;base64,AAH/"]);
  assert.equal(playtest, "picture 1 (start), picture 2 (end)");
  assert.match(text, /art\.image: a picture, picture 3/);
  await assert.rejects(references({ ...job, signal: AbortSignal.abort() }), { name: "AbortError" });
  await assert.rejects(references({ ...job, play: async () => { throw Object.assign(Error("no browser"), { code: "missing-tool" }); } }), { code: "missing-tool" });
});

test("a speaking rig sends public controls and checks without the character, voice or playtest echoes", async () => {
  const art = { model: data("model/gltf-binary"), audio: data("audio/wav") };
  const three = { face: true, speech: true, look: preview, words: '- art.model face rig: {"controls":["jawOpen"],"clip":"Speech"}' };
  const answers = ["<html><canvas></canvas></html>", "DONE"], sent = [];
  await buildGame({
    brief: "a greeting", art, three, rounds: 1, patchling: () => import("../src/patchling/index.js"),
    chat: async (messages) => { sent.push(JSON.stringify(messages)); return answers.shift(); },
    play: async (html, method) => {
      if (method === "info") return { errors: ["secret portrait"], plays: ["secret portrait"] };
      if (method === "play") return { name: "secret portrait", ok: false, picture: screenshot, after: { secret: "portrait" } };
      return { title: screenshot };
    },
  });
  assert.equal(sent.length, 2);
  for (const call of sent) {
    assert.match(call, /jawOpen/);
    assert.match(call, /voice\. Play it once/);
    assert.doesNotMatch(call, /image_url|secret|portrait|YWJj|loop it quietly/i);
  }
  assert.match(sent[1], /FAIL.*the canvas is painted/);
});

test("an independently wired backdrop stays visible while the voice, face and playtest stay private", async () => {
  const art = { image: PNG_DATA_URL, model: data("model/gltf-binary"), audio: data("audio/wav") };
  const three = { face: true, speech: true, words: "face controls", look: screenshot };
  const { forCall, artInfo } = await references({ art, images: { image: PNG_DATA_URL }, three, play: async (html) => {
    assert.doesNotMatch(html, /YWJjYWJj|data:audio|data:model/);
    return { image: { width: 1, height: 1 } };
  } });
  assert.ok(!artInfo.audio);
  const change = forCall("change", screenshot);
  assert.deepEqual(change.urls, [PNG_DATA_URL]);
  assert.match(change.text, /art.image: 1 × 1 px, picture 1/);
  assert.equal(change.playtest, "");
  assert.deepEqual(forCall("repair", screenshot).urls, []);
});

test("a PNG brings its visible pixels and a checked sprite layout, never the embedded program or its photos", async () => {
  const code = JSON.stringify({ code: "do not include the script", art: { image: data("image/png") } });
  const drawing = writeNote(dataUrlBytes(PNG_DATA_URL).bytes, "nanoodle", code);
  const clip = { row: 0, frames: 4, seconds: 0.4, loop: false };
  for (const [layout, good] of [[{ cell: [10, 16], clips: { smile: clip }, hidden: code.slice(0, 70) }, true],
    [{ cell: [99, 16], clips: { smile: clip } }, false], [{ cell: [10, 16], clips: { smile: { ...clip, row: 4 } } }, false], ["not JSON", false]]) {
    const url = bytesToDataUrl(writeNote(drawing, "nanoodle.sheet", JSON.stringify(layout)), "image/png");
    const art = { image: url };
    const { forCall: present } = await references({ art, images: art, play: async () => ({ image: { width: 40, height: 16 } }) });
    const { text, urls } = present("build");
    assert.deepEqual(urls, [PNG_DATA_URL]);
    assert.doesNotMatch(text, /script|YWJj/);
    if (good) assert.match(text, /size 10 × 16.*"smile" row 0, 4 frames, 0.4 s, once/);
    else assert.doesNotMatch(text, /Sprite sheet/);
    assert.equal(art.image, url);
  }
});

test("the sprite helper loads once and draws the right row, repeated frames and held final frame", async () => {
  const window = { art: { image3: PNG_DATA_URL } }, drawn = [];
  const ctx = { drawImage: (_, ...args) => drawn.push(args) };
  const sheet = { cell: [12, 8], clips: [
    { name: "wave", row: 0, frames: 4, seconds: 1, loop: true },
    { name: "stop", row: 1, frames: 2, seconds: .5, loop: false },
  ] };
  const Image = class { naturalWidth = 48; decode() { return Promise.resolve(); } };
  Function("window", "Image", "sheets", "(" + spriteKit + ")(sheets)")(window, Image, { image3: sheet });
  const sprite = window.kitSprite(PNG_DATA_URL);
  await sprite.ready;
  assert.equal(sprite, window.kitSprite(PNG_DATA_URL));
  sprite.draw(ctx, "wave", -1, 7, 9);
  sprite.draw(ctx, "wave", 2.75, 7, 9, 6, 4);
  sprite.draw(ctx, "stop", 2, 7, 9);
  assert.deepEqual(drawn, [[0, 0, 12, 8, 7, 9, 12, 8], [36, 0, 12, 8, 7, 9, 6, 4], [12, 8, 12, 8, 7, 9, 12, 8]]);
  assert.throws(() => window.kitSprite("missing"), /sheet/);
  assert.throws(() => sprite.draw(ctx, "unknown", 0, 0, 0), /Unknown clip/);
});

test("inline media round trips byte for byte without hiding an opaque game format or colliding with game text", () => {
  const raw = "data:application/json;base64," + Buffer.from(JSON.stringify({ keys: [0, 1, 2] })).toString("base64");
  const page = '<p>NANOODLE_MEDIA_1__</p>\n<style>body{background:url(' + data("image/png") + ')}</style>\n<script>let x = "' + data("audio/wav") + '", keys = "' + raw + '"</script>';
  const source = editableSource(page);
  assert.ok(source.text.length < 512);
  assert.match(source.text, /^<p>NANOODLE_MEDIA_1__<\/p>/);
  assert.ok(source.text.includes(raw));
  assert.equal(source.restore(source.text.replace("let x", "let sound")), page.replace("let x", "let sound"));
  const token = source.text.match(/url\(([^)]+)\)/)[1];
  for (const changed of ["", token + token, "missing", token.replace("1__", "99__")]) {
    assert.equal(source.restore(source.text.replace(token, changed)), null);
  }
  assert.equal(editableSource(raw).text, raw);
  const multiline = '<img src="data:image/gif;base64,YWJj\r\n  YWJj\n YQ==">';
  const inline = editableSource(multiline);
  assert.equal(inline.text, '<img src="NANOODLE_MEDIA_1__">');
  assert.equal(inline.restore(inline.text), multiline);
});

test("Patchling and the hunk helper edit the same small source. Only the playable game gets the file back", async () => {
  const src = data("image/png"), start = '<canvas></canvas>\n<script>\nconst image = "' + src + '";\nlet score = 0;\n</script>';
  const badge = data("image/webp");
  const replies = ["-let scores = 0;", "-let score = 0;"].map((old, i) => "--- a/index.html\n+++ b/index.html\n@@ @@\n" + old +
    '\n+let score = 1;\n+const badge = "' + (i ? "NANOODLE_MEDIA_2__" : badge) + '";\n');
  const chats = [], pages = [];
  const result = await buildGame({
    brief: "give me a point", start, rounds: 1, patchling: () => import("../src/patchling/index.js"),
    chat: async (messages, model) => {
      chats.push({ model, body: JSON.stringify(messages) });
      return "```diff\n" + replies.shift() + "```";
    },
    play: async (html, method) => {
      if (method === "sheet") return screenshot;
      pages.push(html);
      if (method === "info") return { errors: ["failed to load " + src], plays: ["try"] };
      if (method === "play") return { ok: false, after: { sprite: src, score: 0 } };
      return {};
    },
  });
  assert.deepEqual(chats.map((c) => c.model), [undefined, GAME_REPAIR_MODEL]);
  for (const { body } of chats) {
    assert.ok(body.length < 12000);
    assert.match(body, /NANOODLE_MEDIA_1__/);
    assert.doesNotMatch(body, /YWJjYWJj/);
  }
  assert.match(chats[1].body, /NANOODLE_MEDIA_2__/);
  assert.ok(pages.length && pages.every((page) => page.includes(src) && !page.includes("NANOODLE_MEDIA_")));
  assert.ok(result.html === start.replace("score = 0;", 'score = 1;\nconst badge = "' + badge + '";'));
});
