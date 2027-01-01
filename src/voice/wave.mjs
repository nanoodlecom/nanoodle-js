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
  const slope = hz.map(f => Math.log2(1 + f / 450) / 8.686);
  const kernel = s => {
    const radius = Math.round(4 * s);
    const a = Float64Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-0.5 * ((i - radius) / s) ** 2));
    const total = a.reduce((x, y) => x + y);
    return a.map(v => v / total);
  };
  const pitch = kernel(2.4), voicing = kernel(0.85), resonances = kernel(3.65);
  function reflect(i, length) { return i < 0 ? -1 - i : i < length ? i : length * 2 - 1 - i; }
  function smooth(k, x, j, stride, offset, length) {
    let sum = 0;
    for (let p = 0; p < k.length; p++) sum += k[p] * x[offset + stride * reflect(j + p - (k.length >> 1), length)];
    return sum;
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

  return function render(plan) {
    if (!plan.segments.length) return new Float32Array();
    const bank = sources(plan.speaker);
    const count = Math.ceil(plan.duration * data.hz / hop);
    const x = interpolate(plan, count);
    const freq = new Float32Array(count), voiced = new Float32Array(count);
    for (let j = 0; j < count; j++) {
      const note = clamp(smooth(pitch, x, j, width, 0, count), -12, 12);
      // Centre the intonation range just under the reference reading pitch.
      freq[j] = clamp(plan.hz * 0.918 * 2 ** (note / 12), 70, 360);
      voiced[j] = clamp(smooth(voicing, x, j, width, 2, count), 0, 1);
    }
    const { source, noise } = bank.excite(freq, hop);
    const output = new Float32Array(count * hop + n);
    const block = () => new Float64Array(n);
    const re = block(), im = block(), p = block(), a = block();
    const fold = block(), air = block(), bands = block(), ap = block();
    const logamp = block();
    function spectrum(frame, dest) {
      const offset = frame * width + 10;
      for (let k = 0; k < data.frequencies; k++) {
        const v = x[offset + k];
        // Recover vowel contrast lost to different formant positions across readers.
        bands[k] = v + 1.8 * (v - smooth(resonances, x, k, 1, offset, data.frequencies));
      }
      let power = 0;
      for (let j = 0; j < bins; j++) {
        const u = logGrid[j], i = Math.floor(u);
        dest[j] = mix(bands[i], bands[i + 1], u - i);
        power += Math.exp(2 * dest[j]);
      }
      const level = x[offset - 9] - 0.5 * clamp(Math.log(power / bins), -20, 7);
      const gain = clamp(0.9 * level, -3, 2) - 1.2 * voiced[frame] / 8.686;
      for (let j = 0; j < bins; j++) dest[j] += gain + slope[j];
      dest[0] = -11;
      dest[1] -= 1.2;
      dest[2] -= 0.55;
    }
    for (let frame = 0; frame < count; frame++) {
      const start = frame * hop;
      // The interpolation already smooths the path between states. A second
      // temporal blur here smears the brief release of a stop consonant.
      spectrum(frame, logamp);
      const v = voiced[frame], periodic = clamp((v - 0.32) * 2.8, 0, 1);
      for (let k = 0; k < 7; k++) ap[k] = clamp((x[frame * width + k + 3] - 1 + v) / Math.max(v, 0.01), 0.008, 0.99);
      for (let j = 0; j < bins; j++) {
        const u = apGrid[j], i = Math.floor(u);
        const ratio = periodic * (1 - clamp(1.17 * mix(ap[i], ap[i + 1], u - i), 0, 1) ** 2);
        const other = (n - j) % n;
        re[j] = re[other] = logamp[j] + 0.5 * Math.log(Math.max(1e-5, ratio)) - bank.fold[j];
        im[j] = im[other] = logamp[j] + 0.5 * Math.log(Math.max(1e-5, 1 - ratio)) - bank.air[j];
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
        const phase = 0.5 * (im[j] - im[k]), breath = 0.5 * (re[k] - re[j]);
        const pr = 0.5 * (p[j] + p[k]) * fold[j], pi = 0.5 * (a[j] - a[k]) * fold[j];
        const ar = 0.5 * (a[j] + a[k]) * air[j], ai = 0.5 * (p[k] - p[j]) * air[j];
        const cp = Math.cos(phase), sp = Math.sin(phase), ca = Math.cos(breath), sa = Math.sin(breath);
        re[j] = re[k] = cp * pr - sp * pi + ca * ar - sa * ai;
        im[j] = sp * pr + cp * pi + sa * ar + ca * ai;
        im[k] = -im[j];
      }
      fft(re, im, true);
      for (let j = 0; j < n; j++) output[start + j] += re[j];
    }
    const samples = output.subarray(hop, hop + count * hop);
    let energy = 0;
    for (let j = 0; j < samples.length; j++) energy += samples[j] * samples[j];
    const gain = 0.109 / Math.max(0.0001, Math.sqrt(energy / samples.length));
    for (let j = 0; j < samples.length; j++) samples[j] = Math.tanh(samples[j] * gain);
    return samples;
  };
}
