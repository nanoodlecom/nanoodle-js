/** A row of the learned prior through the same three affine layers as train.py.
 * Decode once, on first use. No tensor library or random stream at runtime. */
import { DATA, FAMILIES, LAYERS, ROWS } from "./net.mjs";

let loaded;

function unpack() {
  const bytes = Uint8Array.from(atob(DATA), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  let offset = 0;
  function floats(count) {
    return Float32Array.from({ length: count }, () => {
      const n = view.getFloat32(offset, true);
      offset += 4;
      return n;
    });
  }
  function matrix(height, width) {
    const scale = floats(height);
    const q = new Int8Array(bytes.buffer, offset, height * width);
    offset += q.length;
    return Float32Array.from(q, (v, i) => v * scale[Math.floor(i / width)]);
  }
  const layers = LAYERS.slice(1).map((width, i) => ({
    weights: matrix(width, LAYERS[i]), bias: floats(width),
  }));
  const table = matrix(ROWS * FAMILIES.length, LAYERS[0]);
  if (offset !== bytes.length) throw new Error("Check the Creature Breeder model.");
  return { layers, table };
}

export function particle(row) {
  const { layers, table } = loaded ??= unpack();
  if (!Number.isInteger(row) || row < 0 || row >= ROWS * FAMILIES.length)
    throw new Error("Unknown Creature Breeder particle.");
  let x = table.subarray(row * LAYERS[0], (row + 1) * LAYERS[0]);
  for (const [index, { weights, bias }] of layers.entries()) {
    const y = bias.slice();
    for (let i = 0; i < y.length; i++) {
      let sum = bias[i];
      for (let j = 0; j < x.length; j++) sum += weights[i * x.length + j] * x[j];
      y[i] = sum < 0 && index + 1 < layers.length ? sum * 0.2 : sum;
    }
    x = y;
  }
  return x;
}
