import { blade, gem, mix } from "./paint.mjs";

/** Ears, crown, wings and tail inherit independently. Their attachment points
 * stay in the host's coordinate system, including on a mixed-family child. */
export function ear(k, dna, d, p, s, side) {
  const kind = dna.ears;
  const scale = 1 + 0.32 * d.ear;
  const width = 1 + 0.23 * d.breadth;
  const fawn = kind === "grove", fin = kind === "reef", hare = kind === "frost", flame = kind === "ember";
  const length = { grove: 0.47, reef: 0.38, frost: 0.65, ember: 0.37, dusk: 0.44, storm: 0.57 }[kind];
  const horns = dna.crown === "grove" || dna.crown === "ember";
  const tilt = { grove: 49, reef: 81, frost: 13, ember: 47, dusk: 21, storm: 34 }[kind] +
    11 * d.angle + (horns && hare ? 25 : 0);
  const at = [s * d.headW * (fin ? 0.78 : hare && !horns ? 0.43 : 0.59),
    d.headH * (fin ? 0.1 : hare && !horns ? 0.74 : 0.48), -0.043];
  const base = { name: side + "Ear", at, turn: [-7, s * 9, -s * tilt] };
  const parts = [];
  if (fin) {
    for (const j of [-1, 0, 1]) {
      const len = length * scale * (1.21 - Math.abs(j) * 0.16);
      parts.push(blade(k, {
        at: [0, 0, 0], turn: [0, 0, 33 * j], length: len, width: 0.069 * width, depth: 0.044,
        tip: p.gleam, edge: p.coat, inner: p.petal, taper: -0.44,
      }), gem(k, [-Math.sin(j * 0.576) * len, Math.cos(j * 0.576) * len, 0], 0.043, p.gleam));
    }
  } else {
    const tip = fawn ? p.accent : kind === "storm" || kind === "dusk" ? p.trim : flame ? p.gleam : p.cream;
    const l = length * scale;
    const w = (fawn ? 0.141 : hare ? 0.116 : 0.162) * width;
    parts.push(blade(k, {
      length: l, width: w, depth: 0.094, tip, edge: p.coat,
      inner: flame ? p.accent : p.petal, sweep: -0.1, bend: -s * (hare ? 0.034 : 0.055),
      taper: hare ? -0.09 : 0.87, band: !hare && !fawn, detail: 24,
    }));
    if (kind === "storm" || flame) {
      for (let i = 0; i < 2; i++) parts.push(blade(k, {
        at: [s * w * 0.52, l * (0.14 + i * 0.18), 0.041],
        turn: [4, 0, -s * (48 - i * 18)], length: l * 0.35, width: 0.054, depth: 0.037,
        tip, edge: p.light,
      }));
    }
    if (fawn || kind === "dusk") {
      parts.push(k.ring(0.051, 0.009, { color: "#ffbc60", metal: 0.62, rough: 0.33 },
        { detail: 12, turn: [90, 0, 0], at: [s * w * 0.84, l * 0.37, 0.019] }));
    }
  }
  return k.group(base, parts);
}

function badge(k, at, turn, hue, r, count = 4, inner = 0.46) {
  const outline = Array.from({ length: count * 2 }, (_, i) => {
    const a = Math.PI * i / count, m = r * (i % 2 ? inner : 1);
    return [Math.sin(a) * m, Math.cos(a) * m];
  });
  return k.extrude(outline, 0.021, { color: hue, glow: mix("#000000", hue, 0.37) }, { turn, at });
}

export function crest(k, dna, d, p, front) {
  const kind = dna.crown;
  const size = 1 + 0.26 * d.crown;
  const parts = [];
  const w = d.headW, h = d.headH;
  const mark = [0, 0.49 * h, front(0, 0.49) + 0.007];
  if (kind === "grove") {
    for (const s of [-1, 1]) {
      const amber = { color: "#ffbd65", metal: 0.22, rough: 0.58 };
      const antler = k.group({ at: [s * w * 0.38, h * 0.61, -0.071], scale: size },
        k.pipe([[0, 0, 0], [s * 0.034, 0.163, 0], [s * 0.117, 0.283, -0.045], [s * 0.123, 0.393, -0.023]],
          [0.07, 0.05, 0.034, 0.012], amber, { detail: 10 }),
        k.pipe([[s * 0.063, 0.21, 0], [-s * 0.003, 0.255, 0.025], [-s * 0.026, 0.328, 0.043]],
          [0.04, 0.03, 0.008], amber, { detail: 9 }),
        gem(k, [s * 0.123, 0.393, -0.023], 0.023, "#ffe4ac"),
        blade(k, { at: [s * 0.096, 0.26, -0.031], turn: [9, 0, -s * 52],
          length: 0.163, width: 0.053, depth: 0.03, edge: p.coat, tip: p.accent }),
      );
      parts.push(antler);
    }
    // Nested leaves and a berry tucked between the antlers.
    const leaves = [-1, 0, 1].map((i) => blade(k, {
      turn: [14 + 20 * Math.abs(i), 0, i * 47],
      length: 0.17 * size, width: 0.057, depth: 0.025, edge: p.shadow, tip: p.accent,
    }));
    parts.push(k.group({ name: "Sprout", at: [0, h * 0.91, 0.065] },
      leaves, gem(k, [0.016, h * 0.1, 0.104], 0.059, "#ff6856")));
    parts.push(badge(k, mark, [-29, 0, 0], p.cream, 0.067 * size));
  } else if (kind === "ember") {
    for (const s of [-1, 1]) {
      const base = k.pipe([[0, 0, 0], [0.03 * s, 0.16, -0.018], [0.084 * s, 0.253, -0.149],
        [0.115 * s, 0.318, -0.277]], [0.119, 0.098, 0.05, 0.004],
      { color: "#fff3bf", rough: 0.46 }, { detail: 14 });
      parts.push(k.group({ at: [s * w * 0.39, h * 0.67, -0.021], scale: size }, base,
        k.ring(0.103, 0.021, { color: p.trim }, { at: [0.024 * s, 0.125, -0.018], turn: [-18, 0, -13 * s], detail: 12 })));
    }
    for (let i = 0; i < 4; i++) parts.push(blade(k, {
      at: [0, h * Math.cos(i * 0.54) * 0.83, -d.headD * Math.sin(i * 0.54) * 0.84],
      turn: [-25 - 30 * i, 0, 0], length: size * (0.264 - 0.034 * i), width: 0.075,
      depth: 0.159 - 0.02 * i, sweep: -0.079, edge: p.shadow, tip: p.gleam,
    }));
    parts.push(gem(k, mark, [0.043, 0.08, 0.023], p.gleam, [-32, 0, 0]));
  } else if (kind === "dusk") {
    // A crescent traced as a tapering arc, open towards one side.
    const arc = Array.from({ length: 8 }, (_, i) => {
      const a = 0.26 * Math.PI + i / 7 * Math.PI * 1.48;
      return [Math.cos(a) * 0.075, Math.sin(a) * 0.075, 0];
    });
    parts.push(k.pipe(arc, [0.002, 0.022, 0.031, 0.033, 0.031, 0.018, 0.002],
      { color: p.gleam, glow: "#997732" }, { at: mark, turn: [-28, 0, 12], scale: size, detail: 8 }));
    parts.push(badge(k, [0.039 * size, mark[1] + 0.016, mark[2] + 0.006], [-27, 0, 0], p.cream, 0.029 * size));
    for (let i = 0; i < 3; i++) parts.push(blade(k, {
      at: [(i - 1) * 0.075, h * 0.88, 0.066], turn: [12, 0, -17 - 14 * i],
      length: (0.21 - i * 0.035) * size, width: 0.089, depth: 0.087, bend: 0.059,
      edge: p.coat, tip: p.light,
    }));
  } else if (kind === "reef") {
    const lure = [[0, 0, 0], [0, h * 0.2 + 0.13, 0.021], [0.02, h * 0.2 + 0.22 * size, 0.173],
      [0.059, h * 0.2 + 0.152 * size, 0.278]];
    parts.push(k.group({ name: "Lure", at: [0, h * 0.8, 0] },
      k.pipe(lure, [0.035, 0.023, 0.017], { color: p.shadow }, { detail: 8 }),
      gem(k, lure[3], 0.066 * size, p.gleam)));
    parts.push(badge(k, mark, [-29, 0, 21], p.cream, 0.083, 5, 0.53));
    for (const s of [-1, 1]) parts.push(gem(k, [s * w * 0.191, h * 0.495, front(0.191, 0.495)],
      0.018, p.cream));
  } else if (kind === "storm") {
    const quiff = [-1, 0, 1].map((i) => blade(k, {
      at: [i * 0.081, 0, 0], turn: [-19, -8, -25],
      length: (0.39 - Math.abs(i) * 0.099) * size, width: 0.114, depth: 0.108, sweep: -0.123,
      taper: 0.98, edge: p.coat, tip: p.accent, detail: 16,
    }));
    parts.push(k.group({ name: "Quiff", at: [0, h * 0.819, 0.127] }, quiff));
    parts.push(k.extrude([[0.058, 0.1], [-0.061, -0.01], [0, -0.01], [-0.037, -0.103],
      [0.07, 0.019], [0.008, 0.019]], 0.018, { color: p.cream, glow: "#886630" },
    { at: mark, turn: [-31, 0, 0], scale: size }));
  } else {
    parts.push(badge(k, mark, [-30, 0, 0], p.cream, 0.096 * size, 6, 0.45));
    for (const i of [-1, 0, 1]) parts.push(k.ball([0.088, 0.08, 0.087], { color: p.cream },
      { at: [i * 0.088, h * 0.966 - Math.abs(i) * 0.03, 0.124], detail: 14 }));
  }
  return k.group({ name: "Crown" }, parts);
}

export function wing(k, dna, d, p, s, side) {
  const kind = dna.family;
  if (kind !== "dusk" && kind !== "ember") return null;
  const dusk = kind === "dusk";
  const skin = dusk ? p.iris : p.coat;
  const rim = { color: dusk ? p.trim : p.shadow };
  const edge = [[0, 0], [0.131, 0.215], [0.277, 0.378], [0.446, 0.465], [0.617, 0.504],
    [0.753, 0.48], [0.711, 0.419], [0.679, 0.334], [0.692, 0.229], [0.731, 0.141],
    [0.795, 0.041], [0.704, 0.089], [0.614, 0.121], [0.53, 0.126], [0.472, 0.104],
    [0.415, 0.048], [0.379, -0.035], [0.364, -0.107], [0.309, -0.065], [0.256, -0.051],
    [0.192, -0.059], [0.149, -0.092], [0.107, -0.146], [0.064, -0.218]];
  const spar = (points, r = 0.027) => k.pipe(points.map(([x, y]) => [x, y, 0.014]),
    [r, 0.94 * r, 0.7 * r, 0.006], rim, { detail: 8 });
  const membrane = k.extrude(edge, 0.021, { color: "#ffffff", rough: 0.55 });
  const shades = membrane.geo.colors = [];
  for (let j = 1; j < membrane.geo.pos.length; j += 3) {
    const y = membrane.geo.pos[j];
    shades.push(mix(skin, p.shadow, 0.34 + y * 1.62));
  }
  return k.group({
    name: side + "Wing", at: [s * d.bodyW * 0.54, d.bodyY + 0.013, -d.bodyD * 0.49],
    turn: [-5, s * 17, 0], scale: [s * (1 + d.plume * 0.21), dusk ? 1.03 : 0.94, 1],
  }, membrane,
  spar(edge.slice(0, 6), 0.042),
  spar([edge[3], [0.566, 0.36], [0.653, 0.203], edge[10]]),
  spar([edge[3], [0.407, 0.257], [0.394, 0.097], edge[17]]),
  gem(k, [...edge[3], 0.03], 0.045, p.gleam));
}

export function tail(k, dna, d, p) {
  const kind = dna.tail, length = 1 + d.tail * 0.33, fluff = 1 + d.plume * 0.23;
  const root = { name: "Tail", at: [0, d.bodyY * 0.57, -d.bodyD * 0.68] };
  if (kind === "frost") {
    const parts = [k.ball(0.187 * fluff, { color: p.cream }, { at: [0, 0.031, -0.148], detail: 18 })];
    for (let i = 0; i < 6; i++) {
      const a = i / 3 * Math.PI;
      parts.push(k.ball(0.089 * fluff, { color: p.cream }, {
        at: [Math.sin(a) * 0.128 * fluff, 0.033 + Math.cos(a) * 0.128 * fluff, -0.18], detail: 10,
      }));
    }
    return k.group(root, parts);
  }
  const winged = dna.family === "dusk" || dna.family === "ember";
  const high = kind === "storm" || kind === "reef";
  const arch = winged ?
    [[0, 0, 0], [0.105, -0.088, -0.196], [0.349, -0.123, -0.388],
      [0.596, -0.139, -0.485], [0.805, -0.113, -0.517]] :
    [[0, 0, 0], [0.144, -0.097, -0.213], [0.426, -0.104, -0.412],
      [0.636, high ? 0.123 : 0.026, -0.51], [0.699, high ? 0.377 : 0.207, -0.528]];
  // Short-legged offspring can inherit a large brush. Preserve clearance at
  // the deepest Cast crouch by carrying the thick part of the tail higher.
  const plume = kind === "storm";
  const room = (plume ? 0.475 : 0.4) + 0.042 * d.plume + 0.021 * d.tail;
  const lift = Math.max(0, room - (d.hips + d.bodyY * 0.57));
  const path = arch.map(([x, y, z], i) => [x * length, y + lift * [0, 0.76, 1, 0.9, 0.72][i], z * length]);
  const radii = plume ? [0.084, 0.148, 0.181, 0.116, 0.049] :
    kind === "dusk" ? [0.082, 0.058, 0.03] : [0.125, 0.106, 0.074, 0.037];
  const stem = k.pipe(path, radii.map((r) => r * fluff), { color: "#ffffff" }, { detail: 14 });
  const shades = stem.geo.colors = [];
  for (let j = 0; j < stem.geo.pos.length; j += 3) {
    const t = stem.geo.pos[j] / length;
    const shadow = mix(p.shadow, p.coat, t * 3);
    shades.push(mix(shadow, plume ? p.cream : p.accent, (t - 0.518) * 7));
  }
  const bud = [], fins = [];
  if (kind === "reef" || kind === "ember") {
    for (let i = 0; i < 3; i++) {
      const [x, y, z] = path[i + 1];
      fins.push(blade(k, { at: [x, y + 0.016, z], turn: [-7, -10, -35],
        length: 0.195 - 0.026 * i, width: 0.064, depth: 0.041, taper: 0.86,
        edge: p.coat, tip: p.gleam }));
    }
  }
  if (kind === "dusk") {
    bud.push(badge(k, [0, 0.046, 0], [0, 6, -12], p.gleam, 0.125, 4, 0.47));
  } else if (plume) {
    bud.push(blade(k, { length: 0.299, width: 0.084 * fluff, depth: 0.078 * fluff,
      at: [-0.006, -0.148, 0], turn: [0, 0, -11], taper: 1.12,
      bend: -0.097, sweep: 0.025, edge: p.cream, tip: p.trim }));
  } else {
    for (const s of [-1, 0, 1]) {
      const reef = kind === "reef", fire = kind === "ember";
      if (reef && !s) continue;
      bud.push(blade(k, {
        length: (s ? 0.215 : 0.295) * fluff, width: s ? 0.084 : 0.092, depth: 0.063,
        at: [0, -0.042, 0.016 * s], turn: [s * 14, 0, s * (reef ? 48 : 36)],
        edge: fire ? "#ff6b31" : p.coat, tip: fire ? "#fff265" : p.accent,
        bend: fire ? -0.067 : 0.034 * s, sweep: 0.062,
      }));
    }
  }
  return k.group(root, stem, fins, k.group({ name: "TailTip", at: path[4], turn: [0, 0, winged ? -70 : 0] }, bud));
}
