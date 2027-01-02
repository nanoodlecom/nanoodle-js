/**
 * The page side of Train Network: it runs the program that a chat model wrote to make examples, says what holds, and
 * hands the examples out as numbers. Both functions are sent to the page as text, so they can use nothing from outside
 * themselves. What comes back is a model's work and is read again outside (maker.mjs).
 */

/** What window.examples says about itself, in order → { facts, problems } */
export function factsOf(e) {
  const problems = [], bad = (text) => { problems.push(text); }, text = (v) => (typeof v === "string" ? v : "");
  const isName = (v) => /^[a-z][a-z0-9_]{0,19}$/.test(v) && !["seed", "constructor", "prototype"].includes(v), isColor = (v) => /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v);
  if (!e || typeof e !== "object") return { facts: null, problems: ["window.examples is missing"] };
  const frames = e.frames ?? 1, values = Array.isArray(e.values) ? e.values.map(String) : ["red", "green", "blue"], direct = values[0] === "red";
  if (!text(e.title).trim()) bad("title is missing");
  if (!text(e.summary).trim()) bad("summary is missing");
  if (!text(e.use).trim()) bad("use is missing: say what a game does with the network");
  if (frames !== 1 && frames !== 8) bad("frames must be 1 or 8, not " + frames);
  if (!values.length || values.length > 4 || !values.every(isName) || new Set(values).size !== values.length) bad('values must be 1 to 4 different short names in small letters, such as ["height"] or ["red", "green", "blue"]');
  else if (direct ? !/^red,green,blue(,alpha)?$/.test(values.join()) : values.some((v) => /^(red|green|blue|alpha)$/.test(v))) bad("colors go in as red, green, blue, and alpha after them if it is needed");
  const colors = direct ? [] : Array.isArray(e.colors) ? e.colors.map(String) : ["#000000", "#ffffff"];
  if (!direct && (colors.length < 2 || colors.length > 8 || !colors.every(isColor))) bad("colors must be 2 to 8 colors such as #1a2b3c, from value 0 to value 1");
  const wrap = Array.isArray(e.wrap) ? e.wrap : [false, false], seconds = +(e.seconds ?? 1), named = Object.entries(e.traits && typeof e.traits === "object" ? e.traits : {});
  if (wrap.length !== 2 || !wrap.every((v) => typeof v === "boolean")) bad("wrap must be [true or false for up and down, true or false for left and right]");
  if (!(seconds >= .1 && seconds <= 20)) bad("seconds must be from 0.1 to 20");
  if (named.length > 4 || !named.every(([name]) => isName(name))) bad("traits must be at most 4 short names in small letters, each with a few words about it");
  if (e.edges != null && !["soft", "hard"].includes(e.edges)) bad('edges must be "soft" or "hard"');
  if (typeof e.sample !== "function") bad("sample(random) is missing");
  return { problems, facts: problems.length ? null : { title: text(e.title), summary: text(e.summary), use: text(e.use), values, colors, frames, seconds: frames === 1 ? 1 : seconds, loop: e.loop !== false, size: 32, wrap: [...wrap], smooth: e.edges !== "hard", traits: named.map(([name, about]) => ({ name, about: text(about) })) } };
}

export function examplesKit(factsOf) {
  const errors = [], note = (m) => { m = String(m?.stack ? m.stack.split("\n").slice(0, 3).join(" | ") : m).slice(0, 400); if (errors.length < 12 && !errors.includes(m)) errors.push(m); };
  addEventListener("error", (e) => note((e.message || e.error) + (e.lineno ? " (line " + e.lineno + ":" + e.colno + ")" : "")), true);
  addEventListener("unhandledrejection", (e) => note("unhandled rejection: " + (e.reason?.stack || e.reason)));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)), surface = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
  const ready = async () => { for (let i = 0; i < 100 && document.readyState !== "complete"; i++) await wait(20); };
  /** The same number gives the same example. */
  const chance = (n) => { let s = Math.imul(n + 11, 2654435761) >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
  const FINE = 3; // a drawing is made larger and averaged
  let sheet;
  /** Example n → { numbers, traits, outside }: frame after frame, in each frame value after value, 0 to 1. Colors are multiplied with alpha, so that see-through places have one look only. */
  function example(e, f, n) {
    const { size, frames, values } = f, k = values.length, area = size * size, out = new Float32Array(frames * k * area), made = e.sample(chance(n)), clear = values[3] === "alpha" ? 3 : -1;
    if (!made || (typeof made.at !== "function" && typeof made.draw !== "function")) throw new Error("sample(random) must return { traits, at(x, y, t) } or { traits, draw(ctx, t) }");
    if (typeof made.draw === "function" && values[0] !== "red") throw new Error('draw(ctx, t) gives colors: values must be ["red", "green", "blue"], with "alpha" after them for a see-through background');
    let outside = 0;
    for (let frame = 0; frame < frames; frame++) {
      const t = f.loop ? frame / frames : frame / Math.max(1, frames - 1), at = frame * k * area;
      if (typeof made.draw === "function") {
        const w = size * FINE; sheet ??= surface(w, w);
        const x = sheet.getContext("2d", { willReadFrequently: true }); x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = "source-over"; x.filter = "none"; x.shadowColor = "transparent"; x.clearRect(0, 0, w, w); x.save(); x.scale(w, w); x.lineWidth = .02; x.fillStyle = x.strokeStyle = "#000"; x.beginPath();
        made.draw(x, t); for (let i = 0; i < 40; i++) x.restore();
        const { data } = x.getImageData(0, 0, w, w);
        for (let y = 0; y < w; y++) for (let q = 0; q < w; q++) { const i = (y * w + q) * 4, to = at + Math.floor(y / FINE) * size + Math.floor(q / FINE), a = data[i + 3] / 255 / FINE ** 2; for (let c = 0; c < 3; c++) out[to + c * area] += data[i + c] / 255 * a; if (k > 3) out[to + 3 * area] += a; }
        continue;
      }
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const v = made.at((x + .5) / size, (y + .5) / size, t), list = Array.isArray(v) ? v : [v];
        if (list.length !== k || !list.every((u) => typeof u === "number" && u === u)) throw new Error("at(x, y, t) must give " + (k === 1 ? "one number" : k + " numbers: [" + values.join(", ") + "]") + ", not " + String(JSON.stringify(v)).slice(0, 60));
        const through = clear < 0 ? 1 : Math.min(1, Math.max(0, list[3]));
        for (let c = 0; c < k; c++) { if (list[c] < -.002 || list[c] > 1.002) outside++; out[at + c * area + y * size + x] = Math.min(1, Math.max(0, list[c])) * (c < 3 ? through : 1); }
      }
    }
    const traits = f.traits.map(({ name }) => { const v = made.traits?.[name]; if (typeof v !== "number" || !(v >= -.002 && v <= 1.002)) throw new Error("the trait " + name + " of an example must be a number from 0 to 1, not " + String(v).slice(0, 40)); return v; });
    return { numbers: out, traits, outside: outside / out.length };
  }
  const ink = (text) => { const h = text.slice(1), wide = h.length > 4 ? 2 : 1, v = []; for (let i = 0; i < h.length; i += wide) v.push(parseInt(wide === 1 ? h[i] + h[i] : h.slice(i, i + 2), 16)); return v.length === 3 ? [...v, 255] : v; };
  function picture(f, numbers, frame) {
    const { size, values, colors } = f, k = values.length, area = size * size, c = surface(size, size), x = c.getContext("2d"), d = x.createImageData(size, size), at = frame * k * area, inks = colors.map(ink);
    for (let i = 0; i < area; i++) {
      if (!inks.length) { const a = k > 3 ? numbers[at + 3 * area + i] : 1; for (let q = 0; q < 3; q++) d.data[i * 4 + q] = numbers[at + q * area + i] / Math.max(a, .004) * 255; d.data[i * 4 + 3] = a * 255; continue; }
      const v = numbers[at + i] * (inks.length - 1), a = Math.min(inks.length - 2, Math.floor(v)); for (let q = 0; q < 4; q++) d.data[i * 4 + q] = inks[a][q] * (1 - v + a) + inks[a + 1][q] * (v - a);
    }
    x.putImageData(d, 0, 0); return c;
  }
  function board(rows, w) {
    const cols = Math.max(...rows.map((r) => r.tiles.length)), c = surface(cols * (w + 6) + 6, rows.length * (w + 28) + 6), x = c.getContext("2d");
    x.fillStyle = "#3a4152"; x.fillRect(0, 0, c.width, c.height); x.font = "14px sans-serif"; x.imageSmoothingEnabled = false;
    rows.forEach(({ label, tiles, times = 1 }, r) => { const y = r * (w + 28) + 6; x.fillStyle = "#fff"; x.fillText(label.slice(0, 110), 8, y + 14); tiles.forEach((t, i) => { const left = 6 + i * (w + 6), part = w / times; x.fillStyle = "#59627a"; x.fillRect(left, y + 20, w, w); for (let a = 0; a < times; a++) for (let b = 0; b < times; b++) x.drawImage(t, left + a * part, y + 20 + b * part, part, part); }); });
    return c.toDataURL("image/jpeg", .88);
  }
  const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length, far = (a, b, from = 0, other = 0, n = a.length) => { let sum = 0; for (let i = 0; i < n; i++) sum += Math.abs(a[from + i] - b[other + i]); return sum / n; };

  Object.assign(window.__kit, {
    /** window.examples → { facts, image, sheet, look, found, errors } */
    async examples() {
      await ready(); const found = {}, out = { found, errors }, e = window.examples, { facts: f, problems } = factsOf(e); problems.forEach(note); if (!f) return out;
      const COUNT = 128, list = [], began = performance.now(), { size, frames } = f, area = size * size, one = f.values.length * area;
      try { for (let n = 0; n < COUNT; n++) { list.push(example(e, f, n * 5)); if (performance.now() - began > 15000) break; } } catch (error) { note(error); return out; }
      const each = (performance.now() - began) / list.length, numbers = list.map((s) => s.numbers), again = example(e, f, 0).numbers;
      found.steady = { ok: far(again, numbers[0]) < 1e-6, why: "the same random numbers gave two different examples. Take chance only from random, and only inside sample. Keep nothing between calls" };
      const out01 = mean(list.map((s) => s.outside)); found.inside = { ok: out01 < .02, why: Math.round(out01 * 100) + "% of the values are below 0 or above 1" };
      const spread = mean(numbers.map((v) => { const m = mean(v); return mean(v.map((x) => Math.abs(x - m))); })), pairs = numbers.slice(1).map((v, i) => far(v, numbers[i])), same = pairs.filter((d) => d < .004).length / pairs.length;
      found.varied = { ok: mean(pairs) > .012 && same < .1, why: same >= .1 ? Math.round(same * 100) + "% of the examples look the same as the one before" : "the examples hardly differ from each other" };
      const steps = { x: [], y: [], seamX: [], seamY: [] }; for (const v of numbers.slice(0, 48)) { const s = { x: 0, y: 0, seamX: 0, seamY: 0 }; for (let p = 0; p < v.length; p += area) for (let a = 0; a < size; a++) { for (let b = 1; b < size; b++) { s.x += Math.abs(v[p + a * size + b] - v[p + a * size + b - 1]); s.y += Math.abs(v[p + b * size + a] - v[p + (b - 1) * size + a]); } s.seamX += Math.abs(v[p + a * size] - v[p + a * size + size - 1]); s.seamY += Math.abs(v[p + a] - v[p + (size - 1) * size + a]); } const lines = v.length / size; steps.x.push(s.x / lines / (size - 1)); steps.y.push(s.y / lines / (size - 1)); steps.seamX.push(s.seamX / lines); steps.seamY.push(s.seamY / lines); }
      const sx = mean(steps.x), sy = mean(steps.y), rough = (sx + sy) / 2 / Math.max(spread, 1e-4);
      found.learnable = { ok: spread > .008 && rough < .8, why: spread <= .008 ? "the examples are almost one flat color" : "the examples are mostly noise from pixel to pixel, which no network can learn. Use shapes and smooth changes that are several pixels wide" };
      const torn = [f.wrap[0] && mean(steps.seamY) > sy * 2.5 + .015 && "the bottom edge does not meet the top edge", f.wrap[1] && mean(steps.seamX) > sx * 2.5 + .015 && "the right edge does not meet the left edge"].filter(Boolean);
      found.wraps = { ok: !torn.length, why: torn.join(" and ") + ". Use whole numbers of waves and tiles, or set wrap to false there" };
      // A creature on a plain background is a box in a game. All four borders have one and the same color then, in every example.
      const rim = []; if (f.values.join() === "red,green,blue" && !f.wrap[0] && !f.wrap[1]) for (const v of numbers.slice(0, 48)) for (let i = 0; i < frames; i++) for (let a = 0; a < size; a++) for (const at of [a, (size - 1) * size + a, a * size, a * size + size - 1]) rim.push([0, 1, 2].map((c) => v[i * one + c * area + at]));
      const middle = [0, 1, 2].map((c) => rim.map((v) => v[c]).sort((a, b) => a - b)[rim.length >> 1]), plain = rim.filter((v) => v.every((u, c) => Math.abs(u - middle[c]) < .05)).length / Math.max(1, rim.length);
      found.free = { ok: plain < .97, why: 'what you draw stands on a plain background, which would be a box in the game. Paint no background and use values: ["red", "green", "blue", "alpha"]' };
      let still = 0, jump = 0; if (frames > 1) for (const v of numbers) { const go = Array.from({ length: frames - 1 }, (_, i) => far(v, v, i * one, (i + 1) * one, one)), most = Math.max(...go); if (most < .0015) still++; else if (f.loop && far(v, v, (frames - 1) * one, 0, one) > most * 2 + .01) jump++; }
      found.moves = { ok: still < list.length * .1, why: Math.round(still / list.length * 100) + "% of the clips do not move" }; found.loops = { ok: jump < list.length * .1, why: "the end jumps back to the start in " + Math.round(jump / list.length * 100) + "% of the clips. Let everything repeat after t = 1, or set loop: false" };
      const narrow = f.traits.filter((_, i) => { const v = list.map((s) => s.traits[i]).sort((a, b) => a - b); return v[Math.floor(v.length * .95)] - v[Math.floor(v.length * .05)] < .5; }).map((t) => t.name); found.traits = { ok: !narrow.length, why: "these traits do not use most of their range from 0 to 1: " + narrow.join(", ") };
      found.quick = { ok: each < 30 && list.length === COUNT, why: "one example takes " + Math.round(each) + " ms. Stay under 30 ms" };
      const label = (i) => "example " + (i + 1) + f.traits.map((t, k) => ", " + t.name + " " + list[i].traits[k].toFixed(2)).join(""), ids = Array.from({ length: Math.min(24, list.length) }, (_, i) => i);
      const rows = frames > 1 ? ids.slice(0, 6).map((i) => ({ label: label(i) + ", over time", tiles: Array.from({ length: frames }, (_, t) => picture(f, numbers[i], t)) })) : [0, 1, 2, 3].map((r) => ({ label: "examples " + (r * 6 + 1) + " to " + (r * 6 + 6), tiles: ids.slice(r * 6, r * 6 + 6).map((i) => picture(f, numbers[i], 0)) })).filter((r) => r.tiles.length);
      if (f.wrap[0] && f.wrap[1]) rows.push({ label: "four examples, each repeated 2 × 2", tiles: ids.slice(0, 4).map((i) => picture(f, numbers[i], 0)), times: 2 });
      const look = board(rows, frames > 1 ? 110 : 150), first = surface(256, 256), x = first.getContext("2d"); x.drawImage(picture(f, numbers[0], 0), 0, 0, 256, 256);
      return { ...out, facts: f, image: first.toDataURL("image/png"), sheet: look, look };
    },
    /** Examples from..to as whole numbers from -127 to 127, and their traits from 0 to 255, both in base64. */
    async dataset(from, to) {
      await ready(); const e = window.examples, { facts: f } = factsOf(e), base64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s); };
      const one = f.frames * f.values.length * f.size * f.size, data = new Int8Array((to - from) * one), traits = new Uint8Array((to - from) * f.traits.length);
      for (let n = from; n < to; n++) { const s = example(e, f, n); for (let i = 0, at = (n - from) * one; i < one; i++) data[at + i] = Math.round((s.numbers[i] * 2 - 1) * 127); s.traits.forEach((v, k) => { traits[(n - from) * f.traits.length + k] = Math.round(Math.min(1, Math.max(0, v)) * 255); }); }
      return { data: base64(new Uint8Array(data.buffer)), traits: base64(traits) };
    },
  });
}
/** For craftPage: runs after the page's own kit. */
export const examplesSetup = `function(){(${examplesKit})(${factsOf});}`;
