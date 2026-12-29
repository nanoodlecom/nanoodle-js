import { Mesh, lerp, random, tone } from "./mesh.mjs";
import { cottage, crossing, landmark } from "./architecture.mjs";
import { meadow, skyline, tree } from "./plants.mjs";
import { Z } from "./land.mjs";

const roundPoint = (at) => at.map((x) => Math.round(x * 1000) / 1000);

// The map is a small point-sampled hint for a game. Preserve a bank-to-bank
// corridor on the bridge row and mark obstacles with a margin for the avatar.
function mapOf(land, obstacles, buildings, bridge, river) {
  const tiles = [],
    heights = [];
  const origin = [-6, -4.25],
    step = 0.25;
  const key = {
    ".": "ground",
    "=": "bridge",
    "~": "sea",
    r: "river",
    "^": "steep or rock",
    T: "tree",
    H: "building",
  };
  const offsets = [
    [0.13, 0],
    [0, 0.13],
    [-0.13, 0],
    [0, -0.13],
  ];
  function terrainTile(x, y, z) {
    const obstacle = obstacles.find((b) => (x - b.x) ** 2 + (z - b.z) ** 2 < (b.r + 0.13) ** 2);
    if (obstacle) return obstacle.tile;
    for (const [dx, dz] of offsets) {
      const q = land.ground(x + dx, z + dz);
      if (q == null || Math.abs(q - y) > 0.116) return "^";
    }
    return ".";
  }
  for (let j = 0; j < 35; j++) {
    const z = origin[1] + j * step;
    const section = Math.abs(z) <= Z ? land.section(z) : null;
    const row = [];
    let line = "";
    for (let i = 0; i < 49; i++) {
      const x = origin[0] + i * step;
      const y = land.ground(x, z);
      const deck = bridge && x >= bridge.west && x <= bridge.east && Math.abs(z - bridge.z) <= 0.31;
      let h = y ?? 0;
      if (deck) {
        line += z === bridge.z ? "=" : "^";
        h = bridge.height(x);
      } else if (y != null) {
        line += terrainTile(x, y, z);
      } else if (section && Math.abs(x - section.x) < section.r) {
        line += "r";
        h = section.y + 0.045;
      } else {
        line += "~";
      }
      row.push(Math.round(100 * h));
    }
    tiles.push(line);
    heights.push(row);
  }
  return {
    version: 1,
    origin,
    step,
    heights,
    tiles,
    key,
    river: river ? land.rows.map(({ x, y, z }) => roundPoint([x, y + 0.045, z])) : [],
    buildings: buildings.map(({ name, at }) => ({ name, at: roundPoint(at) })),
    bridge: bridge ? roundPoint(bridge.at) : null,
  };
}

export function decorate(settings, p, land, c, layers) {
  const { seed, village, forest, river } = settings;
  const obstacles = [],
    buildings = [],
    paths = [];
  const towns = random(seed + 501),
    stand = random(seed + 842);
  const bridge = land.bridge ? crossing(land, c, layers) : null;
  skyline(land, p, c, layers, obstacles, random(seed + 123));
  const clear = (x, z, r) => obstacles.every((b) => (x - b.x) ** 2 + (z - b.z) ** 2 >= (r + b.r) ** 2);
  const way = new Mesh("Paths"),
    trees = new Mesh("Woods");
  layers.push(way, trees);
  const route = (x, z, r) =>
    Math.abs(z - 1) < 0.36 + r || paths.some(([a, b]) => (x - a) ** 2 + (z - b) ** 2 < (r + 0.112) ** 2);
  // Give the cascade a sightline between the trees in the default view.
  const { falls } = land;
  const sightline = (x, z) => (falls ? Math.abs(x - falls.x - 0.364 * (z - falls.z)) - falls.r : Infinity);
  const sign = p[4] > p[11] ? -1 : 1;
  const count = village === 0 ? 0 : 1 + Math.round((village / 100) * (7 + 1.9 * p[31]));
  for (let i = 0; i < count; i++) {
    const radius = i ? 0.51 : 0.77;
    const bank = sign * (i % 2 ? -1 : 1);
    const preferred = i ? 1.68 + towns() * 1.1 : -0.14;
    let best = null,
      value = Infinity;
    for (let j = 0; j < (i ? 220 : 400); j++) {
      const x = (towns() - 0.5) * 8.25,
        z = -0.77 + towns() * 4.12;
      if ((i ? route(x, z, radius) : Math.abs(z - 1) < 0.97) || !clear(x, z, radius + 0.12)) continue;
      const h = land.ground(x, z);
      if (h == null) continue;
      const margin = i ? radius * 0.85 : 0.52;
      const adjacent = [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ].map(([a, b]) => land.ground(x + a * margin, z + b * margin));
      if (adjacent.some((v) => v == null)) continue;
      const slope = Math.max(...adjacent) - Math.min(...adjacent);
      if (slope > 0.52) continue;
      const blocked = i ? 0 : Math.max(0, 1.1 - sightline(x, z));
      const cost =
        2 * slope +
        1.7 * blocked +
        Math.abs(x - bank * (2.51 + 0.69 * p[31])) * 0.54 +
        Math.abs(z - preferred) * (i ? 0.74 : 1.54) +
        towns() * 0.16;
      if (cost < value) {
        best = [x, Math.max(h, ...adjacent) - 0.024, z];
        value = cost;
      }
    }
    if (!best) continue;
    const [x, , z] = best;
    const site = { name: i ? "Cottage " + i : c.landmark, at: best };
    buildings.push(site);
    obstacles.push({ x, z, r: radius, tile: "H" });
    if (i) cottage(site, c, i, layers, towns);
    else landmark(site, c, layers);
    const end = bridge ? (x < bridge.at[0] ? bridge.west : bridge.east) : 0;
    const start = z + radius * 0.68;
    const n = Math.ceil(Math.hypot(x - end, start - 1) / 0.155);
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const a = lerp(x, end, t),
        b = lerp(start, 1, t);
      const y = land.ground(a, b);
      if (y == null || (k > 4 && !clear(a, b, 0.015))) continue;
      way.lathe(
        [a, y, b],
        [
          [-0.084, 0.135, c.earth],
          [0.034, 0.128, tone(c.path, towns() * 0.2 - 0.1)],
        ],
        6,
        towns(),
        0.91,
      );
      paths.push([a, b]);
    }
  }
  let planted = 0;
  const target = Math.round((forest / 100) * (105 + 24 * p[30]));
  for (let attempt = 0; attempt < target * 14 && planted < target; attempt++) {
    const x = (stand() - 0.5) * 10.5,
      z = (stand() - 0.5) * 7.82;
    const y = land.ground(x, z);
    const size = 0.6 + 0.7 * stand() + (z < -1.86 ? 0.19 : z > 2.6 ? -0.19 : 0);
    const radius = 0.2 * size;
    if (y == null || !clear(x, z, radius) || route(x, z, radius)) continue;
    if (z > -1.4 && z < 0.7 && sightline(x, z) < radius + 0.27) continue;
    // Leave a path from each front door and a clearing on the approaches.
    if (buildings.some((b) => z > b.at[2] && z < b.at[2] + 1.3 && Math.abs(x - b.at[0]) < 0.52)) continue;
    if (bridge && Math.abs(z - bridge.z) < 1.02 && x > bridge.west - 0.93 && x < bridge.east + 0.93) continue;
    const left = land.ground(x - radius, z),
      right = land.ground(x + radius, z);
    if (left == null || right == null || Math.abs(y - left) + Math.abs(y - right) > 0.4) continue;
    // Keep trunks on ledges, away from the near-vertical wall of the upper shelf.
    const ahead = land.ground(x, z + 0.13),
      behind = land.ground(x, z - 0.13);
    if (ahead == null || behind == null || Math.abs(ahead - behind) > 0.34) continue;
    obstacles.push({ x, z, r: radius, tile: "T" });
    tree(trees, c, [x, y, z], size, stand);
    planted++;
  }
  meadow(land, c, layers, random(seed + 9284), (x, z, r) => clear(x, z, r) && !route(x, z, r));
  const map = mapOf(land, obstacles, buildings, bridge, river);
  const plant = c.tree === "crystal" ? "crystal cluster" : "tree";
  const report = [
    c.biome + " · Seed " + seed + " · Breeze, 8 s loop",
    [
      buildings[0]?.name,
      buildings.length > 1 && buildings.length - 1 + (buildings.length === 2 ? " cottage" : " cottages"),
      planted + " " + plant + (planted === 1 ? "" : "s"),
      bridge && "footbridge",
    ]
      .filter(Boolean)
      .join(" · "),
    "Map rows run toward +Z. Use . for ground and = for the bridge. Heights are in centimetres.",
  ].join("\n");
  return { map, report };
}
