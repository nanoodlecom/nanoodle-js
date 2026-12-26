/** Which inputs take all the pictures of a step at once. What goes out is in conformance/cases/run/whole-picture-lists.json. */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { RUNNERS } from "../src/nodes.mjs";
import { takesList } from "../src/picture-lists.mjs";
import { countPictures } from "../src/picture-sets.mjs";
import { spreadPictures, spreadPorts } from "../src/model3d-request.mjs";

const views = (description) => ({ supported_parameters: { parameters: { images: { type: "array", minItems: 2, maxItems: 3, description } } } });
const loose = { id: "loose", ...views("Pictures of one object.") }, sides = { id: "sides", ...views("Ordered views: front, left, back.") };
const catalog = { model3d: [loose, sides, { id: "single" }] };

test("the inputs of every step type that take a whole list", () => {
  const { nodes } = JSON.parse(readFileSync(new URL("../conformance/nodes.json", import.meta.url)));
  const taking = Object.entries(nodes).flatMap(([type, { inputPorts, inputPortFamilies }]) => {
    const ports = [...inputPorts, ...inputPortFamilies.map((family) => family.slice(1).replace("\\d*$", "2"))].filter((port) => takesList({ type, fields: { model: "m" } }, port, catalog));
    return ports.length ? [`${type}: ${ports.join(" ")}`] : [];
  });
  assert.deepEqual(taking, [
    "build3d: image2", "composite: image2", "decide: img2", "draw2d: image2", "edit: image2", "endpoint: audio image text video", "game: image2",
    "ivideo: middle2 ref2 refaudio2 refvideo2", "llm: img2", "tvideo: ref2 refaudio2 refvideo2", "vedit: ref2 refaudio2 refvideo2",
  ]);
});

test("a 3D model takes a list where its pictures have no fixed sides, and one picture as the reference", () => {
  const takes = (model, port) => takesList({ type: "model3d", fields: { model } }, port, catalog);
  assert.deepEqual([takes("loose", "image"), takes("loose", "image3"), takes("loose", "reference")], [true, true, false]);
  assert.deepEqual([takes("sides", "image"), takes("single", "image"), takes("unknown", "image")], [false, false, false]);
});

test("the pictures of the lists move up, and the warning names how many stay behind", () => {
  const notes = [], spread = (inp, row) => spreadPictures(inp, row, (note) => notes.push(note));
  assert.deepEqual(spread({ image2: "c", image: ["a", "b"], model: "mesh" }, loose), { model: "mesh", image: "a", image2: "b", image3: "c" });
  assert.deepEqual(notes, []);
  assert.deepEqual(spread({ image: ["a", "b"], image4: ["c", "d"], reference: ["e", "f"] }, loose), { reference: "e", image: "a", image2: "b", image3: "c" });
  assert.deepEqual(notes, ["dropped 1 reference image(s) over this model's limit of 3"]);
  assert.deepEqual(spread({ image: ["a", "b"], image3: "c" }, sides), { image: "a", image3: "c" });
  const single = { image2: "a" };
  assert.equal(spread(single, loose), single, "without a list every picture stays at its port");
});

test("before a run a list counts as one picture until its number is known", () => {
  assert.deepEqual(countPictures(2, new Map([["image", 3]])), { least: 4, likely: 4 });
  assert.deepEqual(countPictures(1, new Map([["image", 0]])), { least: 1, likely: 2 });
  assert.deepEqual(spreadPorts([1, 2], loose, new Map([["image", 5]])), [1, 2, 3]);
  const three = { id: "three", supported_parameters: { parameters: { images: { type: "array", minItems: 3 } } } };
  assert.deepEqual(spreadPorts([1, 2], three, new Map([["image", 0]])), [1, 2, 3], "it can bring the third one that this model needs");
  assert.deepEqual(spreadPorts([1], three, new Map([["image", 0]])), [1]);
  assert.deepEqual(spreadPorts([1, 3], sides, new Map([["image", 5]])), [1, 3]);
});

test("a page that hands its lists straight to a step gets the same request", async () => {
  const sent = [], people = { image: [{ id: "google/virtual-try-on", supported_parameters: { max_input_images: 2 } }] };
  const ctx = { image: async (request) => { sent.push(request.imageDataUrl); return ["https://cdn.example/out.png"]; } }, link = (name) => `https://cdn.example/${name}.png`;
  await RUNNERS.edit({ id: "n", type: "edit", fields: { model: "google/virtual-try-on" } }, { image: [link("person"), link("other")], image2: link("garment") }, { ...ctx, catalog: people });
  assert.deepEqual(sent, [[link("person"), link("garment")]]);
});
