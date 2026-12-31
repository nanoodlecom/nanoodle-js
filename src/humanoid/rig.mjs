import { bodyBounds } from "./bounds.mjs";
import { ident, xform } from "../gltf-scene.mjs";
import { badMesh } from "./file.mjs";
import { NAMES, PARENTS } from "./fit.mjs";

// At contact we need only the support points on the shoes, not an evaluation
// of the whole skinned surface for every frame. Sample extreme directions.
function sole(points, pivots, foot) {
  if (!points.length) badMesh("Both feet must carry the surface. Check the Skeleton fit.");
  const ankle = pivots[foot];
  // A small pitch change moves the tip of a long boot farther. Use
  // 10-degree intervals in place of 15 when sampling those soles.
  const long = pivots[foot + 1][2] - ankle[2] > 0.75 * (pivots[foot - 1][1] - ankle[1]);
  // On narrow soles a small sideways roll can change the support point.
  // Sample intermediate slopes when the length exceeds twice the width.
  let left = Infinity,
    right = -Infinity,
    back = Infinity,
    front = -Infinity;
  for (const p of points) {
    left = Math.min(left, p[0]);
    right = Math.max(right, p[0]);
    back = Math.min(back, p[2]);
    front = Math.max(front, p[2]);
  }
  const narrow = front - back > 2 * (right - left);
  const half = long || narrow ? 18 : 12;
  const slopes = narrow ? [-0.7, -0.43, -0.25, -0.12, 0, 0.12, 0.25, 0.43, 0.7] : [-0.7, -0.25, 0, 0.25, 0.7];
  const chosen = new Set();
  for (let i = 0; i < 2 * half; i++) {
    const angle = (i * Math.PI) / half;
    for (const x of slopes) {
      const y = Math.cos(angle),
        z = Math.sin(angle);
      let min = Infinity,
        pick;
      for (const p of points) {
        const dot = p[0] * x + p[1] * y + p[2] * z;
        if (dot < min) {
          min = dot;
          pick = p;
        }
      }
      chosen.add(pick);
    }
  }
  // At zero pitch the first minimum can be any point on a flat sole.
  // Keep the contact patch's corners too. With a rounded rim the next
  // angular sample may already be partway up the side of the boot.
  let bottom = Infinity;
  for (const p of chosen) bottom = Math.min(bottom, p[1]);
  const flat = points.filter((p) => p[1] <= bottom + 1e-7);
  if (flat.length >= 3) {
    for (const x of [-1, 0, 1])
      for (const z of [-1, 0, 1]) {
        if (x || z) chosen.add(flat.reduce((a, b) => ((b[0] - a[0]) * x + (b[2] - a[2]) * z > 0 ? b : a)));
      }
  }
  return Array.from(chosen, (p) => p.map((v, i) => v - ankle[i]));
}

/** Check the generated rig again after loading a saved file. The clips in it
 * can include animations by other nodes, and are preserved as they arrived. */
export function readRig(file) {
  const { g, seen, read } = file,
    skin = g.skins[0],
    ids = skin.joints;
  const invalid = () => badMesh("Moveset needs a complete humanoid rig from Skeleton. Connect its model output.");
  const height = skin.extras?.height;
  // Animated can add a pair of pivot nodes around the skeleton. Their
  // combined transform is the identity at rest, so the same clip data fits.
  const parent = file.parentWorld.get(ids?.[0]);
  if (
    !Array.isArray(ids) ||
    !parent ||
    !ident().every((v, i) => Math.abs(parent[i] - v) < 1e-6) ||
    g.skins.some(
      (s) =>
        s?.extras?.nanoodleHumanoid !== 1 ||
        s.skeleton !== ids[0] ||
        s.extras.height !== height ||
        !Array.isArray(s.joints) ||
        s.joints.length !== NAMES.length ||
        s.joints.some((id, j) => id !== ids[j]) ||
        g.accessors[s.inverseBindMatrices]?.type !== "MAT4" ||
        g.accessors[s.inverseBindMatrices].componentType !== 5126 ||
        g.accessors[s.inverseBindMatrices].count !== NAMES.length,
    )
  )
    invalid();
  if (
    skin.extras?.nanoodleHumanoid !== 1 ||
    !(height > 0) ||
    !Number.isFinite(height) ||
    ids?.length !== NAMES.length ||
    new Set(ids).size !== NAMES.length
  )
    invalid();
  const offsets = [],
    pivots = [],
    feet = [[], []];
  for (let j = 0; j < ids.length; j++) {
    const i = ids[j],
      n = g.nodes[i],
      parent = PARENTS[j];
    if (
      !seen.has(i) ||
      n.name !== NAMES[j] ||
      n.matrix ||
      n.rotation ||
      n.scale ||
      !n.translation ||
      (j && !g.nodes[ids[parent]].children?.includes(i))
    )
      invalid();
    const p = n.translation.map((v) => v / height);
    if (p.some((v) => !Number.isFinite(v) || Math.abs(v) > 1.5) || (j && Math.hypot(...p) < 0.0001)) invalid();
    offsets.push(p);
    pivots.push(p.map((v, k) => v + (pivots[parent]?.[k] ?? 0)));
  }
  const bounds = bodyBounds(pivots, height, file.vertices);
  for (const { node, parts } of file.pieces) {
    const s = g.skins[node.skin];
    if (!Number.isInteger(node.skin) || !s) invalid();
    const inv = read(s.inverseBindMatrices, "MAT4").subarray(0, 16);
    for (const { p, pos } of parts) {
      const a = p.attributes,
        j0 = g.accessors[a.JOINTS_0],
        w0 = g.accessors[a.WEIGHTS_0];
      if (
        !j0 ||
        !w0 ||
        j0.normalized ||
        ![5121, 5123].includes(j0.componentType) ||
        !(w0.componentType === 5126 || (w0.normalized && [5121, 5123].includes(w0.componentType)))
      )
        invalid();
      const joints = read(a.JOINTS_0, "VEC4"),
        weights = read(a.WEIGHTS_0, "VEC4");
      for (let i = 0; i < pos.length / 3; i++) {
        let sum = 0,
          l = 0,
          r = 0;
        for (let k = 4 * i; k < 4 * i + 4; k++) {
          const w = weights[k],
            j = joints[k];
          if (w < 0 || w > 1 || !Number.isInteger(j) || j < 0 || j >= ids.length) invalid();
          sum += w;
          if (j === 10 || j === 11) l += w;
          if (j === 17 || j === 18) r += w;
        }
        if (Math.abs(sum - 1) > 0.002) invalid();
        bounds.sample(inv, pos, i, weights, joints);
        if (l < 0.72 && r < 0.72) continue;
        const xyz = xform(inv, pos[3 * i], pos[3 * i + 1], pos[3 * i + 2], false).map((v, k) => v / height + pivots[0][k]);
        if (xyz.some((v) => !Number.isFinite(v) || Math.abs(v) > 2)) invalid();
        feet[l > r ? 0 : 1].push(xyz);
      }
    }
  }
  const shape = bounds.finish();
  // On a broad rig long gloves can touch the boot during a deep bow.
  // Place a guard over each instep when the glove reaches below the knee.
  // Use the surface near the toes to ignore the tall cuff on some boots.
  if (shape.broad && shape.arms.some((row, k) => row.some((b) => b.c[1] + pivots[b.bone][1] - b.r < pivots[9 + 7 * k][1]))) {
    for (const k of [0, 1]) {
      const bone = 10 + 7 * k;
      const [x, y, z] = pivots[bone];
      const length = pivots[bone + 1][2] - z;
      const centerY = y * 0.82,
        centerZ = z + length * 0.75;
      const distances = [];
      for (const p of feet[k]) {
        if (p[2] > z && p[1] < y * 1.6) distances.push(Math.hypot(p[0] - x, p[1] - centerY, p[2] - centerZ));
      }
      if (distances.length < 4) continue;
      distances.sort((a, b) => a - b);
      shape.body.push({
        bone,
        c: [0, centerY - y, centerZ - z],
        r: Math.min(0.105, distances[Math.floor(0.98 * distances.length)]),
      });
    }
  }
  return { bounds: shape, ids, height, pivots, offsets, soles: feet.map((p, i) => sole(p, pivots, 10 + 7 * i)) };
}
