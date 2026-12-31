// Find the line between the shins in horizontal slices. Projecting on the two
// world axes alone can hide the gap on a character turned partway to the side.
// Rasterize the cut segments so triangles have equal influence per unit of
// length, regardless of the density or the topology of the original mesh.
import { badMesh } from "./file.mjs";

const mid = 200,
  size = mid * 2 + 3,
  half = mid + 1;
const clamp = (v) => Math.min(mid * 2 + 1, Math.max(1, Math.round(v) + half));
const steps = [1, -1, size, -size, 1 + size, 1 - size, -1 + size, -1 - size];
function contours(section) {
  const parts = [];
  for (let i = 0; i < section.length; i++) {
    if (!section[i]) continue;
    const stack = [i];
    section[i] = 0;
    let xmin = size,
      xmax = 0,
      zmin = size,
      zmax = 0;
    while (stack.length) {
      const n = stack.pop(),
        x = n % size,
        z = Math.floor(n / size);
      xmin = Math.min(x, xmin);
      xmax = Math.max(x, xmax);
      zmin = Math.min(z, zmin);
      zmax = Math.max(z, zmax);
      for (const step of steps) {
        const q = n + step;
        if (section[q]) {
          stack.push(q);
          section[q] = 0;
        }
      }
    }
    const w = (xmax - xmin) / mid,
      d = (zmax - zmin) / mid;
    if (w >= 0.014 && d >= 0.014)
      parts.push({ x: ((xmin + xmax) * 0.5 - half) / mid, z: ((zmin + zmax) * 0.5 - half) / mid, w, d });
  }
  return parts;
}

export function slices(file, levels) {
  const { lo, hi, height } = file;
  const x0 = (lo[0] + hi[0]) / 2,
    z0 = (lo[2] + hi[2]) / 2;
  const planes = levels.map((y) => ({ y: y * height + lo[1], grid: new Uint8Array(size * size) }));
  let budget = 3000000;
  for (const { parts } of file.pieces)
    for (const { pos, idx } of parts) {
      for (let i = 0; i < idx.length; i += 3) {
        const a = pos[idx[i] * 3 + 1],
          b = pos[idx[i + 1] * 3 + 1],
          c = pos[idx[i + 2] * 3 + 1];
        const low = Math.min(a, b, c),
          high = Math.max(a, b, c);
        if (high < planes[0].y || low > planes.at(-1).y) continue;
        for (const { y, grid } of planes) {
          if (y < low || y >= high) continue;
          let x1, z1;
          for (let j = 0; j < 3; j++) {
            const start = 3 * idx[i + j],
              end = 3 * idx[i + ((j + 1) % 3)];
            if (pos[start + 1] > y === pos[end + 1] > y) continue;
            const t = (y - pos[start + 1]) / (pos[end + 1] - pos[start + 1]);
            const x = ((pos[start] - x0 + t * (pos[end] - pos[start])) / height) * mid;
            const z = ((pos[start + 2] - z0 + t * (pos[end + 2] - pos[start + 2])) / height) * mid;
            if (x1 === undefined) {
              x1 = x;
              z1 = z;
              continue;
            }
            const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x), Math.abs(z1 - z))));
            budget -= n;
            if (budget < 0) badMesh("Simplify the character before fitting its skeleton.");
            for (let k = 0; k <= n; k++) grid[clamp(x1 + ((x - x1) * k) / n) + size * clamp(z1 + ((z - z1) * k) / n)] = 1;
          }
        }
      }
    }
  return planes.map((p) => contours(p.grid));
}
const known = new WeakMap();
export function stance(file) {
  if (known.has(file)) return known.get(file);
  const cuts = slices(file, [0.083, 0.107, 0.131, 0.155, 0.179, 0.203]);
  const pairs = [];
  for (const row of cuts) {
    const legs = row.filter((p) => p.w >= 0.022 && p.d >= 0.022 && p.w < 0.2 && p.d < 0.22);
    if (legs.length !== 2) continue;
    const [a, b] = legs,
      dx = a.x - b.x,
      dz = a.z - b.z,
      d = Math.hypot(dx, dz);
    if (d < 0.055 || d > 0.5) continue;
    pairs.push([dx / d, dz / d]);
  }
  const x = pairs.reduce((a, [x, z]) => a + x * x - z * z, 0),
    z = pairs.reduce((a, [x, z]) => a + 2 * x * z, 0);
  const angle = pairs.length >= 3 && Math.hypot(x, z) > 0.95 * pairs.length ? Math.atan2(z, x) * 0.5 : null;
  const { lo, hi } = file;
  const axis = angle === null ? (hi[0] - lo[0] >= hi[2] - lo[2] ? 0 : 2) : Math.abs(angle) <= Math.PI / 4 ? 0 : 2;
  const turn = angle === null ? 0 : axis ? Math.asin(Math.cos(angle)) * Math.sign(angle) : angle;
  const result = { axis, turn: Math.abs(turn) < 0.07 ? 0 : turn };
  known.set(file, result);
  return result;
}
