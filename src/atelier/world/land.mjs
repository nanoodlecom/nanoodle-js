import { Mesh, TAU, clamp, lerp, mix, random, smooth, tone } from "./mesh.mjs";

export const Z = 4.15;
const SIDE = 14;
const FALL = -1.28;
const lip = [FALL - 0.15, FALL, FALL + 0.16];

// Seven profile samples at uniformly spaced knots. The endpoint tangent is
// zero, keeping the coast and the river mouth steady at the edge of the grid.
function curve(p, offset, t) {
  const u = clamp(t) * 6;
  const i = Math.min(5, Math.floor(u)),
    v = u - i;
  const a = p[offset + i],
    b = p[offset + i + 1];
  const s = i ? (b - p[offset + i - 1]) * 0.5 : 0;
  const e = i < 5 ? (p[offset + i + 2] - a) * 0.5 : 0;
  return clamp(a + v * (s + v * (3 * (b - a) - 2 * s - e + v * (2 * (a - b) + s + e))), -1, 1);
}

// A pair of strips meet the stream. Every row starts at the west shore,
// follows the ground to the left bank and resumes at the right bank. The
// sampler below uses *the same diagonals* as the triangles exported to GLB.
export function landscape(settings, p, color, layers) {
  const { seed, relief, river, biome } = settings;
  const rand = random(seed + 820);
  const land = new Mesh("Hills"),
    cliffs = new Mesh("Coast"),
    water = new Mesh("Stream");
  layers.push(land, cliffs, water);
  const lift = (0.34 + relief * 0.012) * (biome === "lagoon" ? 0.66 : biome === "alpine" ? 1.19 : 1);
  const floor = 0.34 + lift * (0.42 + 0.19 * p[29]);
  const rise = lift * (1.17 + 0.43 * p[28]);
  const width = river ? (0.11 + 0.0057 * river) * (1 + 0.2 * p[32]) : 0;
  const bed = (z) => floor + rise * smooth(lip[2], lip[0], z) + (Z - z) * 0.019;
  const bank = (k, z, t) => (4.85 + 0.88 * curve(p, k, t) + 0.11 * Math.sin(z * 5 + k)) * Math.sqrt(1 - (z / 4.45) ** 2);
  const zs = Array.from({ length: 40 }, (_, i) => -Z + (2 * Z * i) / 39)
    .filter((z) => z < lip[0] - 0.11 || z > lip[2] + 0.11)
    .concat(lip)
    .sort((a, b) => a - b);
  const rows = zs.map((z) => {
    const t = (z + Z) / (Z * 2);
    const west = -bank(0, z, t),
      east = bank(7, z, t);
    const center = curve(p, 14, t) * Math.min(1.72, (Math.min(-west, east) - width) * 0.72);
    const r = width * (0.96 + 0.12 * Math.cos(5 * Math.PI * t) + 0.18 * smooth(2, 4, z));
    const y = bed(z);
    const v = [],
      inks = [];
    for (let j = 0; j <= SIDE * 2 + 1; j++) {
      const left = j <= SIDE;
      const d = left ? SIDE - j : j - SIDE - 1;
      const u = (d + (d && d < SIDE ? (rand() - 0.5) * 0.43 : 0)) / SIDE;
      const x = lerp(center + (left ? -r : r), left ? west : east, u);
      const a = Math.abs(x - center) - r;
      const border = smooth(0.74, 1, u);
      const basin = river ? smooth(0, 0.88, a) : 1;
      const step = 0.61 * Math.sin(x * 1.54 + 0.75 * p[33]) + 0.16 * Math.sin(x * 4.7);
      const cap = smooth(FALL + 0.53, FALL - 0.68, z - step * 0.83);
      const shelf = cap * rise + floor + (Z - z) * 0.019;
      const swell = Math.sin(1.41 * x + 0.83 * z) + 0.75 * Math.cos(1.86 * z - 0.52 * x);
      const rough = 0.068 + 0.036 * p[33];
      const hill = lift * (0.11 * swell + rough * (rand() - 0.5));
      const ridge = curve(p, 21, (x + 4) / 8);
      const crag = lift * smooth(-1.35, -3.5, z) * (0.64 + 0.42 * ridge);
      const bevel = border * (0.11 + 0.16 * Math.cos(z * 2) ** 2);
      const ground = Math.max(0.21, shelf + hill + crag - bevel);
      const h = lerp(y + 0.045, ground, basin);
      const warm = 0.29 + 0.14 * swell - cap * 0.18 + rand() * 0.18;
      const grass = mix(color.grass, color.sun, warm);
      const bankTint = mix(color.earth, color.sand, 0.44);
      v.push([x, h, z]);
      inks.push(mix(grass, bankTint, Math.max((1 - basin) * 0.75, border * 0.27)));
    }
    if (!river) {
      v[SIDE + 1] = v[SIDE];
      inks[SIDE + 1] = inks[SIDE];
    }
    return { z, v, inks, x: center, y, r, west, east };
  });
  // Snap the deck to the game grid. Level the ground at *both* corners of
  // each end, even when a tightly meandering channel turns below the bridge.
  // Modify the mesh before sampling the map so the game gets the same floor.
  let bridge = null;
  if (river && settings.village) {
    const z = 1;
    const ends = [-0.32, 0, 0.32].map((d) => section(z + d));
    const west = Math.floor(4 * Math.min(...ends.map((q) => q.x - q.r)) - 1.2) / 4;
    const east = Math.ceil(4 * Math.max(...ends.map((q) => q.x + q.r)) + 1.2) / 4;
    bridge = { z, west, east };
    for (const row of rows) {
      const ramp = smooth(0.99, 0.54, Math.abs(row.z - z));
      if (!ramp) continue;
      for (const point of row.v) {
        const side = Math.max(west - point[0], point[0] - east);
        point[1] = lerp(point[1], row.y + 0.045, ramp * smooth(1.58, 0.95, side));
      }
    }
  }
  const wall = (a, b) => {
    const bands = [
      [0, 0.075, color.rock],
      [0.36, 0.14, mix(color.rock, color.earth, 0.34)],
      [0.78, 0.04, color.earth],
      [0.89, 0.05, tone(color.earth, -0.18)],
      [1, 0, color.grass],
    ];
    const edge = ([x, h, z], [v, spread]) => [x * (1 + spread / 5), v * h, z * (1 + spread / 5)];
    const variation = (rand() - 0.5) * 0.18;
    for (let i = 1; i < bands.length; i++) {
      const u = bands[i - 1],
        v = bands[i];
      const low = tone(u[2], variation),
        high = tone(v[2], variation);
      cliffs.quad(edge(a, u), edge(a, v), edge(b, v), edge(b, u), low, high, high, low);
    }
    const beach = (p) => [p[0] * 1.086, 0.012, p[2] * 1.086];
    const start = (p) => [p[0] * 1.002, 0.08, p[2] * 1.002];
    cliffs.quad(start(a), start(b), beach(b), beach(a), color.earth, color.earth, color.sand, color.sand);
  };
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1],
      b = rows[i];
    for (let j = 0; j < a.v.length - 1; j++) {
      if (j === SIDE) continue;
      const slope = Math.abs(a.v[j][1] + a.v[j + 1][1] - (b.v[j][1] + b.v[j + 1][1])) / (2 * (b.z - a.z));
      const stone = smooth(0.62, 1.33, slope);
      const ink = (c) => mix(c, mix(color.rock, color.earth, 0.73), 0.97 * stone);
      land.quad(
        a.v[j],
        b.v[j],
        b.v[j + 1],
        a.v[j + 1],
        ink(a.inks[j]),
        ink(b.inks[j]),
        ink(b.inks[j + 1]),
        ink(a.inks[j + 1]),
      );
    }
    wall(b.v[0], a.v[0]);
    wall(a.v.at(-1), b.v.at(-1));
  }
  for (let i = 0; i < rows[0].v.length - 1; i++) {
    if (i !== SIDE || river) wall(rows.at(-1).v[i + 1], rows.at(-1).v[i]);
    if (i !== SIDE || river) wall(rows[0].v[i], rows[0].v[i + 1]);
  }
  function rowAt(z) {
    let i = 1;
    while (i < rows.length - 1 && z > rows[i].z) i++;
    const a = rows[i - 1],
      b = rows[i];
    const f = clamp((z - a.z) / (b.z - a.z));
    return { a, b, f };
  }
  function section(z) {
    const { a, b, f } = rowAt(z);
    return Object.fromEntries(["x", "y", "r", "west", "east"].map((k) => [k, lerp(a[k], b[k], f)]));
  }
  function ground(x, z) {
    if (z < -Z || z > Z) return null;
    const { a, b, f } = rowAt(z);
    let x0 = lerp(a.west, b.west, f);
    if (x < x0) return null;
    for (let j = 0; j < a.v.length - 1; j++) {
      const u = a.v[j],
        v = b.v[j],
        w = b.v[j + 1],
        q = a.v[j + 1];
      const x1 = lerp(q[0], w[0], f);
      if (x <= x1) {
        if (j === SIDE) return null;
        if (x < lerp(u[0], w[0], f)) return lerp(u[1], v[1], f) + ((x - x0) * (w[1] - v[1])) / (w[0] - v[0]);
        return lerp(q[1], w[1], f) + ((x - x1) * (q[1] - u[1])) / (q[0] - u[0]);
      }
      x0 = x1;
    }
    return null;
  }
  if (river) stream(rows, water, color, layers, rand);
  return { ground, section, rows, lift, bridge, falls: river ? rows.find((q) => q.z === FALL) : null };
}

function stream(rows, water, color, layers, rand) {
  const { stream: blue, foam } = color;
  const p = (row, fraction, lift = 0) => [row.x + row.r * fraction, row.y + 0.045 + lift, row.z];
  const last = rows.at(-1);
  const points = rows.concat(
    { x: last.x, y: last.y - 0.05, z: last.z + 0.14, r: last.r },
    { x: last.x, y: 0.02, z: last.z + 0.36, r: last.r * 1.04 },
    { x: last.x, y: -0.029, z: last.z + 0.52, r: last.r * 1.11 },
  );
  const bands = [-1, -0.86, -0.74, -0.34, 0.12, 0.62, 0.84, 0.95, 1];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    const fall = a.y - b.y > 0.12;
    for (let j = 1; j < bands.length; j++) {
      const l = bands[j - 1],
        r = bands[j];
      const tint = mix(blue, foam, (fall ? 0.24 : 0) + (Math.abs(l + r) / 2) ** 5 * 0.7 + rand() * 0.14);
      water.quad(p(a, l), p(b, l), p(b, r), p(a, r), tint);
    }
    if (i % 2 === 0 || fall) {
      const n = fall ? 4 : 1;
      for (let j = 0; j < n; j++) {
        const t = lerp(-0.85, 0.86, (j + rand()) / n);
        const off = fall ? 0.025 : 0.011;
        const v = p(a, t, off),
          w = p(b, t + 0.06, off);
        water.tri(v, w, p(b, t + 0.14, off), mix(blue, foam, 0.76));
      }
    }
  }

  // Droplets stream down each cascade on a repeated cycle. Hide their
  // upstream return inside a single tiny scale key at the pool and lip.
  const jets = [
    [rows.find((q) => q.z === lip[0]), rows.find((q) => q.z === lip[2])],
    [points.at(-3), points.at(-2)],
  ];
  for (const [j, [source, pool]] of jets.entries()) {
    for (let i = 0; i < 3; i++) {
      const s = (i - 1) * 0.49;
      const flow = new Mesh("Falling water " + (j * 3 + i + 1), p(source, s), (t) => {
        const f = ((Math.round(t * 96) + 8 * i) % 24) / 23;
        const u = f * (0.38 + 0.62 * f);
        const bulge = Math.sin(Math.PI * f);
        const size = 0.002 + bulge;
        return {
          translation: [(pool.x - source.x) * u, (pool.y - source.y) * u + 0.023, (pool.z - source.z) * u + bulge * 0.078],
          scale: [size, size, size],
        };
      });
      const h = Math.min(0.23, (source.y - pool.y) * 0.23);
      flow.lathe(
        [0, 0, 0],
        [
          [-h, 0.018, foam],
          [0, 0.043, foam],
          [h, 0, mix(blue, foam, 0.5)],
        ],
        4,
      );
      layers.push(flow);
    }
  }

  // Three phase-offset groups of whitewater swell where the cascades hit.
  for (let i = 0; i < 3; i++) {
    const spray = new Mesh("Spray " + (i + 1), undefined, (t) => ({
      translation: [0, 0.055 * Math.sin(TAU * (t * 7 + i / 3)), 0.025 * Math.sin(TAU * (t * 5 + i / 3))],
    }));
    layers.push(spray);
    for (const pool of [points.find((q) => q.z === FALL + 0.16), points.at(-1)]) {
      for (let j = 0; j < 5; j++) {
        const radius = 0.046 + rand() * 0.092;
        spray.lathe(
          p({ ...pool, z: pool.z + 0.15 * rand() }, (rand() - 0.5) * 2.08),
          [
            [-radius * 0.55, radius, mix(blue, foam, 0.55)],
            [radius * 0.55, radius * 0.78, foam],
            [radius, 0, foam],
          ],
          5,
        );
      }
    }
  }
}
