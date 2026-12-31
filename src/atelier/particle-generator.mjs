// The learned prior and three linear layers use a separate scale for each
// int8 row. Biases and the inverse training transform stay in float32.
export function unpackGenerator({ latent, width, outputs, rows, data }, { clamp = true, retain = .8 } = {}) {
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  let offset = 0;
  function floats(n) {
    const result = new Float32Array(n);
    for (let i = 0; i < n; i++, offset += 4) result[i] = view.getFloat32(offset, true);
    return result;
  }
  function matrix(n, m) {
    const scales = floats(n);
    return Array.from(scales, (scale) => {
      const row = new Float32Array(m);
      for (let i = 0; i < m; i++) row[i] = scale * view.getInt8(offset++);
      return row;
    });
  }
  function layer(inputs, count) {
    const weights = matrix(count, inputs), bias = floats(count);
    return (x, final) => weights.map((w, r) => {
      let z = bias[r];
      for (let i = 0; i < inputs; i++) z += w[i] * x[i];
      return final || z > 0 ? z : z * 0.2;
    });
  }
  const particles = matrix(rows, latent);
  const first = layer(latent, width), second = layer(width, width), last = layer(width, outputs);
  const mean = floats(outputs), scale = floats(outputs);
  if (offset !== bytes.length) throw new Error("Wrong generator size.");
  return (seed) => {
    // The first bank serves the trained rows as-is. Higher banks make
    // relatives by moving one fifth of the way to a second learned row.
    const row = seed % rows, bank = Math.floor(seed / rows);
    const a = particles[row], b = particles[(row + bank * 61) % rows];
    const z = bank === 0 ? a : a.map((v, i) => retain * v + .2 * b[i]);
    return last(second(first(z)), true).map((v, i) => {
      const restored = mean[i] + scale[i] * v;
      return clamp ? Math.max(-1, Math.min(1, restored)) : restored;
    });
  };
}
