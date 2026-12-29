// Exercise Workflow.run in an actual page. The CLI uses a different player for these steps.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findChromium } from "../src/chromium.mjs";

import { withBrowserWorkflow } from "./harness/browser-workflow.mjs";

const media = new URL("../conformance/cases/media/", import.meta.url);
const cases = ["craft.json", "animated.json"].flatMap(file => JSON.parse(readFileSync(new URL(file, media))));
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
      apiKey: "test-key",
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

test("the browser workflow API plays Game, Draw 2D, Build 3D and Animated in sandboxed frames", { timeout: 120000 }, async t => {
  if (!await findChromium()) return t.skip("no chromium discoverable");
  await withBrowserWorkflow("browser makers", async evaluate => {
    for (const [name, mime, calls] of [
      ["game-repair", "text/html", 2],
      ["game-video", "text/html", 1],
      ["draw2d", "image/png", 2],
      ["build3d", "model/gltf-binary", 2],
      ["build-and-bow", "model/gltf-binary", 2],
    ]) {
      await t.test(name, async () => {
        const { graph, routes, assets, expect } = structuredClone(cases.find(c => c.name === name));
        if (assets?.clip) graph.nodes[0].fields.video = "data:video/mp4;base64," + readFileSync(new URL(assets.clip.fixture, media)).toString("base64");
        const input = { graph, replies: routes.map(r => r.json) };
        const got = await evaluate(runInPage, input);
        assert.equal(got.status, "done");
        assert.equal(got.file, "data:" + mime + ";base64");
        assert.match(got.report, name === "build3d" ? /walk/ : /^finished: every check holds/);
        if (name === "build-and-bow") assert.match(got.report, /clip Bow, 1\.25 s, plays once[\s\S]*earlier clips: walk/);
        assert.equal(got.cost, expect.costUsd);
        assert.equal(got.calls, calls);
        assert.ok(got.frames > 0);
        assert.equal(got.remaining, 0);
      });
    }
  });
});
