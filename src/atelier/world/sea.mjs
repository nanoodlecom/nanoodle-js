import { Mesh, TAU, mix, random, spin, tone } from "./mesh.mjs";

// A deep, cutaway ocean with a granular edge. The surface is one contiguous
// disc under the island so no wave can expose a hole at an oblique angle.
export function sea({ seed, biome }, p, c, layers) {
  const rand = random(seed + 1800);
  const base = new Mesh("Shallows");
  layers.push(base);
  const n = 80,
    phase = p[34] * Math.PI;
  const contour = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * TAU;
    const v = 1 + Math.sin(5 * a + phase) * 0.021 + Math.sin(7 * a + phase) * 0.015 + rand() * 0.012;
    return [v * 6.72 * Math.cos(a), v * 5.86 * Math.sin(a)];
  });
  const ring = (r, h) => contour.map(([x, z]) => [r * x, h, r * z]);
  const dark = tone(c.deep, -0.33);
  let low = ring(0.9, -0.84);
  const fan = (rim, tint, up) => {
    for (let i = 0; i < n; i++) {
      const a = rim[i],
        b = rim[(i + 1) % n];
      base.tri([0, rim[0][1], 0], up ? b : a, up ? a : b, tint);
    }
  };
  fan(low, dark, false);
  for (const [r, y, from, to] of [
    [0.967, -0.68, dark, c.deep],
    [1, -0.12, c.deep, mix(c.deep, c.reef, 0.43)],
    [0.995, 0, mix(c.deep, c.reef, 0.28), c.deep],
  ]) {
    const high = ring(r, y);
    base.join(low, high, from, to);
    low = high;
  }
  for (const [r, a, b] of [
    [0.87, 0.05, 0.36],
    [0.73, 0.36, 0.82],
    [0.45, 0.82, 1],
  ]) {
    const inner = ring(r, 0);
    base.join(low, inner, mix(c.deep, c.reef, a), mix(c.deep, c.reef, b));
    low = inner;
  }
  fan(low, c.reef, true);
  for (let j = 0; j < 3; j++) {
    const waves = new Mesh("Ripples " + (j + 1), undefined, (t) => ({
      translation: [0.063 * Math.sin(TAU * (2 * t + j / 3)), 0, 0.082 * Math.cos(TAU * (2 * t + j / 3))],
    }));
    layers.push(waves);
    for (let i = 0; i < 43; i++) {
      const u = TAU * rand(),
        r = 0.73 + rand() * 0.185;
      const x = 6.72 * Math.cos(u) * r,
        z = 5.86 * Math.sin(u) * r;
      const l = rand() * 0.25 + 0.04;
      const tint = mix(c.reef, c.foam, rand() ** 2 * 0.9);
      waves.quad([x - l, 0.014, z], [x, 0.018, z + l * 0.17], [x + l, 0.014, z], [x, 0.012, z - l * 0.086], tint);
    }
  }

  // A small lateen rig with a rudder, cabin and two taut, curved sails.
  if (biome === "ember") return;
  const boat = new Mesh("Fishing boat", [-2.38, 0.066, 4.74], (t) => ({
    translation: [0.16 * Math.sin(TAU * t), 0.038 * Math.cos(TAU * t * 5), 0.08 * Math.cos(TAU * t * 2)],
    rotation: spin([0, 0, 1], 0.014 * Math.sin(TAU * t * 3)),
  }));
  layers.push(boat);
  boat.lathe(
    [0, 0, 0],
    [
      [-0.14, 0.25, c.wood],
      [0.07, 0.51, c.accent],
      [0.12, 0.54, c.wall],
    ],
    8,
    0,
    0.47,
  );
  boat.box([-0.04, 0.59, 0], 0.034, 0.98, 0.034, c.wood);
  boat.box([-0.23, 0.19, 0], 0.21, 0.15, 0.2, c.accent);
  const bow = [-0.04, 0.98, 0],
    tack = [-0.04, 0.31, 0],
    foot = [0.43, 0.28, 0],
    sail = [0.115, 0.5, 0.114];
  boat.tri(bow, tack, sail, 0xfff4c7);
  boat.tri(bow, sail, foot, 0xffedbc);
  boat.tri(foot, sail, tack, 0xe5c59d);
  boat.tri([-0.06, 0.93, 0], [-0.41, 0.34, 0], [-0.06, 0.4, 0], c.accent);
  boat.tri([-0.04, 1.09, 0], [-0.04, 0.96, 0], [-0.29, 1.02, 0], tone(c.accent, 0.1));
}

// Three gulls on a banking orbit. Two phases of the flock are offset in
// height to keep the silhouettes separate even in the top-down view.
export function birds(layers, c, lift) {
  for (let i = 0; i < 3; i++) {
    const phase = 0.436 + i * 0.028,
      distance = 5.64 + i * 0.22;
    const group = new Mesh("Gull " + (i + 1), undefined, (t) => {
      const u = TAU * (t + phase);
      return {
        translation: [
          Math.cos(u) * distance,
          2.82 + lift * 0.82 + 0.43 * Math.cos(3 * u) + i * 0.27,
          Math.sin(u) * distance * 0.87,
        ],
        scale: [1, 1 + 0.59 * Math.sin(TAU * 12 * t + i), 1],
        rotation: spin([0, 1, 0], -t - phase),
      };
    });
    const feather = c.biome === "ember" ? 0xffc34f : 0xfff8dc;
    for (const s of [-1, 1]) {
      group.quad([0, 0, 0.054], [0, 0, -0.055], [s * 0.14, 0.06, -0.07], [s * 0.14, 0.074, 0.026], feather);
      group.tri([s * 0.14, 0.074, 0.026], [s * 0.14, 0.06, -0.07], [s * 0.29, 0.027, -0.088], feather);
    }
    group.lathe(
      [0, 0, 0],
      [
        [-0.028, 0.027, 0x54526a],
        [0.017, 0.031, feather],
        [0.037, 0, feather],
      ],
      5,
      0,
      3.6,
    );
    layers.push(group);
  }
}

// The air moves in small eddies. Each mote has a fixed local offset in its
// own group, so a loop repeats without teleporting pieces across the view.
export function air({ seed, biome }, land, c, layers) {
  const rnd = random(seed + 5389);
  const colors = {
    sakura: [0xffadbc, 0xffefdc],
    frost: [0xc5f3ff, 0xffffff],
    ember: [0xff942e, 0xffea68],
    meadow: [0xffd661, 0xfff9b9],
    alpine: [0xfffff3, 0xc5edff],
    lagoon: [0xfffbbe, 0xffcc53],
  };
  const [shadow, light] = colors[biome];
  const winter = biome === "frost" || biome === "alpine";
  const bright = biome === "ember" || biome === "sakura";
  for (let i = 0; i < 4; i++) {
    const x = i % 2 ? 2.55 : -2.55,
      z = i < 2 ? -1.18 : 2.21;
    const y = (land.ground(x, z) ?? 0.61) + 1.24;
    const phase = TAU * rnd();
    const air = new Mesh("Breeze " + (i + 1), [x, y, z], (t) => ({
      rotation: spin([0, 1, 0], 0.091 * Math.sin(t * TAU + phase)),
      translation: [
        0.18 * Math.cos(2 * TAU * t + phase),
        0.32 * Math.sin(TAU * 2 * t + phase),
        0.23 * Math.cos(TAU * t + phase),
      ],
    }));
    layers.push(air);
    for (let j = 0; j < (bright || winter ? 21 : 8); j++) {
      const a = (rnd() - 0.5) * 3.3,
        b = (rnd() - 0.5) * 1.81,
        d = (rnd() - 0.5) * 2.84;
      const r = 0.014 + rnd() * (bright ? 0.043 : 0.02);
      const left = [a - r, b - r * 0.37, d],
        right = [a + r, b + r * 0.37, d];
      air.tri(left, right, [a + r * 0.7, b - r * 0.71, d + r], light, shadow, shadow);
      air.tri(left, right, [a - r * 0.66, b + r * 0.67, d + 0.42 * r], light);
    }
  }
}
