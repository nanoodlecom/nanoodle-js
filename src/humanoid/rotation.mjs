// Vectors in character space. Quaternions use xyzw throughout.
export const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
export const unit = (a) => {
  const n = Math.hypot(...a);
  if (!(n > 1e-7)) throw new Error("A motion axis collapsed.");
  return a.map((v) => v / n);
};
export const add = (a, b) => a.map((v, i) => v + b[i]);
export const sub = (a, b) => a.map((v, i) => v - b[i]);
export const scale = (a, s) => a.map((v) => v * s);
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const inv = ([x, y, z, w]) => [-x, -y, -z, w];
export const mul = ([a, b, c, d], [x, y, z, w]) => [
  d * x + a * w + b * z - c * y,
  d * y + b * w + c * x - a * z,
  d * z + c * w + a * y - b * x,
  d * w - a * x - b * y - c * z,
];
export const rotate = (q, p) => mul(mul(q, [...p, 0]), inv(q)).slice(0, 3);
export const id = [0, 0, 0, 1];
export const mix = (a, b, u) => unit(add(scale(a, 1 - u), scale(b, dot(a, b) < 0 ? -u : u)));
