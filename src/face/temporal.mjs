/** Same time axis from input to output. ReLU on hidden layers, per-channel int8 weights. */
import { base64ToBytes } from "../data-url.mjs";

export function decodeLayers(data) {
  return data.map(([width, dilation, scale, bias, data]) => {
    const bytes = base64ToBytes(data);
    const q = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length),
      size = q.length / bias.length;
    const w = Float32Array.from(q, (v, j) => v * scale[Math.floor(j / size)]);
    return { width, dilation, w, bias };
  });
}

export function convolve(input, channels, layers, signal) {
  const frames = input.length / channels;
  let x = input;
  for (const layer of layers) {
    signal?.throwIfAborted();
    const { width, dilation, w, bias } = layer,
      count = bias.length,
      offset = width >> 1;
    const y = new Float32Array(count * frames);
    for (let t = 0; t < frames; t++) {
      for (let c = 0; c < count; c++) {
        let acc = bias[c];
        for (let k = 0; k < width; k++) {
          const frame = t + (k - offset) * dilation;
          if (frame < 0 || frame >= frames) continue;
          const j = frame * channels,
            p = (c * width + k) * channels;
          for (let i = 0; i < channels; i++) acc += x[j + i] * w[p + i];
        }
        y[t * count + c] = width === 1 ? acc : Math.max(0, acc);
      }
    }
    x = y;
    channels = count;
  }
  return x;
}
