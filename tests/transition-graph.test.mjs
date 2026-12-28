import test from "node:test";
import assert from "node:assert/strict";
import { RUNNERS } from "../src/browser.mjs";
import { Workflow, deriveInputs, deriveOutputs, deriveSettings, estimateGraphCost, graphModelKinds, materialize } from "../src/index.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";

const films = ["particlemorph", "inktransition"];
const director = (id, target, more) => [id, "motiondirector", { model: id, target, prompt: "Move", ...more }];

test("transitions are local video steps and only the director adds a chat estimate", () => {
  for (const type of films) {
    const film = ["f", type, { plan: { duration: 2 } }], graph = materialize(graphOf([film]));
    assert.equal(typeof RUNNERS[type], "function");
    assert.deepEqual(deriveInputs(graph), []);
    assert.deepEqual(deriveOutputs(graph)[0].ports, [{ name: "video", type: "video" }]);
    assert.equal(deriveSettings(graph).find(({ field }) => field === "plan").def, '{"duration":2}');
    assert.deepEqual([...graphModelKinds(graph)], []);
    assert.equal(estimateGraphCost(graph, {}).usd, 0);

    const directed = materialize(graphOf([director("d", type), film], ["d.text > f.plan"]));
    assert.deepEqual([...graphModelKinds(directed)], ["chat"]);
    const estimate = estimateGraphCost(directed, { chat: [{ id: "d", pricing: { prompt: 1, completion: 2 } }] });
    assert.deepEqual(estimate.items.map(({ nodeId }) => nodeId), ["d"]);
    assert.equal(estimate.usd, 0.001951);
  }
});

test("a second picture replaces the end word unless it is an optional upload", () => {
  const offersWord = (type, optional, port) => {
    const graph = graphOf([["u", type, { optional }], ["f", "particlemorph"]], ["u.image > f." + port]);
    return deriveSettings(materialize(graph)).some(({ key }) => key === "f.word");
  };
  assert.equal(offersWord("upload", false, "image"), true);
  assert.equal(offersWord("upload", true, "image2"), true);
  assert.equal(offersWord("upload", false, "image2"), false);
  assert.equal(offersWord("image", true, "image2"), false);
});

test("a local transition cannot feed a public-link-only video step", async () => {
  for (const type of films) {
    const { calls, opts } = stubProvider();
    const wf = Workflow.fromJSON(graphOf([director("d", type), ["f", type], ["s", "videosound", { prompt: "wind" }]],
      ["d.text > f.plan", "f.video > s.video"]), opts);
    await assert.rejects(wf.run(), { code: "invalid-input", message: /needs a public link/ });
    assert.deepEqual(calls, []);
  }
});

const scatter = (before, after) => '--- a/motion.json\n+++ b/motion.json\n@@\n-  "scatter": ' + before + ',\n+  "scatter": ' + after + ',';

test("chained directors use the effective target during planning and execution without changing the saved graph", async () => {
  const { calls, opts } = stubProvider({ a: { text: scatter(83, 50) }, b: { text: scatter(50, 80) } });
  const graph = graphOf([director("a", "inktransition"), director("b", " ParticleMorph ")], ["a.text > b.plan"]);
  const wf = Workflow.fromJSON(graph, opts);
  const run = await wf.run({}, { settings: { "a.target": "particlemorph" } });
  assert.equal(JSON.parse(run.outputs.b).scatter, 80);
  await assert.rejects(wf.run(), { code: "invalid-setting", message: /matching animation/ });
  assert.deepEqual(calls.map(({ body }) => body.model), ["a", "b"]);
});

test("a director that might skip is checked when its plan actually arrives", async () => {
  const { calls, opts } = stubProvider({ a: { text: scatter(83, 50) } });
  const graph = graphOf([director("a", "particlemorph", { onError: "skip" }), director("b", "inktransition")], ["a.text > b.plan"]);
  await assert.rejects(Workflow.fromJSON(graph, opts).run(), { code: "invalid-setting", message: /matching animation/ });
  assert.deepEqual(calls.map(({ body }) => body.model), ["a"]);
});
