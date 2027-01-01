/** Same time axis from input to output. ReLU on hidden layers, per-channel int8 weights. */
import { base64ToBytes } from "../data-url.mjs";

export function decodeLayers(data) {
  return data.map(([width, dilation, scale, bias, data]) => {
    const bytes = data instanceof Uint8Array ? data : base64ToBytes(data);
    const q = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length),
      size = q.length / bias.length;
    // Unpack one output channel at a time. Avoid constructing an intermediate
    // array of boxed numbers on the first line of a game or face preview.
    const w = new Float32Array(q.length);
    for (let c = 0, j = 0; c < scale.length; c++) {
      const end = j + size, gain = scale[c];
      for (; j < end; j++) w[j] = q[j] * gain;
    }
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
    // Speech uses both pointwise hidden layers and a leaky activation in
    // the three generators. Existing classifiers use a linear width-1 head.
    const slope = layer.slope ?? (width === 1 ? 1 : 0);
    const y = new Float32Array(count * frames);
    const step = width * channels;
    for (let t = 0; t < frames; t++) {
      // Reuse each input across four output channels. Keep the original
      // accumulation order and precision, including in the scalar tail.
      let c = 0;
      for (; c + 4 <= count; c += 4) {
        let acc0 = bias[c], acc1 = bias[c + 1], acc2 = bias[c + 2], acc3 = bias[c + 3];
        for (let k = 0; k < width; k++) {
          const frame = t + (k - offset) * dilation;
          if (frame < 0 || frame >= frames) continue;
          const j = frame * channels, p = (c * width + k) * channels;
          for (let i = 0; i < channels; i++) {
            const value = x[j + i];
            acc0 += value * w[p + i];
            acc1 += value * w[p + i + step];
            acc2 += value * w[p + i + 2 * step];
            acc3 += value * w[p + i + 3 * step];
          }
        }
        const at = t * count + c;
        y[at] = acc0 >= 0 ? acc0 : slope * acc0;
        y[at + 1] = acc1 >= 0 ? acc1 : slope * acc1;
        y[at + 2] = acc2 >= 0 ? acc2 : slope * acc2;
        y[at + 3] = acc3 >= 0 ? acc3 : slope * acc3;
      }
      for (; c < count; c++) {
        let acc = bias[c];
        for (let k = 0; k < width; k++) {
          const frame = t + (k - offset) * dilation;
          if (frame < 0 || frame >= frames) continue;
          const j = frame * channels,
            p = (c * width + k) * channels;
          for (let i = 0; i < channels; i++) acc += x[j + i] * w[p + i];
        }
        y[t * count + c] = acc >= 0 ? acc : slope * acc;
      }
    }
    x = y;
    channels = count;
  }
  return x;
}
