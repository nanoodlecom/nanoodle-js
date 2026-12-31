/** The two nodes share the same self-contained GLB contract as Game. Keep images,
 * materials and the input bytes intact. Append aligned binary data. */
import { NanoodleError } from "../errors.mjs";
import { ident, mul, trs, unpackGlb, xform } from "../gltf-scene.mjs";

export const LIMIT = 30 * 1024 * 1024;
export const badMesh = (message) => {
  throw new NanoodleError(message, { code: "invalid-input" });
};
const tooBig = () => {
  throw new NanoodleError(
    "This character would exceed Game’s 30 MB limit. Use fewer triangles, smaller textures or fewer clips.",
    { code: "body-too-large" },
  );
};
const lanes = { VEC3: 3, VEC4: 4, MAT4: 16, SCALAR: 1 };
const sizes = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const whole = (n) => Number.isSafeInteger(n) && n >= 0;
const aligned = (n) => Math.ceil(n / 4) * 4;
const finite = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);

export function modelFile(bytes, rigged = false) {
  if (bytes.length > LIMIT) tooBig();
  if (bytes.length < 28 || new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true) !== 0x46546c67)
    badMesh("Use a binary glTF (GLB) character.");
  const { json: g, bin } = unpackGlb(bytes);
  for (const key of ["scenes", "nodes", "meshes", "buffers", "bufferViews", "accessors", "skins", "animations", "images"]) {
    const list = g?.[key];
    if (list != null && (!Array.isArray(list) || list.some((item) => !item || typeof item !== "object")))
      badMesh("Check the GLB " + key + " list.");
  }
  const scene = g?.scenes?.[g.scene ?? 0];
  if (
    g?.asset?.version !== "2.0" ||
    !Array.isArray(scene?.nodes) ||
    !scene.nodes.length ||
    !g.nodes?.length ||
    !g.meshes?.length ||
    g.buffers?.length !== 1 ||
    g.buffers[0].uri != null ||
    !whole(g.buffers[0].byteLength) ||
    g.buffers[0].byteLength > bin.length ||
    !g.bufferViews?.length ||
    !g.accessors?.length ||
    g.images?.some((p) => p.uri != null && !/^data:image\/(?:png|jpeg|webp);base64,/i.test(p.uri))
  )
    badMesh("Use a self-contained GLB with embedded textures and a 3D scene.");
  if (
    g.extensionsRequired?.some(
      (x) => !/^(EXT_texture_webp|KHR_materials_\w+|KHR_texture_transform|KHR_mesh_quantization)$/.test(x),
    )
  )
    badMesh("Export an uncompressed GLB without Draco, meshopt or external dependencies.");
  if (rigged && !g.skins?.length) badMesh("Connect a character from Skeleton to Moveset.");
  if (!rigged && (g.skins?.length || g.animations?.length))
    badMesh("Skeleton needs a static character. Keep existing bones and clips by using the rigged file directly.");
  if (g.nodes.length > 10000 || g.meshes.length > 4000 || g.accessors.length > 50000 || g.skins?.length > 4000) tooBig();
  for (const b of g.bufferViews) {
    if (
      b.buffer !== 0 ||
      !whole(b.byteOffset ?? 0) ||
      !whole(b.byteLength) ||
      (b.byteOffset ?? 0) + b.byteLength > g.buffers[0].byteLength
    )
      badMesh("A GLB buffer view is outside the model.");
  }
  // Check the counts before making typed arrays, even when an accessor is never skinned.
  for (const a of g.accessors) {
    const b = g.bufferViews[a.bufferView],
      width = lanes[a.type] || { VEC2: 2, MAT2: 4, MAT3: 9 }[a.type];
    const row = sizes[a.componentType] * width,
      stride = b?.byteStride ?? row;
    if (
      (a.normalized && ![5120, 5121, 5122, 5123].includes(a.componentType)) ||
      !whole(a.bufferView) ||
      !b ||
      a.sparse ||
      !whole(a.count) ||
      !a.count ||
      !whole(a.byteOffset ?? 0) ||
      !whole(stride) ||
      stride < row ||
      !whole(row) ||
      (a.byteOffset ?? 0) + stride * (a.count - 1) + row > b.byteLength
    )
      badMesh("Use a GLB with complete, dense vertex and animation data.");
  }
  // The Game loader expands channels into independent tracks. Bound the
  // expanded size too, in case a saved file repeats a shared accessor.
  let values = 0;
  for (const clip of g.animations ?? []) {
    if (!clip.channels?.length || !clip.samplers?.length) badMesh("A saved animation is incomplete.");
    for (const c of clip.channels) {
      const s = clip.samplers[c.sampler],
        input = g.accessors[s?.input],
        output = g.accessors[s?.output];
      const width = { translation: "VEC3", rotation: "VEC4", scale: "VEC3" }[c.target?.path];
      if (
        !whole(c.target?.node) ||
        !g.nodes[c.target.node] ||
        input?.type !== "SCALAR" ||
        input.componentType !== 5126 ||
        !width ||
        output?.type !== width ||
        output.count !== input.count * (s.interpolation === "CUBICSPLINE" ? 3 : 1)
      )
        badMesh("A saved animation channel is malformed.");
      values += input.count + output.count * lanes[width];
      if (values > 16000000) tooBig();
    }
  }
  function read(index, type) {
    const a = g.accessors[index];
    if (
      !whole(index) ||
      !a ||
      a.type !== type ||
      (type === "SCALAR" && (a.normalized || ![5121, 5123, 5125].includes(a.componentType)))
    )
      badMesh("A GLB vertex attribute is missing or malformed.");
    const size = sizes[a.componentType],
      count = a.count,
      width = lanes[type],
      b = g.bufferViews[a.bufferView];
    const offset = (b.byteOffset ?? 0) + (a.byteOffset ?? 0),
      stride = b.byteStride ?? width * size;
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength),
      get = {
        5120: "getInt8",
        5121: "getUint8",
        5122: "getInt16",
        5123: "getUint16",
        5125: "getUint32",
        5126: "getFloat32",
      }[a.componentType];
    const scale = a.normalized ? 1 / { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType] : 1;
    const out = type === "SCALAR" ? new Uint32Array(count) : new Float32Array(count * width);
    for (let i = 0, q = 0; i < count; i++)
      for (let j = 0; j < width; j++) {
        const v = view[get](offset + i * stride + j * size, true);
        out[q++] = a.normalized ? Math.max(-1, v * scale) : v;
      }
    if (!out.every(Number.isFinite)) badMesh("The GLB contains invalid coordinates.");
    return out;
  }

  const pieces = [],
    seen = new Set(),
    parentWorld = new Map();
  let vertices = 0,
    triangles = 0;
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  function visit(i, parent, depth) {
    const n = g.nodes[i];
    if (!whole(i) || !n || seen.has(i) || depth > 128) badMesh("Check the GLB node hierarchy.");
    seen.add(i);
    if (rigged) parentWorld.set(i, parent);
    const { translation: t = [0, 0, 0], rotation: r = [0, 0, 0, 1], scale: s = [1, 1, 1] } = n;
    if (!finite(t, 3) || !finite(r, 4) || !finite(s, 3) || (n.matrix && !finite(n.matrix, 16)))
      badMesh("A GLB node has an invalid transform.");
    const world = mul(parent, n.matrix ?? trs(t, r, s));
    if (!world.every(Number.isFinite) || (n.children != null && !Array.isArray(n.children)))
      badMesh("Check the transforms and children in the GLB hierarchy.");
    if (n.mesh != null) {
      const mesh = g.meshes[n.mesh];
      if (
        !whole(n.mesh) ||
        !Array.isArray(mesh?.primitives) ||
        !mesh.primitives.length ||
        n.extensions?.EXT_mesh_gpu_instancing ||
        (n.skin != null) !== rigged
      )
        badMesh("Use a single character without instances or a mix of skinned and rigid parts.");
      const group = { mesh, world, node: n, parts: [] };
      for (const p of mesh.primitives) {
        const attr = p?.attributes;
        if (!p || (p.mode ?? 4) !== 4 || attr?.POSITION == null || p.targets?.length || p.extensions?.KHR_draco_mesh_compression)
          badMesh("Use a triangle GLB without compression or shape keys.");
        const position = g.accessors[attr.POSITION];
        if (!position || ![5120, 5121, 5122, 5123, 5126].includes(position.componentType))
          badMesh("The GLB has an invalid position accessor.");
        const count = position.count;
        if (!count || Object.values(attr).some((a) => !whole(a) || g.accessors[a]?.count !== count))
          badMesh("The model has inconsistent vertex counts.");
        const size = p.indices == null ? count : g.accessors[p.indices]?.count;
        if (!size || size % 3) badMesh("Use complete GLB triangles.");
        vertices += count;
        triangles += size / 3;
        if (vertices > 750000 || triangles > 1000000) tooBig();
        const pos = read(attr.POSITION, "VEC3");
        const idx = p.indices == null ? Uint32Array.from({ length: count }, (_, k) => k) : read(p.indices, "SCALAR");
        if (idx.some((j) => j >= count)) badMesh("The GLB has an invalid triangle.");
        if (!rigged) {
          if (Object.keys(attr).some((k) => /^(JOINTS|WEIGHTS)_/.test(k))) badMesh("Use a character without an existing skin.");
          for (let j = 0; j < pos.length; j += 3) {
            const v = xform(world, pos[j], pos[j + 1], pos[j + 2], false);
            for (let k = 0; k < 3; k++) {
              pos[j + k] = v[k];
              if (!Number.isFinite(pos[j + k])) badMesh("Check the scale and position of the character.");
              lo[k] = Math.min(lo[k], v[k]);
              hi[k] = Math.max(hi[k], v[k]);
            }
          }
        }
        group.parts.push({ p, pos, idx });
      }
      pieces.push(group);
    }
    for (const child of n.children ?? []) visit(child, world, depth + 1);
  }
  for (const root of scene.nodes) visit(root, ident(), 0);
  if (pieces.length > 4000) tooBig();
  if (!vertices || !triangles) badMesh("The GLB has no triangles to move.");
  const height = hi[1] - lo[1];
  if (!rigged && (!(height > 1e-7) || !Number.isFinite(height) || Math.max(hi[0] - lo[0], hi[2] - lo[2]) > 2 * height))
    badMesh("Stand the character upright with Y up and its feet on the floor.");

  const chunks = [bin];
  let length = aligned(bin.length);
  function append(array, type, extra = {}, target) {
    const view = { buffer: 0, byteOffset: length, byteLength: array.byteLength };
    if (target) view.target = target;
    const bufferView = g.bufferViews.push(view) - 1;
    const componentType = array instanceof Float32Array ? 5126 : array instanceof Uint32Array ? 5125 : 5121;
    chunks.push(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
    length += aligned(array.byteLength);
    if (length > LIMIT) tooBig();
    return g.accessors.push({ bufferView, componentType, count: array.length / lanes[type], type, ...extra }) - 1;
  }
  function finish(replacements) {
    g.buffers[0].byteLength = length;
    const text = new TextEncoder().encode(JSON.stringify(g)),
      n = aligned(text.length),
      total = 28 + n + length;
    if (total > LIMIT) tooBig();
    const out = new Uint8Array(total),
      dv = new DataView(out.buffer);
    const word = (i, v) => dv.setUint32(i, v, true);
    word(0, 0x46546c67);
    word(4, 2);
    word(8, total);
    word(12, n);
    word(16, 0x4e4f534a);
    out.set(text, 20);
    out.fill(32, text.length + 20, n + 20);
    word(20 + n, length);
    word(24 + n, 0x004e4942);
    let q = 28 + n;
    for (const chunk of chunks) {
      out.set(chunk, q);
      q += aligned(chunk.length);
    }
    // Dedicated Build 3D views can hold the world-space data in the output.
    // The caller's original GLB may be used again for another fit.
    if (replacements)
      for (const [offset, values] of replacements)
        out.set(new Uint8Array(values.buffer, values.byteOffset, values.byteLength), 28 + n + offset);
    return out;
  }
  return { g, append, finish, read, pieces, lo, hi, height, vertices, triangles, seen, parentWorld };
}
