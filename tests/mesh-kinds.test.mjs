/** What kind of 3D file an input holds, where the shared cases cannot look. */
import assert from "node:assert/strict";
import test from "node:test";
import { heldMesh } from "../src/mesh-file.mjs";
import { wiredMesh } from "../src/model3d-request.mjs";

const data = (bytes, type = "application/octet-stream") => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;

test("the kind of a 3D file", () => {
  const kinds = [["glTF\x02\0\0\0", "glb"], ["; FBX 7.7.0", "fbx"], ["ply\nformat ascii 1.0", "ply"], ["BLENDER-v300", "blend"], ["PK\x03\x04....scene.usdc", "usdz"], ["PK\x03\x04....3D/3dmodel.model", "3mf"],
    ["PK\x03\x04....a.txt", "zip"], [" \n{\"asset\":{}}", "gltf"], ["solid part\n", "stl"], ["# made by hand\n\n#\nv 0 0 0", "obj"], ["nothing known", ""]];
  for (const [bytes, kind] of kinds) assert.equal(heldMesh({ model: data(bytes) }), kind, bytes);
  assert.equal(heldMesh({ model: "data:model/gltf+json,%7B%7D" }), "gltf", "a data URL that is not base64 goes by its type");
  assert.equal(heldMesh({ model: "data:application/x-ply;base64,AAAA" }), "ply");
  assert.equal(heldMesh({ model: "https://cdn.example/a.zip" }) + heldMesh({ model: "https://cdn.example/a.usd" }) + heldMesh({ model: "https://cdn.example/a?x=b.stl" }), "", "endings that say nothing");
  assert.equal(heldMesh({ model: "https://cdn.example/a.GLB#top" }), "glb");
  assert.equal(heldMesh({}) + heldMesh({ model: null, modelFile: {} }), "");
});

test("a large file is not decoded to tell its kind", () => {
  const stl = Buffer.alloc(84 + 50 * 400_000);
  stl.writeUInt32LE(400_000, 80);
  const model = data(stl), from = process.memoryUsage().arrayBuffers;
  assert.equal(heldMesh({ model }), "stl");
  assert.ok(process.memoryUsage().arrayBuffers - from < 1e6);
});

test("two inputs on one port count only when both hold the same", () => {
  const held = { a: { model: "https://cdn.example/a.stl" }, b: { model: "https://cdn.example/b.glb" } };
  const kind = (...ids) => wiredMesh(ids.map((node) => ({ from: { node } })), (id) => ({ type: id === "m" ? "model3d" : "mupload" }), (id) => held[id]);
  assert.deepEqual([kind("a"), kind("a", "a"), kind("a", "b"), kind("a", "m"), kind("m"), kind()], ["stl", "stl", "", "", "", ""]);
});
