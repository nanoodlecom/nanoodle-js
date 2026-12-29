/** Offline English speech timing. The quantized classifier is trained separately
 * from the gesture generators. Users can replace its decisions with mouthCues. */
import { alignPath, pronounce } from "./align.mjs";
import { convolve, decodeLayers } from "./temporal.mjs";
import { ACOUSTIC } from "../page-assets/face/acoustic.mjs";

const RATE = 16000,
  N = 512,
  HOP = 160,
  BANDS = 24;
const hann = Float64Array.from({ length: 400 }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 399));
const sine = Float64Array.from({ length: N }, (_, i) => Math.sin((-2 * Math.PI * i) / N));
const cosine = sine.map((_, i) => Math.cos((-2 * Math.PI * i) / N));
const reverse = Uint16Array.from({ length: N }, (_, i) => {
  let v = 0;
  for (let k = 0; k < 9; k++) {
    v = 2 * v + (i & 1);
    i >>= 1;
  }
  return v;
});
const filters = Array.from({ length: BANDS }, (_, i) => {
  const freq = (j) =>
    700 * Math.expm1(Math.log1p(70 / 700) + ((Math.log1p(7600 / 700) - Math.log1p(70 / 700)) * j) / (BANDS + 1));
  const a = freq(i),
    b = freq(i + 1),
    c = freq(i + 2),
    taps = [];
  for (let j = 0; j <= N / 2; j++) {
    const f = (j * RATE) / N;
    if (f > a && f < c) taps.push([j, Math.min((f - a) / (b - a), (c - f) / (c - b))]);
  }
  return taps;
});

export function features(samples) {
  const frames = Math.ceil(samples.length / HOP),
    x = new Float32Array(frames * BANDS);
  const real = new Float64Array(N),
    imag = new Float64Array(N),
    means = new Float64Array(BANDS);
  const levels = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    imag.fill(0);
    real.fill(0);
    let energy = 0;
    for (let j = 0; j < hann.length; j++) {
      const t = i * HOP + j - 200;
      if (t < 0 || t >= samples.length) continue;
      const sample = samples[t];
      energy += sample * sample;
      real[reverse[j]] = (sample - 0.97 * (t ? samples[t - 1] : 0)) * hann[j];
    }
    levels[i] = Math.sqrt(energy / hann.length);
    for (let half = 1; half < N; half *= 2) {
      const step = N / (2 * half);
      for (let base = 0; base < N; base += 2 * half)
        for (let j = 0; j < half; j++) {
          const a = base + j,
            b = a + half,
            c = cosine[j * step],
            s = sine[j * step];
          const u = c * real[b] - s * imag[b],
            v = s * real[b] + c * imag[b];
          real[b] = real[a] - u;
          imag[b] = imag[a] - v;
          real[a] += u;
          imag[a] += v;
        }
    }
    for (let j = 0; j <= N / 2; j++) real[j] = real[j] * real[j] + imag[j] * imag[j];
    for (let j = 0; j < BANDS; j++) {
      let power = 0;
      for (const [k, w] of filters[j]) power += real[k] * w;
      const value = Math.log(Math.max(power, 1e-10));
      x[i * BANDS + j] = value;
      means[j] += value;
    }
  }
  for (let k = 0; k < x.length; k++) x[k] = Math.max(-4, Math.min(4, (x[k] - means[k % BANDS] / frames) / 4));
  return { x, levels, frames };
}

let layers;
export function logits(input, signal) {
  layers ??= ACOUSTIC.models.map(decodeLayers);
  const scores = convolve(input, BANDS, layers[0], signal);
  for (const other of layers.slice(1)) {
    const next = convolve(input, BANDS, other, signal);
    for (let i = 0; i < scores.length; i++) scores[i] += next[i];
  }
  if (layers.length > 1) for (let i = 0; i < scores.length; i++) scores[i] /= layers.length;
  return scores;
}

// Penalize rapid channel changes. The exact minimum-cost path is cheap for
// this small alphabet. Clamp sustained quiet to rest even with a noisy model.
export function acousticPath(scores, levels) {
  const frames = levels.length,
    n = ACOUSTIC.names.length;
  const back = new Uint8Array(frames * n),
    path = new Uint8Array(frames);
  const peak = Math.max(...levels),
    floor = Math.max(0.00015, peak * 0.006);
  let previous = new Float64Array(n),
    current = new Float64Array(n);
  let top = 0;
  for (let t = 0; t < frames; t++) {
    const best = previous[top],
      last = top;
    top = 0;
    for (let j = 0; j < n; j++) {
      const stay = previous[j] >= best - 3.5;
      const quiet = levels[t] < floor && (!t || levels[t - 1] < floor) && (t + 1 === frames || levels[t + 1] < floor);
      const value = quiet ? (j ? -20 : 0) : scores[t * n + j];
      current[j] = value + (stay ? previous[j] : best - 3.5);
      back[t * n + j] = stay ? j : last;
      if (current[j] > current[top]) top = j;
    }
    [current, previous] = [previous, current];
  }
  for (let t = frames - 1; t >= 0; t--) {
    path[t] = top;
    top = back[t * n + top];
  }
  return path;
}

export function cuesFor(path, duration) {
  const names = ACOUSTIC.names,
    frames = path.length,
    mouthCues = [];
  for (let i = 0; i < frames; ) {
    let j = i + 1;
    while (j < frames && path[j] === path[i]) j++;
    mouthCues.push({ start: i * 0.01, end: j === frames ? duration : j * 0.01, value: names[path[i]] });
    i = j;
  }
  return { duration, mouthCues };
}

export function recognize(samples, signal, dialogue = "") {
  const shapes = dialogue ? pronounce(dialogue) : null;
  const { x, levels } = features(samples);
  const scores = logits(x, signal);
  const path = shapes ? alignPath(scores, levels, shapes, signal) : acousticPath(scores, levels);
  return cuesFor(path, samples.length / RATE);
}
