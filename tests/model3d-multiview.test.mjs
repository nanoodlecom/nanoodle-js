import test from "node:test";
import assert from "node:assert/strict";
import { Workflow } from "../src/index.mjs";
import { startMockServer, mockOpts, PNG_DATA_URL } from "./harness/mock-server.mjs";

// model3d multi-view (Edge Styles S4): image2… wires are ordered views
// for models whose catalog declares an images/image_urls array (Tripo
// line: `images`, 2–4, "use instead of image_url"; Hyper3D: image_urls).
// The array replaces the single imageDataUrl; below the model's minimum
// or on single-image models the extra wires are ignored with a note.
// Live-verified on tripo3d/v2.5 (run vid_mwr7echc1ac47d48a885): a body
// carrying only `images: [front, side]` completed, and the GLB's
// geometry consumed BOTH views — a red disc (front) × blue slab (side)
// pair reconstructed as a disc-profile × slab-profile solid, rendered
// and inspected locally. Caveat: the texture comes almost entirely
// from the first view; the extra views shape the geometry.

const one = (srv, nodes, links, extra) => Workflow.fromJSON({ nodes, links: links || [] }, mockOpts(srv, extra));
const DONE_3D = { json: { data: { status: "COMPLETED", output: { kind: "3d", format: "glb", model_url: "https://cdn.example/m.glb" } } } };

const tripoCatalog = {
  model3d: [{
    id: "tripo3d/v2.5",
    architecture: { input_modalities: ["image", "text"] },
    supported_parameters: { parameters: { images: { type: "array", minItems: 2, maxItems: 4 } } },
  }],
};
const singleCatalog = {
  model3d: [{
    id: "tripo3d/v2.5",
    architecture: { input_modalities: ["image", "text"] },
    supported_parameters: { parameters: {} },
  }],
};

function graph(viewCount) {
  const nodes = [{ id: "m", type: "model3d", fields: { model: "tripo3d/v2.5", prompt: "" } }];
  const links = [];
  for (let i = 1; i <= viewCount; i++) {
    nodes.push({ id: "u" + i, type: "upload", fields: { image: PNG_DATA_URL } });
    links.push({ id: "l" + i, from: { node: "u" + i, port: "image" }, to: { node: "m", port: i === 1 ? "image" : "image" + i } });
  }
  return { nodes, links };
}

async function runViews(t, viewCount, catalog, prepare) {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/generate-video", { json: { runId: "vid_x", cost: 0 } });
  srv.script("GET /api/video/status", [DONE_3D]);
  const { nodes, links } = graph(viewCount);
  prepare?.(nodes, links);
  const notes = [];
  await one(srv, nodes, links, { catalog }).run({}, { onProgress: (e) => { if (e.type === "node-progress") notes.push(e.message); } });
  return { body: srv.of("POST /api/generate-video")[0].json, notes };
}

test("two views ride the declared images array instead of imageDataUrl", async (t) => {
  const { body } = await runViews(t, 2, tripoCatalog);
  assert.deepEqual(body.images, [PNG_DATA_URL, PNG_DATA_URL]);
  assert.equal(body.imageDataUrl, undefined);
});

test("five views clamp to the declared max of 4, with a drop note", async (t) => {
  const { body, notes } = await runViews(t, 5, tripoCatalog);
  assert.equal(body.images.length, 4);
  assert.ok(notes.some((m) => /dropped 1 view image/.test(m)), notes.join(" | "));
});

test("single-image model: extra views ignored with a note, primary rides imageDataUrl", async (t) => {
  const { body, notes } = await runViews(t, 3, singleCatalog);
  assert.equal(body.images, undefined);
  assert.equal(body.imageDataUrl, PNG_DATA_URL);
  assert.ok(notes.some((m) => /extra view image\(s\) ignored/.test(m)), notes.join(" | "));
});

test("one view only: the ordinary single-image path, no array", async (t) => {
  const { body } = await runViews(t, 1, tripoCatalog);
  assert.equal(body.images, undefined);
  assert.equal(body.imageDataUrl, PNG_DATA_URL);
});

test("image_urls keeps port order and replaces stale input fields", async (t) => {
  const catalog = structuredClone(tripoCatalog);
  catalog.model3d[0].supported_parameters.parameters = { image_urls: { type: "array", minItems: 1, maxItems: 5 } };
  const views = ["https://cdn.example/front.png", "https://cdn.example/left.png"];
  const { body } = await runViews(t, 2, catalog, (nodes, links) => {
    links.reverse();
    nodes[0].fields.modelOpts = { imageDataUrl: "old", images: ["old"], image_url: "old", seed: 42 };
    views.forEach((url, i) => { nodes[i + 1].fields.image = url; });
  });
  assert.deepEqual(body.image_urls, views);
  assert.equal(body.imageDataUrl, undefined);
  assert.equal(body.images, undefined);
  assert.equal(body.image_url, undefined);
  assert.equal(body.seed, 42);
});

test("below the view minimum or without an array declaration, keep the first image", async (t) => {
  for (const spec of [{ type: "array", minItems: 3 }, { type: "string" }]) {
    const catalog = structuredClone(tripoCatalog);
    catalog.model3d[0].supported_parameters.parameters.images = spec;
    const { body, notes } = await runViews(t, 2, catalog);
    assert.equal(body.imageDataUrl, PNG_DATA_URL);
    assert.equal(body.images, undefined);
    assert.ok(notes.some((m) => /needs at least 3 views|extra view image/.test(m)));
  }
});
