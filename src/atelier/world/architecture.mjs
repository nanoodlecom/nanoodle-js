import { Mesh, TAU, add, lerp, mix, spin, tone } from "./mesh.mjs";

const gold = 0xffbe42,
  glass = 0xffe57b;

// A timber hall with a gabled roof, lit windows and a masonry footing. All
// local coordinates are relative to the base so its name is a useful handle
// when the GLB is wired into Animated.
export function cottage(site, c, i, layers, rand) {
  const m = new Mesh(site.name, site.at);
  layers.push(m);
  const w = 0.55 + rand() * 0.21,
    d = 0.53 + rand() * 0.09,
    h = 0.41 + rand() * 0.18;
  const roof = i % 3 === 1 ? mix(c.roof, c.sand, 0.34) : tone(c.roof, (rand() - 0.5) * 0.23);
  const cream = mix(c.wall, 0xffffff, rand() * 0.25);
  const timber = tone(c.wood, -0.24);
  const front = d * 0.5;
  m.box([0, -0.15, 0], w + 0.036, 0.43, d + 0.04, c.rock);
  m.box([0, h * 0.5, 0], w, h, d, cream);
  m.box([0, h - 0.025, 0], w + 0.04, 0.065, d + 0.05, c.wood);
  m.box([0, 0.16, front], 0.17, 0.32, 0.038, timber);
  m.box([0, 0.158, front + 0.024], 0.106, 0.29, 0.018, roof);
  const ridge = h + w * 0.4;
  for (const s of [-1, 1]) {
    const x = s * w * 0.5;
    m.tri([-w * 0.5, h, front * s], [w * 0.5, h, front * s], [0, ridge, front * s], tone(cream, -0.11));
    m.box([x * 0.64, h * 0.47, front], 0.122, 0.137, 0.036, timber);
    m.box([x * 0.64, h * 0.47, front + 0.022], 0.082, 0.103, 0.021, glass);
    m.box([x, h * 0.51, 0], 0.048, 0.18, 0.21, timber);
    m.box([x + 0.025 * s, h * 0.51, 0], 0.027, 0.14, 0.15, glass);
    for (const z of [-front, front]) m.box([x, h * 0.5, z], 0.052, h, 0.052, c.wood);
    const a = [0, ridge, -front - 0.103],
      b = [0, ridge, front + 0.103];
    const u = [x * 1.26, h - 0.04, a[2]],
      v = [u[0], u[1], b[2]];
    m.quad(a, u, v, b, timber);
    const lift = (p) => add(p, [0, 0.064, 0]);
    m.quad(lift(a), lift(u), lift(v), lift(b), roof);
    for (const [k, l] of [
      [u, v],
      [b, v],
      [a, u],
    ])
      m.quad(k, l, lift(l), lift(k), tone(roof, -0.24));
    if (c.biome === "frost") {
      m.quad(...[a, u, v, b].map((p) => add(p, [0, 0.077, 0])), 0xe9f7ff);
    }
  }
  m.box([0, ridge + 0.06, 0], 0.058, 0.064, d + 0.243, tone(roof, 0.2));
  m.box([0, 0.047, front + 0.087], 0.257, 0.12, 0.17, c.earth);
  m.box([0, -0.048, front + 0.209], 0.276, 0.105, 0.12, c.rock);
  m.box([0, h + 0.077, front], 0.09, 0.082, 0.03, timber);
  m.box([w * 0.29, ridge - 0.04, -0.09], 0.114, 0.46, 0.124, c.earth);
  m.box([w * 0.29, ridge + 0.19, -0.09], 0.145, 0.064, 0.16, c.wood);
  const yaw = (rand() - 0.37) * 0.53;
  for (let k = 0; k < m.xyz.length; k += 3) {
    const x = m.xyz[k],
      z = m.xyz[k + 2];
    m.xyz[k] = x * Math.cos(yaw) + z * Math.sin(yaw);
    m.xyz[k + 2] = z * Math.cos(yaw) - x * Math.sin(yaw);
  }
}

function mill(m, c, site, layers) {
  const trim = tone(c.wood, -0.26);
  m.lathe(
    [0, 0, 0],
    [
      [-0.46, 0.56, c.rock],
      [0.15, 0.52, c.earth],
      [0.18, 0.52, c.wood],
      [0.2, 0.492, c.wall],
      [1.77, 0.319, 0xfffde0],
      [1.83, 0.4, c.wood],
      [1.93, 0.43, trim],
      [1.98, 0.47, c.roof],
      [2.35, 0.22, tone(c.roof, 0.07)],
      [2.55, 0, c.roof],
    ],
    12,
  );
  m.box([0, 0.3, 0.45], 0.3, 0.63, 0.15, c.wood);
  m.box([0, 0.091, 0.61], 0.44, 0.11, 0.22, c.earth);
  m.box([0, 0.021, 0.76], 0.47, 0.12, 0.18, c.rock);
  m.box([0, 0.34, 0.49], 0.209, 0.42, 0.087, c.accent);
  for (let i = 0; i < 8; i++) {
    const a = (TAU * i) / 8,
      x = Math.cos(a),
      z = Math.sin(a);
    m.box([x * 0.39, 1.04, z * 0.39], 0.12, 0.285, 0.17, trim, a);
    m.box([x * 0.426, 1.04, z * 0.426], 0.07, 0.207, 0.102, glass, a);
  }
  const fan = new Mesh("Windmill sails", add(site.at, [0, 1.56, 0.59]), (t) => ({
    rotation: spin([0, 0, 1], 0.102 + t),
  }));
  layers.push(fan);
  m.box([0, 1.56, 0.295], 0.16, 0.16, 0.55, c.wood);
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    const p = (r, s, z) => [r * Math.sin(a) + s * Math.cos(a), r * Math.cos(a) - s * Math.sin(a), z];
    fan.beam(p(0, 0, 0), p(1.31, 0, 0), 0.064, trim);
    const b = (r, width) => p(r, width, 0.006);
    fan.quad(b(0.34, 0), b(1.26, 0), b(1.26, 0.25), b(0.34, 0.128), 0xfff5ce);
    fan.quad(b(1.08, 0.024), b(1.2, 0.024), b(1.2, 0.236), b(1.08, 0.22), c.accent);
    fan.beam(p(0.34, 0.128, 0), p(1.26, 0.25, 0), 0.027, c.wood);
    for (let j = 0; j <= 4; j++)
      fan.beam(p(0.34 + j * 0.23, 0, 0.015), p(0.34 + j * 0.23, 0.128 + j * 0.03, 0.015), 0.023, c.wood);
  }
  fan.box([0, 0, 0.039], 0.235, 0.235, 0.18, c.accent);
  fan.box([0, 0, 0.15], 0.115, 0.115, 0.105, gold);
}

function pagoda(m, c) {
  m.box([0, -0.13, 0], 1.12, 0.54, 1.12, c.rock);
  for (let i = 0; i < 3; i++) {
    const y = i * 0.725 + 0.12,
      r = 0.79 - i * 0.105,
      w = r * 0.58;
    m.box([0, y + 0.32, 0], w * 2, 0.64, w * 2, c.wall);
    m.box([0, y + 0.05, 0], w * 2 + 0.19, 0.11, w * 2 + 0.19, c.accent);
    m.box([0, y + 0.49, 0], w * 2 + 0.18, 0.129, w * 2 + 0.18, c.wood);
    for (let j = 0; j < 4; j++) {
      const angle = (TAU * j) / 4;
      const at = (x, z, h) => [x * Math.cos(angle) + z * Math.sin(angle), y + h, z * Math.cos(angle) - x * Math.sin(angle)];
      for (let k = -1; k <= 1; k++) m.box(at(k * w * 0.96, w, 0.29), 0.066, 0.59, 0.066, c.accent);
      for (let k of [-1, 1]) {
        m.box(at(k * w * 0.5, w, 0.3), w * 0.66, 0.22, 0.046, c.wood, -angle);
        m.box(at(k * w * 0.5, w + 0.019, 0.3), w * 0.47, 0.15, 0.031, glass, -angle);
        const a = at(0, r, 0.49),
          b = at(r * k, r, 0.62),
          d = at(0, w * 0.6, 0.88),
          e = at(w * 0.6 * k, w * 0.6, 0.88);
        m.quad(a, b, e, d, tone(c.roof, 0.05), c.roof, c.roof, tone(c.roof, 0.13));
        m.beam(a, b, 0.055, c.accent);
        m.beam(b, e, 0.054, c.roof);
        if (k === 1)
          m.lathe(
            b,
            [
              [-0.14, 0.036, 0xc83c21],
              [-0.076, 0.063, gold],
              [0, 0.026, c.accent],
            ],
            6,
          );
      }
    }
  }
  m.lathe(
    [0, 2.39, 0],
    [
      [0, 0.306, c.roof],
      [0.24, 0.061, c.roof],
      [0.33, 0.088, gold],
      [0.59, 0, gold],
    ],
    6,
  );
}

function tower(m, c, site, layers) {
  const clock = c.biome === "alpine",
    forge = c.biome === "ember",
    frost = c.biome === "frost";
  const dark = tone(c.wood, -0.24);
  if (clock) {
    m.box([0, 0.75, 0], 0.89, 2.45, 0.89, c.wall);
    m.box([0, 0.18, 0], 0.98, 0.38, 0.98, c.rock);
    m.box([0, 1.76, 0], 1.01, 0.97, 1.01, dark);
    m.box([0, 2.25, 0], 1.23, 0.13, 1.23, c.wood);
    m.lathe(
      [0, 2.29, 0],
      [
        [0, 0.95, c.roof],
        [0.26, 0.47, tone(c.roof, 0.16)],
        [1.03, 0, c.roof],
      ],
      4,
      Math.PI / 4,
    );
    const disc = (x, y) => [x, 1.77 + y, 0.512];
    for (let j = 0; j < 12; j++) {
      const a = (TAU * j) / 12,
        b = (TAU * (j + 1)) / 12;
      m.tri(
        disc(0, 0),
        disc(Math.cos(a) * 0.38, Math.sin(a) * 0.38),
        disc(Math.cos(b) * 0.38, Math.sin(b) * 0.38),
        0xfff1bf,
      );
      m.box([Math.cos(a) * 0.314, 1.77 + Math.sin(a) * 0.314, 0.532], 0.04, 0.042, 0.03, c.wood);
    }
    const hand = new Mesh("Minute hand", add(site.at, [0, 1.77, 0.561]), (t) => ({ rotation: spin([0, 0, 1], -t) }));
    hand.box([0, 0.132, 0], 0.048, 0.29, 0.034, c.accent);
    layers.push(hand);
    m.beam([0, 1.77, 0.54], [-0.157, 1.898, 0.54], 0.041, dark);
    m.box([0, 0.41, 0.459], 0.32, 0.63, 0.11, c.wood);
    m.box([0, 0.385, 0.519], 0.214, 0.58, 0.033, c.accent);
    m.box([0, 1.235, 0], 1.105, 0.108, 1.105, c.wood);
    for (const side of [-1, 1]) {
      m.box([0.438 * side, 0.68, 0], 0.08, 0.31, 0.24, dark);
      m.box([0.476 * side, 0.68, 0], 0.04, 0.25, 0.175, glass);
      m.box([0.264 * side, 0.95, 0.437], 0.17, 0.288, 0.056, dark);
      m.box([0.264 * side, 0.95, 0.471], 0.107, 0.214, 0.044, glass);
      for (const face of [-1, 1]) m.box([0.42 * side, 0.76, 0.42 * face], 0.089, 1.13, 0.089, c.wood);
    }
    m.lathe(
      [0, 3.32, 0],
      [
        [0, 0.038, c.wood],
        [0.23, 0.024, gold],
        [0.287, 0.067, gold],
        [0.34, 0, gold],
      ],
      6,
    );
    return;
  }
  const ivory = forge ? 0x4b354b : frost ? 0x8fabd7 : c.wall;
  m.lathe(
    [0, 0, 0],
    [
      [-0.42, 0.6, c.rock],
      [0.29, 0.54, c.earth],
      [0.3, 0.52, ivory],
      [0.82, 0.44, ivory],
      [0.83, 0.44, c.accent],
      [1.25, 0.397, c.accent],
      [1.26, 0.397, ivory],
      [1.73, 0.33, ivory],
      [1.76, 0.34, c.accent],
      [1.98, 0.316, c.accent],
      [2.04, 0.48, dark],
      [2.12, 0.48, c.wood],
    ],
    12,
  );
  m.box([0, 0.34, 0.503], 0.26, 0.68, 0.107, c.wood);
  m.box([0, 0.31, 0.56], 0.168, 0.56, 0.027, tone(c.wood, -0.37));
  m.box([0, 0.45, 0.585], 0.091, 0.146, 0.028, glass);
  for (let j = 0; j < 6; j++) {
    const a = (j * TAU) / 6,
      x = Math.sin(a),
      z = Math.cos(a);
    m.box([x * 0.366, 1.51, z * 0.366], 0.135, 0.254, 0.08, c.wood, -a);
    m.box([x * 0.403, 1.51, z * 0.403], 0.075, 0.18, 0.038, glass, -a);
  }
  const lamp = new Mesh(c.landmark + " light", add(site.at, [0, 2.44, 0]), (t) => ({
    rotation: spin([0, 1, 0], t * 3),
    scale: [1, 1 + 0.063 * Math.sin(TAU * 6 * t), 1],
  }));
  layers.push(lamp);
  if (forge || frost) {
    const crystal = frost ? 0x32d6fa : 0xff5d16;
    lamp.lathe(
      [0, 0, 0],
      [
        [-0.27, 0.07, crystal],
        [0.32, 0.37, crystal],
        [0.62, 0.29, frost ? 0xaeffff : gold],
        [1.04, 0, 0xfff9b9],
      ],
      5,
    );
    for (let j = 0; j < 4; j++) {
      const x = Math.cos((j * TAU) / 4) * 0.4,
        z = Math.sin((j * TAU) / 4) * 0.4;
      m.lathe(
        [x, 2.07, z],
        [
          [0, 0.11, c.wood],
          [0.45, 0.081, c.accent],
          [0.77, 0, gold],
        ],
        6,
      );
    }
  } else {
    lamp.lathe(
      [0, 0, 0],
      [
        [-0.31, 0.18, gold],
        [0.1, 0.266, 0xfffbd8],
        [0.31, 0.18, gold],
      ],
      7,
    );
    lamp.box([0, 0, 0.21], 0.19, 0.35, 0.21, 0xffffef);
    const rail = (a) => [0.51 * Math.cos(a), 2.295, 0.51 * Math.sin(a)];
    m.lathe(
      [0, 2.105, 0],
      [
        [0, 0.543, dark],
        [0.055, 0.543, c.wood],
      ],
      12,
    );
    for (let j = 0; j < 12; j++) {
      const a = (TAU * j) / 12,
        [x, y, z] = rail(a);
      m.box([x, y - 0.067, z], 0.022, 0.182, 0.022, dark);
      m.beam(rail(a), rail(a + TAU / 12), 0.026, c.wood);
      if (j % 2) m.box([0.315 * Math.cos(a), 2.41, 0.315 * Math.sin(a)], 0.055, 0.6, 0.055, dark);
    }
    m.lathe(
      [0, 2.69, 0],
      [
        [0, 0.45, c.wood],
        [0.1, 0.41, c.accent],
        [0.43, 0, c.roof],
      ],
      10,
    );
  }
}

export function landmark(site, c, layers) {
  const m = new Mesh(site.name, site.at);
  layers.push(m);
  if (c.biome === "meadow") mill(m, c, site, layers);
  else if (c.biome === "sakura") pagoda(m, c);
  else tower(m, c, site, layers);
  if (c.biome === "sakura") {
    for (const side of [-1, 1]) {
      const lantern = new Mesh(
        side === 1 ? "East lantern" : "West lantern",
        add(site.at, [0.76 * side, 0.705, 0.77]),
        (t) => ({ rotation: spin([0, 0, 1], 0.047 * Math.sin(TAU * 3 * t + side)) }),
      );
      lantern.lathe(
        [0, 0, 0],
        [
          [-0.43, 0.026, gold],
          [-0.31, 0.019, c.wood],
          [-0.26, 0.107, c.accent],
          [-0.18, 0.125, 0xffcb4b],
          [-0.093, 0.108, c.accent],
          [-0.06, 0.068, c.wood],
          [0, 0.011, c.wood],
        ],
        8,
      );
      layers.push(lantern);
    }
  }
}

// Sample all four rail and deck corners, leaving a playable strip above the
// water. Smoothly arch the planks to clear the banks at each end.
export function crossing(land, c, layers) {
  const { z, west, east } = land.bridge;
  const a = Math.max(...[-0.3, 0, 0.3].map((d) => land.ground(west, z + d))) + 0.048;
  const b = Math.max(...[-0.3, 0, 0.3].map((d) => land.ground(east, z + d))) + 0.048;
  const height = (x) => {
    const t = (x - west) / (east - west);
    return lerp(a, b, t) + 0.14 * Math.sin(Math.PI * t);
  };
  const bridge = new Mesh("Footbridge");
  layers.push(bridge);
  const n = Math.round((east - west) / 0.13);
  const wood = c.biome === "sakura" ? c.accent : c.wood;
  for (let i = 0; i < n; i++) {
    const x = lerp(west, east, (i + 0.5) / n);
    bridge.box([x, height(x) - 0.037, z], ((east - west) / n) * 0.97, 0.074, 0.63, tone(c.path, -0.073 * (i % 2)));
  }
  for (const side of [-1, 1]) {
    const edge = z + side * 0.265;
    for (let i = 0; i <= 4; i++) {
      const x = lerp(west, east, i / 4),
        y = height(x);
      bridge.box([x, y + 0.044, edge], 0.066, 0.47, 0.066, wood);
      bridge.box([x, y + 0.288, edge], 0.09, 0.053, 0.085, gold);
      if (i) {
        const last = lerp(west, east, (i - 1) / 4);
        for (const h of [-0.09, 0.2])
          bridge.beam([last, height(last) + h, edge], [x, y + h, edge], h < 0 ? 0.092 : 0.046, wood);
      }
    }
  }
  const x = (east + west) * 0.5;
  return { z, west, east, height, at: [x, height(x), z] };
}
