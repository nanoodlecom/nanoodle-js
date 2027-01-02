/** Which inputs take all the pictures of a step at once. What goes out is in conformance/cases/run/whole-picture-lists.json. */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { RUNNERS } from "../src/nodes.mjs";
import { takesList } from "../src/picture-lists.mjs";
import { countPictures } from "../src/picture-sets.mjs";
import { planPictures } from "../src/model3d-request.mjs";

const views = (description) => ({ supported_parameters: { parameters: { images: { type: "array", minItems: 2, maxItems: 3, description } } } });
const loose = { id: "loose", ...views("Pictures of one object.") }, sides = { id: "sides", ...views("Ordered views: front, left, back.") };
const catalog = { model3d: [loose, sides, { id: "single" }] };

test("the inputs of every step type that take a whole list", () => {
  const { nodes } = JSON.parse(readFileSync(new URL("../conformance/nodes.json", import.meta.url)));
  const taking = Object.entries(nodes).flatMap(([type, { inputPorts, inputPortFamilies }]) => {
    const ports = [...inputPorts, ...inputPortFamilies.map((family) => family.slice(1).replace("\\d*$", "2"))].filter((port) => takesList({ type, fields: { model: "single" } }, port, catalog));
    return ports.length ? [`${type}: ${ports.join(" ")}`] : [];
  });
  assert.deepEqual(taking, [
    "animated: image2", "build3d: image2", "case: image2", "circuit: image2", "composite: image2", "decide: img2", "draw2d: image2", "edit: image2", "endpoint: audio image text video", "game: image2",
    "ivideo: middle2 ref2 refaudio2 refvideo2", "llm: img2", "program: image2", "trainnet: image2", "tvideo: ref2 refaudio2 refvideo2", "vedit: ref2 refaudio2 refvideo2",
  ]);
});

test("a 3D model takes a list where its pictures have no fixed sides, and one picture as the reference", () => {
  const takes = (model, port) => takesList({ type: "model3d", fields: { model } }, port, catalog);
  assert.deepEqual([takes("loose", "image"), takes("loose", "image3"), takes("loose", "reference")], [true, true, false]);
  assert.deepEqual([takes("sides", "image"), takes("single", "image")], [false, false]);
  assert.equal(takes("unknown", "image"), true, "the step then refuses the list, and pays for no result that lacks a picture");
});

test("the pictures of the lists go out one after the other, up to the limit of the 3D model", () => {
  const plan = (model, counts) => planPictures({ catalog, model, counts: new Map(counts), mesh: false, reference: false });
  const sent = ({ image, views, left }) => ({ image, views: views.map(({ port, nth }) => `${port}.${nth}`), left });
  assert.deepEqual(sent(plan("loose", [[1, 2], [2, 1]])), { image: null, views: ["1.0", "1.1", "2.0"], left: 0 });
  assert.deepEqual(sent(plan("loose", [[4, 2], [1, 2]])), { image: null, views: ["1.0", "1.1", "4.0"], left: 1 });
  assert.deepEqual(sent(plan("sides", [[1, 5], [2, 1]])), { image: null, views: ["1.0", "2.0"], left: 0 });
  assert.deepEqual(sent(plan("single", [[1, 5]])), { image: 1, views: [], left: 0 });
});

test("before a run a list that nobody can count is one picture for sure, and can be more", () => {
  assert.deepEqual(countPictures(2, new Map([["image", 3]])), { least: 4, likely: 4 });
  assert.deepEqual(countPictures(1, new Map([["image", 0]])), { least: 1, likely: 2 });
  const three = { id: "three", supported_parameters: { parameters: { images: { type: "array", minItems: 3 } } } };
  const plan = (counts) => planPictures({ catalog: { model3d: [three] }, model: "three", counts: new Map(counts), mesh: false, reference: false });
  assert.throws(() => plan([[1, 1], [2, 1]]), { code: "missing-input" });
  assert.equal(plan([[1, 0], [2, 1]]).views.length, 2, "it can bring the third one that this model needs");
  assert.equal(plan([[1, 0]]).image, 1);
});

test("a page that hands its lists straight to a step gets the same request", async () => {
  const sent = [], people = { image: [{ id: "google/virtual-try-on", supported_parameters: { max_input_images: 2 } }] };
  const ctx = { image: async (request) => { sent.push(request.imageDataUrl); return ["https://cdn.example/out.png"]; } }, link = (name) => `https://cdn.example/${name}.png`;
  await RUNNERS.edit({ id: "n", type: "edit", fields: { model: "google/virtual-try-on" } }, { image: [link("person"), link("other")], image2: link("garment") }, { ...ctx, catalog: people });
  assert.deepEqual(sent, [[link("person"), link("garment")]]);
});
