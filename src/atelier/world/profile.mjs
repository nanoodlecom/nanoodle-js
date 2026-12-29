import { count, widths, weights } from "./net.mjs";

// The exported matrix has one float scale for each signed byte row.
// Decode only on first use. Consume the little-endian bytes on any architecture.
let net;
function unpack() {
  const data = Uint8Array.from(atob(weights), (s) => s.charCodeAt(0));
  const view = new DataView(data.buffer);
  let cursor = 0;
  const floats = (n) =>
    Array.from({ length: n }, () => {
      cursor += 4;
      return view.getFloat32(cursor - 4, true);
    });
  const matrix = (m, n) => floats(m).map((scale) => Array.from({ length: n }, () => scale * view.getInt8(cursor++)));
  const [z, h, out] = widths;
  const prior = matrix(count, z);
  const layers = [
    [z, h],
    [h, h],
    [h, out],
  ].map(([n, m]) => ({
    rows: matrix(m, n),
    bias: floats(m),
  }));
  return { prior, layers, gain: floats(out), bias: floats(out) };
}

export function profile(i, bank = 0) {
  net ??= unpack();
  let x = net.prior[i];
  if (bank) {
    const other = net.prior[(i + bank * 757) % count];
    // Unit-length weights retain the scale of roughly independent coordinates.
    const b = 0.2,
      a = Math.sqrt(1 - b * b);
    x = x.map((v, k) => a * v + b * other[k]);
  }
  for (const [l, layer] of net.layers.entries()) {
    x = layer.rows.map((w, j) => {
      let s = layer.bias[j];
      for (let k = 0; k < x.length; k++) s += x[k] * w[k];
      return l < 2 && s < 0 ? s * 0.2 : s;
    });
  }
  return x;
}

// Map a compact network's outputs back into the display ranges learned from
// the training profiles. Clamp shore widths and slopes to the mesh budget.
export function terrainProfile(i, bank = 0) {
  return profile(i, bank).map((v, k) => Math.max(-1, Math.min(1, v * net.gain[k] + net.bias[k])));
}

// An odd permutation visits all 2,048 learned rows before repeating. Later
// banks shift the latent partway toward a second row before the first layer.
export function worldProfile(seed) {
  const particle = (seed * 1093) % count;
  return { particle, p: terrainProfile(particle, Math.floor(seed / count)) };
}
