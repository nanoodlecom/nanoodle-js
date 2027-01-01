import { convolve, decodeLayers } from "../face/temporal.mjs";
import { particles, sequenceLayers, voiceLayers } from "./network.mjs";
import { transforms, voiceSources } from "./source.mjs";

/** Overlap-add two time-varying minimum phase filters. One shapes voiced
 * pulses and one shapes the turbulent air in and between consonants. */
export function vocalFilter(data, pulses) {
  const n = 512, bins = 257, hop = 80, width = 10 + data.frequencies;
  const fft = transforms(n);
  const sources = voiceSources(data, fft, n, pulses);
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const mix = (a, b, t) => a + (b - a) * t;
  const window = Float64Array.from({ length: hop * 2 }, (_, j) => 1 - Math.abs(j - hop) / hop);
  const hz = Float64Array.from({ length: bins }, (_, k) => k * data.hz / n);
  function grid(bands) {
    let i = 0;
    return hz.map(h => {
      while (i < bands.length - 2 && h > bands[i + 1]) i++;
      return i + clamp((h - bands[i]) / (bands[i + 1] - bands[i]), 0, 1);
    });
  }
  const logGrid = grid(Array.from({ length: data.frequencies }, (_, i) =>
    950 * Math.expm1(Math.log1p(8000 / 950) * i / (data.frequencies - 1))));
  const apGrid = grid([250, 1000, 2000, 3000, 4000, 6000, 7500]);
  const post = data.render && voiceLayers(data.render.counts)(data.render.layers);
  if (post) for (const layer of post.slice(0, -1)) layer.slope = data.render.slope ?? 0;
  const phaseBands = data.render?.phase || 0, delay = phaseBands ? 48 : 0;
  const outputs = post ? post.at(-1).bias.length : 0, size = (outputs - phaseBands) / 2;
  const phaseGrid = phaseBands && grid(Array.from({ length: phaseBands }, (_, i) =>
    950 * Math.expm1(Math.log1p(8000 / 950) * i / (phaseBands - 1))));
  const taper = phaseBands && hz.map(v => Math.min(1, v / 180) * Math.min(1, (8000 - v) / 480));
  const response = post && grid(Array.from({ length: size }, (_, i) =>
    950 * Math.expm1(Math.log1p(8000 / 950) * i / (size - 1))));
  const selectPost = post && sequenceLayers(data.render, post);
  function correction(x, freq, timbre, refinement, key) {
    const { center, scale, detail, limit = 1.6 } = data.render;
    const channels = detail ? width + data.frequencies + timbre.length : width;
    const input = new Float32Array(freq.length * channels);
    for (let k = 0; k < freq.length; k++) {
      const i = k * width, b = k * channels;
      for (let j = 0; j < width; j++) {
        const v = j ? x[i + j] : Math.log2(freq[k] / 150);
        input[b + j] = (v - center[j]) * scale[j];
      }
      if (detail) {
        for (let j = 0; j < data.frequencies; j++) {
          input[b + width + j] = 2.5 * (x[i + 10 + j] - smooth(resonances, x, j, 1, i + 10, data.frequencies));
        }
        for (let j = 0; j < timbre.length; j++) input[b + width + data.frequencies + j] = 3 * (timbre[j] - 0.25);
      }
    }
    const delta = convolve(input, channels, selectPost(key));
    for (let k = 0; k < delta.length; k++) delta[k] = limit * refinement * Math.tanh(delta[k] / limit);
    return delta;
  }
  const cycles = data.cycles && {
    context: decodeLayers(data.cycles.context),
    body: decodeLayers(data.cycles.body),
  };
  if (cycles) {
    for (const layer of cycles.context) layer.slope = 0.12;
    for (const layer of cycles.body.slice(0, -1)) layer.slope = 0.12;
  }

  // A millisecond-resolution network predicts overlapping patches of the
  // waveform. It sees the actual ParticleGAN pulses, breath, and spectrum.
  function texture(samples, x, freq, timbre, source, noise) {
    const { center, scale, mix: strength } = data.cycles;
    const channels = width + timbre.length;
    const input = new Float32Array(freq.length * channels);
    const power = new Float32Array(freq.length);
    for (let k = 0; k < freq.length; k++) {
      for (let j = 0; j < channels; j++) {
        const v = j >= width ? timbre[j - width] : j ? x[k * width + j] : Math.log2(freq[k] / 150);
        input[k * channels + j] = (v - center[j]) * scale[j];
      }
      for (let j = 0; j < hop; j++) power[k] += samples[k * hop + j] ** 2 / hop;
    }
    const rms = power.map((v, i) => {
      const a = i ? i - 1 : i, b = Math.min(power.length - 1, i + 1);
      return (v + (i ? power[a] : 0) + (b === i ? 0 : power[b])) / (b - a + 1);
    });
    const context = convolve(input, channels, cycles.context);
    const step = 16, count = samples.length / step, c = context.length / freq.length, d = 4 * step + c;
    const blocks = new Float32Array(count * d);
    const volume = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      const t = (k + 0.5) * step / hop, a = Math.floor(t), b = Math.min(freq.length - 1, a + 1);
      const v = volume[k] = Math.sqrt(mix(rms[a], rms[b], t - a) + 1e-6);
      const o = k * d;
      for (let j = 0; j < step; j++) {
        const i = k * step + j;
        blocks[o + j] = clamp(samples[i] / v, -4, 4);
        blocks[o + step + j] = i ? clamp(2 * (samples[i] - samples[i - 1]) / v, -4, 4) : 0;
        blocks[o + step * 2 + j] = clamp(source[i], -4, 4);
        blocks[o + step * 3 + j] = clamp(noise[i], -4, 4);
      }
      for (let j = 0; j < c; j++) blocks[o + 4 * step + j] = mix(context[a * c + j], context[b * c + j], t - a);
    }
    const body = cycles.body;
    let features = convolve(blocks, d, [body[0]]);
    for (const layer of body.slice(1, -1)) {
      const next = convolve(features, layer.bias.length, [layer]);
      for (let i = 0; i < next.length; i++) next[i] += features[i] * 0.72;
      features = next;
    }
    const patches = convolve(features, features.length / count, [body.at(-1)]);
    const fade = Float32Array.from({ length: step * 2 }, (_, j) => (1 - Math.cos(j * Math.PI / step)) * 0.5);
    for (let k = 0; k < count; k++) {
      const gain = 1.35 * volume[k] * strength;
      for (let j = 0; j < fade.length; j++) {
        const p = k * step + j - step / 2;
        if (p >= 0 && p < samples.length) samples[p] += gain * fade[j] * Math.tanh(patches[k * step * 2 + j]);
      }
    }
  }

  const kernel = s => {
    const radius = Math.round(4 * s);
    const a = Float64Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-0.5 * ((i - radius) / s) ** 2));
    const total = a.reduce((x, y) => x + y);
    return a.map(v => v / total);
  };
  const voicing = kernel(0.85), resonances = kernel(3.65);
  // Keep speaker calibration small. All four characters share the same
  // convolutions, ParticleGANs and playback code.
  const calibrations = new Map();
  function settings(speaker) {
    const key = data.tuning ? speaker : 0;
    if (calibrations.has(key)) return calibrations.get(key);
    const controls = { ...data.performance, ...data.tuning?.[key] };
    const { brightness = 1, depth = 0, smoothing = 2.4, hiss = 1, presence = 0, sibilance = 0 } = controls;
    const slope = hz.map(f => brightness * Math.log2(1 + f / 450) / 8.686
      + depth * Math.exp(-(((f - 390) / 270) ** 2))
      + presence / 8.686 * Math.exp(-(((f - 1900) / 1100) ** 2)));
    const fricative = sibilance && hz.map(f => sibilance / 8.686 * clamp((f - 1500) / 2400, 0, 1));
    const shelf = controls.balance && hz.map(f => clamp((f - 900) / 2400, 0, 1));
    // Separate the level of upper vowel harmonics from the strength of
    // sibilants. Redistribute air and pulse power within each voiced band.
    const treble = controls.voicedTreble && hz.map(f =>
      controls.voicedTreble / 8.686 * clamp((f - 480) / 3800, 0, 1));
    const breathShape = controls.breathTilt && hz.map(f => Math.exp(2 * controls.breathTilt / 8.686
      * (0.52 * Math.exp(-(((f - 2170) / 1050) ** 2)) - Math.exp(-((f / 710) ** 2)))));
    const config = { ...controls, shelf, treble, breathShape, pitch: kernel(smoothing), airOffset: Math.log(hiss), slope, fricative };
    calibrations.set(key, config);
    return config;
  }
  function reflect(i, length) { return i < 0 ? -1 - i : i < length ? i : length * 2 - 1 - i; }
  function smooth(k, x, j, stride, offset, length) {
    let sum = 0;
    for (let p = 0; p < k.length; p++) sum += k[p] * x[offset + stride * reflect(j + p - (k.length >> 1), length)];
    return sum;
  }

  // Overlap 80 ms fragments of measured microprosody. The four linked
  // tracks come from a single ParticleGAN row, keeping the short pitch,
  // volume, spectral tilt and air changes coupled. The same named speaker
  // gets the same rows across lines, games and devices.
  const phonation = data.phonation && !data.phonation.periods && particles(data.phonation);
  const profiles = new Map();
  function fluctuations(x, voiced, freq, speaker) {
    const { gain, mean } = data.phonation;
    const strength = settings(speaker).ripple ?? data.phonation.strength;
    if (!profiles.has(speaker)) profiles.set(speaker, phonation(0, gain.length, speaker));
    const tracks = profiles.get(speaker), length = mean.length / 4, step = length / 2;
    const detail = new Float32Array(2 * voiced.length);
    const note = new Float32Array(voiced.length);
    const weight = Float32Array.from({ length }, (_, i) => Math.sin((i + 0.5) * Math.PI / length));
    const v = new Float32Array(4);
    for (let k = 0; k < voiced.length; k++) {
      const offset = k % step, pair = Math.floor(k / step);
      const left = (pair % gain.length) * mean.length + step + offset;
      const right = ((pair + 1) % gain.length) * mean.length + offset;
      const amount = strength * clamp((voiced[k] - 0.38) / 0.55, 0, 1);
      for (let j = 0; j < 4; j++) {
        v[j] = amount * (weight[step + offset] * tracks[left + j * length]
          + weight[offset] * tracks[right + j * length]);
      }
      note[k] = clamp(v[0], -1, 1);
      x[k * width + 1] += clamp(v[1], -0.13, 0.13);
      detail[k * 2] = clamp(v[2], -0.34, 0.34);
      detail[k * 2 + 1] = clamp(v[3], -0.075, 0.075);
    }
    for (let k = 0; k < freq.length; k++) freq[k] = clamp(freq[k] * 2 ** (note[k] / 12), 70, 360);
    return detail;
  }


  // A steady vowel and a consonant boundary call for different amounts
  // of pulse variation. This tiny regression only sets the gain of the
  // ParticleGAN signals. See scripts/voice/stability.py for its targets.
  const regulator = data.stability?.layers && voiceLayers(data.stability.counts)(data.stability.layers);
  if (regulator) for (const layer of regulator.slice(0, -1)) layer.slope = 0.1;
  const selectRegulator = regulator && sequenceLayers(data.stability, regulator);
  function dynamics(x, count, controls, freq, key) {
    const { weights, bias, center, scale, contourScale } = data.stability;
    const { edges = 0.8, airEdges = 0.4, microPitch = 0.58, edgeLift = 0 } = controls;
    const columns = data.stability.detail ? 40 : 22;
    const input = regulator && new Float32Array(count * columns);
    const drive = new Float32Array(count), level = new Float32Array(count);
    const features = new Float64Array(columns);
    const volume = i => clamp(x[i + 1], -6.5, 0);
    const v = i => clamp(x[i + 2], 0, 1);
    for (let t = 0; t < count; t++) {
      const i = t * width, l = volume(i);
      const ap = k => clamp(x[i + 3 + k], 0, 1);
      features[0] = l;
      features[1] = v(i);
      features[2] = ap(0);
      for (let k = 0; k < 3; k++) features[3 + k] = (ap(2 * k + 1) + ap(2 * k + 2)) / 2;
      for (let k = 0; k < 4; k++) {
        let sum = 0;
        for (let j = 0; j < 16; j++) sum += x[i + 10 + k * 16 + j];
        features[6 + k] = sum / 16 - l;
      }
      let o = 10;
      for (const radius of [2, 6]) {
        const a = Math.max(0, t - radius) * width;
        const b = Math.min(count - 1, t + radius) * width;
        const slope = volume(b) - volume(a), depth = l - 0.5 * (volume(a) + volume(b));
        let flux = 0;
        for (let j = 10; j < width; j++) flux += Math.abs(x[b + j] - x[a + j] - slope);
        features[o++] = slope;
        features[o++] = Math.abs(slope);
        features[o++] = depth;
        features[o++] = Math.abs(depth);
        features[o++] = v(a) + v(b);
        features[o++] = flux / (width - 10);
      }
      if (regulator) {
        if (data.stability.detail) {
          // Match stability.features. Frequency and the pulse samples are
          // withheld from the predictor during both training and playback.
          for (let k = 0; k < 16; k++) {
            const offset = i + 10 + 4 * k;
            features[o++] = (x[offset] + x[offset + 1] + x[offset + 2] + x[offset + 3]) / 4 - l;
          }
          for (const radius of [3, 10]) {
            features[o++] = v(Math.min(count - 1, t + radius) * width) - v(Math.max(0, t - radius) * width);
          }
        }
        for (let k = 0; k < features.length; k++) {
          input[t * columns + k] = clamp((features[k] - center[k]) * scale[k], -5, 5);
        }
        continue;
      }
      let low = bias[0], high = bias[1];
      for (let k = 0; k < features.length; k++) {
        low += weights[k][0] * features[k];
        high += weights[k][1] * features[k];
      }
      drive[t] = Math.exp(clamp(-0.72 * edges * clamp(low, -1.5, 1.5), -1.4, 1.12));
      level[t] = -0.58 * airEdges * clamp(high, -1.5, 1.5) * v(i);
    }
    if (regulator) {
      // Couple the predicted periodicity and the expected pitch residual.
      // Both modulate the same linked row, including during a vowel onset.
      const values = convolve(input, columns, selectRegulator(key));
      const widthOut = contourScale ? 5 : 3;
      const { localPitch = 0, pitchTurn = 0 } = controls;
      for (let t = 0; t < count; t++) {
        const i = widthOut * t;
        if (contourScale && (localPitch || pitchTurn)) {
          // Small shifts correlated with the surrounding phone. This uses
          // the same features as the period regulator, never reference F0.
          const st = values[i + 3] * contourScale[0] * localPitch
            + values[i + 4] * contourScale[1] * pitchTurn;
          freq[t] = clamp(freq[t] * 2 ** (clamp(st, -2.25, 2.25) / 12), 70, 360);
        }
        const low = mix(values[i], -values[i + 2], microPitch);
        drive[t] = Math.exp(clamp(-0.72 * edges * clamp(low, -1.5, 1.5), -1.4, 1.12));
        level[t] = -0.58 * airEdges * clamp(values[i + 1], -1.5, 1.5) * v(t * width);
      }
    }
    if (edgeLift) {
      // Steady vowels and voiced transitions have different pitch scatter.
      // Only scale existing linked ParticleGAN periods where the regulator
      // predicts above-baseline instability, retaining a bounded excursion.
      for (let t = 0; t < count; t++) {
        drive[t] += edgeLift * Math.max(0, drive[t] - 1);
      }
    }
    return { drive, level };
  }

  // Sample the nine states of each phoneme on a 5 ms grid.
  function interpolate(plan, count) {
    const x = new Float32Array(count * width);
    let s = 0, j = 0;
    for (let frame = 0; frame < count; frame++) {
      const now = frame * hop / data.hz;
      if (s + 1 < plan.segments.length && now >= plan.segments[s + 1].times[0]) { s++; j = 0; }
      const { frames, times } = plan.segments[s];
      while (j + 2 < times.length && times[j + 1] < now) j++;
      const ratio = clamp((now - times[j]) / (times[j + 1] - times[j]), 0, 1);
      for (let k = 0; k < width; k++) x[frame * width + k] = mix(frames[j * width + k], frames[(j + 1) * width + k], ratio);
    }
    return x;
  }

  // Recover fast level changes that the acoustic model smooths away.
  // Split the already generated signal at 2650 Hz. The complementary
  // high band keeps the original phase, and both use centred windows.
  let crossover, attackFast, attackSlow;
  function attack(samples, below, above) {
    const ms = 16, count = samples.length / ms;
    if (count < 24) return;
    if (!crossover) {
      const cutoff = 2650 / 8000;
      const taps = Float64Array.from({ length: 33 }, (_, k) => {
        const a = Math.PI * (k - 16);
        return a ? Math.sin(a * cutoff) / a * (0.5 + 0.5 * Math.cos(a / 16)) : cutoff;
      });
      const norm = taps.reduce((x, y) => x + y, 0);
      crossover = taps.map(x => x / norm);
      attackFast = kernel(1.45);
      attackSlow = kernel(5.30);
    }
    const low = new Float64Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      let v = samples[i] * crossover[16];
      for (let k = 1; k < 16; k++) {
        v += ((samples[i - k] || 0) + (samples[i + k] || 0)) * crossover[16 + k];
      }
      low[i] = v;
    }
    const power = new Float64Array(count);
    function envelope(amount, high) {
      if (!amount) return;
      let total = 0;
      for (let i = 0; i < count; i++) {
        let sum = 0;
        for (let j = i * ms; j < (i + 1) * ms; j++) {
          const x = high ? samples[j] - low[j] : low[j];
          sum += x * x;
        }
        power[i] = sum / ms;
        total += power[i];
      }
      const floor = 1e-14 + 0.0015 * total / count;
      const gains = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        const fast = smooth(attackFast, power, i, 1, 0, count);
        const slow = smooth(attackSlow, power, i, 1, 0, count);
        const ratio = 0.5 * Math.log((fast + floor) / (slow + floor));
        gains[i] = Math.exp(amount * clamp(ratio, -0.96, 0.8));
      }
      return gains;
    }
    const a = envelope(below, false), b = envelope(above, true);
    for (let i = 0; i < samples.length; i++) {
      const point = clamp((i + 0.5) / ms - 0.5, 0, count - 1);
      const left = Math.min(count - 2, Math.floor(point)), w = point - left;
      const l = a ? mix(a[left], a[left + 1], w) : 1;
      const h = b ? mix(b[left], b[left + 1], w) : 1;
      samples[i] = low[i] * l + (samples[i] - low[i]) * h;
    }
  }

  // Adjust only the energy and optional phase of each ParticleGAN band.
  // Synthesize the difference so zero gain changes preserve every sample.
  // Analysis and normalized overlap-add match scripts/voice/subband.py.
  const eq = data.subband;
  const eqLayers = eq && voiceLayers(eq.counts)(eq.layers);
  if (eqLayers) for (const layer of eqLayers.slice(0, -1)) layer.slope = 0.1;
  const selectBands = eqLayers && sequenceLayers(eq, eqLayers);
  function shapeBands(samples, timbre, strength, key) {
    const points = 128, step = 40, pad = 44, half = points / 2;
    const rows = samples.length / step, fft = transforms(points);
    let power = 0;
    for (const x of samples) power += x * x;
    const norm = 2 / (points * points * (power / samples.length + 1e-12));
    const window = Float64Array.from({ length: points }, (_, i) => Math.sin(Math.PI * (i + 0.5) / points));
    const { centers, limit, rotation = 0 } = eq;
    const bands = centers.length, outputs = rotation ? 2 * bands : bands;
    const channels = 3 * bands + 3 + timbre.length;
    const spans = new Uint8Array(half + 1), fraction = new Float64Array(half + 1);
    for (let j = 0, b = 0; j <= half; j++) {
      while (b < bands - 2 && j > centers[b + 1]) b++;
      spans[j] = b;
      fraction[j] = clamp((j - centers[b]) / (centers[b + 1] - centers[b]), 0, 1);
    }
    const real = new Float32Array(rows * (half + 1)), imag = new Float32Array(real.length);
    const values = new Float64Array(rows * (bands + 1));
    const x = new Float64Array(points), y = new Float64Array(points);
    for (let t = 0; t < rows; t++) {
      const start = t * step - pad, at = t * (bands + 1);
      for (let i = 0; i < points; i++) x[i] = window[i] * (samples[start + i] || 0);
      y.fill(0);
      fft(x, y, false);
      for (let j = 0; j <= half; j++) {
        const k = t * (half + 1) + j;
        real[k] = x[j]; imag[k] = y[j];
        const energy = (x[j] * x[j] + y[j] * y[j]) * norm * (j === 0 || j === half ? 1 : 2);
        const b = at + spans[j];
        values[b] += energy * (1 - fraction[j]);
        values[b + 1] += energy * fraction[j];
        values[at + bands] += energy;
      }
      for (let b = 0; b <= bands; b++) values[at + b] = 0.5 * Math.log(values[at + b] + 1e-6);
    }
    const input = new Float32Array(rows * channels);
    for (let t = 0; t < rows; t++) {
      const a = Math.max(0, t - 4) * (bands + 1), b = Math.min(rows - 1, t + 4) * (bands + 1);
      const j = t * (bands + 1), o = t * channels;
      const total = values[j + bands];
      for (let k = 0; k < bands; k++) {
        const v = values[j + k];
        input[o + k] = clamp(0.5 * (v + 2.8), -4, 4);
        input[o + bands + k] = clamp(0.6 * (v - total + 1.5), -4, 4);
        input[o + bands * 2 + k] = clamp(v - 0.5 * (values[a + k] + values[b + k]), -4, 4);
      }
      const off = o + 3 * bands;
      input[off] = clamp(0.6 * total, -4, 4);
      input[off + 1] = clamp(total - 0.5 * (values[a + bands] + values[b + bands]), -4, 4);
      input[off + 2] = clamp(0.5 * (values[b + bands] - values[a + bands]), -4, 4);
      for (let k = 0; k < timbre.length; k++) input[off + 3 + k] = clamp(3 * (timbre[k] - 0.25), -4, 4);
    }
    const delta = convolve(input, channels, selectBands(key));
    for (let j = 0; j < delta.length; j++) delta[j] = strength * limit * Math.tanh(delta[j] / limit);
    const sum = new Float32Array(samples.length), weight = new Float32Array(samples.length);
    for (let t = 0; t < rows; t++) {
      const start = t * step - pad;
      for (let j = 0; j <= half; j++) {
        const at = t * outputs + spans[j], k = t * (half + 1) + j;
        const logGain = mix(delta[at], delta[at + 1], fraction[j]);
        if (rotation) {
          const taper = Math.min(j / 2, (half - j) / 3, 1);
          const angle = taper * rotation * mix(delta[at + bands], delta[at + bands + 1], fraction[j]);
          const gain = Math.exp(logGain), c = gain * Math.cos(angle) - 1, s = gain * Math.sin(angle);
          x[j] = c * real[k] - s * imag[k];
          y[j] = s * real[k] + c * imag[k];
        } else {
          const gain = Math.expm1(logGain);
          x[j] = gain * real[k]; y[j] = gain * imag[k];
        }
        if (j && j < half) { x[points - j] = x[j]; y[points - j] = -y[j]; }
      }
      fft(x, y, true);
      for (let i = Math.max(0, -start); i < Math.min(points, samples.length - start); i++) {
        sum[start + i] += window[i] * x[i];
        weight[start + i] += window[i] ** 2;
      }
    }
    for (let i = 0; i < samples.length; i++) samples[i] += sum[i] / weight[i];
  }

  return function render(plan) {
    if (!plan.segments.length) return new Float32Array();
    const controls = settings(plan.speaker);
    const { contrast = 1.8, airiness = 1.17, pitchScale = 1, energy: powerWeight = 0.9,
      onset = 2.8, definition = 0, transition = 0, pitch, slope, airOffset, fricative } = controls;
    const bank = sources(plan.speaker);
    const count = Math.ceil(plan.duration * data.hz / hop);
    const x = interpolate(plan, count);
    const freq = new Float32Array(count), voiced = new Float32Array(count);
    for (let j = 0; j < count; j++) {
      const note = clamp(smooth(pitch, x, j, width, 0, count), -12, 12);
      // Centre the intonation range just under the reference reading pitch.
      freq[j] = clamp(plan.hz * 0.918 * 2 ** (pitchScale * note / 12), 70, 360);
      voiced[j] = clamp(smooth(voicing, x, j, width, 2, count), 0, 1);
    }
    const detail = phonation && fluctuations(x, voiced, freq, plan.speaker);
    const responseShape = data.stability && dynamics(x, count, controls, freq, plan.key);
    const { source, noise } = bank.excite(freq, hop, responseShape?.drive, voiced);
    const delta = post && correction(x, freq, plan.timbre, controls.mix ?? data.render.mix, plan.key);
    const output = new Float32Array(count * hop + n);
    const block = () => new Float64Array(n);
    const re = block(), im = block(), p = block(), a = block();
    const fold = block(), air = block(), bands = block(), ap = block();
    const logamp = block();
    function spectrum(frame, dest) {
      const offset = frame * width + 10;
      // Sharpen changes of spectral shape at 15 ms without accentuating
      // loudness differences. Exclude the edges of long silent passages.
      const prev = Math.max(0, frame - 3) * width;
      const next = Math.min(count - 1, frame + 3) * width;
      const motion = transition * clamp((x[offset - 9] + 6) / 2, 0, 1);
      for (let k = 0; k < data.frequencies; k++) {
        let v = x[offset + k];
        if (definition) {
          const a = Math.max(0, frame - 2) * width, b = Math.min(count - 1, frame + 2) * width;
          const diff = v - 0.5 * (x[a + 10 + k] + x[b + 10 + k]);
          v += definition * clamp(diff, -0.5, 0.5);
        }
        if (motion) {
          const a = x[prev + 10 + k] - x[prev + 1], b = x[next + 10 + k] - x[next + 1];
          const delta = x[offset + k] - x[offset - 9] - 0.5 * (a + b);
          v += motion * clamp(delta, -0.65, 0.65);
        }
        // Recover vowel contrast lost to different formant positions across readers.
        bands[k] = v + contrast * (x[offset + k] - smooth(resonances, x, k, 1, offset, data.frequencies));
      }
      let power = 0;
      for (let j = 0; j < bins; j++) {
        const u = logGrid[j], i = Math.floor(u);
        dest[j] = mix(bands[i], bands[i + 1], u - i);
        power += Math.exp(2 * dest[j]);
      }
      const level = x[offset - 9] - 0.5 * clamp(Math.log(power / bins), -20, 7);
      const gain = clamp(powerWeight * level, -3, 2) - 1.2 * voiced[frame] / 8.686;
      for (let j = 0; j < bins; j++) dest[j] += gain + slope[j];
      if (controls.treble) {
        for (let j = 0; j < bins; j++) dest[j] += voiced[frame] * controls.treble[j];
      }
      if (fricative) {
        const air = 1 - voiced[frame];
        for (let j = 0; j < bins; j++) dest[j] += air * fricative[j];
      }
      // Ease a bright hiss only when the incoming air is treble-heavy.
      // Keep low-frequency stops and voiced vowels at their original level.
      if (controls.shelf && voiced[frame] < 0.65) {
        let lo = 0, hi = 0;
        for (let j = 3; j < 32; j++) lo += Math.exp(2 * dest[j]);
        for (let j = 100; j < 232; j++) hi += Math.exp(2 * dest[j]);
        const slope = 0.5 * Math.log((hi / 132 + 1e-8) / (lo / 29 + 1e-8));
        const amount = controls.balance * (1 - voiced[frame] / 0.65) * clamp(0.55 * (slope - 0.35), 0, 1.2);
        if (amount > 0) {
          for (let j = 3; j < bins; j++) dest[j] += amount * (0.61 - controls.shelf[j]);
        }
      }
      if (detail) {
        const tilt = detail[frame * 2];
        for (let j = 0; j < bins; j++) dest[j] += tilt * clamp((hz[j] - 850) / 2650, -0.25, 1);
      }
      dest[0] = -11;
      dest[1] -= 1.2;
      dest[2] -= 0.55;
    }
    for (let frame = 0; frame < count; frame++) {
      const start = frame * hop;
      // The interpolation already smooths the path between states. A second
      // temporal blur here smears the brief release of a stop consonant.
      spectrum(frame, logamp);
      const v = voiced[frame], periodic = clamp((v - 0.32) * onset, 0, 1);
      for (let k = 0; k < 7; k++) ap[k] = clamp((x[frame * width + k + 3] - 1 + v) / Math.max(v, 0.01), 0.008, 0.99);
      if (detail) {
        const breath = detail[frame * 2 + 1];
        for (let j = 2; j < 7; j++) ap[j] = clamp(ap[j] + breath * (j === 2 ? 0.2 : 1), 0.008, 0.99);
      }
      for (let j = 0; j < bins; j++) {
        const u = apGrid[j], i = Math.floor(u);
        let ratio = periodic * (1 - clamp(airiness * mix(ap[i], ap[i + 1], u - i), 0, 1) ** 2);
        if (controls.breathShape) ratio /= ratio + (1 - ratio) * controls.breathShape[j];
        const other = (n - j) % n;
        // Learn the strengths of the voiced source and the turbulent air separately.
        let periodicGain = 0, airGain = 0;
        if (delta) {
          const k = Math.min(size - 2, Math.floor(response[j])), f = response[j] - k;
          const p = frame * outputs + k, q = p + size;
          periodicGain = mix(delta[p], delta[p + 1], f);
          airGain = mix(delta[q], delta[q + 1], f);
        }
        re[j] = re[other] = logamp[j] + 0.5 * Math.log(Math.max(1e-5, ratio)) - bank.fold[j] + periodicGain;
        im[j] = im[other] = logamp[j] + 0.5 * Math.log(Math.max(1e-5, 1 - ratio)) - bank.air[j] + airGain + airOffset + (responseShape?.level[frame] || 0);
        fold[j] = Math.exp(re[j]);
        air[j] = Math.exp(im[j]);
      }

      // Pack both real cepstra into one complex FFT. Keeping the causal
      // half gives the phase delay for each of the two filter magnitudes.
      fft(re, im, true);
      for (let j = 1; j < n / 2; j++) { re[j] *= 2; im[j] *= 2; }
      re.fill(0, bins);
      im.fill(0, bins);
      fft(re, im);
      p.fill(0);
      a.fill(0);
      for (let j = 0; j < 2 * hop; j++) {
        const t = start + j - hop;
        if (t >= 0) { p[j] = source[t] * window[j]; a[j] = noise[t] * window[j]; }
      }
      fft(p, a);
      for (let j = 0; j < bins; j++) {
        const k = (n - j) % n;
        let phase = 0.5 * (im[j] - im[k]);
        const breath = 0.5 * (re[k] - re[j]);
        if (phaseBands) {
          const b = Math.min(phaseBands - 2, Math.floor(phaseGrid[j]));
          const idx = frame * outputs + size * 2 + b;
          phase += taper[j] * mix(delta[idx], delta[idx + 1], phaseGrid[j] - b);
        }
        const pr = 0.5 * (p[j] + p[k]) * fold[j], pi = 0.5 * (a[j] - a[k]) * fold[j];
        const ar = 0.5 * (a[j] + a[k]) * air[j], ai = 0.5 * (p[k] - p[j]) * air[j];
        const cp = Math.cos(phase), sp = Math.sin(phase), ca = Math.cos(breath), sa = Math.sin(breath);
        re[j] = re[k] = cp * pr - sp * pi + ca * ar - sa * ai;
        im[j] = sp * pr + cp * pi + sa * ar + ca * ai;
        im[k] = -im[j];
      }
      fft(re, im, true);
      // Centre the learned short response before overlap-add.
      for (let j = 0; j < n; j++) output[start + j] += re[(j + n - delay) & (n - 1)];
    }
    const samples = output.subarray(hop + delay, hop + delay + count * hop);
    if (cycles) texture(samples, x, freq, plan.timbre, source, noise);
    if (controls.lowAttack || controls.highAttack) attack(samples, controls.lowAttack, controls.highAttack);
    if (eq && controls.equalization !== 0) shapeBands(samples, plan.timbre, controls.equalization ?? 1, plan.key);
    let energy = 0;
    for (let j = 0; j < samples.length; j++) energy += samples[j] * samples[j];
    const gain = 0.109 / Math.max(0.0001, Math.sqrt(energy / samples.length));
    for (let j = 0; j < samples.length; j++) samples[j] = Math.tanh(samples[j] * gain);
    return samples;
  };
}
