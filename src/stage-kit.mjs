import { bodyBounds } from "./humanoid/bounds.mjs";
import { curveWeights } from "./humanoid/curve.mjs";
import { transitions } from "./humanoid/transitions.mjs";

// The saved page runs offline. Supply both helpers explicitly so it needs
// no import map or access to the editor.
export const stageKitSource = () => `(${stageKit})(window, ${transitions}, ${bodyBounds}, ${JSON.stringify(curveWeights)})`;

/**
 * The 3D kit: runs inside a page that a model wrote (Game, Build 3D) and in the editor's own preview.
 * It reads GLB files with their skeletons and clips, draws them with one sun and its shadow, builds
 * new models out of simple solids, and writes them as GLB files with named, animated parts.
 *
 * The kit installs on a private object for generated geometry or the browser window for a game.
 * stageKitSource passes every helper to the saved page so it can run offline.
 */
export function stageKit(window = globalThis.window, installBlends = transitions, measure = bodyBounds, curve = curveWeights) {
  const { PI, sin, cos, hypot, max, min, abs, floor, round, sqrt, acos } = Math;
  const RAD = PI / 180;

  /* ---- vectors and matrices, column by column as in glTF ---- */
  const unit = (v) => { const l = hypot(...v) || 1; return v.map((x) => x / l); };
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const IDENT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  function mul(a, b) {
    const o = new Array(16);
    for (let c = 0; c < 16; c += 4) for (let r = 0; r < 4; r++) o[c + r] = a[r] * b[c] + a[4 + r] * b[c + 1] + a[8 + r] * b[c + 2] + a[12 + r] * b[c + 3];
    return o;
  }
  const at = (m, p) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
  function trs([x, y, z], [a, b, c, w], [sx, sy, sz]) {
    return [(1 - 2 * (b * b + c * c)) * sx, 2 * (a * b + c * w) * sx, 2 * (a * c - b * w) * sx, 0,
      2 * (a * b - c * w) * sy, (1 - 2 * (a * a + c * c)) * sy, 2 * (b * c + a * w) * sy, 0,
      2 * (a * c + b * w) * sz, 2 * (b * c - a * w) * sz, (1 - 2 * (a * a + b * b)) * sz, 0, x, y, z, 1];
  }
  const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
  /** Degrees to a quaternion: first about x, then y, then z. One number turns about y, the way a character faces. */
  function quat(turn) {
    const [x, y, z] = (typeof turn === "number" ? [0, turn, 0] : turn || [0, 0, 0]).map((d) => (+d || 0) * RAD / 2);
    return qmul([0, 0, sin(z), cos(z)], qmul([0, sin(y), 0, cos(y)], [sin(x), 0, 0, cos(x)]));
  }
  function slerp(a, b, u, signed = false) {
    let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    if (d < 0 && (!signed || d < -.999)) { b = b.map((v) => -v); d = -d; }
    const t = acos(min(1, d)), [p, q] = t < 1e-4 ? [1 - u, u] : [sin((1 - u) * t) / sin(t), sin(u * t) / sin(t)];
    return unit(a.map((v, i) => p * v + q * b[i]));
  }
  const scaleOf = (s) => (typeof s === "number" ? [s, s, s] : s || [1, 1, 1]);
  function invert(m) { // affine, which every node and camera here is
    const [a, b, c, , d, e, f, , g, h, i, , x, y, z] = m, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, D = 1 / (a * A + b * B + c * C || 1e-12);
    const r = [A * D, (c * h - b * i) * D, (b * f - c * e) * D, B * D, (a * i - c * g) * D, (c * d - a * f) * D, C * D, (b * g - a * h) * D, (a * e - b * d) * D];
    return [r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0, -(r[0] * x + r[3] * y + r[6] * z), -(r[1] * x + r[4] * y + r[7] * z), -(r[2] * x + r[5] * y + r[8] * z), 1];
  }

  /* ---- colors: #hex in, linear light inside, as glTF wants ---- */
  const linear = (v) => (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  function rgb(color, otherwise = [1, 1, 1]) {
    if (Array.isArray(color)) return color.slice(0, 3).map((v) => linear(min(1, max(0, +v || 0))));
    let h = /^#([0-9a-f]{3,8})$/i.exec(String(color ?? "").trim())?.[1];
    if (!h) { if (color != null && color !== "") throw new Error("kit3d: a color must be #rrggbb, not " + color); return otherwise; }
    if (h.length < 6) h = [...h].map((x) => x + x).join("");
    return [0, 2, 4].map((i) => linear(parseInt(h.slice(i, i + 2), 16) / 255));
  }

  /* ---- reading a GLB ---- */
  const KINDS = { 5120: [Int8Array, 127], 5121: [Uint8Array, 255], 5122: [Int16Array, 32767], 5123: [Uint16Array, 65535], 5125: [Uint32Array, 1], 5126: [Float32Array, 1] };
  const WIDTHS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
  const bytesOf = (url) => {
    if (typeof url !== "string") return new Uint8Array(url);
    const text = atob(url.slice(url.indexOf(",") + 1)), out = new Uint8Array(text.length);
    for (let i = 0; i < out.length; i++) out[i] = text.charCodeAt(i);
    return out;
  };
  function unpack(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 20 || v.getUint32(0, true) !== 0x46546c67) throw new Error("kit3d: this is not a GLB file");
    let json, bin = new Uint8Array(0);
    for (let p = 12; p + 8 <= bytes.length;) {
      const size = v.getUint32(p, true), kind = v.getUint32(p + 4, true), part = bytes.subarray(p + 8, p + 8 + size);
      if (kind === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(part)); else if (kind === 0x004e4942) bin = part;
      p += 8 + size;
    }
    const needs = (json.extensionsRequired || []).filter((x) => !/^(EXT_texture_webp|KHR_materials_\w+|KHR_texture_transform|KHR_mesh_quantization)$/.test(x));
    if (needs.length) throw new Error("kit3d: this model is packed in a way the kit cannot read (" + needs.join(", ") + ")");
    return { json, bin };
  }
  function numbers({ json, bin }, index) {
    const a = json.accessors[index], [Type, full] = KINDS[a.componentType], w = WIDTHS[a.type], n = a.count * w, size = Type.BYTES_PER_ELEMENT;
    const out = a.componentType === 5125 || (!a.normalized && full > 1 && w === 1) ? new Uint32Array(n) : new Float32Array(n);
    const fill = (acc, view, count, put) => {
      const bv = json.bufferViews[view], start = (bv.byteOffset || 0) + (acc.byteOffset || 0), stride = bv.byteStride || size * put.width, dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
      const get = { 1: put.T === Int8Array ? "getInt8" : "getUint8", 2: put.T === Int16Array ? "getInt16" : "getUint16", 4: put.T === Float32Array ? "getFloat32" : "getUint32" }[put.T.BYTES_PER_ELEMENT];
      for (let i = 0; i < count; i++) for (let k = 0; k < put.width; k++) put.set(i, k, dv[get](start + i * stride + k * put.T.BYTES_PER_ELEMENT, true));
    };
    const scale = a.normalized ? 1 / full : 1;
    if (a.bufferView != null) fill(a, a.bufferView, a.count, { T: Type, width: w, set: (i, k, v) => { out[i * w + k] = v * scale; } });
    if (a.sparse) {
      const { count, indices, values } = a.sparse, where = new Uint32Array(count);
      fill(indices, indices.bufferView, count, { T: KINDS[indices.componentType][0], width: 1, set: (i, _, v) => { where[i] = v; } });
      fill(values, values.bufferView, count, { T: Type, width: w, set: (i, k, v) => { out[where[i] * w + k] = v * scale; } });
    }
    return out;
  }
  function smooth(pos, idx) { // normals for a file that has none
    const n = new Float32Array(pos.length), p = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    for (let i = 0; i < idx.length; i += 3) { const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]], f = cross(sub(p(b), p(a)), sub(p(c), p(a))); for (const v of [a, b, c]) for (let k = 0; k < 3; k++) n[v * 3 + k] += f[k]; }
    for (let i = 0; i < n.length; i += 3) { const l = hypot(n[i], n[i + 1], n[i + 2]) || 1; n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; }
    return n;
  }

  const files = new Map(), drawn = new Set(), spoken = new Set();
  let sight = () => null; // for the playtest: see standing()
  /** Read a GLB (a data URL or bytes). Its shape is ready at once; pictures on it appear when they are decoded. */
  function model(source) {
    if (source && source.parts && source.nodes) return source; if (typeof source === "string" && files.has(source)) return files.get(source);
    const file = unpack(bytesOf(source)), { json } = file, read = (i) => numbers(file, i), pictures = [];
    const picture = (texture) => {
      const t = json.textures?.[texture?.index], image = json.images?.[t?.extensions?.EXT_texture_webp?.source ?? t?.source];
      if (!image) return null;
      const which = json.images.indexOf(image);
      if (pictures[which]) return pictures[which];
      const bv = json.bufferViews[image.bufferView] || {}, bits = file.bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + (bv.byteLength || 0));
      let text = ""; for (let i = 0; i < bits.length; i += 8192) text += String.fromCharCode(...bits.subarray(i, i + 8192));
      const el = new Image(); el.src = image.uri?.startsWith("data:") ? image.uri : `data:${image.mimeType || "image/png"};base64,${btoa(text)}`;
      return pictures[which] = el;
    };
    const nodes = (json.nodes || []).map((n) => ({ name: n.name || "", matrix: n.matrix, t: n.translation || [0, 0, 0], r: n.rotation || [0, 0, 0, 1], s: n.scale || [1, 1, 1], parent: -1, mesh: n.mesh, skin: n.skin }));
    (json.nodes || []).forEach((n, i) => (n.children || []).forEach((c) => { nodes[c].parent = i; }));
    const order = [], visit = (i) => { order.push(i); (json.nodes[i].children || []).forEach(visit); };
    (json.scenes?.[json.scene || 0]?.nodes || nodes.map((_, i) => i).filter((i) => nodes[i].parent < 0)).forEach(visit);
    let morphSize = 0;
    function morphs(p, count, i) {
      const targets = p.targets || [];
      if (!targets.length) return null;
      if (targets.length > 128 || (morphSize += targets.length * count * 3) > 24000000)
        throw new Error("kit3d: too many morph targets");
      const n = nodes[i], w = json.nodes[i].weights ?? json.meshes[n.mesh].weights ?? Array(targets.length).fill(0);
      if (w.length !== targets.length || !w.every(Number.isFinite) || n.morph && n.morph.length !== w.length)
        throw new Error("kit3d: invalid morph weights");
      n.morph = w;
      const delta = id => {
        if (id == null) return null;
        const a = json.accessors[id];
        if (a.type !== "VEC3" || a.count !== count) throw new Error("kit3d: invalid morph data");
        return read(id);
      };
      return targets.map(t => ({ pos: delta(t.POSITION), nor: delta(t.NORMAL) }));
    }
    const parts = [];
    for (const i of order) for (const p of json.meshes?.[nodes[i].mesh]?.primitives || []) {
      if ((p.mode ?? 4) !== 4 || p.attributes.POSITION == null) continue;
      const pos = Float32Array.from(read(p.attributes.POSITION)), count = pos.length / 3, idx = p.indices != null ? Uint32Array.from(read(p.indices)) : Uint32Array.from({ length: count }, (_, k) => k);
      const m = json.materials?.[p.material] || {}, pbr = m.pbrMetallicRoughness || {}, map = pbr.baseColorTexture || m.extensions?.KHR_materials_pbrSpecularGlossiness?.diffuseTexture, a = p.attributes;
      let color = a.COLOR_0 != null ? read(a.COLOR_0) : null;
      if (color && json.accessors[a.COLOR_0].type === "VEC3") color = Float32Array.from({ length: count * 4 }, (_, k) => (k % 4 === 3 ? 1 : color[floor(k / 4) * 3 + k % 4]));
      parts.push({ node: i, pos, idx, morphs: morphs(p, count, i), nor: a.NORMAL != null ? read(a.NORMAL) : smooth(pos, idx), uv: map && a["TEXCOORD_" + (map.texCoord || 0)] != null ? read(a["TEXCOORD_" + (map.texCoord || 0)]) : null, color,
        joints: nodes[i].skin != null && a.JOINTS_0 != null ? Float32Array.from(read(a.JOINTS_0)) : null, weights: a.WEIGHTS_0 != null ? read(a.WEIGHTS_0) : null,
        look: { color: pbr.baseColorFactor || [1, 1, 1, 1], metal: pbr.metallicFactor ?? (pbr.metallicRoughnessTexture ? 0 : 1), rough: pbr.roughnessFactor ?? 1, glow: (m.emissiveFactor || [0, 0, 0]).map((v) => v * (m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1)),
          picture: picture(map), alpha: m.alphaMode || "OPAQUE", cut: m.alphaCutoff ?? .5, both: !!m.doubleSided } });
    }
    const skins = (json.skins || []).map((s) => { const inv = s.inverseBindMatrices != null ? read(s.inverseBindMatrices) : null; return { joints: s.joints, inverse: s.joints.map((_, i) => (inv ? Array.from(inv.subarray(i * 16, i * 16 + 16)) : IDENT)) }; });
    const clipNames = new Set();
    const clips = (json.animations || []).map((a, i) => {
      let seconds = 0;
      const tracks = a.channels.filter((c) => c.target.node != null && /^(translation|rotation|scale|weights)$/.test(c.target.path)).map((c) => {
        const s = a.samplers[c.sampler], times = read(s.input), values = read(s.output), w = c.target.path === "weights" ? nodes[c.target.node]?.morph?.length : c.target.path === "rotation" ? 4 : 3;
        if (!w || c.target.path === "weights" && values.length !== w * times.length * (s.interpolation === "CUBICSPLINE" ? 3 : 1)) throw new Error("kit3d: invalid animation weights");
        seconds = max(seconds, times[times.length - 1] || 0);
        return { node: c.target.node, path: c.target.path, times, w, step: s.interpolation === "STEP", cubic: c.target.path === "weights" && s.interpolation === "CUBICSPLINE", values: c.target.path !== "weights" && s.interpolation === "CUBICSPLINE" ? Float32Array.from({ length: times.length * w }, (_, k) => values[(floor(k / w) * 3 + 1) * w + k % w]) : values };
      });
      // The selector and pose() use labels. Distinguish an unnamed or repeated
      // clip without changing any of the original animation records.
      const label = a.name || "clip" + (i + 1);
      let name = label;
      for (let suffix = 2; clipNames.has(name); suffix++) name = label + " " + suffix;
      clipNames.add(name);
      const poses = a.extras?.nanoodlePoses;
      const peaks = Array.isArray(poses) ? poses.slice(0, 8).filter((t) => Number.isFinite(t) && t > 0 && t < 1) : [];
      const travel = a.extras?.travel;
      const moveset = a.extras?.nanoodleMoveset === 1;
      const stride = moveset && Array.isArray(travel) && travel.length === 3 && travel.every(Number.isFinite);
      return { name, seconds: seconds || 1, loop: a.extras?.loop !== false, tracks, peaks,
        ...(moveset && { moveset: true }), ...(stride && { travel }) };
    });
    const made = { nodes, order, parts: joined(nodes, order, parts, clips), skins, clips, json, bin: file.bin, triangles: parts.reduce((n, p) => n + p.idx.length / 3, 0), names: nodes.map((n) => n.name).filter(Boolean) };
    const rig = json.asset?.extras?.nanoodleFace;
    if (rig?.version === 1 && Array.isArray(rig.bindings)) {
      const keys = new Set();
      for (const [id, labels] of rig.bindings) {
        if (!Array.isArray(labels) || labels.length !== nodes[id]?.morph?.length) throw new Error("kit3d: invalid face controls");
        nodes[id].controls = labels;
        for (const key of labels) if (typeof key === "string") keys.add(key);
      }
      const line = clips.find(c => c.name === rig.clip && c.tracks.some(t => t.path === "weights"));
      made.face = { version: 1, front: rig.front, controls: [...keys], gestures: Object.keys(rig.poses || {}),
        ...(rig.dialogue && !line && { dialogue: true }),
        ...(line && { clip: line.name, seconds: line.seconds }) };
    }
    Object.assign(made, bounds(made));
    if (clips.some((c) => c.moveset)) blends.prepare(made);
    if (typeof source === "string") { files.set(source, made); made.source = source; } return made;
  }

  /** Fewer, larger pieces to draw: everything that no clip moves on its own is laid into what carries it. */
  function joined(nodes, order, parts, clips) {
    const moves = new Set(clips.flatMap((c) => c.tracks.map((t) => t.node))), world = new Array(nodes.length).fill(IDENT), carrier = [], here = [];
    for (const i of order) { const n = nodes[i], local = n.matrix || trs(n.t, n.r, n.s); world[i] = n.parent >= 0 ? mul(world[n.parent], local) : local; carrier[i] = moves.has(i) ? i : n.parent >= 0 ? carrier[n.parent] : -1; here[i] = moves.has(i) ? IDENT : n.parent >= 0 ? mul(here[n.parent], local) : local; }
    let root = -1; const out = [], groups = new Map();
    for (const p of parts) {
      if (p.joints || p.morphs) { out.push(p); continue; }
      const c = carrier[p.node], { picture, ...plain } = p.look, key = [c, picture ? parts.findIndex((q) => q.look.picture === picture) : "", !!p.uv, !!p.color, JSON.stringify(plain)].join("|"), blend = p.look.alpha === "BLEND"; // see-through parts are sorted one by one
      if (!groups.has(key) || blend) { const g = []; groups.set(key, g); out.push(g); g.carrier = c; } groups.get(key).push(p);
    }
    return out.map((g) => {
      if (!Array.isArray(g)) return g; if (g.carrier < 0 && root < 0) { root = nodes.length; nodes.push({ name: "", t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1], parent: -1 }); order.push(root); }
      const total = (k) => g.reduce((n, p) => n + p[k].length, 0), pos = new Float32Array(total("pos")), nor = new Float32Array(pos.length), idx = new Uint32Array(total("idx")), uv = g[0].uv && new Float32Array(total("uv")), color = g[0].color && new Float32Array(total("color")); let v = 0, f = 0;
      for (const p of g) {
        const m = here[p.node], side = [cross(m.slice(4, 7), m.slice(8, 11)), cross(m.slice(8, 11), m.slice(0, 3)), cross(m.slice(0, 3), m.slice(4, 7))], flip = dot(m.slice(0, 3), side[0]) < 0, n = p.pos.length / 3;
        for (let i = 0; i < n; i++) { const q = at(m, p.pos.subarray(i * 3, i * 3 + 3)), a = p.nor.subarray(i * 3, i * 3 + 3), e = unit([0, 1, 2].map((r) => (side[0][r] * a[0] + side[1][r] * a[1] + side[2][r] * a[2]) * (flip ? -1 : 1))); pos.set(q, (v + i) * 3); nor.set(e, (v + i) * 3); }
        if (uv) uv.set(p.uv, v * 2); if (color) color.set(p.color, v * 4); for (let i = 0; i < p.idx.length; i++) idx[f + i] = v + p.idx[flip ? i - i % 3 + [0, 2, 1][i % 3] : i]; v += n; f += p.idx.length;
      }
      return { ...g[0], node: g.carrier < 0 ? root : g.carrier, pos, nor, idx, uv, color };
    });
  }

  const bones = (m, world, skin) => m.skins[skin].joints.map((j, i) => mul(world[j], m.skins[skin].inverse[i]));
  const blends = installBlends({ measure, curve, at, mul, sub, dot, unit, cross, trs, slerp, qmul, bones });

  // Pose data is per actor. A second actor can use the same model at another
  // time, or wink while the first actor speaks.
  function facial(m, face) {
    if (!face || !m.face) return null;
    const manual = new Map(), poses = m.json.asset.extras.nanoodleFace.poses;
    const clamp = v => Number.isFinite(v) ? min(1, max(0, v)) : 0;
    const active = m.face.gestures.filter(name => Object.hasOwn(face, name) && poses[name] && typeof poses[name] === "object");
    const mouth = name => /^(aa|ee|ih|oh|ou|mbp|fv|ss|sh|l|dd|rr)$/.test(name);
    const total = names => names.reduce((s, name) => s + clamp(face[name]), 0);
    const seal = active.includes("mbp") ? clamp(face.mbp) : 0;
    const lips = total(active.filter(name => mouth(name) && name !== "mbp"));
    const mood = total(active.filter(name => !mouth(name) && name !== "blink"));
    // Cross-fade competing shapes. A full M/B/P must close even if an
    // open vowel was left active. The last layer can close either eye.
    for (const name of active) {
      if (name === "blink") continue;
      const gain = clamp(face[name]) * (name === "mbp" ? 1 : mouth(name)
        ? min(1, (1 - seal) / max(1e-8, lips)) : 1 / max(1, mood));
      for (const [key, v] of Object.entries(poses[name]))
        manual.set(key, clamp((manual.get(key) || 0) + gain * clamp(v)));
    }
    if (active.includes("blink")) for (const [key, v] of Object.entries(poses.blink))
      manual.set(key, max(manual.get(key) || 0, clamp(face.blink) * clamp(v)));
    for (const key of m.face.controls) if (Object.hasOwn(face, key) && !active.includes(key)) manual.set(key, clamp(face[key]));
    return manual;
  }
  function sample(k,t) {
    let lo = 0, hi = k.times.length;
    while (lo < hi) { const at = (lo + hi) >>> 1; if (k.times[at] <= t) lo = at + 1; else hi = at; }
    const a = max(0, lo - 1), b = min(k.times.length - 1, lo), span = k.times[b] - k.times[a];
    const u = k.step || span <= 0 ? 0 : min(1, max(0, (t - k.times[a]) / span));
    const row = (i, part = 1) => { const j = (k.cubic ? i * 3 + part : i) * k.w; return Array.from(k.values.subarray(j, j+k.w)); };
    const left = row(a);
    if (!u) return left;
    const right = row(b);
    if (k.path === "rotation") return slerp(left, right, u);
    if (!k.cubic) return left.map((x,i) => x + u * (right[i] - x));
    const out = row(a,2), into = row(b,0), q = u*u, r = q*u;
    return left.map((x,i) => (2*r-3*q+1)*x + (r-2*q+u)*span*out[i] + (3*q-2*r)*right[i] + (r-q)*span*into[i]);
  }
  /** Where every node is at one moment of a clip. Two clips can be blended. */
  function pose(m, { clip, time = 0, loop: asked, from, blend = 1, face, speech } = {}) {
    const moved = (name, t, once = false) => {
      const c = name == null ? null : m.clips.find((x) => x.name === name) || null, out = new Map(); if (!c) return out; const loop = once ? false : asked ?? c.loop;
      t = loop ? ((t % c.seconds) + c.seconds) % c.seconds : min(max(0, t), c.seconds);
      for (const k of c.tracks) {
        if (!out.has(k.node)) out.set(k.node, {}); out.get(k.node)[k.path] = sample(k,t);
      }
      return out;
    };
    const now = moved(clip, time), before = from && blend < 1 ? moved(from.clip, from.time || 0) : null, world = new Array(m.nodes.length).fill(IDENT);
    const fade = before && blend > 0 && blends.between(m, from.clip, clip, before, now, blend);
    const speaking = m.face?.clip && Number.isFinite(speech) ? moved(m.face.clip, speech, true) : null;
    const live = speech?.model === m && speech.weights;
    const manual = facial(m, face);
    for (const i of m.order) {
      const n = m.nodes[i], a = now.get(i), b = before?.get(i); let local;
      if (n.morph) {
        let values = a?.weights || n.morph;
        if (before) values = (b?.weights || n.morph).map((v,j) => v + blend * (values[j] - v));
        const voice = speaking?.get(i)?.weights;
        if (voice && n.controls) values = values.map((v,j) => n.controls[j] ? voice[j] : v);
        if (live && n.controls) values = values.map((v,j) => Number.isFinite(live[n.controls[j]]) ? live[n.controls[j]] : v);
        if (manual && n.controls) values = values.map((v,j) => manual.get(n.controls[j]) ?? v);
        (world.morph ??= new Map()).set(i, values);
      }
      if (n.matrix) local = n.matrix; else {
        let [t, r, s] = [a?.translation || n.t, a?.rotation || n.r, a?.scale || n.s];
        if (before) { const [t0, r0, s0] = [b?.translation || n.t, b?.rotation || n.r, b?.scale || n.s], mix = (x, y) => x.map((v, k) => v + blend * (y[k] - v)); t = mix(t0, t); s = mix(s0, s); r = fade?.rotations?.[i] || slerp(r0, r, blend); }
        local = trs(t, r, s);
      }
      world[i] = n.parent >= 0 ? mul(world[n.parent], local) : local;
    }
    if (fade) blends.adjust(m, fade.rig, world, blend, before, now);
    return world;
  }
  // Morph in mesh space, before the skin. Cache just one pose per primitive,
  // including for the depth pass. Do not allocate a GL buffer on each frame.
  const morphCache = new WeakMap();
  function shape(p, weights) {
    if (!p.morphs || !weights) return p;
    let pose = morphCache.get(p);
    if (pose && weights.every((x,i) => x === pose.last[i])) return pose;
    if (!pose) {
      pose = { pos: new Float32Array(p.pos.length), nor: new Float32Array(p.nor.length), revision: 0 };
      morphCache.set(p, pose);
    }
    pose.last = [...weights]; pose.revision++;
    pose.pos.set(p.pos); pose.nor.set(p.nor);
    for (let i=0;i<weights.length;i++) {
      const v = weights[i], t = p.morphs[i];
      if (!v) continue;
      if (t.pos) for (let j=0;j<t.pos.length;j++) pose.pos[j] += v * t.pos[j];
      if (t.nor) for (let j=0;j<t.nor.length;j++) pose.nor[j] += v * t.nor[j];
    }
    return pose;
  }
  function* points(m, world, samples = Infinity) { // every corner as it stands in this pose
    for (const p of m.parts) {
      const b = p.joints && bones(m, world, m.nodes[p.node].skin);
      const pos = shape(p, world.morph?.get(p.node)).pos;
      const stride = max(1, floor(pos.length / 3 / samples));
      for (let i = 0; i < p.pos.length / 3; i += stride) {
        const v = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
        if (!b) { yield at(world[p.node], v); continue; }
        const o = [0, 0, 0]; for (let k = 0; k < 4; k++) { const w = p.weights[i * 4 + k]; if (w) { const q = at(b[p.joints[i * 4 + k]], v); for (let r = 0; r < 3; r++) o[r] += w * q[r]; } } yield o;
      }
    }
  }
  function bounds(m, how) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of points(m, pose(m, how))) for (let k = 0; k < 3; k++) { if (p[k] < lo[k]) lo[k] = p[k]; if (p[k] > hi[k]) hi[k] = p[k]; }
    return lo[0] === Infinity ? { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] } : { min: lo, max: hi, size: sub(hi, lo) };
  }

  /* ---- drawing ---- */
  const VERTEX = `#version 300 es
precision highp float; in vec3 aPos, aNor; in vec2 aUv; in vec4 aCol, aJoint, aWeight; uniform mat4 uModel, uView, uSun; uniform bool uSkin; uniform highp sampler2D uBones; out vec3 vPos, vNor; out vec2 vUv; out vec4 vCol, vSun;
mat4 bone(float j) { int r = int(j + .5); return mat4(texelFetch(uBones, ivec2(0, r), 0), texelFetch(uBones, ivec2(1, r), 0), texelFetch(uBones, ivec2(2, r), 0), texelFetch(uBones, ivec2(3, r), 0)); }
void main() { mat4 m = uSkin ? uModel * (bone(aJoint.x) * aWeight.x + bone(aJoint.y) * aWeight.y + bone(aJoint.z) * aWeight.z + bone(aJoint.w) * aWeight.w) : uModel;
  vec4 p = m * vec4(aPos, 1.); vPos = p.xyz; vNor = transpose(inverse(mat3(m))) * aNor; vUv = aUv; vCol = aCol; vSun = uSun * p; gl_Position = uView * p; }`;
  const FRAGMENT = `#version 300 es
precision highp float; in vec3 vPos, vNor; in vec2 vUv; in vec4 vCol, vSun; out vec4 color; uniform bool uShade, uHasMap, uShadows, uShine; uniform vec4 uColor; uniform vec3 uGlow, uEye, uToSun, uSunColor, uSkyLight, uGroundLight, uFog, uTint; uniform vec2 uFogRange; uniform float uMetal, uRough, uCut, uSolid; uniform sampler2D uMap; uniform highp sampler2DShadow uShadow;
void main() { vec4 base = uColor * vCol; if (uHasMap) { vec4 t = texture(uMap, vUv); base *= vec4(pow(t.rgb, vec3(2.2)), t.a); } if (uCut > 0. && base.a < uCut) discard; if (!uShade) { color = vec4(1.); return; } if (uShine) { color = vec4(pow(base.rgb * uTint, vec3(1. / 2.2)) * mix(1., base.a, uSolid), mix(1., base.a, uSolid)); return; }
  vec3 n = normalize(vNor), v = normalize(uEye - vPos); if (!gl_FrontFacing) n = -n; vec3 l = uToSun, h = normalize(l + v); float nl = max(dot(n, l), 0.), lit = 1.;
  if (uShadows && nl > 0.) { vec3 s = vSun.xyz / vSun.w * .5 + .5; if (all(greaterThan(s, vec3(0.))) && all(lessThan(s, vec3(1.)))) { lit = 0.; float px = 1. / float(textureSize(uShadow, 0).x); for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) lit += texture(uShadow, vec3(s.xy + vec2(i, j) * px, s.z - max(.0035 * (1. - nl), .0008))); lit /= 9.; } }
  vec3 albedo = base.rgb * uTint, f0 = mix(vec3(.04), albedo, uMetal); float a = max(uRough * uRough, .02), nh = max(dot(n, h), 0.), d = nh * nh * (a * a - 1.) + 1., spec = a * a / (4. * d * d * max(max(dot(l, h), 0.) * max(dot(l, h), 0.), .1) * (a + .5));
  vec3 around = mix(uGroundLight, uSkyLight, n.y * .5 + .5), c = albedo * (1. - uMetal * .85) * (around + uSunColor * nl * lit) + f0 * (uSunColor * nl * lit * min(spec, 8.) + around * (.25 + .75 * uMetal) * (1. - uRough * .6)) + uSkyLight * .12 * pow(1. - max(dot(n, v), 0.), 3.) + uGlow;
  if (uFogRange.y > 0.) c = mix(c, uFog, smoothstep(uFogRange.x, uFogRange.y, distance(uEye, vPos)));
  c = c / (1. + max(max(c.r, max(c.g, c.b)) - .8, 0.) * .6); float alpha = mix(1., base.a, uSolid); color = vec4(pow(max(c, 0.), vec3(1. / 2.2)) * alpha, alpha); }`;
  const LIGHT = { from: [4, 7, 5], color: "#fff1dc", power: 2.2 };

  /** A flat square that faces +z, for the screens of a scene. */
  const PANE = { pos: [-.5, -.5, 0, .5, -.5, 0, .5, .5, 0, -.5, .5, 0], nor: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], uv: [0, 1, 1, 1, 1, 0, 0, 0], idx: new Uint32Array([0, 1, 2, 0, 2, 3]), look: { color: [1, 1, 1, 1], glow: [0, 0, 0], metal: 0, rough: 1, alpha: "OPAQUE" } };
  /** A canvas to draw 3D scenes on. A game copies it with drawImage. */
  function view(width = 960, height = 540, { antialias = true } = {}) {
    const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
    const gl = canvas.getContext("webgl2", { alpha: true, antialias, preserveDrawingBuffer: true });
    if (!gl) throw new Error("kit3d: this browser cannot draw 3D (no WebGL 2)");
    const shader = (kind, text) => { const s = gl.createShader(kind); gl.shaderSource(s, text); gl.compileShader(s); return s; };
    const program = gl.createProgram(); gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX)); gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    ["aPos", "aNor", "aUv", "aCol", "aJoint", "aWeight"].forEach((n, i) => gl.bindAttribLocation(program, i, n)); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("kit3d: " + (gl.getProgramInfoLog(program) || "the shader does not link"));
    const u = {}; for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) { const { name } = gl.getActiveUniform(program, i); u[name] = gl.getUniformLocation(program, name); }
    const SIDE = 1024, depth = gl.createTexture(), frame = gl.createFramebuffer(); gl.bindTexture(gl.TEXTURE_2D, depth); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SIDE, SIDE);
    for (const [k, v] of [[gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0); gl.drawBuffers([gl.NONE]); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const boneMap = gl.createTexture(), ready = new WeakMap(), maps = new WeakMap();
    function upload(part, weights) {
      const known = ready.get(part), geometry = shape(part, weights);
      if (known) {
        if (known.revision !== geometry.revision) {
          gl.bindBuffer(gl.ARRAY_BUFFER, known.buffers[0]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, geometry.pos);
          gl.bindBuffer(gl.ARRAY_BUFFER, known.buffers[1]); gl.bufferSubData(gl.ARRAY_BUFFER, 0, geometry.nor);
          known.revision = geometry.revision;
        }
        return known.vao;
      }
      const buffers = [];
      const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
      const put = (slot, data, size, otherwise) => { if (!data) { gl.disableVertexAttribArray(slot); gl.vertexAttrib4f(slot, ...otherwise); return; } gl.bindBuffer(gl.ARRAY_BUFFER, buffers[slot] = gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, data instanceof Float32Array ? data : Float32Array.from(data), gl.STATIC_DRAW); gl.enableVertexAttribArray(slot); gl.vertexAttribPointer(slot, size, gl.FLOAT, false, 0, 0); };
      put(0, geometry.pos, 3); put(1, geometry.nor, 3); put(2, part.uv, 2, [0, 0, 0, 0]); put(3, part.color, 4, [1, 1, 1, 1]); put(4, part.joints, 4, [0, 0, 0, 0]); put(5, part.weights, 4, [1, 0, 0, 0]);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, part.idx, gl.STATIC_DRAW); ready.set(part, { vao, buffers, revision: geometry.revision }); return vao;
    }
    function pictureOf(image) {
      if (image?.getContext) { // a canvas: its picture changes from frame to frame
        if (!image.width || !image.height) return null; const known = maps.get(image), t = known || gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        if (!known) { for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); maps.set(image, t); } return t;
      }
      if (!image || !image.complete || !image.naturalWidth) return null;
      if (maps.has(image)) return maps.get(image);
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image); gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); maps.set(image, t); return t;
    }
    const cube = (r) => [1 / r, 0, 0, 0, 0, 1 / r, 0, 0, 0, 0, -1 / (r * 4), 0, 0, 0, 0, 1];
    function camera(eye, look) { const z = unit(sub(eye, look)), x = unit(cross(abs(z[1]) > .999 ? [0, 0, 1] : [0, 1, 0], z)), y = cross(z, x); return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]; }
    let last = IDENT;
    /**
     * scene: { eye, look, fov, flat (a flat view this many units tall), sky: "#hex" | [top, bottom] | null, sun: { from, color, power }, light: "#hex" | [above, below],
     *   fog: { color, near, far }, shadows, shadowSize, screens: [{ picture, at, turn, scale, size: [w, h], tint, alpha, hide }], things: [{ model, at, turn, scale, clip, time, loop, from, blend, face, speech, tint, alpha, hide }] }
     */
    function draw(scene = {}) {
      for (const thing of scene.things || []) if (thing?.model?.source && !thing.hide) {
        drawn.add(thing.model.source);
        if (thing.speech?.model === thing.model && thing.speech.spoken) spoken.add(thing.model.source);
      }
      const eye = scene.eye || [4, 3, 6], look = scene.look || [0, 1, 0], aspect = canvas.width / canvas.height, far = scene.far || 400, near = scene.near || .05, f = 1 / Math.tan((scene.fov || 45) * RAD / 2);
      const lens = scene.flat ? [2 / (scene.flat * aspect), 0, 0, 0, 0, 2 / scene.flat, 0, 0, 0, 0, -2 / (far - near), 0, 0, 0, -(far + near) / (far - near), 1] : [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0];
      last = mul(lens, camera(eye, look)); sight = (spot, behind) => standing(scene.things || [], spot, eye, behind);
      if (window.__nanoodleQuiet?.()) return canvas; // nobody looks at this frame of a playtest
      const sun = { ...LIGHT, ...scene.sun }, toSun = unit(sun.from), reach = scene.shadowSize || max(3, min(60, hypot(...sub(eye, look)) * 1.1));
      const sunView = mul(cube(reach), camera(look.map((v, i) => v + toSun[i] * reach * 2), look)); // looks at the same spot, from the sun
      const [above, below] = Array.isArray(scene.light) ? scene.light : scene.light ? [scene.light, scene.light] : ["#a9b9d6", "#6b5d50"], shadows = scene.shadows !== false;
      // Finish image uploads and mipmaps before clearing the frame. An
      // upload mid-pass can lose earlier draws on multisampled targets.
      // Reuse a screen's canvas texture across the shadow and color passes.
      gl.activeTexture(gl.TEXTURE0);
      const jobs = []; for (const thing of scene.things || []) {
        if (!thing || thing.hide || !thing.model) continue; const m = thing.model, place = trs(thing.at || [0, 0, 0], quat(thing.turn), scaleOf(thing.scale)), world = pose(m, thing), skins = new Map();
        for (const part of m.parts) { const skin = part.joints ? m.nodes[part.node].skin : null; if (skin != null && !skins.has(skin)) skins.set(skin, Float32Array.from(bones(m, world, skin).flat())); const clear = part.look.alpha === "BLEND" || (thing.alpha ?? 1) < 1, where = skin == null ? mul(place, world[part.node]) : place;
          jobs.push({ part, thing, where, map: pictureOf(part.look.picture), weights: world.morph?.get(part.node), bones: skins.get(skin), clear, away: clear ? hypot(...sub([where[12], where[13], where[14]], eye)) : 0 }); }
      }
      for (const s of scene.screens || []) if (s && !s.hide && s.picture) {
        const [w, h] = s.size || [1.6, .9], where = mul(trs(s.at || [0, 0, 0], quat(s.turn), scaleOf(s.scale)), [w, 0, 0, 0, 0, h, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), clear = (s.alpha ?? 1) < 1;
        jobs.push({ part: PANE, thing: s, where, picture: s.picture, map: pictureOf(s.picture), clear, away: clear ? hypot(...sub([where[12], where[13], where[14]], eye)) : 0 });
      }
      jobs.sort((a, b) => a.clear - b.clear || b.away - a.away); gl.useProgram(program); gl.enable(gl.DEPTH_TEST); gl.uniform1i(u.uMap, 0); gl.uniform1i(u.uShadow, 1); gl.uniform1i(u.uBones, 2); gl.uniformMatrix4fv(u.uSun, false, sunView);
      const pass = (shade) => { for (const { part, thing, where, bones: b, clear, picture, map, weights } of jobs) {
        if (!shade && clear) continue; const k = part.look; gl.bindVertexArray(upload(part, weights)); gl.uniformMatrix4fv(u.uModel, false, where); gl.uniform1i(u.uSkin, b ? 1 : 0);
        if (b) { gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, boneMap); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, b.length / 16, 0, gl.RGBA, gl.FLOAT, b); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); }
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, map); gl.uniform1i(u.uHasMap, map ? 1 : 0); gl.uniform1i(u.uShine, picture ? 1 : 0); gl.uniform4f(u.uColor, k.color[0], k.color[1], k.color[2], k.color[3] * (thing.alpha ?? 1)); gl.uniform3fv(u.uTint, rgb(thing.tint)); gl.uniform3fv(u.uGlow, k.glow); gl.uniform1f(u.uMetal, k.metal); gl.uniform1f(u.uRough, k.rough); gl.uniform1f(u.uCut, k.alpha === "MASK" ? k.cut : 0); gl.uniform1f(u.uSolid, clear ? 1 : 0);
        if (k.both || !shade) gl.disable(gl.CULL_FACE); else { gl.enable(gl.CULL_FACE); const d = where[0] * (where[5] * where[10] - where[6] * where[9]) - where[4] * (where[1] * where[10] - where[2] * where[9]) + where[8] * (where[1] * where[6] - where[2] * where[5]); gl.frontFace(d < 0 ? gl.CW : gl.CCW); }
        if (clear) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); } gl.drawElements(gl.TRIANGLES, part.idx.length, gl.UNSIGNED_INT, 0); if (clear) { gl.disable(gl.BLEND); gl.depthMask(true); }
      } };
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null); gl.uniform1i(u.uShade, 0);
      if (shadows) { gl.bindFramebuffer(gl.FRAMEBUFFER, frame); gl.viewport(0, 0, SIDE, SIDE); gl.clear(gl.DEPTH_BUFFER_BIT); gl.uniformMatrix4fv(u.uView, false, sunView); pass(false); gl.bindFramebuffer(gl.FRAMEBUFFER, null); }
      gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (scene.sky) { const tones = [].concat(scene.sky), rows = 48; gl.enable(gl.SCISSOR_TEST); for (let i = 0; i < rows; i++) { const y0 = floor(i * canvas.height / rows), y1 = floor((i + 1) * canvas.height / rows), a = rgb(tones[tones.length - 1]), b = rgb(tones[0]), t = i / (rows - 1), c = a.map((v, k) => (v + (b[k] - v) * t) ** (1 / 2.2)); gl.scissor(0, y0, canvas.width, y1 - y0); gl.clearColor(...c, 1); gl.clear(gl.COLOR_BUFFER_BIT); } gl.disable(gl.SCISSOR_TEST); }
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, depth); gl.uniform1i(u.uShade, 1); gl.uniform1i(u.uShadows, shadows ? 1 : 0); gl.uniformMatrix4fv(u.uView, false, last); gl.uniform3fv(u.uEye, eye); gl.uniform3fv(u.uToSun, toSun); gl.uniform3fv(u.uSunColor, rgb(sun.color).map((v) => v * sun.power)); gl.uniform3fv(u.uSkyLight, rgb(above)); gl.uniform3fv(u.uGroundLight, rgb(below).map((v) => v * .8));
      gl.uniform3fv(u.uFog, rgb(scene.fog?.color)); gl.uniform2f(u.uFogRange, scene.fog?.near ?? 0, scene.fog ? scene.fog.far ?? 60 : 0); pass(true);
      // Submit the multisampled pass before another canvas copies the
      // frame. This queues the work without waiting for GPU completion.
      if (antialias) gl.flush();
      gl.bindVertexArray(null); return canvas;
    }
    /** Where a point of the world is on the canvas: [x, y, true when it is in front of the camera]. */
    const project = ([x, y, z]) => { const w = last[3] * x + last[7] * y + last[11] * z + last[15], p = at(last, [x, y, z]); return [(p[0] / w * .5 + .5) * canvas.width, (.5 - p[1] / w * .5) * canvas.height, w > 0]; };
    /** Can the hero be seen? Looks for the thing that stands at this point of the world → null when nothing does, "outside" the picture, "behind" something, or "". */
    function standing(things, spot, eye, behind) {
      const there = things.filter((t) => t?.model && !t.hide && t.at && hypot(t.at[0] - spot[0], t.at[2] - spot[2]) < .05), hero = there.find((t) => t.model.source) || there.sort((a, b) => hypot(...(a.model.size || [0])) - hypot(...(b.model.size || [0])))[0]; if (!hero) return null;
      const tall = (hero.model.size?.[1] || 0) * scaleOf(hero.scale)[1], [middle, head] = [.5, .85].map((up) => [hero.at[0], (hero.at[1] || 0) + tall * up, hero.at[2]]), [x, y, front] = project(middle);
      if (!(front && x >= 0 && y >= 0 && x <= canvas.width && y <= canvas.height)) return "outside";
      const others = behind ? things.filter((t) => t?.model && t !== hero && !t.hide && (t.alpha ?? 1) > .6) : []; return behind && covered(others, eye, middle) && covered(others, eye, head) ? "behind" : "";
    }
    /** Is there a surface between two points? Characters with a skin and see-through parts do not count. */
    const covered = (things, from, to) => things.some((thing) => {
      const m = thing.model, place = trs(thing.at || [0, 0, 0], quat(thing.turn), scaleOf(thing.scale)), world = pose(m, thing);
      return m.parts.some((part) => {
        if (part.joints || part.look.alpha === "BLEND") return false; const { pos, idx } = part;
        if (!part.box) { const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < pos.length; i++) { const k = i % 3; low[k] = min(low[k], pos[i]); high[k] = max(high[k], pos[i]); } part.box = [low, high]; }
        // The line in the part's own space, where its corners need no turning.
        const w = mul(place, world[part.node]), c = [0, 4, 8].map((k) => [w[k], w[k + 1], w[k + 2]]), n = [cross(c[1], c[2]), cross(c[2], c[0]), cross(c[0], c[1])], size = dot(c[0], n[0]); if (!size) return false;
        const back = (p) => n.map((v) => dot(v, sub(p, [w[12], w[13], w[14]])) / size), o = back(from), d = sub(back(to), o); let near = 0, far = 1;
        for (let k = 0; k < 3; k++) { if (abs(d[k]) < 1e-9) { if (o[k] < part.box[0][k] || o[k] > part.box[1][k]) return false; continue; } const a = (part.box[0][k] - o[k]) / d[k], b = (part.box[1][k] - o[k]) / d[k]; near = max(near, min(a, b)); far = min(far, max(a, b)); if (near > far) return false; }
        for (let i = 0; i < idx.length; i += 3) {
          const a = idx[i] * 3, b = idx[i + 1] * 3, e = idx[i + 2] * 3, ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[e] - pos[a], vy = pos[e + 1] - pos[a + 1], vz = pos[e + 2] - pos[a + 2];
          const px = d[1] * vz - d[2] * vy, py = d[2] * vx - d[0] * vz, pz = d[0] * vy - d[1] * vx, det = ux * px + uy * py + uz * pz; if (part.look.both ? !det : det <= 0) continue; // the back of a surface is not drawn
          const sx = o[0] - pos[a], sy = o[1] - pos[a + 1], sz = o[2] - pos[a + 2], g = (sx * px + sy * py + sz * pz) / det; if (g < 0 || g > 1) continue;
          const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux, h = (d[0] * qx + d[1] * qy + d[2] * qz) / det; if (h < 0 || g + h > 1) continue;
          const t = (vx * qx + vy * qy + vz * qz) / det; if (t > .001 && t < .97) return true;
        }
        return false;
      });
    });
    return { canvas, draw, project, close() { gl.getExtension("WEBGL_lose_context")?.loseContext(); } };
  }

  /* ---- building ---- */
  const turned = (idx, flip) => idx.map((_, i) => idx[flip(i / 3 | 0) ? i - i % 3 + [0, 2, 1][i % 3] : i]);
  /** Six times the volume inside these triangles. Below zero when they face inward. */
  const inside = (pos, idx, tris) => tris.reduce((sum, t) => { const [a, b, c] = [0, 1, 2].map((k) => { const v = idx[t * 3 + k] * 3; return [pos[v], pos[v + 1], pos[v + 2]]; }); return sum + dot(a, cross(b, c)); }, 0);
  const solid = (geo, mat, how = {}) => { const { pos, idx } = geo, out = inside(pos, idx, Array.from({ length: idx.length / 3 }, (_, i) => i)) >= 0; return { ...how, geo: out ? geo : { ...geo, idx: turned(idx, () => true) }, mat: mat || {}, kids: [] }; };
  /** Triangles written by hand often face both ways. Neighbours are turned alike, closed shapes outward. → open: some edge has no neighbour */
  function sorted(pos, idx) {
    const ids = new Map(), corner = Array.from(idx, (v) => { const k = [0, 1, 2].map((i) => round(pos[v * 3 + i] * 1e4)).join(); if (!ids.has(k)) ids.set(k, ids.size); return ids.get(k); }), edges = new Map(), n = idx.length / 3, flip = new Uint8Array(n), seen = new Uint8Array(n); let open = false;
    const sides = (t) => [0, 1, 2].map((k) => { const a = corner[t * 3 + k], b = corner[t * 3 + (k + 1) % 3]; return [a < b ? a + "|" + b : b + "|" + a, a < b]; });
    for (let t = 0; t < n; t++) for (const [e, way] of sides(t)) { if (!edges.has(e)) edges.set(e, []); edges.get(e).push([t, way]); }
    for (let first = 0; first < n; first++) {
      if (seen[first]) continue; const piece = [first]; seen[first] = 1; let closed = true;
      for (let i = 0; i < piece.length; i++) for (const [e, way] of sides(piece[i])) { const pair = edges.get(e); if (pair.length !== 2) { closed = false; continue; } const [t, other] = pair[0][0] === piece[i] ? pair[1] : pair[0]; if (!seen[t]) { seen[t] = 1; flip[t] = +((way === other) !== !!flip[piece[i]]); piece.push(t); } }
      if (!closed) open = true; const wrong = closed ? inside(pos, turned(idx, (t) => flip[t]), piece) < 0 : piece.reduce((sum, t) => sum + flip[t], 0) * 2 > piece.length; if (wrong) for (const t of piece) flip[t] ^= 1;
    }
    return { idx: turned(idx, (t) => flip[t]), open };
  }
  /** A grid of rows × cols points, joined into a skin. */
  function sheet(rows, cols, point, wrap) {
    const pos = [], idx = [], w = wrap ? cols : cols - 1;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) pos.push(...point(r, c));
    for (let r = 0; r < rows - 1; r++) for (let c = 0; c < w; c++) { const a = r * cols + c, b = r * cols + (c + 1) % cols, d = a + cols, e = b + cols; idx.push(a, d, b, b, d, e); }
    return { pos, idx };
  }
  const join = (...all) => { const pos = [], idx = []; for (const g of all) { const n = pos.length / 3; for (const v of g.pos) pos.push(v); for (const i of g.idx) idx.push(i + n); } return { pos, idx }; };
  function flatEnd(ring, up) { // a lid over a ring of points
    const mid = [0, 1, 2].map((k) => ring.reduce((n, p) => n + p[k], 0) / ring.length), pos = [...mid, ...ring.flat()], idx = [];
    for (let i = 0; i < ring.length; i++) { const a = 1 + i, b = 1 + (i + 1) % ring.length; idx.push(0, ...(up ? [b, a] : [a, b])); } return { pos, idx };
  }
  function lathed(profile, sides) {
    const ring = (r, y) => Array.from({ length: sides }, (_, i) => [r * cos(i / sides * 2 * PI), y, r * sin(i / sides * 2 * PI)]), all = [sheet(profile.length, sides, (r, c) => ring(...profile[r])[c], true)];
    const [r0, y0] = profile[0], [r1, y1] = profile[profile.length - 1]; if (r0 > 1e-6) all.push(flatEnd(ring(r0, y0), false)); if (r1 > 1e-6) all.push(flatEnd(ring(r1, y1), true));
    return join(...all);
  }
  function ears(points) { // cuts a flat outline into triangles
    const left = points.map((_, i) => i), out = [], area = points.reduce((n, p, i) => { const q = points[(i + 1) % points.length]; return n + p[0] * q[1] - q[0] * p[1]; }, 0); if (area < 0) left.reverse();
    const turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    for (let guard = 0; left.length > 3 && guard < 9999; guard++) { let cut = false;
      for (let i = 0; i < left.length; i++) { const [ia, ib, ic] = [left[(i + left.length - 1) % left.length], left[i], left[(i + 1) % left.length]], [a, b, c] = [points[ia], points[ib], points[ic]]; if (turn(a, b, c) <= 1e-12) continue;
        if (left.some((j) => j !== ia && j !== ib && j !== ic && turn(a, b, points[j]) >= 0 && turn(b, c, points[j]) >= 0 && turn(c, a, points[j]) >= 0)) continue; out.push(ia, ib, ic); left.splice(i, 1); cut = true; break; }
      if (!cut) break; }
    if (left.length === 3) out.push(...left); return { tris: out, order: area < 0 ? points.map((_, i) => points.length - 1 - i) : points.map((_, i) => i) };
  }
  const build = {
    /** Parts that move together. how: { name, at, turn (degrees), scale }. */
    group: (how, ...kids) => ({ ...(how || {}), kids: kids.flat(9).filter(Boolean) }),
    /** A box, its edges rounded by `round`. */
    box([w, h, d], mat, how = {}) {
      const r = min(how.round ?? min(w, h, d) * .08, min(w, h, d) / 2), half = [w / 2 - r, h / 2 - r, d / 2 - r], faces = [];
      // Along each side of a face: which end, and how far the surface has bent toward the next face there.
      const line = r > 0 ? [[-1, 1], [-1, .5], [-1, 0], [1, 0], [1, .5], [1, 1]] : [[-1, 0], [1, 0]], n = line.length;
      for (const [a, b, c] of [[0, 1, 2], [1, 2, 0], [2, 0, 1]]) for (const s of [1, -1]) faces.push(sheet(n, n, (i, j) => {
        const [su, u] = line[i], [sv, v] = line[s > 0 ? j : n - 1 - j], p = [0, 0, 0], way = [0, 0, 0]; way[a] = s; way[b] = su * u; way[c] = sv * v;
        const e = unit(way); p[a] = s * half[a] + e[a] * r; p[b] = su * half[b] + e[b] * r; p[c] = sv * half[c] + e[c] * r; return p;
      }));
      return solid({ ...join(...faces), crease: r > 0 ? 50 : 20 }, mat, how);
    },
    /** A ball, or an egg with three radii. */
    ball(r, mat, how = {}) { const [x, y, z] = scaleOf(r), n = how.detail || 20; return solid({ ...sheet(floor(n * .7) + 1, n, (i, j) => { const a = i / floor(n * .7) * PI, b = j / n * 2 * PI; return [x * sin(a) * cos(b), -y * cos(a), z * sin(a) * sin(b)]; }, true), crease: 180 }, mat, how); },
    /** A round post along y, centred: top radius, bottom radius, height. A radius of 0 makes a cone, `round: true` a capsule. */
    tube(top, bottom, height, mat, how = {}) {
      const n = how.detail || 20, h = height / 2, cap = (r, y, s) => Array.from({ length: 6 }, (_, i) => { const a = i / 5 * PI / 2; return s < 0 ? [r * sin(a), y - r * cos(a)] : [r * cos(a), y + r * sin(a)]; });
      return solid({ ...lathed(how.round === true ? [...cap(bottom, -h, -1), ...cap(top, h, 1)] : [[bottom, -h], [top, h]], n), crease: 50 }, mat, how);
    },
    /** An outline [[radius, y], …] from bottom to top, turned about the y axis: vases, wheels, hats, tree trunks. */
    lathe: (profile, mat, how = {}) => solid({ ...lathed(profile, how.detail || 28), crease: how.crease ?? 40 }, mat, how),
    /** A flat outline [[x, y], …] with thickness: stars, wings, signs, roofs. */
    extrude(outline, depth, mat, how = {}) {
      const { tris, order } = ears(outline), z = depth / 2, n = outline.length, face = (s) => ({ pos: outline.flatMap(([x, y]) => [x, y, s * z]), idx: s > 0 ? tris : tris.map((_, i) => tris[i - i % 3 + [0, 2, 1][i % 3]]) }), side = { pos: [], idx: [] };
      for (let i = 0; i < n; i++) { const [a, b] = [outline[order[i]], outline[order[(i + 1) % n]]], k = side.pos.length / 3; side.pos.push(...a, -z, ...b, -z, ...b, z, ...a, z); side.idx.push(k, k + 1, k + 2, k, k + 2, k + 3); }
      return solid({ ...join(face(1), face(-1), side), crease: how.crease ?? 30 }, mat, how);
    },
    /** A hose along points [[x, y, z], …]. radius: one number, or one for each point. Tails, branches, arms, cables. */
    pipe(path, radius, mat, how = {}) {
      const steps = max(2, (path.length - 1) * 6 + 1), sides = how.detail || 12, spot = (t) => { const f = t * (path.length - 1), i = min(path.length - 2, floor(f)), v = f - i, g = (k) => path[max(0, min(path.length - 1, k))]; return [0, 1, 2].map((k) => { const [a, b, c, d] = [g(i - 1)[k], g(i)[k], g(i + 1)[k], g(i + 2)[k]]; return .5 * (2 * b + (c - a) * v + (2 * a - 5 * b + 4 * c - d) * v * v + (3 * b - a - 3 * c + d) * v * v * v); }); };
      const wide = (t) => { if (!Array.isArray(radius)) return radius; const f = t * (radius.length - 1), i = min(radius.length - 2, floor(f)); return radius[i] + (radius[i + 1] - radius[i]) * (f - i); }, rings = []; let side = null;
      for (let i = 0; i < steps; i++) { const t = i / (steps - 1), p = spot(t), way = unit(sub(spot(min(1, t + .01)), spot(max(0, t - .01)))); side = unit(cross(side ? cross(way, side) : abs(way[1]) > .9 ? [1, 0, 0] : [0, 1, 0], way)); const up = cross(way, side), r = wide(t); rings.push(Array.from({ length: sides }, (_, j) => { const a = j / sides * 2 * PI; return [0, 1, 2].map((k) => p[k] + r * (cos(a) * side[k] + sin(a) * up[k])); })); }
      return solid({ ...join(sheet(steps, sides, (r, c) => rings[r][sides - 1 - c], true), flatEnd(rings[0].slice().reverse(), false), flatEnd(rings[steps - 1].slice().reverse(), true)), crease: 60 }, mat, how);
    },
    /** A ring lying flat: outer radius to the middle of the hose, and the hose's own radius. */
    ring(r, hose, mat, how = {}) { const n = how.detail || 28, k = 12; return solid({ ...sheet(k + 1, n, (i, j) => { const a = i / k * 2 * PI, b = j / n * 2 * PI, d = r + hose * cos(a); return [d * cos(b), hose * sin(a), d * sin(b)]; }, true), crease: 180 }, mat, how); },
    /** Your own triangles: { pos: [x, y, z, …], idx: [a, b, c, …], colors?: ["#hex" for each point] }. */
    mesh(data, mat, how = {}) {
      const pos = [...data.pos].flat(), count = pos.length / 3, { idx, open } = sorted(pos, data.idx ? [...data.idx].flat() : Array.from({ length: count }, (_, i) => i)); if (count % 1 || idx.length % 3 || idx.some((i) => !(i >= 0 && i < count))) throw new Error("kit3d: a mesh needs three numbers for each point, and three points that exist for each triangle");
      return { ...how, geo: { pos, idx, colors: data.colors, crease: how.crease ?? 40 }, mat: { ...mat, both: mat?.both ?? open }, kids: [] };
    },
    /** The wired model, to stand among new parts. */
    base: (how = {}) => ({ ...how, base: true, kids: [] }),
  };
  /** Gives every corner its normal. Faces that meet at more than `crease` degrees keep a hard edge. */
  function finish({ pos, idx, colors, crease }) {
    const face = [], spots = new Map(), id = (i) => [0, 1, 2].map((k) => round(pos[i * 3 + k] * 1e4)).join(), p = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]], use = [];
    for (let i = 0; i < idx.length; i += 3) { const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]], n = cross(sub(p(b), p(a)), sub(p(c), p(a))); if (!(hypot(...n) > 1e-14)) continue; face.push(n); const f = face.length - 1; use.push([a, b, c]); for (const v of [a, b, c]) { const k = id(v); if (!spots.has(k)) spots.set(k, []); spots.get(k).push(f); } }
    const edge = cos(min(179.9, crease ?? 40) * RAD), out = { pos: [], nor: [], idx: [], colors: colors ? [] : null }, seen = new Map(), units = face.map(unit);
    use.forEach((tri, f) => { for (const v of tri) { const n = [0, 0, 0]; for (const g of new Set(spots.get(id(v)))) if (dot(units[f], units[g]) >= edge) for (let k = 0; k < 3; k++) n[k] += face[g][k]; const e = unit(n), key = id(v) + "|" + e.map((x) => round(x * 200)).join() + (colors ? "|" + colors[v] : ""); let at = seen.get(key); if (at === undefined) { at = out.pos.length / 3; seen.set(key, at); out.pos.push(...p(v)); out.nor.push(...e); if (colors) out.colors.push(...rgb(colors[v]), 1); } out.idx.push(at); } });
    return out;
  }

  // A foot tap, lunge or jump can fall between every regular camera sample.
  // Keep a few peak times for the reload check, the preview and Render 3D.
  function notePeaks(peaks, path, times, data) {
    const rotation = path === "rotation", w = rotation ? 4 : 3;
    const remember = (i, amount) => {
      const u = times[i] / times[times.length - 1];
      if (u > 0 && u < 1 && amount > (peaks.get(u) || 0)) peaks.set(u, amount);
    };
    if (rotation) {
      let best = 0, far = 0;
      for (let i = 1; i < times.length; i++) {
        let d = 0;
        for (let j = 0; j < w; j++) d += data[j] * data[i * w + j];
        if (1 - abs(d) > far) { far = 1 - abs(d); best = i; }
      }
      remember(best, far);
    } else for (let j = 0; j < w; j++) {
      let lo = 0, hi = 0;
      for (let i = 1; i < times.length; i++) {
        if (data[i * w + j] < data[lo * w + j]) lo = i;
        if (data[i * w + j] > data[hi * w + j]) hi = i;
      }
      for (const i of [lo, hi]) remember(i, abs(data[i * w + j] - data[j]));
    }
  }
  /**
   * Write a model as a GLB file. root is a group or a solid. clips: { walk: { seconds, move: { partName: keys or a function } } }.
   * keys: { turn: [[when, [x, y, z]], …], at: …, scale: … }, `when` from 0 to 1. A function gets `when` and returns { turn, at, scale }.
   * Everything a clip says is added to how the part stands at rest. Scale is multiplied.
   */
  function write(root, { clips = {}, base = null, extras, motionOnly = false } = {}) {
    if (!motionOnly && (!root || typeof root !== "object")) throw new Error("kit3d: there is no model. Return { root: group(…), clips: { … } }");
    const old = base && model(base), json = old ? JSON.parse(JSON.stringify(old.json)) : { asset: { version: "2.0" } }, chunks = old ? [old.bin.slice(0, old.json.buffers?.[0]?.byteLength ?? old.bin.length)] : []; let size = 0; const looks = new Map();
    for (const k of ["nodes", "meshes", "materials", "accessors", "bufferViews", "animations"]) json[k] ??= [];
    const pad = () => { const n = (4 - size % 4) % 4; if (n) { chunks.push(new Uint8Array(n)); size += n; } }; if (old) { size = chunks[0].length; pad(); }
    if (!motionOnly) json.asset = { ...json.asset, generator: "nanoodle", ...(extras && { extras: { ...json.asset.extras, ...extras } }) };
    const store = (data, type, kind, target, span) => { const bits = new Uint8Array(data.buffer, data.byteOffset, data.byteLength); pad(); json.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: bits.length, ...(target && { target }) }); chunks.push(bits); size += bits.length; json.accessors.push({ bufferView: json.bufferViews.length - 1, componentType: kind, count: data.length / WIDTHS[type], type, ...span }); return json.accessors.length - 1; };
    const material = (m) => {
      const key = JSON.stringify(m); if (looks.has(key)) return looks.get(key); const glow = m.glow ? rgb(m.glow) : [0, 0, 0], alpha = m.alpha ?? 1;
      json.materials.push({ name: m.name || "look" + (json.materials.length + 1), pbrMetallicRoughness: { baseColorFactor: [...rgb(m.color, [.6, .6, .6]), alpha], metallicFactor: m.metal ?? 0, roughnessFactor: m.rough ?? .75 }, emissiveFactor: glow, ...(alpha < 1 && { alphaMode: "BLEND" }), ...(m.both && { doubleSided: true }) }); looks.set(key, json.materials.length - 1); return json.materials.length - 1;
    };
    const rest = new Map(), twice = new Set();
    if (old) old.nodes.forEach((n, i) => {
      const key = motionOnly ? "n" + i : n.name;
      if (key && json.nodes[i]) rest.set(key, { node: i, t: n.t, r: n.r, s: n.s, fixed: !!n.matrix });
    });
    let count = 0, carried = null;
    function add(part, depth = 0) {
      if (Array.isArray(part)) part = build.group({}, part); if (!part || typeof part !== "object" || (!part.kids && !part.geo)) throw new Error("kit3d: a part must come from group, box, ball, tube, lathe, extrude, pipe, ring, mesh or base");
      if (depth > 40 || ++count > 4000) throw new Error("kit3d: the model has too many parts (more than 4000) or contains itself");
      const node = json.nodes.length, t = (part.at || [0, 0, 0]).map(Number), r = quat(part.turn), s = scaleOf(part.scale).map(Number); if (![...t, ...r, ...s].every(Number.isFinite)) throw new Error("kit3d: part " + (part.name || node) + " has a place, turn or scale that is not a number");
      json.nodes.push({ ...(part.name && { name: String(part.name) }), translation: t, rotation: r, scale: s });
      if (part.name) { if (rest.has(part.name)) twice.add(part.name); rest.set(String(part.name), { node, t, r, s }); }
      let holder = null;
      if (part.on) { // stands where it says in the wired model at rest, and then follows that part
        const to = old ? old.nodes.findIndex((n) => n.name === part.on) : -1; if (to < 0) throw new Error("kit3d: the wired model has no part called " + part.on);
        if (!depth) throw new Error("kit3d: put a part with `on` inside the group that also holds base()"); carried ??= pose(old); holder = json.nodes.push({ matrix: invert(carried[to]), children: [node] }) - 1; (json.nodes[to].children ??= []).push(holder);
      }
      if (part.geo) {
        const g = finish(part.geo); if (!g.idx.length) throw new Error("kit3d: part " + (part.name || node) + " has no surface"); if (!g.pos.every(Number.isFinite)) throw new Error("kit3d: part " + (part.name || node) + " has a corner that is not a number");
        const lo = [0, 1, 2].map((k) => g.pos.reduce((m, v, i) => (i % 3 === k ? min(m, v) : m), Infinity)), hi = [0, 1, 2].map((k) => g.pos.reduce((m, v, i) => (i % 3 === k ? max(m, v) : m), -Infinity)), f = Float32Array.from(g.pos); // the file holds 32-bit numbers, and so must the span
        json.meshes.push({ ...(part.name && { name: String(part.name) }), primitives: [{ attributes: { POSITION: store(f, "VEC3", 5126, 34962, { min: lo.map(Math.fround), max: hi.map(Math.fround) }), NORMAL: store(Float32Array.from(g.nor), "VEC3", 5126, 34962), ...(g.colors && { COLOR_0: store(Float32Array.from(g.colors), "VEC4", 5126, 34962) }) }, indices: store(Uint32Array.from(g.idx), "SCALAR", 5125, 34963), material: material(part.mat || {}) }] });
        json.nodes[node].mesh = json.meshes.length - 1;
      }
      const kids = (part.kids || []).map((k) => add(k, depth + 1)).filter((k) => k !== null); if (part.base) { if (!old) throw new Error("kit3d: base() needs a model wired into the step"); kids.push(...(old.json.scenes?.[old.json.scene || 0]?.nodes || [])); } if (kids.length) json.nodes[node].children = kids; return holder === null ? node : null;
    }
    if (!motionOnly) {
      json.scenes = [{ nodes: [add(root)] }]; json.scene = 0;
    } else if (Object.values(clips).some((clip) => Object.hasOwn(clip.move, "whole"))) {
      // Rotate and scale around the model's footprint even for an off-centre upload.
      // The two translations cancel at rest. Keep the original nodes, skins and other scenes.
      const scene = json.scenes[json.scene ?? 0], pivot = old.min.map((v, i) => i === 1 ? v : v + old.size[i] / 2);
      // A scene can only reference roots. Group together just the roots
      // shared by the same scenes, so a second scene keeps its own contents.
      // A skinned mesh follows its skeleton. Leave it at scene level when
      // it has no children of its own, and move the roots of its joints.
      const moving = scene.nodes.filter((i) => json.nodes[i].skin == null || json.nodes[i].children?.length);
      const inScenes = new Map(moving.map((i) => [i, []]));
      json.scenes.forEach((s, j) => { for (const i of s.nodes || []) inScenes.get(i)?.push(j); });
      const groups = new Map(), roots = new Map();
      for (const [i, scenes] of inScenes) {
        const key = scenes.join(",");
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(i);
      }
      for (const children of groups.values()) {
        const offset = json.nodes.push({ translation: pivot.map((v) => -v), children }) - 1;
        const node = json.nodes.push({ translation: pivot, children: [offset] }) - 1;
        for (const i of children) roots.set(i, node);
      }
      for (const s of json.scenes) if (s.nodes) s.nodes = [...new Set(s.nodes.map((i) => roots.get(i) ?? i))];
      rest.set("whole", { targets: [...new Set(roots.values())], t: pivot, r: [0, 0, 0, 1], s: [1, 1, 1] });
    }
    const missing = new Set();
    for (const [name, clip] of Object.entries(clips || {})) {
      const seconds = max(.05, +clip?.seconds || 1), n = motionOnly ? max(25, round(seconds * 30) + 1) : max(2, min(240, round(seconds * 24) + 1));
      const animation = { name, samplers: [], channels: [] };
      const peaks = new Map();
      if (motionOnly) animation.extras = { nanoodleAnimated: true, loop: clip.loop };
      else if (clip?.loop === false) animation.extras = { loop: false };
      // glTF times are single-precision and strictly increasing. Merge keys
      // that round to the same time while retaining exact endpoint poses.
      let times = Float32Array.from({ length: n }, (_, i) => i / (n - 1) * seconds);
      if (motionOnly) {
        const stamps = new Set(times);
        for (const u of clip.samples) stamps.add(Math.fround(u * seconds));
        times = Float32Array.from(stamps).sort();
      }
      let input;
      for (const [part, keys] of Object.entries(clip?.move || {})) {
        const from = rest.get(part); if (!from) { missing.add(part); continue; } if (from.fixed) throw new Error("kit3d: " + part + " in the wired model cannot move on its own. Move a group around base() instead");
        const soft = (list, u, zero) => { // through the keys in a smooth line, and around the end when the clip closes
          if (!list?.length) return zero; const k = list.map(([w, v]) => [min(1, max(0, +w)), typeof v === "number" ? [v, v, v] : v.map(Number)]).sort((a, b) => a[0] - b[0]), m = k.length; if (m === 1) return k[0][1]; let i = 0; while (i < m - 2 && u >= k[i + 1][0]) i++;
          const closed = k[0][1].every((v, j) => abs(v - k[m - 1][1][j]) < 1e-6), get = (j) => (j < 0 ? (closed ? k[m - 2] : k[0]) : j >= m ? (closed ? k[1] : k[m - 1]) : k[j])[1], [a, b] = [k[i], k[i + 1]], v = min(1, max(0, (u - a[0]) / (b[0] - a[0] || 1))); return a[1].map((_, j) => { const [p, q, r, s] = [get(i - 1)[j], a[1][j], b[1][j], get(i + 2)[j]], x = .5 * (2 * q + (r - p) * v + (2 * p - 5 * q + 4 * r - s) * v * v + (3 * q - p - 3 * r + s) * v * v * v), slack = abs(r - q) * .15; return min(max(q, r) + slack, max(min(q, r) - slack, x)); }); };
        const poses = Array.from(times, (t, i) => { const u = motionOnly ? t / times[times.length - 1] : i / (n - 1), p = typeof keys === "function" ? keys(u) || {} : { turn: keys.turn && soft(keys.turn, u, [0, 0, 0]), at: keys.at && soft(keys.at, u, [0, 0, 0]), scale: keys.scale && soft(keys.scale, u, [1, 1, 1]) }; return p; });
        const track = (path, type, used, value) => {
          if (!poses.some(used)) return;
          const data = Float32Array.from(poses.flatMap(value));
          if (!data.every(Number.isFinite)) throw new Error("kit3d: clip " + name + " moves " + part + " by something that is not a number");
          if (motionOnly) notePeaks(peaks, path, times, data);
          input ??= store(times, "SCALAR", 5126, 0, { min: [0], max: [times[times.length - 1]] });
          animation.samplers.push({ input, output: store(data, type, 5126), interpolation: "LINEAR" });
          for (const node of from.targets || [from.node]) animation.channels.push({ sampler: animation.samplers.length - 1, target: { node, path } });
        };
        track("rotation", "VEC4", (p) => p.turn != null, (p) => qmul(from.r, quat(p.turn))); track("translation", "VEC3", (p) => p.at != null, (p) => from.t.map((v, k) => v + (+(p.at || [0, 0, 0])[k] || 0))); track("scale", "VEC3", (p) => p.scale != null, (p) => scaleOf(p.scale ?? 1).map((v, k) => v * from.s[k]));
      }
      if (!animation.channels.length) continue;
      if (motionOnly) {
        if (peaks.size) animation.extras.nanoodlePoses = [...peaks].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([u]) => u);
        json.animations.unshift(animation);
      }
      else { json.animations = json.animations.filter((a) => a.name !== name); json.animations.push(animation); }
    }
    pad(); json.buffers = [{ ...(motionOnly && json.buffers[0]), byteLength: size }]; for (const k of ["meshes", "materials", "accessors", "bufferViews", "animations"]) if (!json[k].length) delete json[k];
    const text = new TextEncoder().encode(JSON.stringify(json)), head = text.length + (4 - text.length % 4) % 4, out = new Uint8Array(28 + head + size), v = new DataView(out.buffer);
    [0x46546c67, 2, out.length, head, 0x4e4f534a].forEach((n, i) => v.setUint32(i * 4, n, true)); out.fill(32, 20, 20 + head); out.set(text, 20); v.setUint32(20 + head, size, true); v.setUint32(24 + head, 0x004e4942, true); let p = 28 + head; for (const c of chunks) { out.set(c, p); p += c.length; }
    return { bytes: out, missing: [...missing], twice: [...twice] };
  }

  window.kit3d = {
    build, model, view, bounds, pose, points, write, drawn, spoken, sight: (spot, behind) => sight(spot, behind),
    /** A model made in the page, ready to draw: make(root, clips). */
    make: (root, clips) => { const { bytes, missing } = write(root, { clips }); if (missing.length) throw new Error("kit3d: a clip moves parts that do not exist: " + missing.join(", ")); return model(bytes); },
  };
}

/** What kit3d.build offers. The Game step shows it as well. */
export const SOLIDS = `Sizes are in metres. y is up, the ground is y = 0, and a figure faces +z. Turns are degrees [x, y, z]; one number turns about y.
  Two surfaces at the same height flicker: let water, a path or a carpet end at least 0.02 above what it lies on.
  group({ name, at: [x, y, z], turn, scale }, ...parts)      parts that move together, turning about \`at\`: put a leg's group at the hip
  box([w, h, d], look, how)      how = { name, at, turn, scale }, and round: how far the edges are rounded
  ball(radius or [rx, ry, rz], look, how)
  tube(topRadius, bottomRadius, height, look, how)      centred, along y. Radius 0 makes a cone, how.round: true a capsule
  lathe([[radius, y], ...], look, how)      an outline from bottom to top, turned about y
  extrude([[x, y], ...], depth, look, how)      a flat outline with thickness along z
  pipe([[x, y, z], ...], radius or [r, r, ...], look, how)      a smooth hose through the points
  ring(radius, hoseRadius, look, how)      lies flat
  mesh({ pos: [x, y, z, ...], idx: [a, b, c, ...], colors: ["#hex" for each point] }, look, how)
  look = { color: "#rrggbb", rough: 0..1, metal: 0..1, glow: "#rrggbb", alpha: 0..1 }`;
/** How a clip is written. */
export const CLIPS = `clips = { walk: { seconds: 1, move: { partName: { turn: [[0, [30, 0, 0]], [0.5, [-30, 0, 0]], [1, [30, 0, 0]]], at: [[when, [x, y, z]], ...], scale: [[when, 1.1], ...] } } } }
  \`when\` runs from 0 to 1. The motion is smooth through the keys, is added to how the part stands at rest, and scale is multiplied.
  Instead of keys a part can have a function: (when) => ({ turn, at, scale }). A clip repeats, so its end must meet its start. Set loop: false on a clip that plays once.`;
