/**
 * The page of Draw 2D and Build 3D: it runs the drawing or the model that a chat model wrote as code,
 * says what holds, and takes the finished files out. craftKit is sent to the page as text, so it can
 * use nothing from outside itself.
 */
import { animationKit } from "./animation-kit.mjs";
import { GAME_CSP } from "./game-kit.mjs";
import { stageKit } from "./stage-kit.mjs";

export function craftKit(animation) {
  const errors = [], images = new Set(), wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const note = (m) => { m = String(m?.stack ? m.stack.split("\n").slice(0, 3).join(" | ") : m).slice(0, 400); if (errors.length < 12 && !errors.includes(m)) errors.push(m); };
  addEventListener("error", (e) => note((e.message || e.error) + (e.lineno ? " (line " + e.lineno + ":" + e.colno + ")" : "")), true);
  addEventListener("unhandledrejection", (e) => note("unhandled rejection: " + (e.reason?.stack || e.reason)));
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  Object.defineProperty(HTMLImageElement.prototype, "src", { ...src, set(v) { images.add(this); src.set.call(this, v); } });
  const ready = async () => { for (let i = 0; i < 100 && (document.readyState !== "complete" || [...images].some((m) => !m.complete)); i++) await wait(20); };
  const surface = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
  const base64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s); };
  /** A labelled picture of rows of tiles, for the model to look at. */
  function board(rows, w, h) {
    const cols = Math.max(...rows.map((r) => r.tiles.length)), c = surface(Math.max(320, cols * (w + 6) + 6), rows.length * (h + 28) + 6), x = c.getContext("2d");
    x.fillStyle = "#3a4152"; x.fillRect(0, 0, c.width, c.height); x.font = "14px sans-serif";
    rows.forEach(({ label, tiles }, r) => { const y = r * (h + 28) + 6; x.fillStyle = "#fff"; x.fillText(label.slice(0, 90), 8, y + 14); tiles.forEach((t, i) => { const left = 6 + i * (w + 6); for (let a = 0; a < w; a += 12) for (let b = 0; b < h; b += 12) { x.fillStyle = (a + b) / 12 % 2 ? "#59627a" : "#4d556b"; x.fillRect(left + a, y + 20 + b, Math.min(12, w - a), Math.min(12, h - b)); } x.drawImage(t, left, y + 20, w, h); }); });
    return c.toDataURL("image/jpeg", .86);
  }
  const several = (n, most) => Array.from({ length: Math.min(n, most) }, (_, i) => Math.round(i * n / Math.min(n, most)));

  const kit = {
    /** window.drawing → { image, sheet, layout, look, found, errors } */
    async drawing() {
      await ready(); const d = window.drawing, found = {}, out = { found, errors };
      if (!d || typeof d.draw !== "function") { note("window.drawing with a draw(ctx, clip, t) function is missing"); return out; }
      const w = Math.round(+d.width), h = Math.round(+d.height), names = Object.keys(d.clips || {}); if (!(w >= 16 && h >= 16 && w <= 2048 && h <= 2048)) { note("width and height must be from 16 to 2048, not " + d.width + " × " + d.height); return out; }
      if (!names.length || names.length > 16) { note("clips must name 1 to 16 clips"); return out; }
      const paint = (clip, t) => { const c = surface(w, h), x = c.getContext("2d", { willReadFrequently: true }); try { d.draw(x, clip, t); } catch (e) { note(e); } return c; };
      const small = (c) => { const s = surface(Math.min(160, w), Math.max(1, Math.round(Math.min(160, w) * h / w))), x = s.getContext("2d", { willReadFrequently: true }); x.drawImage(c, 0, 0, s.width, s.height); return x.getImageData(0, 0, s.width, s.height); };
      const differ = (a, b) => { let n = 0; for (let i = 0; i < a.data.length; i += 4) { const o = Math.max(a.data[i + 3], b.data[i + 3]) / 255; n += (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2])) / 765 * o + Math.abs(a.data[i + 3] - b.data[i + 3]) / 255; } return n / (a.data.length / 4); };
      const clips = names.map((name) => { const c = d.clips[name] || {}, frames = Math.max(1, Math.min(32, Math.round(+c.frames) || 1)); return { name, frames, seconds: Math.max(.05, +c.seconds || 1), loop: c.loop !== false, art: Array.from({ length: frames }, (_, i) => paint(name, i / frames)) }; });
      const first = small(clips[0].art[0]), data = first.data; let covered = 0, tones = new Set(); for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 20) { covered++; tones.add(data[i] >> 4 << 8 | data[i + 1] >> 4 << 4 | data[i + 2] >> 4); } covered /= data.length / 4;
      found.painted = { ok: covered > .003 && tones.size > 1, why: Math.round(covered * 100) + "% of the picture is painted, in " + tones.size + " tones" };
      found.steady = { ok: [1, 2, 3].every(() => differ(small(paint(names[0], 0)), first) < .002), why: "the same clip and t gave two different pictures. Use no Math.random, clock or counters in draw" };
      const see = [0, w - 1].flatMap((x) => [0, h - 1].map((y) => clips[0].art[0].getContext("2d").getImageData(x, y, 1, 1).data[3])), sprite = see.every((a) => a < 20), cut = [];
      if (sprite) for (const c of clips) { const hit = c.art.findIndex((p) => { const x = p.getContext("2d"), any = (...r) => { const a = x.getImageData(...r).data; for (let i = 3; i < a.length; i += 4) if (a[i] > 60) return true; return false; }; return any(0, 0, w, 1) || any(0, h - 1, w, 1) || any(0, 0, 1, h) || any(w - 1, 0, 1, h); }); if (hit >= 0) cut.push(c.name + " frame " + (hit + 1)); }
      found.inside = { ok: !cut.length, why: "the figure is cut off at the edge in " + cut.join(", ") };
      const still = [], jump = []; for (const c of clips) if (c.frames > 1) { const s = c.art.map(small), steps = s.slice(1).map((f, i) => differ(f, s[i])), most = Math.max(...steps); if (most < .0008) still.push(c.name); else if (c.loop && differ(s[s.length - 1], s[0]) > most * 2.2 + .004) jump.push(c.name); }
      found.moves = { ok: !still.length, why: "nothing visible changes in " + still.join(", ") }; found.loops = { ok: !jump.length, why: "the last frame jumps back to the first in " + jump.join(", ") + ". Set loop: false if it plays once" };
      const cols = Math.max(...clips.map((c) => c.frames)), fit = Math.min(1, 8192 / (cols * w), 8192 / (clips.length * h)), cw = Math.floor(w * fit), ch = Math.floor(h * fit), sheet = surface(cw * cols, ch * clips.length), sx = sheet.getContext("2d"); clips.forEach((c, r) => c.art.forEach((p, i) => sx.drawImage(p, i * cw, r * ch, cw, ch)));
      const tw = Math.round(Math.min(230, 230 * w / h)), th = Math.round(tw * h / w), rows = [{ label: "the picture", tiles: [clips[0].art[0]] }], big = clips.length === 1 && clips[0].frames === 1;
      const look = big ? board(rows, Math.min(900, w), Math.round(Math.min(900, w) * h / w)) : board(clips.map((c) => ({ label: c.name + ", " + c.frames + (c.frames === 1 ? " frame" : " frames, " + c.seconds + " s"), tiles: several(c.frames, 6).map((i) => c.art[i]) })), tw, th);
      return { ...out, image: clips[0].art[0].toDataURL("image/png"), sheet: sheet.toDataURL("image/png"), look, layout: { cell: [cw, ch], clips: Object.fromEntries(clips.map((c, row) => [c.name, { row, frames: c.frames, seconds: c.seconds, ...(!c.loop && { loop: false }) }])) } };
    },
    /** window.sculpture → { model (GLB in base64), image, sheet, info, look, found, errors } */
    async sculpture(extras) {
      await ready(); const s = window.sculpture, k = window.kit3d, found = {}, out = { found, errors }; if (!s || typeof s.build !== "function") { note("window.sculpture with a build() function is missing"); return out; }
      let made, m; try { made = k.write(s.build(k.build), { clips: s.clips || {}, base: window.art?.model, extras }); m = k.model(made.bytes); await ready(); } catch (e) { note(e); return out; }
      const tall = Math.max(...m.size) || 1, at = (clip, time, loop = true) => { const w = k.pose(m, { clip, time, loop }); return m.parts.flatMap((p) => { const b = w[p.node], q = []; for (let i = 0; i < p.pos.length; i += Math.max(3, Math.floor(p.pos.length / 90) * 3)) { const [x, y, z] = p.pos.subarray(i, i + 3); q.push([0, 1, 2].map((r) => b[r] * x + b[4 + r] * y + b[8 + r] * z + b[12 + r])); } return q; }); };
      const far = (a, b) => a.reduce((n, p, i) => Math.max(n, Math.hypot(p[0] - b[i][0], p[1] - b[i][1], p[2] - b[i][2])), 0) / tall, skinned = m.parts.some((p) => p.joints), old = new Set(window.art?.model ? k.model(window.art.model).clips.map((c) => c.name) : []), mine = m.clips.filter((c) => !old.has(c.name));
      found.solid = { ok: m.triangles > 0 && m.triangles <= (old.size || window.art?.model ? 2e6 : 1e5), why: m.triangles + " triangles. Stay under 100000" };
      found.grounded = { ok: m.min[1] > -.04 * tall, why: "the lowest point is at y = " + m.min[1].toFixed(2) + ". The ground is y = 0" };
      found.parts = { ok: !made.missing.length && !made.twice.length, why: [made.missing.length && "clips move parts that do not exist: " + made.missing.join(", "), made.twice.length && "several parts are called " + made.twice.join(", ")].filter(Boolean).join("; ") };
      const rest = new Map(mine.map((c) => [c, at(c.name, 0)])), asleep = skinned ? [] : mine.filter((c) => Math.max(...[.13, .25, .5, .75, .9].map((t) => far(rest.get(c), at(c.name, t * c.seconds)))) < .004), jump = skinned ? [] : mine.filter((c) => c.loop && far(rest.get(c), at(c.name, c.seconds, false)) > .02);
      const lost = Object.keys(s.clips || {}).filter((n) => !m.clips.some((c) => c.name === n)); found.moves = { ok: !asleep.length && !lost.length, why: "nothing visible moves in " + [...asleep.map((c) => c.name), ...lost].join(", ") }; found.loops = { ok: !jump.length, why: "the end does not meet the start in " + jump.map((c) => c.name).join(", ") + ". Set loop: false if it plays once" };
      const near = photos(m, false), image = near({ w: 1024, h: 1024, turn: 35, sky: ["#dfe7f2", "#b9c3d3"] }), photo = photos(m), sides = [["front", 0], ["side", 90], ["back", 180], ["from above", 35, 50]].map(([, turn, lift]) => photo({ w: 300, h: 300, turn, lift })), rows = [{ label: "front, side, back, from above", tiles: sides }];
      for (const c of m.clips.slice(0, 7)) rows.push({ label: c.name + ", " + c.seconds.toFixed(2) + " s", tiles: [0, 1, 2, 3, 4, 5].map((i) => photo({ w: 220, h: 220, turn: 50, clip: c.name, time: c.seconds * i / (c.loop ? 6 : 5) * .999, loop: c.loop })) }); const look = board(rows, 230, 230); photo.close(); near.close();
      return { ...out, model: base64(made.bytes), image: image.toDataURL("image/png"), sheet: look, look, info: about(m) };
    },
    /** Animated only receives a checked keyframe plan. No code from the GLB or the reply runs here. */
    async animate(plan) {
      const k = window.kit3d, tools = animation(k);
      let bytes, m, pose;
      try {
        bytes = tools.add(k.model(window.art.model), plan);
        m = k.model(bytes);
        pose = tools.movement(m);
      } catch (error) { return { problem: error.message }; }
      await ready();
      const clip = m.clips[0], photo = photos(m, true, [clip], pose);
      try {
        const snap = (t, turn, w) => photo({ w, h: w, turn, clip: clip.name, time: t * clip.seconds, loop: false });
        const image = snap(pose, 35, 1024).toDataURL("image/png");
        const rows = [12, 80].map((turn) => ({
          label: clip.name + " · " + plan.duration + " s · " + (clip.loop ? "loop" : "once") + " · " + turn + "°",
          tiles: tools.sheetTimes(clip.loop, pose).map((time) => snap(time, turn, 240)),
        }));
        return { model: base64(bytes), image, sheet: board(rows, 230, 230) };
      } finally { photo.close(); }
    },
    /** Describe all the models, but render only the ones that need a preview. */
    async survey(names, show = names) {
      await ready();
      if (animation) {
        const k = window.kit3d, m = k.model(window.art.model);
        if (!m.triangles || !m.size.every(Number.isFinite) || Math.max(...m.size) <= 0) throw new Error("The GLB has no visible triangle mesh.");
        await ready();
        const photo = photos(m, false);
        try {
          const tiles = [0, 90, 180].map((turn) => photo({ w: 260, h: 260, turn }));
          return { ...about(m), targets: animation(k).targets(m), look: board([{ label: "Front, side, back", tiles }], 250, 250) };
        } finally { photo.close(); }
      }
      const rows = [], models = {};
      for (const name of names) {
        const m = window.kit3d.model(window.art[name]);
        const face = faceOf(m.json.asset?.extras?.nanoodleFace);
        if (face) {
          // A rig exposes only its controls. Node labels, ordinary clip names
          // and even a rendered preview can disclose the original character.
          models[name] = { face };
          continue;
        }
        models[name] = about(m);
        if (!show.includes(name)) continue;
        await ready();
        const photo = photos(m);
        try {
          rows.push({ label: "art." + name, tiles: [photo({ w: 300, h: 300, turn: 0 }), photo({ w: 300, h: 300, turn: 90 }),
            ...m.clips.slice(0, 4).map((c) => photo({ w: 300, h: 300, turn: 50, clip: c.name, time: c.seconds * .3 }))] });
        } finally { photo.close(); }
      }
      return { models, look: rows.length ? board(rows, 230, 230) : null, errors };
    },
  };
  // Face Rig v1 stores morph targets per node and numeric poses per gesture.
  // Restrict both lists to public names, even in a GLB from outside the app.
  function faceOf(rig) {
    if (rig == null) return;
    const empty = { controls: [], gestures: [] };
    if (rig.version !== 1 || !["+Z", "-Z", "+X", "-X"].includes(rig.front) ||
        !Array.isArray(rig.bindings) || rig.bindings.length > 128) return empty;
    const mouths = ["aa", "ee", "ih", "oh", "ou", "mbp", "fv", "ss", "sh", "l", "dd", "rr"];
    const labels = ["jawOpen", "mouthStretch", "mouthPucker", "mouthPress", "lipBite", "tongueUp", "upperLipRaise",
      "smile", "frown", "blinkLeft", "blinkRight", "browUp", "browDown", ...mouths];
    const keys = new Set();
    for (const row of rig.bindings) {
      if (!Array.isArray(row) || row.length !== 2 || !Number.isInteger(row[0]) || row[0] < 0 ||
          !Array.isArray(row[1]) || row[1].length > 128) return empty;
      for (const name of row[1]) keys.add(name);
    }
    const controls = labels.filter((name) => keys.has(name));
    const gestures = [...mouths, "happy", "worried", "surprised", "focused", "blink", "wink"].filter((name) => Object.hasOwn(rig.poses ?? {}, name));
    const line = typeof rig.clip === "string" && /^Speech(?: [1-9]\d{0,3})?$/.test(rig.clip) &&
      Number.isFinite(rig.seconds) && rig.seconds > 0 && rig.seconds <= 60;
    return { version: 1, front: rig.front, controls, gestures, ...(line && { clip: rig.clip, seconds: +rig.seconds.toFixed(5) }) };
  }
  const about = (m) => ({ size: m.size.map((v) => +v.toFixed(3)), floor: +m.min[1].toFixed(3), triangles: m.triangles, clips: m.clips.map((c) => ({ name: c.name, seconds: +c.seconds.toFixed(3), ...(c.loop === false && { loop: false }) })), parts: [...new Set(m.names)].slice(0, 60) });
  /** Pictures of one model. The camera stands so that every pose of every clip fits, or only the model at rest. */
  function photos(m, moving = true, clips = m.clips.slice(0, 7), peak = 0) {
    const v = window.kit3d.view(16, 16), lo = [...m.min], hi = [...m.max]; if (moving) for (const c of clips) for (const t of (animation ? new Set([0, .1, .25, .375, .5, .625, .75, .9, 1, peak, ...c.peaks]) : [.25, .5, .75])) { const b = window.kit3d.bounds(m, { clip: c.name, time: c.seconds * t }); for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], b.min[i]); hi[i] = Math.max(hi[i], b.max[i]); } }
    const mid = lo.map((x, i) => (x + hi[i]) / 2), reach = Math.hypot(...hi.map((x, i) => x - lo[i])) / 2 || 1, b = window.kit3d.build, floor = window.kit3d.make(b.tube(reach * 1.05, reach * 1.05, reach * .02, { color: "#8792a5", rough: 1 }, { at: [0, -reach * .0105, 0], detail: 64 }));
    const photo = ({ w, h, turn = 0, lift = 14, sky = null, clip, time, loop }) => { v.canvas.width = w; v.canvas.height = h; const a = turn * Math.PI / 180, e = lift * Math.PI / 180, slope = Math.tan(15 * Math.PI / 180) * .92; let far = reach * 1.2; for (let i = 0; i < 8; i++) { const [x, y, z] = [0, 1, 2].map((k) => (i >> k & 1 ? hi : lo)[k] - mid[k]), back = x * Math.sin(a) + z * Math.cos(a), near = y * Math.sin(e) + back * Math.cos(e); far = Math.max(far, near + Math.abs(x * Math.cos(a) - z * Math.sin(a)) / slope * h / w, near + Math.abs(y * Math.cos(e) - back * Math.sin(e)) / slope); }
       v.draw({ eye: [mid[0] + far * Math.sin(a) * Math.cos(e), mid[1] + far * Math.sin(e), mid[2] + far * Math.cos(a) * Math.cos(e)], look: mid, fov: 30, near: far / 100, far: far * 4, sky, shadowSize: reach * 1.3, sun: { from: [Math.sin(a + .7) * 5, 7, Math.cos(a + .7) * 5] }, things: [{ model: m, clip, time, loop }, sky && { model: floor, at: [mid[0], m.min[1], mid[2]] }] }); const c = surface(w, h); c.getContext("2d").drawImage(v.canvas, 0, 0); return c; };
    photo.close = v.close; return photo;
  }
  window.__kit = kit;
  if (parent !== window) { // in a frame the player asks by message
    const tell = (m) => parent.postMessage(m, "*");
    addEventListener("message", async (e) => { if (e.source !== parent || !Object.hasOwn(kit, e.data?.kit)) return; try { tell({ kit: "done", value: await kit[e.data.kit](...e.data.args) }); } catch (error) { tell({ kit: "failed", message: String(error) }); } });
    tell({ kit: "ready" });
  }
}

/** The page that runs the code. three: with the 3D kit. */
export const craftPage = (code, { art = {}, three = false, animation = false } = {}) => `<!doctype html><meta http-equiv="Content-Security-Policy" content="${GAME_CSP}"><script>window.art=${JSON.stringify(art).replace(/</g, "\\u003c")};(${craftKit})(${animation ? animationKit : ""})</script>${
  three ? `<script>(${stageKit})()</script>` : ""}<script>\n${String(code).replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--")}\n</script>`;
