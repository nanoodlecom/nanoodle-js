/** An articulated miniature. +Z is the face. Named facial parts remain separate
 * so Face Rig can pick them up, and the clip tracks work directly in Game. */
import { unpackGlb } from "../../gltf-scene.mjs";
import { blade, gem, mix, palette, proportions, sat, surface } from "./paint.mjs";
import { crest, ear, tail, wing } from "./ornaments.mjs";
import { clipsFor } from "./motion.mjs";

function face(k, dna, d, p) {
  const { headW: w, headH: h, headD: z } = d;
  const taper = (y) => 1 - (0.13 + 0.071 * d.cheek) * y;
  const snout = { grove: 0.063, reef: 0.009, frost: 0.037, ember: 0.057, storm: 0.083, dusk: 0.032 }[dna.family];
  const relief = (x, y, a) => z * (1 - 0.06 * y) * a +
    snout * sat(a * 3) * Math.exp(-((x / 0.32) ** 2 + ((y + 0.244) / 0.26) ** 2));
  const front = (x, y) => relief(x, y, Math.sqrt(Math.max(0, 1 - y * y - (x / taper(y)) ** 2)));
  const eyeX = 0.41 + 0.05 * d.spacing, eyeY = -0.042 - 0.045 * d.height;
  const blush = mix(p.petal, p.accent, 0.08);
  const skull = surface(k, 56, (u, v, a) => {
    const x = u * taper(v);
    let coat = mix(p.shadow, p.coat, 0.8 + 0.7 * v + 0.17 * a);
    coat = mix(coat, p.light, 0.18 * (1 + a) * v);
    const border = 0.06 + 0.14 * d.mask - 0.95 * x * x - 0.15 * Math.cos(6 * x);
    const mask = sat((border - v) * 3.8 + 0.5) * sat(4 * (a - 0.1));
    coat = mix(coat, p.cream, mask * 0.97);
    const rosy = 1 - ((Math.abs(x) - eyeX - 0.18) / 0.3) ** 2 - ((v + 0.315) / 0.17) ** 2;
    coat = mix(coat, blush, sat(rosy) * sat(a * 2.7));
    return [x * w, v * h, relief(x, v, a), coat];
  }, { name: "Head" });
  const features = [skull];
  for (const sign of [-1, 1]) {
    const side = sign < 0 ? "Right" : "Left";
    const rx = 0.092 + 0.019 * d.eye + 0.014 * d.width;
    const ry = 0.115 + 0.02 * d.eye + 0.014 * d.height;
    const depth = 0.054;
    const iris = surface(k, 26, (x, y, a) => {
      const r = Math.hypot(x, y - 0.12);
      const ring = sat((r - 0.57) * 12) * sat((1.03 - Math.hypot(x, y)) * 10) * sat(0.61 - y);
      const shade = mix("#120e23", mix(p.iris, p.gleam, 0.12 - 0.48 * y), ring);
      return [x * rx, y * ry, a * depth, shade];
    }, {}, { rough: 0.32 });
    const glints = [[-0.29, 0.39, 0.225], [0.34, 0.22, 0.095], [-0.07, -0.64, 0.065]].map(([x, y, r]) =>
      k.ball(rx * r, { color: "#fffaf2", glow: "#fffaf2" }, {
        at: [rx * x, ry * y, depth * Math.sqrt(1 - x * x - y * y)], detail: 9,
      }));
    const yaw = sign * 21;
    features.push(
      k.group({ name: side + "Eye", at: [sign * w * eyeX, h * eyeY, front(eyeX, eyeY) - 0.004],
        turn: [2, yaw, 0] }, iris, glints),
      k.ball([0.052, 0.022, 0.014], { color: p.cream }, {
        name: side + "Brow", at: [sign * w * eyeX, h * 0.336, front(eyeX, 0.336)],
        turn: [-18, yaw, -sign * 14], detail: 14,
      }),
    );
    const flecks = d.spots > 0.4 ? 4 : d.spots > -0.42 ? 3 : 2;
    for (let j = 0; j < flecks; j++) {
      const x = eyeX + 0.17 + j * 0.081, y = -0.34 + (j % 2 ? 0.065 : -0.014);
      features.push(gem(k, [sign * x * w, y * h, front(x, y)], 0.016 - j * 0.0019, p.cream));
    }
    features.push(ear(k, dna, d, p, sign, side));
    if (dna.family === "storm" || dna.family === "dusk") {
      const fox = dna.family === "storm";
      for (let i = 0; i < 2; i++) {
        features.push(blade(k, {
          at: [sign * w * 0.75, (-0.31 - i * 0.185) * h, 0.012],
          turn: [-4, sign * 11, -sign * (63 + i * 24)], length: (fox ? 0.323 : 0.258) - 0.067 * i,
          width: 0.094, depth: 0.081, bend: sign * 0.028, taper: 0.99, sweep: -0.031,
          edge: fox ? p.cream : p.coat, tip: fox ? p.cream : p.light,
        }));
      }
    }
  }
  if (!["reef", "ember"].includes(dna.family)) {
    features.push(surface(k, 16, (x, y, a) => [
      x * 0.042 * (1 + 0.33 * y), y * 0.032, a * 0.028, p.ink,
    ], { at: [0, -0.192 * h, front(0, -0.192) + 0.003], name: "Nose" }, { rough: 0.4 }));
  } else {
    for (const s of [-1, 1]) features.push(k.ball([0.009, 0.015, 0.009], { color: p.trim },
      { at: [s * 0.033, -0.18 * h, front(0.033 / w, -0.18)], detail: 10 }));
  }
  const smile = [-1, -0.58, 0, 0.58, 1].map((t) => {
    const x = t * (0.145 + d.cheek * 0.036), y = -0.37 + t * t * 0.075;
    return [x * w, y * h, front(x, y) + 0.004];
  });
  features.push(
    k.pipe(smile, [0.009, 0.013, 0.014, 0.013, 0.009], { color: p.ink }, { name: "Mouth", detail: 8 }),
    crest(k, dna, d, p, front),
  );
  return k.group({ name: "Neck", at: [0, d.headY, 0.025] }, features);
}

function body(k, dna, d, p) {
  const { bodyY: y, bodyW: w, bodyH: h, bodyD: z } = d;
  const coat = surface(k, 32, (u, v, a) => {
    const r = 1 - 0.19 * v;
    const belly = sat((0.607 - u * u * 1.32 - (v + 0.09) ** 2) * 3.8) * sat(4 * a);
    let shade = mix(p.shadow, p.coat, 0.73 + v * 0.51);
    shade = mix(shade, p.cream, 0.95 * belly);
    if (a < 0 && d.spots > -0.3) {
      const bands = Math.sin(16 * v + Math.abs(u) * 4 + d.spots * 2);
      shade = mix(shade, p.light, sat(bands * 0.86) * sat(-4 * a) * 0.64);
    }
    return [u * w * r, v * h, a * z * r, shade];
  }, { at: [0, y, 0], name: "Torso" });
  const parts = [coat];
  // A ruff frames the neck. Its points and the chest badge follow the spine.
  for (let i = -4; i <= 4; i++) {
    const a = i * 0.31, x = Math.sin(a), f = Math.cos(a);
    const tip = ["grove", "reef"].includes(dna.family) ? p.accent : p.cream;
    parts.push(blade(k, {
      at: [x * w * 0.78, y + h * 0.615, f * z * 0.7],
      turn: [148, a * 58, 0], length: (0.178 + 0.04 * d.ruff) * (1 + 0.15 * (i % 2 === 0)),
      depth: 0.053, width: 0.09, edge: p.shadow, tip, taper: 0.55, detail: 10,
    }));
  }
  const badgeY = y + h * 0.17;
  const bead = (r, depth, shade) => k.ball([r, 1.12 * r, 0.51 * r], shade,
    { at: [0, badgeY, z + depth], turn: [-13, 0, 45], detail: 8 });
  parts.push(bead(0.085, -0.001, { color: p.trim, metal: 0.5, rough: 0.46 }),
    bead(0.072, 0.014, { color: "#ffbc55", metal: 0.48, rough: 0.28 }),
    bead(0.049, 0.037, { color: p.gleam, glow: mix("#000000", p.gleam, 0.43), rough: 0.3 }));
  return parts;
}

function arm(k, d, p, sign, side) {
  const length = d.armLength, radius = 0.114 + d.chest * 0.017 + d.paw * 0.007;
  const sleeve = surface(k, 19, (x, y, z) => {
    const a = 1 - 0.16 * y, t = (y + 1) / 2;
    let shade = mix(p.coat, p.shadow, sat((0.53 - t) * 6));
    shade = mix(shade, p.cream, sat((0.17 - t) * 13));
    return [x * radius * a, y * (length * 0.55 + 0.049) - length * 0.42, z * radius * a, shade];
  });
  const fingers = [-1, 0, 1].map((i) => k.ball([0.025, 0.034, 0.027], { color: p.cream }, {
    at: [i * radius * 0.44, -length - 0.007 + Math.abs(i) * 0.008, 0.062], detail: 9,
  }));
  return k.group({
    name: side + "Arm", at: [sign * d.bodyW * 0.81, d.bodyY + d.bodyH * 0.336, 0.048],
    turn: [-17, 0, sign * 24],
  }, sleeve, fingers);
}

function leg(k, d, p, sign, side) {
  const { footX: x, footH: h, footW: w, hips: y } = d;
  const shin = surface(k, 18, (u, v, a) => {
    const radius = w * (0.87 + 0.04 * v);
    return [u * radius, (y - h) * (0.5 * v - 0.5) + 0.061 * v, a * radius, mix(p.shadow, p.coat, v + 0.47)];
  }, { name: side + "Leg", at: [sign * x, y, 0] });
  const pad = surface(k, 20, (u, v, a) => {
    let shade = mix(p.shadow, p.cream, sat(a * 2.8 - 0.91));
    shade = mix(shade, p.trim, sat(-v * 8 - 4.4));
    return [u * w, v * h, a * w * 1.28 + 0.045, shade];
  });
  const claws = [-1, 0, 1].map((i) => k.ball([0.24 * w, 0.36 * h, 0.28 * w],
    { color: p.cream }, { at: [i * w * 0.42, -0.017, w * (1.113 - 0.1 * Math.abs(i)) + 0.045], detail: 10 }));
  return [shin, k.group({ name: side + "Foot", at: [sign * x, h, 0] }, pad, claws)];
}

// Trigonometric functions can differ by one bit across JavaScript engines.
// Store rest transforms at the same precision as animation samples. At poles
// of a mesh, cancellation also leaves tiny signed components even in float32.
// Apply the same zero threshold to the vertex bounds and the binary samples.
function stableModel(bytes) {
  const { json, bin } = unpackGlb(bytes);
  const zero = 1e-10;
  for (const { componentType, bufferView } of json.accessors) {
    if (componentType !== 5126) continue; // Leave integer indices alone.
    const { byteOffset, byteLength } = json.bufferViews[bufferView];
    const values = new Float32Array(bin.buffer, bin.byteOffset + byteOffset, byteLength / 4);
    for (let i = 0; i < values.length; i++) if (Math.abs(values[i]) < zero) values[i] = 0;
  }
  const text = JSON.stringify(json, (_, value) => {
    if (typeof value !== "number" || Number.isInteger(value)) return value;
    return Math.abs(value) < zero ? 0 : Math.fround(value);
  });
  // A shorter or longer JSON chunk changes the start of the binary chunk.
  const data = new TextEncoder().encode(text), size = Math.ceil(data.length / 4) * 4;
  const out = new Uint8Array(28 + size + bin.length);
  const header = new DataView(out.buffer);
  out.set(bytes.subarray(0, 20));
  header.setUint32(8, out.length, true);
  header.setUint32(12, size, true);
  out.set(data, 20);
  out.fill(32, 20 + data.length, 20 + size);
  out.set(bytes.subarray(bytes.length - bin.length - 8), 20 + size);
  return out;
}

export function build(k, dna) {
  const b = k.build, d = proportions(dna), p = palette(dna);
  const core = [body(b, dna, d, p), face(b, dna, d, p), tail(b, dna, d, p)];
  const feet = [];
  for (const sign of [-1, 1]) {
    const side = sign < 0 ? "Right" : "Left";
    const sail = wing(b, dna, d, p, sign, side);
    core.push(arm(b, d, p, sign, side), sail);
    feet.push(...leg(b, d, p, sign, side));
  }
  const root = b.group({ name: "Root" }, b.group({ name: "Spine", at: [0, d.hips, 0] }, core), feet);
  const { bytes, missing, twice } = k.write(root, { clips: clipsFor(d, dna), extras: { nanoodleCreature: dna } });
  if (missing.length || twice.length) throw new Error("Creature Breeder could not bind all the joints.");
  return stableModel(bytes);
}
