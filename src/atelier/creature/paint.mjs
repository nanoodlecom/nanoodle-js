import { color, hsv } from "./color.mjs";

const tones = new Map();
function rgb(hex) {
  if (Array.isArray(hex)) return hex;
  if (!tones.has(hex)) {
    if (tones.size > 512) tones.clear();
    tones.set(hex, [1, 3, 5].map((j) => parseInt(hex.slice(j, j + 2), 16) / 255));
  }
  return tones.get(hex);
}

export const sat = (value) => Math.min(1, Math.max(0, value));

export function mix(a, b, ratio) {
  const p = rgb(a), q = rgb(b), t = sat(ratio);
  return p.map((v, i) => v + (q[i] - v) * t);
}

/** Derive a small palette from the expressed coat and model's accent angle. */
export function palette(dna) {
  const [h, s, v] = hsv(dna.color), accent = dna.traits[0] / 10000;
  const turn = h < 80 || h > 285 ? -19 : 24;
  const gleam = {
    grove: "#ffb347", reef: "#5bffe8", ember: "#fff067",
    frost: "#d7fdff", dusk: "#ffdf78", storm: "#8dffff",
  }[dna.family];
  const a = color(h + (h > 90 && h < 270 ? -80 : 62) + accent * 25, 0.7, 1);
  const cream = color(h + accent * 18 - 26, 0.065, 1);
  const shadow = color(h + turn, Math.min(0.87, s + 0.14), 0.175 + 0.37 * v);
  const trim = color(h + turn * 1.5, 0.65, 0.22 + 0.13 * v);
  const petal = color(352 + accent * 15, 0.43, 1);
  return {
    coat: dna.color, cream, shadow, trim, petal, gleam,
    light: mix(dna.color, cream, 0.39),
    accent: mix(a, gleam, 0.35),
    iris: color(h + 120 + 64 * accent, 0.7, 0.72),
    ink: "#221a33",
  };
}

/** A smooth unit sphere, sculpted and painted before the kit computes normals.
 * Each surface carries its own COLOR_0. No texture requests or alpha layers. */
export function surface(k, detail, shape, how = {}, finish = {}) {
  const part = k.ball(1, { color: "#ffffff", rough: 0.74, ...finish }, { detail, ...how });
  const { pos } = part.geo;
  const colors = part.geo.colors = [];
  for (let i = 0; i < pos.length; i += 3) {
    const [x, y, z, shade] = shape(pos[i], pos[i + 1], pos[i + 2]);
    pos[i] = x;
    pos[i + 1] = y;
    pos[i + 2] = z;
    colors.push(shade);
  }
  return part;
}

export function gem(k, at, size, tone, turn = [0, 0, 0]) {
  const look = { color: tone, rough: 0.26, metal: 0.24, glow: mix("#000000", tone, 0.34) };
  return k.ball(size, look, { at, turn, detail: 9 });
}

/** A tapered blade rooted at the origin. The front has a secondary color. */
export function blade(k, { at, turn, length, width, depth, tip, edge, inner,
  sweep = 0, bend = 0, taper = 0.48, detail = 14, band = false }) {
  return surface(k, detail, (u, v, w) => {
    const t = (v + 1) * 0.5;
    const r = 1 + taper * (0.25 - t);
    let tone = mix(edge, tip, t * t * 1.4);
    if (band) tone = mix(tone, tip, 0.8 * sat(20 * (t - 0.6)));
    if (inner) {
      const inset = sat((0.71 - 1.42 * u * u - 1.17 * (v + 0.031) ** 2) * 3.8) * sat(w * 3);
      tone = mix(tone, mix(inner, edge, t * 0.38), inset);
    }
    return [u * width * r + bend * t * t, t * length, w * depth * r + sweep * t * t, tone];
  }, { at, turn });
}

export function proportions(dna) {
  const [accent, saturation, value, mask, spots, eye, spacing, cheek, width, height,
    chest, stature, leg, arm, paw, ear, angle, breadth, tail, plume, ruff, crown, pace,
    bounce] = dna.traits.map((v) => v / 10000);
  const footH = 0.122 + 0.021 * paw;
  const footW = 0.155 + 0.028 * paw + 0.021 * chest;
  const hips = 0.417 + 0.1 * leg + 0.031 * paw;
  const bodyH = 0.408 + 0.106 * stature;
  const bodyW = 0.359 + 0.091 * chest;
  const bodyD = 0.303 + 0.05 * chest;
  const bodyY = bodyH * 0.58;
  const headW = 0.544 + 0.099 * width + 0.026 * cheek;
  const headH = 0.442 + 0.087 * height;
  return {
    accent, saturation, value, mask, spots, eye, spacing, cheek, width, height, chest,
    stature, leg, arm, paw, ear, angle, breadth, tail, plume, ruff, crown, pace, bounce,
    footH, footW, hips, bodyH, bodyW, bodyD, bodyY, headW, headH,
    footX: Math.max(footW + 0.014, bodyW * 0.49),
    headD: 0.432 + 0.015 * width + 0.033 * height,
    headY: bodyY + bodyH * 0.755 + headH * 0.7,
    armLength: 0.332 + arm * 0.071 + stature * 0.028,
  };
}
