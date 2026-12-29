/** Read one self-contained GLB. Add to it without re-exporting someone else's
 * geometry, skins, textures or animation data. Only the parsed JSON is edited. */
import { NanoodleError } from "../errors.mjs";
import { gltfData } from "../gltf-data.mjs";
import { unpackGlb } from "../gltf-scene.mjs";
import { sceneNodes } from "../gltf-skin.mjs";

export const MAX_MODEL = 30 * 1024 * 1024;
export function invalid(message) {
  throw new NanoodleError(message, { code: "invalid-input" });
}
function limit() {
  throw new NanoodleError("The face would exceed Game’s model budget. Use a smaller GLB or a shorter line.", {
    code: "body-too-large",
  });
}
const align = (n) => Math.ceil(n / 4) * 4;
const whole = (n) => Number.isSafeInteger(n) && n >= 0;
const list = (a, max) => Array.isArray(a) && a.length <= max && a.every((v) => v && typeof v === "object");

export function faceFile(bytes) {
  try {
    return readFile(bytes);
  } catch (error) {
    if (error instanceof NanoodleError) throw error;
    invalid("Check the face GLB. " + error.message.slice(0, 160));
  }
}

function readFile(bytes) {
  if (bytes.length > MAX_MODEL) limit();
  if (bytes.length < 28 || new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true) !== 0x46546c67)
    invalid("Connect a binary glTF (.glb) face.");
  const { json: g, bin } = unpackGlb(bytes);
  const size = g?.buffers?.[0]?.byteLength;
  if (
    g?.asset?.version !== "2.0" ||
    g.buffers?.length !== 1 ||
    !whole(size) ||
    size > bin.length ||
    g.buffers[0].uri != null ||
    !list(g.images ?? [], 4096) ||
    g.images?.some((image) => image.uri != null && !/^data:image\/(png|jpeg|webp);base64,/i.test(image.uri)) ||
    !list(g.nodes, 10000) ||
    !list(g.meshes, 4000) ||
    !list(g.bufferViews, 64000) ||
    !list(g.accessors, 64000) ||
    !g.scenes?.[g.scene ?? 0]?.nodes?.length ||
    !list(g.animations ?? [], 1024)
  )
    invalid("Use a self-contained GLB with a scene, one buffer and embedded textures.");
  if (
    g.extensionsRequired?.some(
      (k) => !/^(EXT_texture_webp|KHR_materials_\w+|KHR_texture_transform|KHR_mesh_quantization)$/.test(k),
    )
  )
    invalid("Use an uncompressed GLB without Draco, meshopt or other required extensions.");
  const { accessor, bufferView } = gltfData(g, [bin.subarray(0, size)]);
  for (let i = 0; i < g.bufferViews.length; i++) bufferView(i);
  let values = 0;
  for (const a of g.accessors) {
    const w = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type];
    if (!whole(a.count) || !w || !a.count) invalid("Invalid number of GLB elements.");
    values += a.count * w;
    if (values > 18_000_000) limit();
  }
  const world = sceneNodes(g).worldMatrices();
  const pieces = [],
    nodes = new Map();
  let total = 0,
    triangles = 0;
  for (const [id, matrix] of world) {
    const node = g.nodes[id];
    if (!matrix.every(Number.isFinite)) invalid("The face has an invalid transform.");
    if (node.mesh == null) continue;
    const mesh = g.meshes[node.mesh];
    if (!list(mesh?.primitives, 4096)) invalid("A face mesh is missing its surfaces.");
    const targets = mesh.primitives.find((p) => p.targets?.length)?.targets.length || 0;
    for (const weights of [mesh.weights, node.weights]) {
      if (weights != null && (!Array.isArray(weights) || weights.length !== targets || !weights.every(Number.isFinite)))
        invalid("The number of face weights must match the shape keys.");
    }
    if (targets > 128) limit();
    const parts = [];
    for (const p of mesh.primitives) {
      if ((p.mode ?? 4) !== 4) invalid("Export the character as a triangle mesh.");
      const a = p.attributes,
        pos = accessor(a.POSITION, ["VEC3"]);
      const idx = p.indices != null ? accessor(p.indices, ["SCALAR"]).data : null;
      if ((idx?.length ?? pos.count) % 3 || idx?.some((i) => !whole(i) || i >= pos.count))
        invalid("Invalid face triangle indices.");
      if (a.NORMAL != null) accessor(a.NORMAL, ["VEC3"], pos.count);
      if ((p.targets?.length ?? 0) !== targets) invalid("Inconsistent face shape keys.");
      for (const t of p.targets ?? [])
        for (const key of ["POSITION", "NORMAL"]) {
          if (t[key] != null) accessor(t[key], ["VEC3"], pos.count);
        }
      total += pos.count;
      triangles += (idx?.length ?? pos.count) / 3;
      if (total > 1_000_000 || triangles > 2_000_000 || pieces.length >= 4096) limit();
      const part = { id, p, matrix, positions: pos.data, idx };
      pieces.push(part);
      parts.push(part);
    }
    nodes.set(id, { node, mesh, parts, targets });
  }
  if (!triangles) invalid("The GLB has no visible triangles.");
  const chunks = [];
  let length = align(size);
  function appendView(array, target) {
    if (length + array.byteLength > MAX_MODEL) limit();
    const view =
      g.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: array.byteLength, ...(target && { target }) }) - 1;
    chunks.push([length, new Uint8Array(array.buffer, array.byteOffset, array.byteLength)]);
    length += align(array.byteLength);
    return view;
  }
  function append(array, width = 1, target) {
    // Decoded accessors use double precision for calculations. Store exactly
    // the 32-bit floats declared by the GLB, including their min and max.
    if (!(array instanceof Float32Array || array instanceof Uint16Array)) array = Float32Array.from(array);
    const count = array.length / width,
      type = width === 3 ? "VEC3" : "SCALAR";
    if (!whole(count) || !count || !array.every(Number.isFinite)) invalid("Invalid values in a face animation.");
    const desc = { componentType: array instanceof Uint16Array ? 5123 : 5126, type, count };
    if (width === 3 || !target) {
      const lo = Array(width).fill(Infinity),
        hi = Array(width).fill(-Infinity);
      for (let k = 0; k < array.length; k++) {
        const j = k % width;
        lo[j] = Math.min(lo[j], array[k]);
        hi[j] = Math.max(hi[j], array[k]);
      }
      Object.assign(desc, { min: lo, max: hi });
    }
    desc.bufferView = appendView(array, target);
    return g.accessors.push(desc) - 1;
  }
  // glTF permits an accessor without a bufferView to mean all zeros. Share it
  // across the untouched surfaces of a mesh that carries a small mouth.
  const empty = new Map();
  function zeros(count) {
    if (!empty.has(count)) {
      const desc = { componentType: 5126, type: "VEC3", count, min: [0, 0, 0], max: [0, 0, 0] };
      empty.set(count, g.accessors.push(desc) - 1);
    }
    return empty.get(count);
  }
  function finish() {
    g.buffers[0].byteLength = length;
    const header = new TextEncoder().encode(JSON.stringify(g)),
      offset = 20 + align(header.length);
    if (offset + 8 + length > MAX_MODEL) limit();
    const data = new Uint8Array(offset + 8 + length),
      view = new DataView(data.buffer);
    const u = (p, n) => view.setUint32(p, n, true);
    u(0, 0x46546c67);
    u(4, 2);
    u(8, data.length);
    u(12, offset - 20);
    u(16, 0x4e4f534a);
    data.set(header, 20);
    data.fill(32, 20 + header.length, offset);
    u(offset, length);
    u(offset + 4, 0x004e4942);
    data.set(bin.subarray(0, size), offset + 8);
    for (const [start, part] of chunks) data.set(part, offset + 8 + start);
    return data;
  }
  return { g, nodes, pieces, world, triangles, accessor, append, zeros, finish };
}
