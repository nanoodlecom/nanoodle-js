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
  function sample(start = 0, count = gain.length) {
    const x = new Float32Array(count * z);
    for (let i = 0; i < x.length; i++) x[i] = q[start * z + i] * gain[start + Math.floor(i / z)];
    const y = convolve(x, z, nets);
    for (let i = 0; i < y.length; i++) y[i] = mean[i % mean.length] + y[i] * scale[i % mean.length];
    return y;
  }
  return sample;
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
