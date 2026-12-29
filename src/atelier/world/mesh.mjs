// Flat-shaded triangle soup keeps the little facets sharp. Every position is a
// float triplet, every tint a normalized linear RGBA byte. glTF readers build
// the face normals directly when a primitive has no NORMAL or index attribute.
export const TAU = 2 * Math.PI;
export const clamp = (t, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, t));
export const lerp = (a, b, t) => a + (b - a) * t;
export function smooth(a, b, t) {
  const x = clamp((t - a) / (b - a));
  return x * x * (3 - 2 * x);
}
export function random(seed) {
  let state = (seed + 0x4a5d27b9) | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function mix(a, b, t) {
  t = clamp(t);
  const channel = (i) => Math.round(lerp((a >> i) & 255, (b >> i) & 255, t));
  return (channel(16) << 16) | (channel(8) << 8) | channel(0);
}
export const tone = (c, t) => (t < 0 ? mix(c, 0x142138, -t) : mix(c, 0xfff5cc, t));
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scaled = (v, s) => v.map((x) => x * s);
const linear = Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return Math.round(255 * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
});

export class Mesh {
  constructor(name, origin = [0, 0, 0], move) {
    this.name = name;
    this.origin = origin;
    this.move = move;
    this.xyz = [];
    this.rgb = [];
  }

  point(p, col) {
    this.xyz.push(...p);
    this.rgb.push(linear[col >> 16], linear[(col >> 8) & 255], linear[col & 255], 255);
  }

  tri(a, b, c, u, v = u, w = u) {
    this.point(a, u);
    this.point(b, v);
    this.point(c, w);
  }

  quad(a, b, c, d, u, v = u, w = u, x = u) {
    this.tri(a, b, c, u, v, w);
    this.tri(a, c, d, u, w, x);
  }

  // Closed XZ rings, bottom to top, clockwise from above. The outer faces
  // point out and the end caps point away from the interior.
  join(a, b, lo, hi = lo) {
    for (let i = 0; i < a.length; i++) {
      const j = (i + 1) % a.length;
      this.quad(a[i], b[i], b[j], a[j], lo, hi, hi, lo);
    }
  }

  cap(ring, tint, up = true) {
    for (let i = 2; i < ring.length; i++) {
      this.tri(ring[0], ring[up ? i : i - 1], ring[up ? i - 1 : i], tint);
    }
  }

  // Tapered circular or elliptical bands. A point at the end closes a cone.
  lathe([x, y, z], bands, n = 7, angle = 0, depth = 1) {
    const rim = Array.from({ length: n }, (_, i) => {
      const a = angle + (TAU * i) / n;
      return [Math.cos(a), depth * Math.sin(a)];
    });
    let last, previous;
    for (const [h, r, tint, dx = 0, dz = 0] of bands) {
      if (!r) {
        const tip = [x + dx, y + h, z + dz];
        for (let i = 0; i < n; i++) this.tri(last[i], tip, last[(i + 1) % n], previous, tint, previous);
        return;
      }
      const ring = rim.map(([u, v]) => [x + dx + u * r, y + h, z + dz + v * r]);
      if (last) this.join(last, ring, previous, tint);
      else this.cap(ring, tint, false);
      last = ring;
      previous = tint;
    }
    this.cap(last, previous);
  }

  // A beam around any line. A box is a vertical beam of equal end widths.
  beam(a, b, width, tint, depth = width, angle = 0) {
    const axis = b.map((x, i) => x - a[i]);
    const span = Math.hypot(...axis);
    if (span < 1e-6) return;
    const h = scaled(axis, 1 / span);
    const side = cross(h, Math.abs(h[2]) > 0.96 ? [0, 1, 0] : [0, 0, 1]);
    const u = scaled(side, 1 / Math.hypot(...side)),
      v = cross(u, h);
    const ring = (p) =>
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([i, j]) => {
        const x = (width * i * Math.cos(angle) - depth * j * Math.sin(angle)) / 2;
        const z = (width * i * Math.sin(angle) + depth * j * Math.cos(angle)) / 2;
        return add(p, add(scaled(u, x), scaled(v, z)));
      });
    const first = ring(a),
      second = ring(b);
    this.join(first, second, tint);
    this.cap(first, tint, false);
    this.cap(second, tint);
  }

  box([x, y, z], width, height, depth, tint, angle = 0) {
    this.beam([x, y - height / 2, z], [x, y + height / 2, z], width, tint, depth, angle);
  }
}

// Rotation about a unit axis, in turns. Interpolation between keys is glTF
// spherical linear interpolation, so even a spinning sail closes cleanly.
export function spin([x, y, z], t) {
  const s = Math.sin(Math.PI * t);
  return [x * s, y * s, z * s, Math.cos(Math.PI * t)];
}

export function bake(layers, extras) {
  const animation = { name: "Breeze", channels: [], samplers: [] };
  const g = {
    asset: { version: "2.0", generator: "Nanoodle Living Worlds", extras },
    scene: 0,
    scenes: [{ nodes: [] }],
    nodes: [],
    meshes: [],
    accessors: [],
    bufferViews: [],
    materials: [
      {
        name: "Paint",
        doubleSided: true,
        pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.86 },
      },
    ],
    animations: [animation],
  };
  const blocks = [];
  let length = 0;
  function store(values, stride, vertex = false) {
    const bytes = values instanceof Uint8Array;
    const data = bytes ? values : Float32Array.from(values);
    const view = { buffer: 0, byteOffset: length, byteLength: data.byteLength };
    if (vertex) view.target = 34962;
    const a = {
      bufferView: g.bufferViews.push(view) - 1,
      type: ["", "SCALAR", "", "VEC3", "VEC4"][stride],
      count: data.length / stride,
      componentType: bytes ? 5121 : 5126,
    };
    if (bytes) a.normalized = true;
    else if (vertex || stride === 1) {
      a.min = Array(stride).fill(Infinity);
      a.max = Array(stride).fill(-Infinity);
      for (let i = 0; i < data.length; i++) {
        const c = i % stride;
        a.min[c] = Math.min(a.min[c], data[i]);
        a.max[c] = Math.max(a.max[c], data[i]);
      }
    }
    blocks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    length += data.byteLength; // all input strides are multiples of four bytes
    return g.accessors.push(a) - 1;
  }
  const frames = Array.from({ length: 97 }, (_, i) => i / 96);
  const input = store(
    frames.map((t) => t * 8),
    1,
  );
  for (const { name, origin, move, xyz, rgb } of layers) {
    if (!xyz.length) continue;
    const attributes = { POSITION: store(xyz, 3, true), COLOR_0: store(Uint8Array.from(rgb), 4, true) };
    const mesh = g.meshes.push({ name, primitives: [{ attributes, material: 0 }] }) - 1;
    const n = { name, mesh, translation: origin.map(Math.fround) };
    const node = g.nodes.push(n) - 1;
    g.scenes[0].nodes.push(node);
    if (!move) continue;
    const poses = frames.map(move);
    for (const path of ["translation", "rotation", "scale"]) {
      if (!poses[0][path]) continue;
      const values = poses.map((p) => (path === "translation" ? add(origin, p[path]) : p[path]));
      // Match the binary first frame exactly across engine trig implementations.
      n[path] = values[0].map(Math.fround);
      const output = store(values.flat(), values[0].length);
      const sampler = animation.samplers.push({ input, output }) - 1;
      animation.channels.push({ sampler, target: { node, path } });
    }
  }
  g.buffers = [{ byteLength: length }];
  const header = new TextEncoder().encode(JSON.stringify(g));
  const size = Math.ceil(header.length / 4) * 4;
  const file = new Uint8Array(28 + size + length);
  const view = new DataView(file.buffer);
  const write = (offset, ...numbers) => numbers.forEach((x, i) => view.setUint32(offset + 4 * i, x, true));
  write(0, 0x46546c67, 2, file.length, size, 0x4e4f534a);
  file.fill(32, 20, 20 + size);
  file.set(header, 20);
  write(20 + size, length, 0x004e4942);
  let offset = 28 + size;
  for (const bytes of blocks) {
    file.set(bytes, offset);
    offset += bytes.length;
  }
  return file;
}
