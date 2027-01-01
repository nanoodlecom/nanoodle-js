import { base64ToBytes } from "../data-url.mjs";
import { convolve, decodeLayers } from "../face/temporal.mjs";

/** The exported served generator, including the learned latent table. Take
 * indices address real prior rows. No random seed or sampled waveform. */
export function particles(data) {
  const { prior, z, gain, layers, mean, scale } = data;
  const codes = base64ToBytes(prior);
  const q = new Int8Array(codes.buffer, codes.byteOffset, codes.length);
  const nets = decodeLayers(layers);
  for (const layer of nets.slice(0, -1)) layer.slope = 0.2;
  // A speaker is a one-hot label after z, never part of the particle table.
  const columns = nets[0].w.length / nets[0].bias.length;
  function sample(start = 0, count = gain.length, speaker = 0) {
    const x = new Float32Array(count * columns);
    for (let i = 0; i < count; i++) {
      const row = start + i, offset = i * columns;
      for (let j = 0; j < z; j++) x[offset + j] = q[row * z + j] * gain[row];
      x[offset + z + speaker] = data.condition;
    }
    const y = convolve(x, columns, nets);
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

/** A supervised vocal-tract filter. Predict stable durations, voicing and
 * resonances for a sequence of phones, conditioned on ParticleGAN delivery.
 * The two excitation generators supply all waveform energy. */
export function articulator(data) {
  const hidden = (layers) => decodeLayers(layers).map(layer => ({ ...layer, slope: 0 }));
  const encoder = hidden(data.encoder), head = decodeLayers([data.head]);
  const channels = encoder.at(-1).bias.length;
  const duration = decodeLayers([data.time]);
  const [expand, ...decoder] = hidden([data.expand, ...data.decoder]);
  const { mean, scale } = data, width = mean.length - 1;
  return (features, size) => {
    const input = convolve(features, size, encoder);
    const count = features.length / size;
    const stride = 1 + width * 9;
    // Each phone expands to three anchors, each predicting three consecutive frames.
    const times = convolve(input, channels, duration);
    const anchors = convolve(input, channels, [expand]);
    const states = convolve(anchors, expand.bias.length / 3, decoder);
    const frames = convolve(states, decoder.at(-1).bias.length, head);
    const y = new Float32Array(count * stride);
    for (let j = 0; j < count; j++) {
      const start = j * stride;
      y[start] = mean[0] + times[j] * scale[0];
      for (let k = 1; k < stride; k++) {
        const i = 1 + (k - 1) % width;
        y[start + k] = mean[i] + frames[j * (stride - 1) + k - 1] * scale[i];
      }
    }
    return y;
  };
}
