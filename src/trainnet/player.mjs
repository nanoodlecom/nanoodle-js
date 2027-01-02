/**
 * Runs a trained network: in a game, in the small preview of a step, and in the step itself for its pictures. Plain
 * JavaScript without WebAssembly, so it works wherever a page may run a script.
 *
 * It is sent to pages as text, so it can use nothing from outside this function.
 *
 * net: what readTrained() gives (network.mjs). used: called when the game really uses a sample.
 */
export function trainedKit(net, used = () => {}) {
  const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)), floats = (text) => new Float32Array(bytes(text).buffer);
  const { size, frames, widths, code, rows, smooth } = net, [wrapY, wrapX] = net.wrap, values = net.values.length, channels = frames * values, first = size / 2 ** (widths.length - 1);
  const names = net.traits.map((t) => t.name), known = bytes(net.known), limit = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, +v || 0));
  const table = ({ data, scale }, n, k) => { const d = new Int8Array(bytes(data).buffer), s = floats(scale), out = new Float32Array(n * k); for (let r = 0; r < n; r++) for (let i = 0; i < k; i++) out[r * k + i] = d[r * k + i] * s[r]; return out; };
  const codes = table(net.particles, rows, code), sizes = [first * first * widths[0], ...widths.slice(1), channels], from = [code, ...widths.map((w) => w * 9)];
  const layers = net.layers.map((l, i) => ({ w: table(l, sizes[i], from[i]), b: floats(l.bias) }));

  function level(x, count, area) {
    for (let p = 0; p < area; p++) { let sum = 1e-6; for (let c = 0; c < count; c++) sum += x[c * area + p] ** 2; const r = Math.sqrt(count / sum); for (let c = 0; c < count; c++) { const i = c * area + p, v = x[i] * r; x[i] = v < 0 ? v * .2 : v; } }
    return x;
  }
  const near = (v, n, around) => (around ? (v + n) % n : Math.min(n - 1, Math.max(0, v)));
  /** Twice the size, as in the training. */
  function grow(x, count, n) {
    const out = new Float32Array(count * n * n * 4), m = n * 2;
    for (let y = 0; y < m; y++) for (let c = 0, y0 = y >> 1, y1 = near(y0 + (y & 1 ? 1 : -1), n, wrapY); c < count; c++) for (let q = 0, at = c * n * n, to = c * m * m + y * m; q < m; q++) {
      const q0 = q >> 1;
      if (!smooth) { out[to + q] = x[at + y0 * n + q0]; continue; }
      const q1 = near(q0 + (q & 1 ? 1 : -1), n, wrapX);
      out[to + q] = .5625 * x[at + y0 * n + q0] + .1875 * (x[at + y0 * n + q1] + x[at + y1 * n + q0]) + .0625 * x[at + y1 * n + q1];
    }
    return out;
  }
  function filter(x, count, n, { w, b }, to) {
    const m = n + 2, wide = new Float32Array(count * m * m), out = new Float32Array(to * n * n);
    for (let c = 0; c < count; c++) for (let y = 0; y < m; y++) for (let q = 0, row = c * n * n + near(y - 1, n, wrapY) * n; q < m; q++) wide[c * m * m + y * m + q] = x[row + near(q - 1, n, wrapX)];
    for (let o = 0; o < to; o++) {
      const at = o * n * n; out.fill(b[o], at, at + n * n);
      for (let c = 0; c < count; c++) {
        const k = (o * count + c) * 9, a0 = w[k], a1 = w[k + 1], a2 = w[k + 2], a3 = w[k + 3], a4 = w[k + 4], a5 = w[k + 5], a6 = w[k + 6], a7 = w[k + 7], a8 = w[k + 8];
        for (let y = 0; y < n; y++) for (let q = 0, i = c * m * m + y * m, j = at + y * n; q < n; q++, i++, j++)
          out[j] += a0 * wide[i] + a1 * wide[i + 1] + a2 * wide[i + 2] + a3 * wide[i + m] + a4 * wide[i + m + 1] + a5 * wide[i + m + 2] + a6 * wide[i + 2 * m] + a7 * wide[i + 2 * m + 1] + a8 * wide[i + 2 * m + 2];
      }
    }
    return out;
  }
  /** One code becomes all numbers of one sample, 0 to 1: frame after frame, in each frame value after value. */
  function draw(z) {
    const start = layers[0], wide = sizes[0]; let x = new Float32Array(wide), n = first, count = widths[0];
    for (let i = 0; i < wide; i++) { let sum = start.b[i]; for (let k = 0; k < code; k++) sum += start.w[i * code + k] * z[k]; x[i] = sum; }
    level(x, count, n * n);
    for (let s = 1; s < widths.length; s++) { x = filter(grow(x, count, n), count, n *= 2, layers[s], widths[s]); count = widths[s]; level(x, count, n * n); }
    const out = filter(x, count, n, layers.at(-1), channels);
    for (let i = 0; i < out.length; i++) out[i] = limit(out[i] * .5 + .5);
    return out;
  }

  const ink = (text) => { const h = text.slice(1), wide = h.length > 4 ? 2 : 1, v = []; for (let i = 0; i < h.length; i += wide) v.push(parseInt(wide === 1 ? h[i] + h[i] : h.slice(i, i + 2), 16)); return v.length === 3 ? [...v, 255] : v; };
  const ramp = (list) => { const inks = list.map(ink), out = new Uint8ClampedArray(1024); for (let i = 0; i < 256; i++) { const at = i / 255 * (inks.length - 1), a = Math.min(inks.length - 2, Math.floor(at)), f = at - a; for (let k = 0; k < 4; k++) out[i * 4 + k] = inks[a][k] * (1 - f) + inks[a + 1][k] * f; } return out; };
  // Colors with alpha are learned multiplied with it, so that the see-through places around a shape have one color.
  const direct = net.values[0] === "red", clear = direct && values > 3, usual = direct ? null : ramp(net.colors);

  function sample(z, traits) {
    const numbers = draw(z), area = size * size, kept = new Map();
    /** The two frames around a moment and how far it is between them. */
    const moment = (time) => { if (frames === 1) return [0, 0, 0]; const t = net.loop ? ((+time || 0) % 1 + 1) % 1 * frames : limit(time) * (frames - 1), a = Math.min(frames - 1, Math.floor(t)); return [a, net.loop ? (a + 1) % frames : Math.min(frames - 1, a + 1), t - a]; };
    const spot = (u, n, around) => { const x = (around ? ((+u || 0) % 1 + 1) % 1 : limit(u)) * n - .5, a = Math.floor(x); return [near(a, n, around), near(a + 1, n, around), x - a]; };
    const read = (k, [a, b, f], [y0, y1, fy], [x0, x1, fx]) => {
      const flat = (frame) => { const at = (frame * values + k) * area; return (numbers[at + y0 * size + x0] * (1 - fx) + numbers[at + y0 * size + x1] * fx) * (1 - fy) + (numbers[at + y1 * size + x0] * (1 - fx) + numbers[at + y1 * size + x1] * fx) * fy; };
      return f ? flat(a) * (1 - f) + flat(b) * f : flat(a);
    };
    const which = (value) => { const k = typeof value === "string" ? net.values.indexOf(value) : value; if (!(k >= 0 && k < values)) throw new Error("This network has the values " + net.values.join(", ")); return k; };
    const self = {
      traits, numbers,
      /** One value, 0 to 1, at a place of the sample. u runs left to right, v top to bottom, time through the clip, each 0 to 1. */
      at(u, v, time = 0, value = 0) { used(); const k = which(value), place = [moment(time), spot(v, size, wrapY), spot(u, size, wrapX)], x = read(k, ...place); return clear && k < 3 ? limit(x / Math.max(.01, read(3, ...place))) : x; },
      /** Its colors as RGBA bytes. */
      pixels(time = 0, w = 128, colors) {
        const paint = colors ? ramp(colors) : usual, when = moment(time), out = new Uint8ClampedArray(w * w * 4), across = Array.from({ length: w }, (_, x) => spot((x + .5) / w, size, wrapX));
        for (let y = 0, i = 0; y < w; y++) for (let x = 0, down = spot((y + .5) / w, size, wrapY); x < w; x++, i += 4) {
          if (direct) { const a = clear ? read(3, when, down, across[x]) : 1; for (let k = 0; k < 3; k++) out[i + k] = read(k, when, down, across[x]) / Math.max(.01, a) * 255; out[i + 3] = a * 255; continue; }
          const c = Math.round(read(0, when, down, across[x]) * 255) * 4; for (let k = 0; k < 4; k++) out[i + k] = paint[c + k];
        }
        return out;
      },
      /** A square canvas with its colors. The same moment gives the same canvas, so it can be drawn in every frame. */
      picture(time = 0, { size: w = 128, colors } = {}) {
        used();
        w = Math.round(limit(w, 8, 512));
        const steps = frames * 4, t = frames === 1 ? 0 : net.loop ? Math.round(((+time || 0) % 1 + 1) % 1 * steps) % steps : Math.round(limit(time) * steps), key = [t, w, colors].join();
        let canvas = kept.get(key);
        if (!canvas) {
          canvas = document.createElement("canvas"); canvas.width = canvas.height = w;
          canvas.getContext("2d").putImageData(new ImageData(self.pixels(t / steps, w, colors), w, w), 0, 0);
          if (kept.size >= 64) kept.delete(kept.keys().next().value);
          kept.set(key, canvas);
        }
        return canvas;
      },
    };
    codeOf.set(self, z);
    return self;
  }
  const codeOf = new WeakMap(), traitsOf = (row) => Object.fromEntries(names.map((name, k) => [name, known[row * names.length + k] / 255]));
  const chance = (seed) => { let s = Math.imul((+seed || 0) * 1000 | 0, 2654435761) >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

  return {
    title: net.title, summary: net.summary, size, frames, seconds: net.seconds, loop: net.loop, values: net.values, traits: names,
    /** A new sample. The same seed and traits give the same one. want: { seed, and any trait from 0 to 1 }. */
    make(want = {}) {
      const asked = names.map((name, k) => [k, want[name]]).filter(([, v]) => v != null && Number.isFinite(+v)).map(([k, v]) => [k, limit(v)]), next = chance(want.seed ?? 1);
      let list = Array.from({ length: rows }, (_, r) => r);
      if (asked.length) {
        const far = list.map((r) => Math.sqrt(asked.reduce((sum, [k, v]) => sum + (known[r * names.length + k] / 255 - v) ** 2, 0) / asked.length));
        list.sort((a, b) => far[a] - far[b]); list = list.filter((r, i) => i < 4 || far[r] < far[list[0]] + .06);
      }
      const row = list[Math.floor(next() * list.length)], z = codes.slice(row * code, (row + 1) * code);
      for (let i = 0; i < code; i++) z[i] += (next() + next() + next() - 1.5) * .16;
      return sample(z, traitsOf(row));
    },
    /** What one particle learned, without any change to it. */
    particle: (row) => sample(codes.slice(row * code, (row + 1) * code), traitsOf(row)),
    /** Between two samples: 0 is a, 1 is b. */
    mix(a, b, amount = .5) {
      const x = codeOf.get(a), y = codeOf.get(b), t = limit(amount); if (!x || !y) throw new Error("mix() takes two samples of this network");
      const z = x.map((v, i) => v * (1 - t) + y[i] * t), long = (v) => Math.hypot(...v), want = long(x) * (1 - t) + long(y) * t, have = long(z) || 1;
      return sample(z.map((v) => v * want / have), Object.fromEntries(names.map((name) => [name, a.traits[name] * (1 - t) + b.traits[name] * t])));
    },
  };
}
