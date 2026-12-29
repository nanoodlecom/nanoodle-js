/** In an existing Build 3D model, unrelated parts of the same colour can
 * share a primitive. Isolate the connected smile without cutting a hole,
 * merging nodes or changing the base mesh, its materials, or its clips. */
import { bounds, coordinates } from "./geometry.mjs";
import { invalid } from "./file.mjs";

function components(piece) {
  const { positions, idx } = piece;
  const n = positions.length / 3;
  if (n > 350000) invalid("Use a simpler mesh when isolating a mouth.");
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  function root(i) {
    while (i !== parent[i]) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  // A hard normal edge or UV seam often duplicates a position. Use exact
  // coincidence, not a global distance threshold that might attach the face.
  const same = new Map();
  for (let i = 0; i < n; i++) {
    const j = 3 * i,
      key = positions[j] + "," + positions[j + 1] + "," + positions[j + 2];
    if (same.has(key)) parent[i] = same.get(key);
    else same.set(key, i);
  }
  for (let i = 0; i < (idx?.length ?? n); i += 3) {
    const base = root(idx ? idx[i] : i);
    parent[root(idx ? idx[i + 1] : i + 1)] = base;
    parent[root(idx ? idx[i + 2] : i + 2)] = base;
  }
  for (let i = 0; i < n; i++) parent[i] = root(i);
  return parent;
}

export function mouthMask(piece, seed) {
  const ids = components(piece);
  if (!Number.isInteger(seed) || seed < 0 || seed >= ids.length) invalid("Pick a mouth vertex on this surface.");
  return Uint8Array.from(ids, (id) => Number(id === ids[seed]));
}

// Only suggest a region when a single narrow, shallow, dark component sits
// below a labelled pair of eyes on its parent. Other imports retain the usual
// fit. A face with a painted mouth still needs a prepared neutral source.
export function isolatedMouth(file, eyes) {
  const parent = file.g.nodes.findIndex((n) => n.children?.includes(eyes));
  const base = file.nodes.get(parent),
    pair = file.nodes.get(eyes);
  if (!base || !pair || pair.node.skin != null || pair.targets || base.node.skin != null || base.targets) return;
  if (base.parts.reduce((total, p) => total + p.positions.length / 3, 0) > 100000) return;
  const frame = coordinates(file.world.get(eyes), "+Z");
  const {
    mid: [x, y, z],
    size: [w, h],
  } = bounds(pair.parts.map((p) => ({ ...p, frame })));
  if (!(w > 1.5 * h && h > 0)) return;
  const xyz = coordinates(file.world.get(parent), "+Z");
  const found = [];
  for (const [primitive, p] of base.parts.entries()) {
    const m = file.g.materials?.[p.p.material]?.pbrMetallicRoughness;
    const rgb = m?.baseColorFactor;
    if (!rgb || m.baseColorTexture || !rgb.slice(0, 3).every((c) => c <= 0.18)) continue;
    const ids = components(p),
      sets = new Map();
    for (const [i, k] of ids.entries()) {
      if (!sets.has(k)) sets.set(k, { seed: i, points: [] });
      const { points } = sets.get(k);
      points.push(p.positions[3 * i], p.positions[3 * i + 1], p.positions[3 * i + 2]);
    }
    for (const { seed, points } of sets.values()) {
      if (points.length < 36) continue;
      const {
        mid: [cx, cy, cz],
        size: [a, b, c],
      } = bounds([{ positions: points, frame: xyz }]);
      if (Math.abs(cx - x) > 0.16 * w || Math.abs(z - cz) > 0.23 * w || y - cy < 0.37 * h || y - cy > 2.1 * h) continue;
      if (a < 0.12 * w || a > 0.78 * w || b <= 0 || b > 0.85 * a || c > 0.48 * a) continue;
      found.push([parent, primitive, seed]);
    }
  }
  if (found.length === 1) return found[0];
}
