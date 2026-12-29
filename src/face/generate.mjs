/** Run one screened particle through each output head. The local model is
 * shared by all faces. Only portable poses and curves go into the GLB. */
import { base64ToBytes } from "../data-url.mjs";
import { GENERATORS } from "../page-assets/face/gestures.mjs";
import { MOUTHS, UNITS, VOWELS } from "./fit.mjs";
import { invalid } from "./file.mjs";

const clamp = (x) => Math.max(0, Math.min(1, x));
let models;
function floatCodes(data) {
  const bytes = base64ToBytes(data),
    view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  return Float32Array.from({ length: bytes.length / 4 }, (_, i) => view.getFloat32(i * 4, true));
}
function decode({ labels, axes, layers, z, takes, particles, context }) {
  const codes = floatCodes(particles);
  const matrices = layers.map(([scale, encoded, bias]) => {
    const b = base64ToBytes(encoded),
      q = new Int8Array(b.buffer, b.byteOffset, b.length);
    const size = q.length / bias.length;
    return { w: Float32Array.from(q, (v, i) => v * scale[Math.floor(i / size)]), bias };
  });
  function forward(head, input) {
    let x = input;
    for (const { w, bias } of matrices) {
      const last = bias === matrices.at(-1).bias;
      const y = new Float32Array(last ? axes.length : bias.length);
      for (let j = 0; j < y.length; j++) {
        const out = last ? head * axes.length + j : j;
        let v = bias[out];
        for (let k = 0; k < x.length; k++) v += x[k] * w[out * x.length + k];
        y[j] = last ? clamp((v + 1) / 2) : Math.max(v, 0.2 * v);
      }
      x = y;
    }
    return Object.fromEntries(axes.map((key, i) => [key, x[i]]));
  }
  function sample(head, take) {
    const first = (head * takes + take - 1) * z;
    return forward(head, codes.subarray(first, first + z));
  }
  let grid;
  function anchors() {
    if (!context) return;
    if (!grid) {
      const ctx = floatCodes(context);
      grid = Array.from({ length: 27 }, (_, i) => forward(0, ctx.subarray(i * z, (i + 1) * z)));
    }
    return grid;
  }
  return { labels, sample, anchors, axes };
}

export function generate(take = 1) {
  if (!Number.isInteger(take) || take < 1 || take > 8) invalid("Pick a gesture take from 1 to 8.");
  models ??= GENERATORS.map(decode);
  return Object.fromEntries(models.flatMap(({ labels, sample }) => labels.map((k, i) => [k, sample(i, take)])));
}

/** Interpolate four outputs of the gesture's generator. The grid is
 * indexed by the following sound, duration, and RMS relative to this line.
 * Smooth interpolation avoids suddenly picking a different take mid-word. */
export function contextualGesture(name, seconds, level, next) {
  models ??= GENERATORS.map(decode);
  const model = models.find((m) => m.labels.includes(name));
  const table = model?.anchors();
  if (!table) return;
  const group = ["ou", "oh", "rr", "sh"].includes(next) ? 1 : ["ee", "ih", "ss"].includes(next) ? 2 : 0;
  const a = 2 * clamp(seconds / 0.18),
    b = 2 * clamp(0.5 + Math.log(level + 0.015) * 0.24);
  const i = Math.min(Math.floor(a), 1),
    j = Math.min(Math.floor(b), 1),
    u = a - i,
    v = b - j;
  const index = 9 * group + 3 * i + j;
  const result = {};
  for (const key of model.axes)
    result[key] =
      (1 - u) * ((1 - v) * table[index][key] + v * table[index + 1][key]) +
      u * ((1 - v) * table[index + 3][key] + v * table[index + 4][key]);
  return result;
}

// Scale high-level actions only. Direct control of an individual shape
// still has the full 0..1 range on a native performance-capture rig.
export const CAPTURE_JAW = 0.55;
const capture = {
  jawOpen: CAPTURE_JAW,
  mouthStretch: 0.74,
  mouthPucker: 0.86,
  mouthPress: 0.32,
  lipBite: 0.69,
  upperLipRaise: 0.66,
  smile: 0.72,
  frown: 0.8,
  browUp: 0.75,
  browDown: 0.75,
};
const nearest = { fv: "ih", ss: "ih", sh: "ou", l: "ee", dd: "ee", rr: "oh" };
const tiny = (x) => (x < 0.017 ? 0 : +clamp(x).toFixed(5));

/** Prefer native visemes if they exist. Never add a jaw opening on top
 * of a full native vowel. Seal and lid contact are hard constraints. */
export function retarget(rig, gestures, names = Object.keys(gestures)) {
  const keys = new Set(rig.bindings.flatMap(([, names]) => names.filter(Boolean)));
  const vowels = VOWELS.every((name) => keys.has(name));
  const poses = {};
  for (const name of names) {
    const g = gestures[name];
    const mouth = MOUTHS.includes(name),
      pose = {};
    const shape = keys.has(name) ? name : vowels ? nearest[name] : null;
    if (mouth) {
      for (const key of [...UNITS.slice(0, 7), ...MOUTHS]) if (keys.has(key)) pose[key] = 0;
      if (shape) {
        pose[shape] =
          name === "mbp"
            ? 1
            : tiny(
                shape === name
                  ? 0.8 + 0.2 * Math.max(...UNITS.slice(0, 7).map((k) => g[k]))
                  : Math.min(0.9, g.jawOpen / (gestures[shape].jawOpen || 1)),
              );
      } else {
        for (const key of UNITS.slice(0, 7)) if (keys.has(key)) pose[key] = tiny(g[key]);
        if (name === "mbp") {
          for (const key of ["jawOpen", "lipBite", "tongueUp", "upperLipRaise"]) if (keys.has(key)) pose[key] = 0;
          if (keys.has("mouthPress")) pose.mouthPress = 1;
        }
      }
    } else {
      // A small auxiliary smile does not make a wink. Expose a pose only
      // when the rig can perform its defining motion.
      if (name === "wink" && !keys.has("blinkLeft")) continue;
      if (name === "happy" && !keys.has("smile")) continue;
      if (name === "surprised" && !keys.has("browUp")) continue;
      if (name === "focused" && !keys.has("browDown")) continue;
      if (name === "worried" && !keys.has("browUp") && !keys.has("frown")) continue;
      for (const key of UNITS.slice(7))
        if (keys.has(key) && (name !== "blink" || key.startsWith("blink"))) pose[key] = tiny(g[key]);
      if ((name === "blink" || name === "wink") && keys.has("blinkLeft")) pose.blinkLeft = 1;
      if (name === "blink" && keys.has("blinkRight")) pose.blinkRight = 1;
      if (!Object.values(pose).some(Boolean)) continue;
    }
    if (rig.profile === "capture")
      for (const [k, v] of Object.entries(pose)) if (capture[k]) pose[k] = tiny(v * capture[k]);
    poses[name] = pose;
  }
  return poses;
}
