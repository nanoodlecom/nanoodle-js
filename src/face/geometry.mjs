/** Canonical face plane. Convert deltas back into the mesh's own coordinates,
 * including the scale and rotation of its parents. */
import { invalid } from "./file.mjs";
import { mul, xform } from "../gltf-scene.mjs";

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function coordinates(matrix, front) {
  const [x, z] = { "+Z": [0, 1], "-Z": [0, -1], "+X": [1, 0], "-X": [-1, 0] }[front];
  const m = mul([z, 0, x, 0, 0, 1, 0, 0, -x, 0, z, 0, 0, 0, 0, 1], matrix);
  const a = m.slice(0, 3),
    b = m.slice(4, 7),
    c = m.slice(8, 11);
  const rows = [cross(b, c), cross(c, a), cross(a, b)],
    det = dot(a, rows[0]);
  if (!Number.isFinite(det) || !det) invalid("A face part has zero scale.");
  const local = (d) => rows.map((row) => dot(row, d) / det);
  return {
    point: (v, i) => xform(m, v[i], v[i + 1], v[i + 2], false),
    local,
    place: (x, y, z) => local([x - m[12], y - m[13], z - m[14]]),
  };
}

export function bounds(pieces, accept) {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (const p of pieces)
    for (let j = 0; j < p.positions.length; j += 3) {
      if (p.mask && !p.mask[j / 3]) continue;
      const q = p.frame.point(p.positions, j);
      if (accept && !accept(q)) continue;
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i], q[i]);
        max[i] = Math.max(max[i], q[i]);
      }
    }
  const size = max.map((v, k) => v - min[k]);
  if (!size.every(Number.isFinite)) invalid("A selected facial part has no surface.");
  return { min, max, size, mid: min.map((v, k) => (v + max[k]) / 2) };
}

/** Area-weighted normals. Compute changes against the same rest estimator so
 * hand-authored normals and hard edges stay in place at zero weight. */
export function normals(v, idx) {
  const n = new Float32Array(v.length);
  for (let i = 0; i < (idx?.length ?? v.length / 3); i += 3) {
    const a = (idx ? idx[i] : i) * 3,
      b = (idx ? idx[i + 1] : i + 1) * 3,
      c = (idx ? idx[i + 2] : i + 2) * 3;
    const u = [v[b] - v[a], v[b + 1] - v[a + 1], v[b + 2] - v[a + 2]],
      w = [v[c] - v[a], v[c + 1] - v[a + 1], v[c + 2] - v[a + 2]];
    const f = cross(u, w);
    for (let k = 0; k < 3; k++) {
      n[a + k] += f[k];
      n[b + k] += f[k];
      n[c + k] += f[k];
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    const len = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    n[i] /= len;
    n[i + 1] /= len;
    n[i + 2] /= len;
  }
  return n;
}

/** Project a mouth patch onto a fused, static head. Index triangles in the
 * anchor region once. At each sample use the nearest actual triangle, not a
 * bounding-box plane. Refuse an anchor that projects off the mesh. */
export function addSurface(file, head, pieces, anchor, front) {
  const { mid, size, min } = bounds(pieces);
  const width = (size[0] * anchor[2]) / 100,
    cx = min[0] + (size[0] * anchor[0]) / 100,
    cy = min[1] + (size[1] * anchor[1]) / 100;
  if (!(width > 0 && size[1] > 0)) invalid("The head has no area from that direction.");
  const bins = Array.from({ length: 64 }, () => []);
  const cell = (x) => Math.min(63, Math.max(0, Math.floor(((x - cx) / width) * 64 + 32)));
  let entries = 0;
  for (const part of pieces) {
    const { positions, idx, frame } = part;
    for (let i = 0; i < (idx?.length ?? positions.length / 3); i += 3) {
      if (
        part.mask &&
        (!part.mask[idx ? idx[i] : i] || !part.mask[idx ? idx[i + 1] : i + 1] || !part.mask[idx ? idx[i + 2] : i + 2])
      )
        continue;
      const [a, b, c] = [0, 1, 2].map((k) => frame.point(positions, (idx ? idx[i + k] : i + k) * 3));
      if (Math.min(a[1], b[1], c[1]) > cy + width * 0.08 || Math.max(a[1], b[1], c[1]) < cy - width * 0.08) continue;
      const low = Math.min(a[0], b[0], c[0]),
        high = Math.max(a[0], b[0], c[0]);
      if (high < cx - width * 0.5 || low > cx + width * 0.5) continue;
      const tri = [a, b, c];
      for (let j = cell(low); j <= cell(high); j++) {
        if (++entries > 400000) invalid("Use a simpler head or separate the lips before fitting.");
        bins[j].push(tri);
      }
    }
  }
  function depth(x, y) {
    let z = -Infinity;
    for (const [a, b, c] of bins[cell(x)]) {
      const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      if (!det) continue;
      const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / det;
      const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / det;
      if (u >= -1e-6 && v >= -1e-6 && u + v <= 1.000001) z = Math.max(z, u * a[2] + v * b[2] + (1 - u - v) * c[2]);
    }
    if (!Number.isFinite(z) || z < mid[2] - 0.35 * size[2])
      invalid("The lip anchor is off the front of the head. Adjust face position or width.");
    return z;
  }
  const { g, append } = file,
    frame = coordinates(file.world.get(head), front);
  const additions = {};
  for (const [role, span, y0, thickness, offset, color] of [
    ["mouth", 0.5, 0, 0.022, 0.022, [0.052, 0.009, 0.028]],
    ["teeth", 0.37, 0.005, 0.003, 0.008, [0.95, 0.91, 0.79]],
    ["tongue", 0.28, -0.006, 0.004, 0.008, [0.75, 0.13, 0.22]],
  ]) {
    const points = [],
      indices = [];
    for (let i = 0; i <= 32; i++) {
      const u = i / 16 - 1,
        x = cx + u * span * width;
      for (let j = 0; j < 5; j++) {
        const y = cy + width * ((y0 + (j / 2 - 1) * thickness) * Math.sqrt(Math.max(0.001, 1 - u * u)) + 0.024 * u * u);
        points.push(...frame.place(x, y, depth(x, y) + width * offset));
        const k = i * 5 + j;
        if (i && j) indices.push(k - 6, k - 1, k, k - 6, k, k - 5);
      }
    }
    const positions = Float32Array.from(points),
      idx = Uint16Array.from(indices);
    const material =
      (g.materials ??= []).push({
        doubleSided: true,
        pbrMetallicRoughness: { baseColorFactor: [...color, 1], metallicFactor: 0, roughnessFactor: 0.8 },
      }) - 1;
    const p = {
      attributes: { POSITION: append(positions, 3, 34962), NORMAL: append(normals(positions, idx), 3, 34962) },
      indices: append(idx, 1, 34963),
      material,
    };
    const mesh = { primitives: [p] },
      node = { mesh: g.meshes.push(mesh) - 1, name: "Face Rig " + role },
      id = g.nodes.push(node) - 1;
    (g.nodes[head].children ??= []).push(id);
    const part = { id, p, positions, idx, frame };
    file.nodes.set(id, { node, mesh, parts: [part], targets: 0 });
    additions[role] = [part];
  }
  return additions;
}
