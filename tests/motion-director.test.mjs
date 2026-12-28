/** Motion director: what the shared cases in provider/motion-*.json cannot show. */
import test from "node:test";
import assert from "node:assert/strict";
import { RUNNERS } from "../src/browser.mjs";
import { wrongMotionWire } from "../src/motion-wires.mjs";

const step = (fields) => ({ id: "a", type: "motiondirector", fields: { model: "m", prompt: "turn", ...fields } });
const change = (was, now) => `--- a/motion.json\n+++ b/motion.json\n@@\n-  "cycles": ${was},\n+  "cycles": ${now},`;

test("a page gives Patchling, the wired texts and the chat, and pays for one answer", async () => {
  let loads = 0;
  const sent = [], ctx = {
    patchling: () => { loads++; return import("../src/patchling/index.js"); },
    chat: async (messages, model, options) => { sent.push([model, options, messages[1].content]); return change(1, sent.length === 1 ? 3 : 1); },
  };
  const { text } = await RUNNERS.motiondirector(step({ target: "animate2d", prompt: "old", plan: "{" }), { prompt: "three turns", plan: "orbit" }, ctx);
  assert.deepEqual([JSON.parse(text).path, JSON.parse(text).cycles], ["orbit", 3]);
  assert.deepEqual([loads, sent.length, sent[0][0], sent[0][1]], [1, 1, "m", { temperature: 0 }]);
  assert.match(sent[0][2], /^three turns\nFile: motion\.json\nContent:\n\{\n {2}"path": "orbit",/);
  await assert.rejects(RUNNERS.motiondirector(step(), {}, ctx), { code: "empty-result", message: "The motion plan did not change. Ask for a specific change." });
  await assert.rejects(RUNNERS.motiondirector(step(), {}, { ...ctx, chat: async () => { sent.push([]); return change(5, 6); } }), { code: "empty-result", message: /could not apply/ });
  assert.equal(sent.length, 3, "an answer that does not fit is not asked for again");
});

test("a direct call refuses unsupported motion targets before loading Patchling or asking for a paid edit", async () => {
  const ctx = { patchling: () => assert.fail("loaded Patchling"), chat: () => assert.fail("sent a request") };
  for (const target of ["future", "", "  \n", null, true, 0, ["animate2d"], ["inktransition"], {}, new String("particlemorph")]) {
    await assert.rejects(RUNNERS.motiondirector(step({ target }), { plan: "{}", prompt: "turn" }, ctx), { code: "invalid-setting", message: /Animate 2D/ });
  }
});

test("nothing is sent when the step cannot work, and a failed request keeps its own error", async () => {
  let asked = 0;
  const own = Object.assign(new Error("no funds"), { code: "funds" }), chat = async () => { asked++; throw own; }, patchling = () => import("../src/patchling/index.js");
  await assert.rejects(RUNNERS.motiondirector(step({ plan: "[]" }), {}, { chat, patchling }), /Use a motion plan/);
  await assert.rejects(RUNNERS.motiondirector(step(), { prompt: "data:image/png;base64,AA" }, { chat, patchling }), /takes text/);
  await assert.rejects(RUNNERS.motiondirector(step(), {}, { chat, patchling: async () => { throw new Error("offline"); } }), /offline/);
  const stopped = new AbortController();
  stopped.abort(new Error("stopped"));
  await assert.rejects(RUNNERS.motiondirector(step(), {}, { chat, patchling, signal: stopped.signal }), /stopped/);
  assert.equal(asked, 0);
  await assert.rejects(RUNNERS.motiondirector(step(), {}, { chat, patchling }), (e) => e === own);
  assert.equal(asked, 1);
});

test("a stop while the answer is read is a stop, not a bad answer", async () => {
  const stop = new AbortController(), reason = new Error("stopped"), patchling = () => import("../src/patchling/index.js");
  const chat = async () => { stop.abort(reason); return "no diff"; };
  await assert.rejects(RUNNERS.motiondirector(step(), {}, { chat, patchling, signal: stop.signal }), (e) => e === reason);
});

test("texts go to the settings of the motion steps, and pictures to their pictures", () => {
  const TEXT = "Connect a text output to this motion setting.", PICTURE = "Connect a picture to this animation input.";
  const outputs = { text: ["text", "text"], image: ["image", "image"], draw2d: ["image", "image", "sheet", "image", "layout", "text"], decide: ["text", "text", "image", "image"], vframes: ["frame1", "image"], endpoint: [], model3d: ["model", "model3d", "text", "text"] };
  const told = (from, port, to, input) => wrongMotionWire({ from: { node: "s", port }, to: { node: "t", port: input } }, { type: from }, { type: to },
    outputs[from].flatMap((name, i, all) => (i % 2 ? [] : [{ name, type: all[i + 1] }])));
  for (const type of ["animate2d", "particles"]) {
    for (const [from, port] of [["image", "image"], ["image", "images"], ["image", "picture2"], ["draw2d", "sheet"], ["decide", "image"], ["vframes", "frame3"], ["endpoint", "image"], ["endpoint", "images"]]) {
      assert.equal(told(from, port, type, "background"), undefined, `${from}.${port}`);
      assert.equal(told(from, port, type, "effect"), TEXT, `${from}.${port}`);
      assert.equal(told(from, port, type, "runIf"), undefined);
    }
    for (const [from, port] of [["text", "text"], ["draw2d", "layout"], ["decide", "yes"], ["decide", "decision"], ["endpoint", "text"], ["model3d", "text"]]) {
      assert.equal(told(from, port, type, "image"), PICTURE, `${from}.${port}`);
      assert.equal(told(from, port, type, "duration"), undefined, `${from}.${port}`);
    }
    for (const [from, port] of [["model3d", "model"], ["model3d", "model2"], ["endpoint", "video"], ["image", "picture0"]]) {
      assert.equal(told(from, port, type, "image"), PICTURE);
      assert.equal(told(from, port, type, "cycles"), TEXT);
    }
  }
  assert.equal(told("image", "image", "llm", "prompt"), undefined, "no rule for other steps");
});
