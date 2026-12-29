import { Mesh, TAU, lerp, mix, tone } from "./mesh.mjs";

export function tree(m, c, [x, y, z], size, rand) {
  const [shade, leaf, bud, fruit] = c.leaves;
  const wood = tone(c.wood, -0.1);
  const a = TAU * rand(),
    r = size * 0.26;
  const root = [x, y - 0.08, z];
  if (c.tree === "crystal") {
    for (let j = 0; j < 3; j++) {
      const dx = Math.cos(a + (TAU * j) / 3) * r * 0.65,
        dz = Math.sin(a + (TAU * j) / 3) * r * 0.65;
      const h = (j === 0 ? 1 : 0.46 + rand() * 0.33) * size;
      m.lathe(
        root,
        [
          [0, r * 0.43, shade, dx, dz],
          [h * 0.52, r * 0.54, leaf, dx * 1.4, dz * 1.4],
          [h * 0.78, r * 0.32, bud, dx * 1.7, dz * 1.7],
          [h, 0, fruit, dx * 2, dz * 2],
        ],
        5,
        a,
      );
    }
    return;
  }
  const twig = c.tree === "palm" ? 0.13 : 0;
  m.lathe(
    root,
    [
      [-0.13, r * 0.27, wood],
      [size * 0.76, r * 0.12, c.wood, twig],
    ],
    5,
    a,
  );
  if (c.tree === "fir" || (c.tree === "oak" && rand() < 0.4)) {
    const white = c.biome === "frost" || (c.biome === "alpine" && y > 2.4);
    for (let j = 0; j < 3; j++) {
      const h = (0.26 + 0.215 * j) * size,
        w = (1.24 - 0.21 * j) * r;
      m.lathe(
        root,
        [
          [h, w, tone(shade, j * 0.08)],
          [h + 0.068 * size, 0.87 * w, white ? 0xacc8df : tone(leaf, j * 0.049)],
          [h + 0.48 * size, 0, white ? 0xfff7e2 : bud],
        ],
        7,
        a + j * 0.4,
      );
    }
  } else if (c.tree === "palm") {
    const top = [x + twig, root[1] + size * 0.74, z];
    for (let i = 0; i < 8; i++) {
      const u = (i * TAU) / 8 + a;
      const frond = (l, w, h) => [
        top[0] + r * (l * Math.cos(u) - w * Math.sin(u)),
        top[1] + r * h,
        top[2] + r * (l * Math.sin(u) + w * Math.cos(u)),
      ];
      const mid = frond(0.99, 0, 0.47),
        tip = frond(1.83, 0, i % 2 ? 0.22 : -0.23);
      const tint = mix(leaf, bud, rand() * 0.72);
      for (const s of [-1, 1]) {
        const flank = frond(0.92, s * 0.34, 0.22);
        m.tri(top, flank, mid, shade, tint, tint);
        m.tri(mid, flank, tip, tint, tint, bud);
      }
    }
    m.lathe(
      top,
      [
        [-r * 0.39, r * 0.29, c.earth],
        [0, r * 0.27, fruit],
      ],
      6,
    );
  } else {
    const cherry = c.tree === "cherry";
    const tint = cherry ? mix(leaf, bud, rand() * 0.56) : mix(leaf, rand() < 0.18 ? fruit : bud, rand() * 0.56);
    for (let i = 0; i < 3; i++) {
      const theta = a + Math.PI * i,
        b = i ? r : 0;
      const dx = x + b * Math.cos(theta),
        dz = z + b * Math.sin(theta);
      const h = i ? 0.62 + rand() * 0.1 : 0.84;
      const u = r * (i ? 0.82 : 1.11);
      const crown = [dx, root[1] + h * size, dz];
      if (i) m.beam([x, root[1] + size * 0.29, z], crown, 0.074 * size, c.wood);
      m.lathe(
        crown,
        [
          [-u * 0.67, 0.6 * u, tone(tint, -0.31)],
          [0, u, tint],
          [u * 0.73, 0.71 * u, mix(tint, bud, 0.3)],
          [u * (cherry ? 0.93 : 1.13), 0, mix(bud, fruit, 0.21)],
        ],
        6,
        a + 0.37 * i,
        0.92,
      );
    }
  }
}

// Irregular buttresses and alternating ridges. Where the skyline meets the
// spring, a broad mass also hides the start of the channel in the hill.
export function skyline(land, p, c, layers, obstacles, rand) {
  const rock = new Mesh("Peaks"),
    cliff = new Mesh("Strata");
  layers.push(rock, cliff);
  const snow = c.biome === "frost" || c.biome === "alpine";
  const lava = c.biome === "ember",
    tropical = c.biome === "lagoon",
    pink = c.biome === "sakura";
  const slate = pink ? 0x565179 : lava ? 0x422840 : tropical ? c.earth : mix(c.rock, 0x445978, 0.68);
  const high = snow ? 0x98a2bc : mix(slate, 0xb2adb6, 0.45);
  const green = mix(c.grass, 0x244950, 0.33);
  function peak(x, z, h, r, main) {
    const base = land.ground(x, z) ?? land.section(z).y;
    const n = 13,
      angle = TAU * rand();
    const spokes = Array.from({ length: n }, (_, i) => {
      const a = angle + (TAU * (i + rand() * 0.39)) / n;
      const l = (i % 2 ? 0.8 : 1.11) * (0.9 + rand() * 0.18);
      return [l * Math.cos(a), l * Math.sin(a), rand()];
    });
    const lean = (rand() - 0.5) * r * 0.88;
    const ring = (level, radius, jitter) =>
      spokes.map(([u, v, w]) => {
        const height = level + (w - 0.5) * jitter;
        const width = r * (radius - (height - level) * 0.65);
        return [x + u * width + lean * height, Math.max(0.07, base + h * height), z + v * 0.59 * width];
      });
    const snowy = snow || (main && !lava && !tropical);
    const bands = [
      ring(-0.37, 1.08, 0).map(([u, , v]) => [u, -0.03, v]),
      ring(0.07, 1.02, 0.26),
      ring(0.36, 0.66, 0.22),
      ring(snow ? 0.55 : 0.64, lava ? 0.55 : 0.43, 0.28),
      ring(0.89, lava ? 0.4 : pink ? 0.28 : 0.17, 0.066),
    ];
    const shoulder = tropical || (!main && !snow && !lava);
    const baseTint = lava ? slate : snow ? mix(c.rock, high, 0.47) : green;
    const middle = shoulder ? mix(c.grass, slate, 0.32) : slate;
    rock.join(bands[0], bands[1], slate, baseTint);
    rock.join(bands[1], bands[2], baseTint, middle);
    rock.join(bands[2], bands[3], middle, lava ? c.rock : shoulder ? green : high);
    const cap = snowy ? c.peak : lava ? c.accent : c.sun;
    rock.join(bands[3], bands[4], snowy ? 0xc9d9e8 : lava ? c.rock : c.grass, cap);
    const top = [x + lean, base + h * (lava ? 0.81 : pink ? 0.9 : 1.02), z];
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      rock.tri(bands[4][i], top, bands[4][next], cap, lava ? 0xffe558 : cap, cap);
      if (lava && i % 4 === 1) {
        const a = bands[4][i],
          b = bands[3][i];
        const offset = (q, d) => [q[0] + 0.013 * (q[0] - x), q[1] + d, q[2] + 0.013 * (q[2] - z)];
        const rim = a.map((v, k) => v + (bands[4][next][k] - v) * 0.42);
        rock.tri(offset(a, 0.025), offset(b, 0.014), offset(rim, 0.025), 0xffc82e, 0xf0390a, 0xff7422);
      }
    }
    obstacles.push({ x, z, r: 0.95 * r, tile: "^" });
  }
  const { x: source } = land.section(-3.05);
  const factor = land.lift * (snow ? 1.03 : tropical ? 0.85 : 0.91);
  const cut = snow ? (p[24] > 0 ? 1 : -1) : 0;
  for (let i = 0; i < 7; i++) {
    const j = i - 3,
      main = j === cut || (snow && j === -cut && p[21 + i] > 0);
    const x = source * (1 - Math.abs(j) / 3) + j * (0.94 + 0.068 * p[33]);
    const valley = !main && !snow && (j === -1 || j === 2);
    const z = main ? -3.14 : -2.86 + (rand() - 0.5) * 0.56;
    const height = main
      ? 2.92 + 0.75 * p[i + 21]
      : (1.17 + 0.52 * p[i + 21] + rand() * 0.56) * (pink ? 0.63 : 1) * (valley ? 0.38 : 1);
    peak(x, z, height * factor, main ? (pink ? 1.94 : 1.52) : 0.76 + rand() * 0.44, main);
  }

  // Columns and loose stones interrupt the straight cut of the coast.
  for (let i = 0; i < 55; i++) {
    const rear = i < 15;
    const z = rear ? -4.17 : (rand() - 0.5) * 7.48,
      s = rand() > 0.5 ? 1 : -1;
    const section = land.section(z);
    const x = rear ? lerp(section.west, section.east, rand()) : s === 1 ? section.east : section.west;
    const floor = land.ground(x - (rear ? 0 : s * 0.04), rear ? -4.12 : z) ?? section.y;
    const h = floor * (0.24 + rand() * 0.66);
    const r = 0.082 + rand() * (z < 0 ? 0.39 : 0.26);
    cliff.lathe(
      [x, 0, z],
      [
        [-0.06, r, c.rock],
        [h * 0.75, r * 0.89, mix(c.rock, c.earth, 0.59)],
        [h * 0.92, 0.7 * r, c.earth],
        [h, 0.69 * r, rand() > 0.32 ? green : c.earth],
      ],
      6,
      rand(),
    );
  }
}

export function meadow(land, c, layers, rand, clear) {
  const grass = new Mesh("Wildflowers");
  layers.push(grass);
  const blossoms = [c.leaves[3], 0xfff6c0, c.accent, 0xf84e72];
  for (let i = 0; i < 340; i++) {
    const x = (rand() - 0.5) * 9.8,
      z = (rand() - 0.5) * 7.43;
    const y = land.ground(x, z);
    if (y == null || !clear(x, z, 0.02) || Math.abs(y - land.ground(x, z + 0.095)) > 0.066) continue;
    const h = rand() * 0.098 + 0.06;
    for (const k of [-1, 1]) {
      grass.tri(
        [x - 0.057, y - 0.02, z - 0.025],
        [x + 0.057, y - 0.02, z + 0.025],
        [x + k * 0.072, y + h, z + 0.04 * k],
        tone(c.grass, -0.42),
        tone(c.grass, -0.21),
        c.sun,
      );
    }
    if (rand() < 0.41) {
      const tint = blossoms[Math.floor(rand() * blossoms.length)];
      grass.lathe(
        [x, y + h, z],
        [
          [-0.035, 0.028, tint],
          [0, 0.053, tint],
          [0.043, 0, 0xffd04e],
        ],
        4,
      );
    }
  }
}
