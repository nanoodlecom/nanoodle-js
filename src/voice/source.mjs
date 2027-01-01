import { particles, pulseBank } from "./network.mjs";

/** Power-of-two, in-place complex FFT. The pair of excitations shares one transform. */
export function transforms(n) {
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  const rev = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    rev[i] = (rev[i >> 1] >> 1) | ((i & 1) * (n >> 1));
    if (i < n / 2) {
      cos[i] = Math.cos(i * 2 * Math.PI / n);
      sin[i] = Math.sin(i * 2 * Math.PI / n);
    }
  }
  return (r, im, inverse = false) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const a = r[i], b = im[i];
        r[i] = r[j]; r[j] = a;
        im[i] = im[j]; im[j] = b;
      }
    }
    for (let half = 1; half < n; half *= 2) {
      const step = n / (half * 2);
      for (let start = 0; start < n; start += half * 2) {
        for (let j = 0, index = 0; j < half; j++, index += step) {
          const p = start + j, q = p + half;
          const c = cos[index], s = inverse ? sin[index] : -sin[index];
          const a = c * r[q] - s * im[q], b = s * r[q] + c * im[q];
          r[q] = r[p] - a; im[q] = im[p] - b;
          r[p] += a; im[p] += b;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { r[i] /= n; im[i] /= n; }
  };
}

/** Learn a family of short vocal-fold pulses and frication grains. At playback
 * use a stable fold profile with small cycle-to-cycle changes. Compensate only
 * the mean spectral colour of each bank, measured from the generated signals. */
export function voiceSources(data, fft, n, bank = pulseBank(data)) {
  const airFor = particles(data.fricatives);
  const banks = new Map();
  function normalize(wave, length) {
    let power = 0;
    for (const v of wave) power += v * v;
    const gain = Math.sqrt(length / Math.max(1e-10, power));
    for (let i = 0; i < wave.length; i++) wave[i] *= gain;
  }
  function average(waves, count) {
    const mean = new Float64Array(waves[0].length);
    for (let i = 0; i < count; i++) for (let j = 0; j < mean.length; j++) mean[j] += waves[i][j] / count;
    return mean;
  }
  function colour(waves, length, floor) {
    // Average autocorrelation is cheaper to transform than hundreds of spectra.
    const power = new Float64Array(n);
    for (const wave of waves) {
      for (let i = 0; i < wave.length; i++) {
        const v = wave[i];
        for (let j = i; j < wave.length; j++) power[j - i] += v * wave[j];
      }
    }
    for (let i = 1; i < waves[0].length; i++) power[n - i] = power[i];
    fft(power, new Float64Array(n));
    return power.slice(0, n / 2 + 1).map(x =>
      Math.log(Math.max(floor, Math.min(3, Math.sqrt(Math.max(0, x / (length * waves.length)))))));
  }
  function create(speaker) {
    const pulses = bank(speaker).waves.map(wave => wave.slice());
    const { gain, mean: center } = data.fricatives;
    const air = airFor(0, gain.length, speaker), size = center.length;
    const breath = gain.map((_, i) => air.subarray(i * size, (i + 1) * size));
    for (const p of pulses) normalize(p, 1);
    const mean = average(pulses, 96), profile = pulses[2].slice();
    for (const p of pulses) {
      for (let j = 0; j < p.length; j++) {
        const body = mean[j] + (profile[j] - mean[j]) * 0.05;
        p[j] = body + (p[j] - body) * 0.018;
      }
      normalize(p, 1);
    }
    const bias = average(breath, breath.length);
    for (const grain of breath) {
      for (let j = 0; j < grain.length; j++) grain[j] -= bias[j];
      normalize(grain, grain.length);
    }

    function excite(hz, hop) {
      const source = new Float32Array((hz.length + 4) * hop);
      let phase = 0, next = 0;
      for (let i = 0; i < source.length; i++) {
        const frame = Math.min(hz.length - 1, Math.floor(i / hop));
        const f = hz[frame] + (hz[Math.min(frame + 1, hz.length - 1)] - hz[frame]) * (i % hop) / hop;
        phase += f / data.hz;
        if (phase < 1) continue;
        phase--;
        const pulse = pulses[next++ % pulses.length], gain = Math.sqrt(data.hz / f);
        const offset = i - 20, part = phase * data.hz / f;
        if (offset < 0 || offset + pulse.length >= source.length) continue;
        for (let j = 0; j < pulse.length; j++) {
          const a = pulse[j] * gain;
          source[offset + j] += a * part;
          source[offset + j + 1] += a * (1 - part);
        }
      }
      // A fixed traversal of learned rows. A different stride on each pass
      // avoids a repeating loop of breath on longer lines.
      const noise = new Float32Array(source.length);
      for (let i = 0, pos = 0; pos < noise.length; i++, pos += breath[0].length) {
        const stride = 73 + 2 * Math.floor(i / breath.length);
        const grain = breath[(stride * i) % breath.length];
        noise.set(grain.subarray(0, noise.length - pos), pos);
      }
      return { source, noise };
    }
    return { excite, fold: colour(pulses, 1, 0.28), air: colour(breath, breath[0].length, 0.35) };
  }
  // Only retain generated grains for the profiles that actually spoke.
  return speaker => {
    if (!banks.has(speaker)) banks.set(speaker, create(speaker));
    return banks.get(speaker);
  };
}
