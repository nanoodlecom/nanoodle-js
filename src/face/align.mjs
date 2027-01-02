/** Optional English transcript guidance. Predict the mouth shapes in each
 * word from its spelling. Use a duration-aware alignment against the actual
 * acoustic scores. No network or external recognizer is needed. */
import { NanoodleError } from "../errors.mjs";
import { SPELLING } from "../page-assets/face/words.mjs";
import { ACOUSTIC } from "../page-assets/face/acoustic.mjs";
import { decodeLayers, convolve } from "./temporal.mjs";

const N = ACOUSTIC.names.length;
const shapeFrames = [0, 8.9, 9.2, 11.6, 13.2, 8.9, 7.8, 10.8, 7.1, 7.9, 13.1, 9.6, 9.5];
const unavailable = () => {
  throw new NanoodleError("Match the spoken words to this voice or clear the dialogue for audio-only timing.", {
    code: "invalid-setting",
  });
};

// Share inference between the mouth-shape and pronunciation networks.
// Decode the weights only on the first word outside the small dictionary.
export function makeSpeller(data, N, decode, predict) {
  let layers;
  return function spell(word) {
    const { common, letters, frames } = data;
    if (Object.hasOwn(common, word)) return common[word];
    layers ??= decode(data.layers);
    const input = new Float32Array(frames * letters.length);
    const text = " " + word.split("").join(" ") + " ";
    for (let i = 0; i < text.length; i++) input[i * letters.length + letters.indexOf(text[i])] = 1;
    // A conditional voice can select a learned row by the whole spelling.
    const scores = predict(input, letters.length, typeof layers === "function" ? layers(word) : layers);
    const result = [];
    for (let i = 0; i < text.length; i++) {
      let k = 0;
      for (let j = 1; j < N; j++) if (scores[i * N + j] > scores[i * N + k]) k = j;
      if (k && result.at(-1) !== k) result.push(k);
    }
    return result;
  };
}

const spell = makeSpeller(SPELLING, N, decodeLayers, convolve);

export function pronounce(text) {
  const words = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’‘]/g, "'")
    .toLowerCase()
    .match(/[a-z]+(?:'[a-z]+)*[^a-z]*/g);
  if (!words?.length || words.length > 240) unavailable();
  const known = new Map(),
    shapes = [0];
  for (const token of words) {
    const word = token.match(/^[a-z]+(?:'[a-z]+)*/)[0];
    if (word.length * 2 + 1 > SPELLING.frames) unavailable();
    if (!known.has(word)) known.set(word, spell(word));
    const part = known.get(word);
    if (!part.length || shapes.length + part.length > 1500) unavailable();
    shapes.push(...part, /[.!?]/.test(token) ? -2 : /[,;:–—]/.test(token) ? -1 : 0);
  }
  shapes[shapes.length - 1] = 0;
  return shapes;
}

// Prefix costs allow constant-time scoring of any candidate phone span.
// Clipping the score difference limits the influence of a wrong prediction.
export function alignPath(scores, levels, shapes, signal, params = {}) {
  const { cap = 4, prior = 10, boundary = 3.5, quiet = 4, punctuation = 1.25, pause = 1.2 } = params;
  const frames = levels.length,
    width = frames + 1;
  const peak = Math.max(...levels),
    floor = Math.max(0.00015, peak * 0.006);
  const cost = Array.from({ length: N }, () => new Float64Array(width));
  let active = 0;
  for (let t = 0; t < frames; t++) {
    const a = t * N;
    let top = -Infinity;
    for (let k = 0; k < N; k++) top = Math.max(top, scores[a + k]);
    const mute = levels[t] < floor && (t === 0 || levels[t - 1] < floor) && (t === frames - 1 || levels[t + 1] < floor);
    if (!mute && scores[a] < top) active++;
    for (let k = 0; k < N; k++) {
      let penalty = mute ? (k ? quiet : 0) : Math.min(cap, top - scores[a + k]);
      if (!mute && k === 1 && scores[a] === top) penalty *= 0.7;
      cost[k][t + 1] = cost[k][t] + penalty;
    }
  }
  const expected = shapes.reduce((sum, k) => sum + (shapeFrames[k] || 0), 0);
  if (!active || frames < shapes.filter((k) => k > 0).length * 2 || active < expected * 0.15) unavailable();
  const rate = Math.max(0.4, Math.min(1.75, active / expected));
  const back = new Uint16Array(shapes.length * width);
  let prev = new Float64Array(width).fill(Infinity),
    curr = new Float64Array(width);
  prev[0] = 0;
  for (let s = 0; s < shapes.length; s++) {
    signal?.throwIfAborted();
    const k = shapes[s],
      charges = cost[Math.max(k, 0)],
      at = s * width;
    if (k <= 0) {
      // A pause between words may be skipped or last arbitrarily long.
      // The best previous entry point is a running minimum.
      let best = Infinity,
        start = 0;
      const ends = s === 0 || s === shapes.length - 1;
      const entry = ends ? 0 : boundary;
      const bonus = ends ? 0 : k === -2 ? punctuation : k === -1 ? punctuation * 0.35 : -pause;
      for (let t = 0; t <= frames; t++) {
        if (prev[t] - charges[t] + entry < best) {
          best = prev[t] - charges[t] + entry;
          start = t;
        }
        if (t > start && charges[t] === charges[t - 1]) best -= bonus;
        const value = best + charges[t];
        curr[t] = Math.min(value, prev[t]);
        back[at + t] = value < prev[t] ? start : t;
      }
    } else {
      const mean = Math.max(2, shapeFrames[k] * rate),
        max = Math.min(frames, Math.ceil(mean * 4 + 8));
      const table = new Float64Array(max + 1),
        minimum = mean > 7 ? 3 : 2;
      for (let d = minimum; d <= max; d++) {
        const q = d / mean;
        table[d] = (prior * (q - 1) ** 2) / (q + 0.3);
      }
      for (let t = 0; t <= frames; t++) {
        let winner = t,
          best = Infinity;
        const end = Math.min(t, max);
        for (let d = minimum; d <= end; d++) {
          const j = t - d;
          const value = prev[j] - charges[j] + table[d] + charges[t];
          if (value < best) {
            best = value;
            winner = j;
          }
        }
        curr[t] = best;
        back[at + t] = winner;
      }
    }
    [prev, curr] = [curr, prev];
  }
  if (!Number.isFinite(prev[frames])) unavailable();
  const path = new Uint8Array(frames);
  for (let s = shapes.length - 1, t = frames; s >= 0; s--) {
    const start = back[s * width + t];
    path.fill(Math.max(shapes[s], 0), start, t);
    t = start;
  }
  return path;
}
