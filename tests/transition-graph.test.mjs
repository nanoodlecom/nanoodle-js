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
    assert.equal(graph.nodes[0].type, "transitionimage");
    assert.equal(graph.nodes[0].fields.effect, type);
    assert.equal(typeof RUNNERS[graph.nodes[0].type], "function");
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

test("the two old picture fit controls stay independent after a round trip", () => {
  for (const [type, value, key, other] of [["particlemorph", "auto", "morphFit", "fit"], ["inktransition", "contain", "fit", "morphFit"]]) {
    const graph = graphOf([["u", "upload"], ["f", type, { fit: value }]], ["u.image > f.image2"]);
    const loaded = materialize(graph);
    const film = loaded.nodes.find(n => n.id === "f");
    assert.equal(film.fields[key], value);
    assert.equal(film.fields[other], undefined);
    assert.equal(deriveSettings(loaded).find(row => row.key === "f." + key).def, value);
    assert.deepEqual(graph.nodes.find(n => n.id === "f").fields, { fit: value });
    film.fields[other] = key === "fit" ? "original" : "cover";
    film.fields.effect = films.find(effect => effect !== type);
    const saved = materialize({ nodes: loaded.nodes, links: loaded.links });
    assert.deepEqual(saved.nodes.find(n => n.id === "f").fields, film.fields);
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

const edit = (key, before, after) => `--- a/motion.json\n+++ b/motion.json\n@@\n-  "${key}": ${before},\n+  "${key}": ${after},`;
const scatter = (before, after) => edit("scatter", before, after);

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

test("only a missing target defaults to Animate 2D, including when the plan has yet to arrive", async () => {
  const { calls, opts } = stubProvider();
  const catalog = { chat: [{ id: "d", pricing: { prompt: 1, completion: 2 } }] };
  const invalid = { code: "invalid-setting", nodeId: "d" };
  const wired = (target, more) => Workflow.fromJSON(graphOf([
    ["w", "llm", { prompt: "Describe a plan", model: "m" }], director("d", target, more),
  ], ["w.text > d.plan"]), opts);
  const valid = wired("animate2d");
  for (const target of [null, "", " \t\n", ["inktransition"], [], {}, true, 3, "particles", new String("animate2d")]) {
    const saved = wired(target);
    assert.equal(saved.settings.find(s => s.key === "d.target").def, target);
    for (const strict of [false, true]) for (const catalogs of [{}, catalog]) {
      assert.throws(() => estimateGraphCost(saved.graph, catalogs, { strict }), invalid);
    }
    await assert.rejects(saved.run(), invalid);
    await assert.rejects(wired(target, { onError: "skip" }).run(), invalid);
    await assert.rejects(valid.run({}, { settings: { "d.target": target } }), invalid);
  }
  assert.deepEqual(calls, []);
});

test("a malformed saved target can be repaired by an override, and every valid selection keeps its own plan", async () => {
  for (const [target, key, original] of [["animate2d", "cycles", 1], ["particlemorph", "scatter", 83], ["inktransition", "detail", 74]]) {
    const text = edit(key, original, 2);
    const { calls, opts } = stubProvider({ d: { text } });
    const padded = " " + target.toUpperCase() + " ";
    const saved = Workflow.fromJSON(graphOf([director("d", padded)]), opts);
    const broken = Workflow.fromJSON(graphOf([director("d", null)]), opts);
    assert.equal(estimateGraphCost(saved.graph).unpriced, 1);
    assert.equal(JSON.parse((await saved.run()).outputs.d)[key], 2);
    assert.equal(JSON.parse((await broken.run({}, { settings: { "d.target": padded } })).outputs.d)[key], 2);
    assert.equal(JSON.parse((await RUNNERS.motiondirector(saved.graph.nodes[0], {}, {
      patchling: () => import("../src/patchling/index.js"),
      chat: async () => text,
    })).text)[key], 2);
    await assert.rejects(broken.run(), { code: "invalid-setting", nodeId: "d" });
    assert.equal(calls.length, 2);
  }
});
