import { base64ToBytes } from "../data-url.mjs";
import { convolve, decodeLayers } from "../face/temporal.mjs";

/** The exported served generator, including the learned latent table. Take
 * indices address real prior rows. No random seed or sampled waveform. */
export function particles(data) {
  const { prior, z, gain, layers, mean, scale } = data;
  const codes = base64ToBytes(prior);
  const q = new Int8Array(codes.buffer, codes.byteOffset, codes.length);
  const nets = voiceLayers(data.counts)(layers);
  for (const layer of nets.slice(0, -1)) layer.slope = 0.2;
  // A speaker is a one-hot label after z, never part of the particle table.
  const columns = nets[0].w.length / nets[0].bias.length;
  // Delivery has one additional categorical input. Its HNDL projection
  // expands the first layer of the ParticleGAN once, when the voice loads.
  // Natural is the reference class with an all-zero residual.
  const cue = data.direction;
  const dims = cue?.width ?? 0;
  const width = columns + dims;
  function matrix([scale, blob]) {
    if (!Number.isFinite(scale) || scale <= 0) throw new Error("Invalid voice delivery scale.");
    const bytes = base64ToBytes(blob);
    const values = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length);
    return Float32Array.from(values, x => scale * x);
  }
  function project(w, x) {
    const a = new Float32Array(w.length / x.length);
    for (let i = 0, k = 0; i < a.length; i++) {
      let sum = 0;
      for (const v of x) sum += w[k++] * v;
      a[i] = sum;
    }
    return a;
  }
  let features;
  if (cue) {
    const { input, gate, up, down, out } = Object.fromEntries(
      ["input", "gate", "up", "down", "out"].map(k => [k, matrix(cue[k])]),
    );
    const first = nets[0], rows = first.bias.length;
    if (first.width !== 1 || !Number.isInteger(dims) || dims <= 0 ||
        cue.labels.join(",") !== "natural,upbeat,gentle" ||
        input.length !== (columns + cue.labels.length) * dims || out.length !== rows * dims ||
        !gate.length || gate.length % dims || gate.length !== up.length || gate.length !== down.length) {
      throw new Error("Invalid voice delivery dimensions.");
    }
    const expanded = new Float32Array(rows * width);
    for (let i = 0; i < rows; i++) {
      expanded.set(first.w.subarray(i * columns, (i + 1) * columns), i * width);
      expanded.set(out.subarray(i * dims, (i + 1) * dims), i * width + columns);
    }
    first.w = expanded;
    const silu = t => t / (1 + Math.exp(-t));
    features = (particle, speaker, label) => {
      const x = new Float32Array(columns + cue.labels.length);
      x.set(particle);
      x[z + speaker] = x[columns + label] = 1;
      const h = project(input, x);
      const norm = Math.sqrt(1e-6 + h.reduce((s, v) => s + v * v, 0) / h.length);
      for (let i = 0; i < h.length; i++) h[i] /= norm;
      const a = project(gate, h), b = project(up, h);
      for (let i = 0; i < a.length; i++) a[i] = silu(a[i]) * b[i];
      return project(down, a);
    };
  }
  function sample(start = 0, count = gain.length, speaker = 0, label = 0) {
    const x = new Float32Array(count * width);
    for (let i = 0; i < count; i++) {
      const row = start + i, offset = i * width;
      for (let j = 0; j < z; j++) x[offset + j] = q[row * z + j] * gain[row];
      x[offset + z + speaker] = data.condition;
      if (features && label > 0) {
        x.set(features(x.subarray(offset, offset + z), speaker, label), offset + columns);
      }
    }
    const y = convolve(x, width, nets);
    for (let i = 0; i < y.length; i++) y[i] = mean[i % mean.length] + y[i] * scale[i % mean.length];
    return y;
  }
  return sample;
}

/** Fit the voice to the pulses the game actually hears. A radial basis
 * regression trained on groups of real pulses supplies continuous filter
 * coefficients and a reference pitch. It sees no name or class ID. */
export function pulseProfile(readout, waves) {
  const mean = new Float64Array(waves[0].length);
  for (const wave of waves) {
    let power = 0;
    for (const v of wave) power += v * v;
    const scale = 1 / (Math.sqrt(Math.max(power, 1e-16)) * waves.length);
    for (let i = 0; i < mean.length; i++) mean[i] += wave[i] * scale;
  }
  const distances = readout.centers.map(center => {
    let d = 0;
    for (let i = 0; i < mean.length; i++) d += (mean[i] - center[i]) ** 2;
    return d;
  });
  const closest = Math.min(...distances);
  const masses = distances.map(d => Math.exp((closest - d) / readout.width));
  const total = masses.reduce((a, b) => a + b, 0);
  const [hz, ...timbre] = readout.head[0].map((_, column) =>
    masses.reduce((sum, m, i) => sum + m * readout.head[i][column], 0) / total);
  return { hz, timbre };
}

/** Share one pulse generator between the planner and the waveform filter.
 * A character never needs a new identity when its delivery or line changes. */
export function pulseBank(data) {
  const net = data.pulses, infer = particles(net), cache = new Map();
  return speaker => {
    if (!cache.has(speaker)) {
      const block = infer(0, net.gain.length, speaker);
      const size = net.mean.length;
      const waves = net.gain.map((_, i) => block.subarray(i * size, (i + 1) * size));
      cache.set(speaker, { waves, ...pulseProfile(data.readout, waves) });
    }
    return cache.get(speaker);
  };
}

export function voiceLayers(counts) {
  // Optional lossless byte rANS. Only the storage format changes. Build
  // the table once, then unpack one int8 layer at a time on first use.
  const starts = new Uint16Array(256);
  const lookup = counts && new Uint8Array(4096);
  if (counts) {
    if (counts.length !== 256) throw new Error("Invalid voice filter table.");
    let total = 0;
    for (let i = 0; i < 256; i++) {
      if (!Number.isInteger(counts[i]) || counts[i] < 0) throw new Error("Invalid voice filter frequency.");
      starts[i] = total;
      lookup.fill(i, total, total + counts[i]);
      total += counts[i];
    }
    if (total !== 4096) throw new Error("Invalid voice filter frequencies.");
  }
  function unpack([width, dilation, scale, bias, [length, encoded]]) {
    const src = base64ToBytes(encoded);
    if (!Number.isInteger(length) || length < 1 || length > 4194304 || src.length < 4) {
      throw new Error("Invalid voice filter length.");
    }
    const bytes = new Uint8Array(length);
    let state = new DataView(src.buffer, src.byteOffset, src.byteLength).getUint32(0);
    let pos = 4;
    for (let i = 0; i < length; i++) {
      const slot = state & 4095, symbol = lookup[slot];
      bytes[i] = symbol;
      state = (state >>> 12) * counts[symbol] + slot - starts[symbol];
      while (state < 8388608) {
        if (pos === src.length) throw new Error("Truncated voice filter.");
        state = (state << 8) | src[pos++];
      }
    }
    if (pos !== src.length || state !== 8388608) throw new Error("Invalid voice filter.");
    return [width, dilation, scale, bias, bytes];
  }
  return layers => decodeLayers(counts ? layers.map(unpack) : layers);
}

/** Address the learned table by spelling or line. A new take advances
 * the line selection while an unfamiliar word keeps its pronunciation. */
export function voiceKey(text, take = 0) {
  let key = 0;
  for (let i = 0; i < text.length; i++) key = Math.imul(key, 31) + text.charCodeAt(i);
  return (key + take) >>> 0;
}

/** One projected ParticleGAN vector for every frame. The projection is
 * constant over time, so add it to the first bias once per selected row.
 * Never mutate a shared decoder, even when voices speak concurrently. */
export function sequenceLayers(data, layers) {
  if (!data.latent) return () => layers; // earlier checkpoints used by the training tools
  const { z, prior, gain, lift, scale } = data.latent;
  const bytes = value => {
    const raw = base64ToBytes(value);
    return new Int8Array(raw.buffer, raw.byteOffset, raw.length);
  };
  const codes = bytes(prior), projection = bytes(lift);
  const first = layers[0], size = first.bias.length, rows = codes.length / z;
  if (!Number.isInteger(z) || z < 1 || !Number.isInteger(rows) || rows < 2 || projection.length !== size * z ||
      !(gain > 0 && scale > 0 && Number.isFinite(gain * scale))) throw new Error("Invalid voice particles.");
  const cache = new Map();
  return (key = 0) => {
    const row = key % rows;
    if (!cache.has(row)) {
      const bias = new Float64Array(size);
      for (let i = 0; i < size; i++) {
        let dot = 0;
        for (let j = 0; j < z; j++) dot += codes[row * z + j] * projection[i * z + j];
        bias[i] = first.bias[i] + dot * gain * scale;
      }
      cache.set(row, [{ ...first, bias }, ...layers.slice(1)]);
    }
    return cache.get(row);
  };
}

/** The acoustic ParticleGAN predicts durations, voicing and
 * resonances for a sequence of phones, conditioned on ParticleGAN delivery.
 * The two excitation generators supply all waveform energy. */
export function articulator(data) {
  const read = voiceLayers(data.counts);
  const hidden = layers => read(layers).map(layer => ({ ...layer, slope: 0 }));
  const encoder = hidden(data.encoder), head = read([data.head]);
  const select = sequenceLayers(data, encoder);
  const channels = encoder.at(-1).bias.length;
  const duration = read([data.time]);
  const [expand, ...decoder] = hidden([data.expand, ...data.decoder]);
  const fine = data.fine && read(data.fine);
  if (fine) for (const layer of fine.slice(0, -1)) layer.slope = 0;
  const { mean, scale } = data, width = mean.length - 1;
  return (features, size, emphasis, key) => {
    const layers = select(key);
    const local = data.shortcut && convolve(features, size, [layers[0]]);
    const input = local ? convolve(local, channels, layers.slice(1)) : convolve(features, size, layers);
    const count = features.length / size;
    const stride = 1 + width * 9;
    // Each phone expands to three anchors, each predicting three consecutive frames.
    const times = convolve(input, channels, duration);
    let expanded = input, columns = channels;
    if (data.guided) {
      // Carry the phone label into the spectral decoder. Supply the length,
      // pitch and level anchors after the actor has chosen how to say it.
      columns = expand.w.length / expand.bias.length;
      const phones = columns - channels - 7;
      expanded = new Float32Array(count * columns);
      for (let t = 0; t < count; t++) {
        const begin = t * columns, j = t * 7;
        expanded.set(input.subarray(t * channels, (t + 1) * channels), begin);
        for (let k = 0; k < phones; k++) expanded[begin + channels + k] = features[t * size + k] * 1.5;
        if (emphasis) {
          times[j] += emphasis[t * stride] / scale[0];
          for (let k = 0; k < 9; k++) {
            const i = t * stride + 1 + k * width;
            const q = j + 1 + Math.floor(k / 3) * 2;
            times[q] += emphasis[i] / (scale[1] * 3);
            times[q + 1] += emphasis[i + 1] / (scale[2] * 3);
          }
        }
        for (let k = 0; k < 7; k++) expanded[begin + columns - 7 + k] = times[j + k] * 3;
      }
    }
    if (local) {
      // Supply the same short-range phone features as during training.
      columns += data.shortcut;
      expanded = new Float32Array(count * columns);
      for (let t = 0; t < count; t++) {
        expanded.set(input.subarray(t * channels, (t + 1) * channels), t * columns);
        expanded.set(local.subarray(t * channels, t * channels + data.shortcut), t * columns + channels);
      }
    }
    const anchors = convolve(expanded, columns, [expand]);
    const states = convolve(anchors, expand.bias.length / 3, decoder);
    const frames = convolve(states, decoder.at(-1).bias.length, head);
    if (fine) {
      // Expand each anchor into three states. The temporal residual crosses
      // both anchor and phone boundaries, before acoustic de-normalization.
      const slots = convolve(states, decoder.at(-1).bias.length, [fine[0]]);
      const correction = convolve(slots, fine[0].bias.length / 3, fine.slice(1));
      for (let i = 0; i < frames.length; i++) frames[i] += correction[i];
    }
    if (data.guided) {
      const at = k => Math.floor(k / 3) * 7 + 1 + 2 * (k % 3);
      for (let k = 0; k < 9 * count; k++) {
        const position = Math.max(0, Math.min(3 * count - 1, (k - 1) / 3));
        const lo = Math.floor(position), t = position - lo;
        const a = at(lo), b = at(Math.min(lo + 1, 3 * count - 1));
        const pitch = times[a] + (times[b] - times[a]) * t;
        const level = times[a + 1] + (times[b + 1] - times[a + 1]) * t;
        frames[k * width] += pitch;
        frames[k * width + 1] += level;
        const d = level * (scale[2] / scale[11]);
        for (let j = 10; j < width; j++) frames[k * width + j] += d;
      }
    }
    const y = new Float32Array(count * stride);
    for (let j = 0; j < count; j++) {
      const start = j * stride;
      y[start] = mean[0] + times[data.guided ? j * 7 : j] * scale[0];
      for (let k = 1; k < stride; k++) {
        const i = 1 + (k - 1) % width;
        y[start + k] = mean[i] + frames[j * (stride - 1) + k - 1] * scale[i];
      }
    }
    return y;
  };
}
