import assert from "node:assert/strict";
import test from "node:test";
import { Workflow, SETTING_SPECS } from "../src/index.mjs";
import { checkMotion } from "../src/motion.mjs";
import { directorPlan } from "../src/page-assets/motion/plan.mjs";
import { PNG_DATA_URL } from "./harness/mock-server.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";

const direction = { model: "m", prompt: "Move" };
const last = ["last", "particles", { aspect: "invalid" }];
const end = ["end", "upload", { image: PNG_DATA_URL }];

// Even an allowed wire reaches a separate refusal before any step starts.
async function stopAt(expected, type, port, { fields = {}, director = {}, extra = [], links = [], message } = {}) {
  const { opts, calls } = stubProvider();
  const nodes = [["d", "motiondirector", { ...direction, ...director }], ...extra, ["film", type, fields], last];
  const wf = Workflow.fromJSON(graphOf(nodes, ["d.text > film." + port, ...links]), opts);
  await assert.rejects(wf.run(), (error) => {
    assert.equal(error.code, "invalid-setting", error.message);
    assert.equal(error.nodeId, expected, error.message);
    if (message) assert.equal(error.message, message + " (node film)");
    return true;
  });
  assert.deepEqual(calls, []);
}

test("a plan wired to any active scalar film control gets the same error as the actual JSON", async () => {
  for (const [type, effect] of [["particles"], ["animate2d", "stars"], ["transitionimage", "particlemorph"], ["transitionimage", "inktransition"]]) {
    const target = type === "transitionimage" ? effect : "animate2d";
    const text = JSON.stringify(directorPlan(target), null, 2);
    const fields = effect ? { effect } : {};
    const picture = effect === "particlemorph";
    const given = { has: port => picture && port === "image2", known: () => true, sources: () => [] };
    for (const { f, when } of SETTING_SPECS[type]) {
      if (["plan", "word", "effect"].includes(f)) continue;
      if (when?.[0] === "effect" && when[1] !== effect) {
        await stopAt("last", type, f, { director: { target }, fields });
        continue;
      }
      let message;
      assert.throws(() => checkMotion(type, { ...fields, [f]: text }, given), error => {
        message = error.message;
        return error.code === "invalid-setting";
      });
      await stopAt("film", type, f, {
        director: { target }, fields, message, extra: picture ? [end] : [], links: picture ? ["end.image > film.image2"] : [],
      });
    }
  }
});

test("a plan can override a scalar wire and a conditional director can leave it empty", async () => {
  for (const type of ["animate2d", "particlemorph", "inktransition"]) {
    const controls = type === "animate2d" ? ["path", "size", "travel"] : Object.keys(directorPlan(type));
    for (const port of controls) {
      await stopAt("last", type, port, { fields: { plan: { [port]: directorPlan(type)[port] } } });
      await stopAt("last", type, port, { extra: [["writer", "llm", direction]], links: ["writer.text > film.plan"] });
      await stopAt("last", type, port, { director: { onError: "skip" } });
    }
  }
  await stopAt("film", "animate2d", "path", { fields: { plan: { points: [[0, 20, 70], [50, 40, 90]] } } });
  await stopAt("last", "animate2d", "path", { fields: { plan: "orbit" } });
});

test("particle controls can be unused even when a director supplies them", async () => {
  const pending = { extra: [["writer", "llm", direction]], links: ["writer.text > film.plan"] };
  for (const port of ["cycles", "density", "seed"]) {
    await stopAt("last", "animate2d", port);
    await stopAt("last", "animate2d", port, { ...pending, fields: { effect: " PLAN " } });
    await stopAt("last", "animate2d", port, { ...pending, links: ["writer.text > film.effect"] });
    await stopAt("last", "animate2d", port, { fields: { effect: "none", plan: { effect: "rain" } } });
    await stopAt("film", "animate2d", port, { ...pending, fields: { effect: " Neon rain " } });
  }
});

test("only an end picture that is sure to arrive activates the morph fit check", async () => {
  const links = ["end.image > film.image2"];
  for (const source of [
    ["end", "upload", { optional: true }],
    ["end", "upload", { image: PNG_DATA_URL, onError: "skip" }],
    ["end", "game", direction],
    ["end", "endpoint", { url: "https://stub.invalid", mode: "image", prompt: "end" }],
  ]) await stopAt("last", "particlemorph", "fit", { extra: [source], links });
  const optional = ["end", "upload", { optional: true, image: PNG_DATA_URL }];
  await stopAt("film", "particlemorph", "fit", { extra: [optional], links });
  await stopAt("last", "particlemorph", "fit", {
    extra: [optional, ["writer", "llm", direction]], links: [...links, "writer.text > end.image"],
  });
  await stopAt("film", "particlemorph", "fit", {
    extra: [optional, ["writer", "text", { text: PNG_DATA_URL }]], links: [...links, "writer.text > end.image"],
  });
});
