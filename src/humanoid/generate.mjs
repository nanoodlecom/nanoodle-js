/** CPU inference for a complete 32-frame motion. The learned particles,
 * generator, basis and mean are bundled. Only the requested net is decoded. */
import { base64ToBytes } from "../data-url.mjs";
import { HUMANOID_V1 } from "../page-assets/humanoid/net.mjs";
import { clipSpec } from "./catalog.mjs";

export const FRAMES = 32;
const width = FRAMES * 18 * 3,
  loaded = new Map();

function load({ heads = 1, z, hidden, rank, takes, labels, data }) {
  const bytes = base64ToBytes(data),
    dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let p = 0;
  function floats(n) {
    return Float32Array.from({ length: n }, () => {
      const v = dv.getFloat32(p, true);
      p += 4;
      return v;
    });
  }
  function rows(count, stride) {
    const scales = floats(count);
    return Array.from(scales, (scale) => Float32Array.from({ length: stride }, () => scale * dv.getInt8(p++)));
  }
  function dense(inputs, outputs, last = false) {
    const weights = rows(outputs, inputs),
      bias = floats(outputs);
    return (x, head = 0) =>
      Float32Array.from({ length: last ? rank : outputs }, (_, j) => {
        const i = head * rank + j;
        let v = bias[i];
        for (let k = 0; k < inputs; k++) v += weights[i][k] * x[k];
        return v < 0 && !last ? 0.2 * v : v;
      });
  }
  const first = dense(z, hidden),
    second = dense(hidden, hidden),
    final = dense(hidden, heads * rank, true);
  const basis = rows(rank, width),
    mean = floats(width),
    particles = rows(labels.length * takes, z);
  if (p !== bytes.length) throw new Error("Unexpected motion network size.");
  return (label, take) => {
    const index = labels.indexOf(label);
    if (index < 0 || !Number.isInteger(take) || take < 1 || take > takes) throw new Error("Unknown motion or take.");
    const hidden = second(first(particles[index * takes + take - 1]));
    const code = final(hidden, heads === 1 ? 0 : index),
      out = mean.slice();
    for (let i = 0; i < rank; i++) for (let k = 0; k < width; k++) out[k] += basis[i][k] * code[i];
    if (!out.every(Number.isFinite)) throw new Error("Invalid generated motion.");
    return out;
  };
}

export function generate(name, take) {
  const { group } = clipSpec(name);
  if (!loaded.has(group)) loaded.set(group, load(HUMANOID_V1[group]));
  return loaded.get(group)(name, take);
}
