// These workflows must run in a real browser tab, without a Node process or command-line tools in that tab.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makePng, makeWav } from "../conformance/lib/media.mjs";
import { findChromium } from "../src/chromium.mjs";
import { bytesToDataUrl } from "../src/media.mjs";
import { withBrowserWorkflow } from "./harness/browser-workflow.mjs";

const file = name => readFileSync(new URL("../conformance/cases/media/fixtures/" + name, import.meta.url));
const image = bytesToDataUrl(makePng(64, 48, "opaque-noise"), "image/png");
const audio = bytesToDataUrl(makeWav({ seconds: 0.3 }), "audio/wav");
const video = bytesToDataUrl(file("ramp.mp4"), "video/mp4");
const clip = bytesToDataUrl(file("ramp-sound.mp4"), "video/mp4");
const webm = bytesToDataUrl(file("even.webm"), "video/webm");
const mesh = bytesToDataUrl(file("tower.gltf"), "model/gltf+json");
const svg = JSON.parse(readFileSync(new URL("../conformance/cases/media/vlettering.json", import.meta.url)))
  .find(c => c.name === "pictures").assets.b;
const svgBackground = bytesToDataUrl(new TextEncoder().encode(svg.text), svg.mime);

// Each named port gets a distinct upload step, as it would on the canvas.
function wired(type, fields = {}, ports = {}) {
  const graph = { nodes: [{ id: "out", type, fields }], links: [] };
  for (const [id, data] of Object.entries(ports)) {
    const kind = data.slice(5, data.indexOf("/"));
    const input = { image: "upload", video: "vupload", audio: "aupload", model: "mupload" }[kind];
    graph.nodes.push({ id, type: input, fields: { [kind]: data } });
    graph.links.push({ id, from: { node: id, port: kind }, to: { node: "out", port: id } });
  }
  return graph;
}

async function runInPage({ graph, port }) {
  const { Workflow, dataUrlBytes } = await import("./browser.mjs");
  const workflow = Workflow.fromJSON(graph, { fetch() { throw Error("unexpected provider or media request"); } });
  const { nodes, costUsd } = await workflow.run();
  const value = nodes.out.out[port];
  const { bytes } = dataUrlBytes(value);
  if (value.startsWith("data:video/")) {
    const video = document.createElement("video");
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error("unplayable movie: " + video.error?.message));
      video.src = value;
    });
    if (!(video.duration > 0 && video.videoWidth && video.videoHeight)) throw Error("empty movie");
    video.removeAttribute("src");
    video.load();
  } else if (value.startsWith("data:image/")) {
    const picture = new Image();
    picture.src = value;
    await picture.decode();
    if (!picture.naturalWidth || !picture.naturalHeight) throw Error("empty picture");
  } else {
    const sound = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes.slice().buffer);
    if (!sound.length) throw Error("empty soundtrack");
  }
  return { costUsd, status: nodes.out.status, type: value.split(",")[0] };
}

const second = { duration: "1" };
const tests = [
  ["lettering", { text: "I" }, {}, "image", "image/jpeg"],
  ["qr", { text: "hello", look: "plain" }, {}, "image", "image/png"],
  ["qr", { text: "hello", look: "snow", codeTexture: "plain", backTexture: "plain" }, {}, "image", "image/jpeg"],
  ["upload", { texture: { v: 1, a: 1, b: -1, mix: 0, seed: 4, size: 256 } }, {}, "image", "image/jpeg"],
  ["mask", { from: "brightness" }, { image }, "image", "image/png"],
  ["composite", { layout: "over" }, { image, image2: image }, "image", "image/png"],
  ["resize", { mode: "exact", width: "32", height: "32" }, { image }, "image", "image/png"],
  ["mixaudio", {}, { audio, audio2: audio }, "audio", "audio/wav"],
  ["extractaudio", {}, { video: clip }, "audio", "audio/wav"],
  ["vframes", { frames: "2" }, { video }, "frame2", "image/jpeg"],
  ["render3d", { width: "160", height: "120", mode: "image" }, { model: mesh }, "image", "image/png"],
  ["render3d", { width: "160", height: "120", mode: "video", duration: "1", fps: "4" }, { model: mesh }, "video", "video/mp4"],
  ["vlettering", { text: "I", duration: "0.4", aspect: "1:1", start: "there", ending: "stay" }, {}, "video", "video/mp4"],
  ["vlettering", { text: "I", duration: "0.2", finish: "inlay", start: "there" },
    { material: image, background: svgBackground }, "video", "video/mp4"],
  ["animate2d", second, { image }, "video", "video/mp4"],
  ["particles", second, {}, "video", "video/mp4"],
  ["transitionimage", { ...second, effect: "inktransition" }, {}, "video", "video/mp4"],
  ["transitionimage", { ...second, effect: "particlemorph" }, { image, image2: image }, "video", "video/mp4"],
  ["transitionvideo", { duration: "0.2" }, { video, video2: video }, "video", "video/mp4"],
  ["overlayvideo", {}, { video, top: video }, "video", "video/mp4"],
  ["trimvideo", { start: "0.1", length: "0.3" }, { video }, "video", "video/mp4"],
  ["combine", {}, { vid1: video, vid2: video }, "video", "video/mp4"],
  ["combine", {}, { vid1: webm, vid2: video }, "video", "video/mp4"],
  ["soundtrack", {}, { video, audio }, "video", "video/mp4"],
  ["soundtrack", { loop: "true" }, { video: webm, audio }, "video", "video/mp4"],
  ["depthshift", { frames: "4" }, { image, depth: image }, "video", "video/mp4"],
];

test("local steps run in a browser workflow without a key", { timeout: 240000 }, async t => {
  if (!await findChromium()) return t.skip("no chromium discoverable");
  await withBrowserWorkflow("local browser steps", async evaluate => {
    for (const [type, fields, ports, port, mime] of tests) {
      await t.test(type + (ports.background === svgBackground ? " on an SVG with HTML" : "") + " → " + mime, async () => {
        const result = await evaluate(runInPage, { graph: wired(type, fields, ports), port });
        assert.equal(result.status, "done");
        assert.equal(result.costUsd, 0);
        assert.equal(result.type, "data:" + mime + ";base64");
      });
    }
    await t.test("Soundtrack preserves the start of a movie with B-frames without a recorder", async () => {
      const graph = wired("soundtrack", { keepSound: true }, { video: clip, audio });
      const result = await evaluate(async graph => {
        const { Workflow, MP4CAT, dataUrlBytes } = await import("./browser.mjs");
        const recorder = window.MediaRecorder;
        try {
          window.MediaRecorder = undefined;
          const { nodes } = await Workflow.fromJSON(graph).run();
          const picture = url => {
            const bytes = dataUrlBytes(url).bytes;
            const [track] = MP4CAT.parseMp4(bytes, true).tracks;
            return { start: track.editStart, end: track.editEnd, samples: track.samples.map(s => [
              s.cts, s.dur, ...bytes.subarray(s.offset, s.offset + s.size),
            ]) };
          };
          const out = nodes.out.out.video;
          return {
            before: picture(nodes.video.out.video), after: picture(out),
            sound: MP4CAT.parseMp4(dataUrlBytes(out).bytes).tracks.some(t => t.kind === "audio" && t.samples.length),
          };
        } finally { window.MediaRecorder = recorder; }
      }, graph);
      assert.ok(result.before.start > 0);
      assert.deepEqual(result.after, result.before);
      assert.equal(result.sound, true);
    });
    for (const mode of ["stream", "automatic"]) await t.test("Combine with " + mode + " canvas capture", async () => {
      await evaluate(mode => {
        const canvas = HTMLCanvasElement.prototype, capture = canvas.captureStream;
        const tracks = [];
        let paints = 0, automatic = false;
        window.restoreCapture = () => {
          canvas.captureStream = capture;
          delete window.restoreCapture;
          return { paints, automatic, stopped: tracks.every(t => t.readyState === "ended") };
        };
        canvas.captureStream = function (...args) {
          const stream = capture.apply(this, args);
          const [track] = stream.getVideoTracks(), draw = track.requestFrame.bind(track);
          tracks.push(track);
          if (args[0] !== 0) automatic = true;
          if (mode === "stream") stream.requestFrame = () => { paints++; draw(); };
          Object.defineProperty(track, "requestFrame", { value: undefined });
          return stream;
        };
      }, mode);
      let stats;
      try {
        const graph = wired("combine", {}, { vid1: webm, vid2: video });
        const result = await evaluate(runInPage, { graph, port: "video" });
        assert.equal(result.status, "done");
        assert.equal(result.costUsd, 0);
        assert.match(result.type, /^data:video\/(mp4|webm);base64$/);
      } finally { stats = await evaluate(() => window.restoreCapture()); }
      assert.equal(stats.automatic, mode === "automatic");
      assert.equal(stats.stopped, true);
      if (mode === "stream") assert.ok(stats.paints > 1);
    });
    await t.test("the output of a drawing can feed an edit, a movie and a frame reader", async () => {
      const nodes = [
        { id: "title", type: "lettering", fields: { text: "Open" } },
        { id: "small", type: "resize", fields: { mode: "fit", width: "96", height: "64" } },
        { id: "anim", type: "animate2d", fields: second },
        { id: "out", type: "vframes", fields: { frames: "2", stride: "2" } },
      ];
      const links = ["image", "image", "video"].map((port, i) => ({
        id: "wire" + i, from: { node: nodes[i].id, port }, to: { node: nodes[i + 1].id, port },
      }));
      const got = await evaluate(runInPage, { graph: { nodes, links }, port: "frame2" });
      assert.deepEqual(got, { costUsd: 0, status: "done", type: "data:image/jpeg;base64" });
    });
    await t.test("an unavailable encoder stops the workflow before a paid image", async () => {
      const got = await evaluate(async () => {
        const { Workflow } = await import("./browser.mjs");
        const graph = {
          nodes: [{ id: "art", type: "image", fields: { model: "test-image", prompt: "rain" } }, { id: "move", type: "animate2d", fields: {} }],
          links: [{ id: "feed", from: { node: "art", port: "image" }, to: { node: "move", port: "image" } }],
        };
        const original = window.VideoEncoder;
        let calls = 0;
        try {
          window.VideoEncoder = undefined;
          const flow = Workflow.fromJSON(graph, { apiKey: "test-key", fetch() { calls++; throw Error("unexpected request"); } });
          await flow.run();
        } catch (e) {
          return { calls, code: e.code, message: e.message };
        } finally { window.VideoEncoder = original; }
      });
      assert.equal(got.calls, 0);
      assert.equal(got.code, "missing-tool", got.message);
      assert.match(got.message, /encoder/);
    });
  });
});
