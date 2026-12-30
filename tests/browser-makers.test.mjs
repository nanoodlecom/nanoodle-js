// Exercise Workflow.run in an actual page. The CLI uses a different player for these steps.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findChromium } from "../src/chromium.mjs";

import { withBrowserWorkflow } from "./harness/browser-workflow.mjs";

const media = new URL("../conformance/cases/media/", import.meta.url);
const cases = ["craft.json", "animated.json"].flatMap(file => JSON.parse(readFileSync(new URL(file, media))));
cases.push(...JSON.parse(readFileSync(new URL("humanoid.json", media))));

test("Game samples short videos on time even if the paused video always paints green", async t => {
  if (!await findChromium()) return t.skip("no chromium discoverable");
  // The two WebMs are silent VP8 and VP9 transcodes of the MP4 fixture.
  const clips = [
    new URL("fixtures/ramp-sound.mp4", media),
    new URL("./fixtures/media/ramp-vp8.webm", import.meta.url),
    new URL("./fixtures/media/ramp-vp9.webm", import.meta.url),
  ];
  await withBrowserWorkflow("Game reference videos", async evaluate => {
    for (const clip of clips) {
      const result = await evaluate(async url => {
        const { browserStills } = await import("./browser-media.mjs");
        const { assetSurvey } = await import("./asset-survey.mjs");
        // WebKit can report a successful seek and still draw a solid green picture.
        const proto = CanvasRenderingContext2D.prototype, draw = proto.drawImage;
        proto.drawImage = function (source, ...args) {
          if (!(source instanceof HTMLVideoElement)) return draw.call(this, source, ...args);
          this.fillStyle = "#008800";
          this.fillRect(0, 0, this.canvas.width, this.canvas.height);
        };
        try {
          const { stills, ...info } = await browserStills(url, { side:16 });
          // Ten frames: ask for both more and fewer samples than the source.
          const sparse = await browserStills(url, { side:16, count:4 });
          window.art = {};
          const { video } = await assetSurvey({}, { video:sparse });
          const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
          const pixels = [];
          for (const data of [...stills, ...sparse.stills]) {
            const image = new Image();
            image.src = data;
            await image.decode();
            ctx.drawImage(image, 0, 0);
            pixels.push([image.width, image.height, ...ctx.getImageData(8, 8, 1, 1).data]);
          }
          return { info, pixels, cues:video.changes.map(([time]) => time) };
        } finally { proto.drawImage = draw; delete window.art; }
      }, "data:video/" + clip.pathname.split(".").at(-1) + ";base64," + readFileSync(clip).toString("base64"));
      assert.deepEqual(result.info, { width:32, height:32, seconds:1, sound:clip.pathname.endsWith(".mp4") });
      assert.deepEqual(result.cues, [.25, .5, .75]);
      const frames = [...Array.from({ length:16 }, (_, i) => Math.floor(i * 10 / 16)), 0, 2, 5, 7];
      assert.equal(result.pixels.length, frames.length);
      for (const [i, [w, h, r, g, b, a]] of result.pixels.entries()) {
        assert.deepEqual([w, h, a], [16, 16, 255]);
        const expected = 12 + 23 * frames[i];
        assert.ok([r, g, b].every(x => Math.abs(x - expected) < 8), `${clip.pathname} picture ${i}: ${[r, g, b]}`);
      }
    }
  });
});

async function runInPage({ graph, replies }) {
  const { Workflow } = await import("./browser.mjs");
  let calls = 0, frames = 0;
  const observer = new MutationObserver(records => {
    for (const record of records) for (const el of record.addedNodes) {
      if (el.tagName === "IFRAME" && el.getAttribute("sandbox") === "allow-scripts") frames++;
    }
  });
  observer.observe(document.body, { childList: true });
  try {
    const workflow = Workflow.fromJSON(graph, {
      ...(replies.length && { apiKey: "test-key" }),
      fetch: async (url, options) => {
        if (!url.endsWith("/chat/completions") || options.method !== "POST" || !replies[calls]) throw Error("unexpected request");
        return Response.json(replies[calls++]);
      },
    });
    const result = await workflow.run();
    const { out, status } = result.nodes[graph.nodes.at(-1).id];
    return {
      calls, status, cost: result.costUsd, frames, remaining: document.querySelectorAll("iframe").length,
      report: out.report, file: (out.game || out.model || out.image).split(",")[0],
    };
  } finally { observer.disconnect(); }
}

test("the browser workflow API plays Game, Draw 2D, Build 3D, Animated, Skeleton and Moveset in sandboxed frames", { timeout: 120000 }, async t => {
  if (!await findChromium()) return t.skip("no chromium discoverable");
  await withBrowserWorkflow("browser makers", async evaluate => {
    for (const [name, mime, calls] of [
      ["game-repair", "text/html", 2],
      ["game-video", "text/html", 1],
      ["draw2d", "image/png", 2],
      ["build3d", "model/gltf-binary", 2],
      ["fit-and-generate", "model/gltf-binary", 1],
      ["local-only", "model/gltf-binary", 0],
      ["eight-takes", "model/gltf-binary", 0],
      ["build-and-bow", "model/gltf-binary", 2],
    ]) {
      await t.test(name, async () => {
        const { graph, routes, assets, expect } = structuredClone(cases.find(c => c.name === name));
        if (assets?.clip) graph.nodes[0].fields.video = "data:video/mp4;base64," + readFileSync(new URL(assets.clip.fixture, media)).toString("base64");
        if (assets?.data) graph.nodes[0].fields.model = "data:model/gltf-binary;base64," + readFileSync(new URL(assets.data.fixture, media)).toString("base64");
        const input = { graph, replies: (routes ?? []).map(r => r.json) };
        const got = await evaluate(runInPage, input);
        assert.equal(got.status, "done");
        assert.equal(got.file, "data:" + mime + ";base64");
        if (name === "fit-and-generate") assert.match(got.report, /3 clips · take 3[\s\S]*Idle, Walk, Run/);
        else if (name === "eight-takes") assert.match(got.report, /192 clips · all 8 takes · 1\.5×[\s\S]*Bow 8/);
        else if (name === "local-only") assert.match(got.report, /7 clips · take 1 · 1\.5×/);
        else assert.match(got.report, name === "build3d" ? /walk/ : /^finished: every check holds/);
        if (name === "build-and-bow") assert.match(got.report, /clip Bow, 1\.25 s, plays once[\s\S]*earlier clips: walk/);
        assert.equal(got.cost, expect.costUsd);
        assert.equal(got.calls, calls);
        assert.ok(got.frames > 0);
        assert.equal(got.remaining, 0);
      });
    }
  });
});
