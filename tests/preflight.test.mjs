/**
 * A run whose failure is already certain must not bill first. Every case puts a paid step
 * ahead of a step that cannot work, and checks that nothing was sent.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { RunError, Workflow } from "../src/index.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";
import { PNG_DATA_URL } from "./harness/mock-server.mjs";

const paid = ["a", "llm", { model: "m", prompt: "p" }];
const photo = ["u", "upload", { image: PNG_DATA_URL }];

async function refusesFree(nodes, wires, code, words, loadOpts = {}) {
  const { opts, calls } = stubProvider();
  await assert.rejects(Workflow.fromJSON(graphOf(nodes, wires), { ...opts, ...loadOpts }).run(), (e) => {
    assert.ok(!(e instanceof RunError), "refused before the run started: " + e.message);
    assert.equal(e.code, code, e.message);
    assert.match(e.message, words);
    return true;
  });
  assert.equal(calls.length, 0, "0 requests");
}

test("a step without a model is refused before an upstream step bills", async () => {
  for (const model of [undefined, "", "  "]) {
    await refusesFree([paid, ["b", "llm", { model }]], ["a.text > b.prompt"], "no-model", /pick a model first \(node b\)/);
    await refusesFree([paid, ["b", "image", { model }]], ["a.text > b.prompt"], "no-model", /pick a model first \(node b\)/);
  }
});

test("a saved Game voice cannot stand in for a Voice Network wire", async () => {
  const game = voice => ["g", "game", { prompt: "Go", voice }];
  const shadowed = { toString: "3" };
  for (const voice of [shadowed, [shadowed], {}, [], [null], [" "], false, 0, "warm"])
    await refusesFree([paid, game(voice)], [], "invalid-setting", /Connect Voice Network/);
  // With no saved voice, normal model validation still runs.
  for (const voice of [undefined, null, "", " \t "])
    await refusesFree([paid, game(voice)], [], "no-model", /pick a model/);
});

test("arrays and objects cannot select Lip Sync 3D modes or Voice Network settings", async () => {
  for (const [type, field, example] of [
    ["lipsync3d", "mode", "game"], ["voicenet", "speaker", "warm"], ["voicenet", "delivery", "gentle"],
    ["voicenet", "pace", 100], ["voicenet", "pronunciations", "Nyx = nicks"],
  ]) {
    for (const value of [[], [example], { toString: "3" }, [{ toString: "3" }]])
      await refusesFree([paid, ["v", type, { [field]: value }]], [], "invalid-setting", /Lip Sync 3D|Voice Network/);
  }
});

test("a step with a missing input wire is refused before an upstream step bills", async () => {
  for (const [type, port, words] of [
    ["vision", "q", /no image input \(node v\)/],
    ["edit", "prompt", /no image input \(node v\)/],
    ["ivideo", "prompt", /no image input \(node v\)/],
    ["vedit", "prompt", /no video input \(node v\)/],
    ["lipsync", "prompt", /no image input \(node v\)/],
    ["remix", "prompt", /no audio .*\(node v\)/],
    ["transcribe", "language", /no audio input .*\(node v\)/],
  ]) await refusesFree([paid, ["v", type, { model: "m" }]], [`a.text > v.${port}`], "missing-input", words);
  await refusesFree([paid, photo, ["v", "composite"]], ["u.image > v.image"], "missing-input", /at least two pictures/);
  await refusesFree([paid, ["v", "resize", { width: 4 }]], [], "missing-input", /no image input/);
  await refusesFree([paid, photo, ["v", "edit", { model: "m" }]], ["u.image > v.image"], "missing-input", /no edit instruction/);
});

test("Decide questions that cannot be asked are refused before an upstream step bills", async () => {
  await refusesFree([paid, photo, ["d", "decide", { model: "d", mode: "pick" }]], ["a.text > d.text", "u.image > d.img1"],
    "missing-input", /at least two images/);
  await refusesFree([paid, ["d", "decide", { model: "d", mode: "choose", options: "only" }]], ["a.text > d.text"],
    "missing-input", /at least two labels/);
  await refusesFree([paid, ["d", "decide", { model: "d", mode: "score", levels: "one" }]], ["a.text > d.text"],
    "missing-input", /2 to 10 levels/);
});

test("an empty Choice and a locked empty upload are refused before anything bills", async () => {
  await refusesFree([paid, ["c", "choice", { options: "", locked: true }]], [], "missing-input", /no options/);
  await refusesFree([paid, ["u", "upload", { locked: true }]], [], "missing-input", /no image/);
});

test("a 3D step is checked against what its model takes", async () => {
  await refusesFree([paid, ["m", "model3d", { model: "hyper3d/rigging" }]], ["a.text > m.prompt"], "missing-input", /Connect a 3D file first/);
  await refusesFree([paid, ["m", "model3d", {}]], ["a.text > m.prompt"], "missing-input", /image/i);
});

test("a missing ffmpeg is reported before a video is paid for", async (t) => {
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = "/nonexistent";
  await refusesFree([["v", "tvideo", { model: "m", prompt: "p" }], ["f", "vframes"]], ["v.video > f.video"], "missing-tool", /ffmpeg.*\(node f\)/);
});

test("a missing key is still reported when everything else is ready", async () => {
  await refusesFree([paid], [], "no-key", /no API key/, { apiKey: null });
});

/* ---- failures that are not certain still run ---- */

test("a wired model is checked when it arrives", async () => {
  const { opts, calls } = stubProvider();
  const graph = graphOf([["c", "choice", { options: "m1\nm2" }], paid, ["b", "llm", {}]], ["c.text > b.model", "a.text > b.prompt"]);
  assert.equal((await Workflow.fromJSON(graph, opts).run()).nodes.b.status, "done");
  assert.equal(calls.at(-1).body.model, "m1");
});

test("a model given as a setting satisfies the check", async () => {
  const { opts, calls } = stubProvider();
  await Workflow.fromJSON(graphOf([["b", "llm", { prompt: "p" }]]), opts).run({}, { settings: { "b.model": " x " } });
  assert.equal(calls[0].body.model, "x");
});

test("a step that skips its own failure is skipped, not refused", async () => {
  const { opts, calls } = stubProvider();
  const r = await Workflow.fromJSON(graphOf([paid, ["b", "vision", { onError: "skip" }]]), opts).run();
  assert.equal(calls.length, 1);
  assert.equal(r.nodes.b.status, "skipped");
  assert.equal(r.errors[0].code, "no-model");
  assert.equal(r.costExact, true, "nothing was sent for the skipped step");
});

test("a step behind a gate or a branch is only checked if it is reached", async () => {
  const no = { json: { answers: { answer: { type: "noul", noul: 0.1 } }, usage: { cost: 0.001 } } };
  const gated = stubProvider({ d: no });
  const g = await Workflow.fromJSON(graphOf(
    [["t", "text", { text: "x" }], ["d", "decide", { model: "d", mode: "yesno", gate: true, question: "?" }], ["b", "llm", {}]],
    ["t.text > d.text", "d.text > b.prompt"]), gated.opts).run();
  assert.equal(g.nodes.b.skipReason, "gated");

  const branched = stubProvider({ d: no });
  const b = await Workflow.fromJSON(graphOf(
    [["t", "text", { text: "x" }], ["d", "decide-branch", { model: "d", question: "?" }], ["y", "llm", {}], ["n", "llm", { model: "m" }]],
    ["t.text > d.text", "d.yes > y.prompt", "d.no > n.prompt"]), branched.opts).run();
  assert.equal(b.nodes.y.skipReason, "branch");
  assert.equal(b.nodes.n.status, "done");
});
