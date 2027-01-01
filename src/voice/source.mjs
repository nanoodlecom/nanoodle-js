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
  const periodic = data.phonation?.periods && particles(data.phonation);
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
    const controls = { ...data.performance, ...data.tuning?.[speaker] };
    const variation = controls.variation ?? 0.018;
    const mean = average(pulses, 96), profile = pulses[2].slice();
    for (const p of pulses) {
      for (let j = 0; j < p.length; j++) {
        const body = mean[j] + (profile[j] - mean[j]) * 0.05;
        p[j] = body + (p[j] - body) * variation;
      }
      normalize(p, 1);
    }
    const bias = average(breath, breath.length);
    for (const grain of breath) {
      for (let j = 0; j < grain.length; j++) grain[j] -= bias[j];
      normalize(grain, grain.length);
    }

    // Generated air grains have more energy near the middle. Concatenation
    // leaves a 250 Hz fluctuation even with a constant spectral envelope.
    // Taper adjacent grains and equalize the expected power of each position
    // inside a hop using this character's generated bank alone.
    const overlap = Math.round((controls.grainOverlap ?? 0) * size / 2);
    const step = size - overlap;
    if (overlap) {
      const window = Float64Array.from({ length: size }, (_, j) => {
        const edge = Math.min(j, size - 1 - j);
        return edge >= overlap ? 1 : Math.sin((edge + 0.5) * Math.PI / (2 * overlap));
      });
      const power = new Float64Array(step);
      for (const grain of breath) {
        for (let j = 0; j < size; j++) power[j % step] += (grain[j] * window[j]) ** 2;
      }
      for (let j = 0; j < size; j++) {
        window[j] *= Math.sqrt(breath.length / Math.max(1e-7, power[j % step]));
      }
      for (const grain of breath) {
        for (let j = 0; j < size; j++) grain[j] *= window[j];
      }
    }

    // In this variant one row describes twelve adjacent vocal-fold cycles.
    // Crossfade neighboring rows by half their length. A single conditional
    // ParticleGAN supplies linked timing, amplitude, tilt and turbulent energy.
    const stride = data.phonation?.periods || 0;
    const rows = data.phonation?.gain.length || 0;
    const tracks = periodic && periodic(0, rows, speaker);
    const { ripple = data.phonation?.strength, shimmer = 0.6, tiltMotion = 0.6,
      turbulence = 0.33, cycleBlend = 0, interpolation = 0, timingTone = 0 } = controls;
    const radius = 8;
    function delay(taps, part) {
      let sum = 0;
      for (let k = 0; k < taps.length; k++) {
        const t = Math.PI * (k - radius + part);
        taps[k] = Math.abs(t) < 1e-10 ? 1 : radius * Math.sin(t) * Math.sin(t / radius) / (t * t);
        sum += taps[k];
      }
      for (let k = 0; k < taps.length; k++) taps[k] *= interpolation / sum;
      taps[radius - 1] += (1 - interpolation) * part;
      taps[radius] += (1 - interpolation) * (1 - part);
      return taps;
    }
    const fold = colour(pulses, 1, 0.28);
    if (interpolation && timingTone) {
      // Keep the long-term colour seen by the renderer during training.
      // Mean power of a uniformly shifted two-tap delay is (2 + cos(w)) / 3.
      const delays = Array.from({ length: 32 }, (_, i) =>
        delay(new Float64Array(2 * radius), (i + 0.5) / 32));
      const response = colour(delays, 1, 0.01);
      for (let j = 0; j < fold.length; j++) {
        const linear = 0.5 * Math.log((2 + Math.cos(2 * Math.PI * j / n)) / 3);
        fold[j] += timingTone * (response[j] - linear);
      }
    }
    function track(index, channel, limit) {
      const step = stride / 2, row = Math.floor(index / step), pos = index % step;
      const phi = (pos + 0.5) * Math.PI / stride;
      const a = (row % rows) * stride * 4 + channel * stride + pos + step;
      const b = ((row + 1) % rows) * stride * 4 + channel * stride + pos;
      return Math.min(limit, Math.max(-limit, Math.cos(phi) * tracks[a] + Math.sin(phi) * tracks[b]));
    }
    const { breathPulse = 0, breathPhase = 0 } = controls;
    function excite(hz, hop, drive, voiced) {
      const source = new Float32Array((hz.length + 4) * hop);
      let phase = 0, next = 0;
      const period = (row, frame) => {
        let value = track(row, 0, 0.75);
        if (cycleBlend) {
          // Allow changes in one PG period to contribute to its neighbours.
          // Scale a triangular window to preserve the power of independent
          // fluctuations. Neighbours use the same track, including at wrap.
          const k = row + stride / 2 * rows;
          const smooth = (track(k - 2, 0, 0.75) + 2 * track(k - 1, 0, 0.75) + 3 * value
            + 2 * track(k + 1, 0, 0.75) + track(k + 2, 0, 0.75)) / Math.sqrt(19);
          value += cycleBlend * (smooth - value);
        }
        return 2 ** (value * ripple * (drive ? drive[frame] : 1) / 12);
      };
      const taps = interpolation && new Float64Array(radius * 2);
      let ratio = tracks ? period(0, 0) : 1;
      const pulsed = breathPulse && voiced;
      const puff = (tracks || pulsed) && new Float32Array(source.length);
      let airGain = 1, target = 1;
      for (let i = 0; i < source.length; i++) {
        const frame = Math.min(hz.length - 1, Math.floor(i / hop));
        const f = hz[frame] + (hz[Math.min(frame + 1, hz.length - 1)] - hz[frame]) * (i % hop) / hop;
        if (puff) {
          airGain += (target - airGain) * 0.046;
          puff[i] = airGain;
          if (pulsed) {
            // Gate only the generated air during a voiced sound. Follow
            // the actual changing phase, including the ParticleGAN jitter.
            // The two cosines have zero mean and mean square 1/2 each.
            const j = Math.min(frame + 1, hz.length - 1);
            const v = voiced[frame] + (voiced[j] - voiced[frame]) * (i % hop) / hop;
            const amount = breathPulse * Math.max(0, Math.min(1, (v - 0.32) * 1.72));
            const edge = 0.32 * amount * amount;
            const c = Math.cos(2 * Math.PI * (phase - breathPhase));
            puff[i] *= (1 + amount * c + edge * (2 * c * c - 1))
              / Math.sqrt(1 + (amount * amount + edge * edge) / 2);
          }
        }
        phase += f * ratio / data.hz;
        if (phase < 1) continue;
        phase--;
        const offset = i - 20, part = phase * data.hz / (f * ratio);
        const pulse = pulses[next % pulses.length];
        let gain = Math.sqrt(data.hz / f), tilt = 0;
        if (tracks) {
          gain *= Math.exp(track(next, 1, 0.24) * shimmer);
          tilt = Math.expm1(track(next, 2, 0.24) * tiltMotion) * 0.5;
          target = Math.exp(track(next, 3, 0.65) * turbulence);
          ratio = period(next + 1, frame);
        }
        next++;
        if (offset < 0 || offset + pulse.length >= source.length) continue;
        if (taps && offset >= radius - 1 && offset + pulse.length + radius <= source.length) {
          // Linear fractional delay attenuates a different amount of treble
          // at every pulse. Use a short windowed sinc for sub-sample timing.
          delay(taps, part);
          for (let j = 0; j < pulse.length; j++) {
            const a = (pulse[j] + tilt * (pulse[j] - (j ? pulse[j - 1] : 0))) * gain;
            for (let k = 0; k < taps.length; k++) source[offset + j + k + 1 - radius] += a * taps[k];
          }
        } else for (let j = 0; j < pulse.length; j++) {
          const a = (pulse[j] + tilt * (pulse[j] - (j ? pulse[j - 1] : 0))) * gain;
          source[offset + j] += a * part;
          source[offset + j + 1] += a * (1 - part);
        }
      }
      // A fixed traversal of learned rows. A different stride on each pass
      // avoids a repeating loop of breath on longer lines.
      const noise = new Float32Array(source.length);
      for (let i = 0, pos = -overlap; pos < noise.length; i++, pos += step) {
        const stride = 73 + 2 * Math.floor(i / breath.length);
        const grain = breath[(stride * i) % breath.length];
        if (!overlap) noise.set(grain.subarray(0, noise.length - pos), pos);
        else {
          const end = Math.min(size, noise.length - pos);
          for (let j = Math.max(0, -pos); j < end; j++) noise[pos + j] += grain[j];
        }
      }
      if (puff) for (let i = 0; i < noise.length; i++) noise[i] *= puff[i];
      return { source, noise };
    }
    return { excite, fold, air: colour(breath, step, 0.35) };
  }
  // Only retain generated grains for the profiles that actually spoke.
  return speaker => {
    if (!banks.has(speaker)) banks.set(speaker, create(speaker));
    return banks.get(speaker);
  };
}
