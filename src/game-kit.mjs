import { NETWORK_TAG, hasTrainedBlock, networkScript, savedNetworks } from "./game-networks.mjs";
import { dataUrlBytes, isDataUrl } from "./data-url.mjs";
import { checkTrainedCount } from "./game-network-settings.mjs";
import { TRAINED_PORT_RE } from "./io-specs.mjs";
import { readTrained, sourceOf } from "./trainnet/network.mjs";
import { assetSurvey } from "./asset-survey.mjs";
import { spriteKit } from "./sprite-kit.mjs";
import { stageKitSource } from "./stage-kit.mjs";
import { videoKit } from "./video-kit.mjs";

/** The host sends the whole page as base64 in a 100 MB Chromium message.
 * Leave space for the game and its kits alongside the files. */
export const GAME_FILES_MAX = 78_000_000;

/**
 * The play kit: runs inside a game's page, before the game's own code. It collects errors, and for a
 * playtest it replaces the clock, the timers and Math.random, so that a minute of play takes about a
 * second and gives the same result every time. It presses keys, reads window.game and takes pictures.
 *
 * It is sent to the page as text, so it can use nothing from outside this function.
 */
export function playKit(playtest, survey) {
  const errors = [], real = { raf: requestAnimationFrame.bind(window), now: performance.now.bind(performance), st: setTimeout.bind(window), DateNow: Date.now };
  const note = m => { m = String(m).slice(0, 400); if (errors.length < 12 && !errors.includes(m)) errors.push(m); };
  addEventListener("error", e => note(e.target && e.target !== window ? "failed to load " + (e.target.src || e.target.href || e.target.tagName).slice(0, 120) : (e.message || e.error) + (e.lineno ? " (line " + e.lineno + ":" + e.colno + ")" : "")), true);
  addEventListener("unhandledrejection", e => note("unhandled rejection: " + (e.reason?.stack || e.reason)));
  const ce = console.error; console.error = (...a) => { note("console.error: " + a.join(" ")); ce.apply(console, a); };
  if (!playtest) return;
  let now = 0, id = 1, seed = 1234567; const t0 = 1.8e12, timers = new Map(), frames = new Map(), images = new Set();
  Math.random = () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  performance.now = () => now; Date.now = () => t0 + now;
  window.requestAnimationFrame = f => (frames.set(id, f), id++); window.cancelAnimationFrame = i => frames.delete(i);
  const later = every => (f, ms = 0, ...a) => (timers.set(id, { f: typeof f === "function" ? f : () => (0, eval)(f), at: now + Math.max(every ? 1 : 0, +ms || 0), every: every ? Math.max(1, +ms || 0) : 0, a }), id++);
  window.setTimeout = later(false); window.setInterval = later(true); window.clearTimeout = window.clearInterval = i => timers.delete(i);
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  Object.defineProperty(HTMLImageElement.prototype, "src", { ...src, set(v) { images.add(this); src.set.call(this, v); } });
  // A scripted key is not a person's, so the browser would refuse to play sound. Stay silent and note that the game plays a file.
  let sound = false; HTMLMediaElement.prototype.play = async () => { sound = true; };
  const decode = BaseAudioContext.prototype.decodeAudioData; BaseAudioContext.prototype.decodeAudioData = function (...a) { sound = true; return decode.apply(this, a); };
  window.alert = m => note("alert(): " + m); window.confirm = () => true; window.prompt = () => "";
  const guard = (f, ...a) => { try { f(...a); } catch (e) { note(e?.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : e); } };
  const breathe = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
  const DT = 1000 / 60, MAX = 300000; let ticks = 0;
  // Nobody sees most frames of a long play. Skip painting the visible canvas until just before a picture.
  let quiet = false, driving = false; const seen = canvasOf => quiet && canvasOf === canvas(); window.__nanoodleQuiet = () => quiet;
  for (const m of ["fillRect", "strokeRect", "clearRect", "fill", "stroke", "drawImage", "fillText", "strokeText", "putImageData"]) { const f = CanvasRenderingContext2D.prototype[m]; CanvasRenderingContext2D.prototype[m] = function (...a) { if (!seen(this.canvas)) return f.apply(this, a); }; }
  // Long waits and autopilots use longer frames, never above the 50 ms that a game has to accept.
  async function step(ms, dt = ms > 3000 ? 50 : DT) {
    const end = now + ms;
    while (now < end - .01) {
      if (ms > 1000) quiet = end - now > 250; else if (window.kit3d && !driving) quiet = end - now > 60; // 3D is slow to paint without a graphics card
      now += Math.min(dt, end - now);
      for (const [i, t] of [...timers]) if (timers.has(i) && t.at <= now) { if (t.every) t.at += t.every; else timers.delete(i); guard(t.f, ...t.a); }
      const due = [...frames.values()]; frames.clear(); for (const f of due) guard(f, now);
      if (++ticks % 6 === 0) await breathe();
    }
  }
  const canvas = () => document.querySelector("canvas#game") || document.querySelector("canvas");
  const LEGACY = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Space: 32, Enter: 13, Escape: 27, ShiftLeft: 16 };
  function key(type, code) {
    const k = code === "Space" ? " " : /^Key/.test(code) ? code.slice(3).toLowerCase() : /^Digit/.test(code) ? code.slice(5) : code.replace(/(Left|Right)$/, m => /^Arrow/.test(code) ? m : "");
    const e = new KeyboardEvent(type, { key: k, code, bubbles: true, cancelable: true }), kc = LEGACY[code] || (/^Key/.test(code) ? code.charCodeAt(3) : 0);
    Object.defineProperty(e, "keyCode", { get: () => kc }); Object.defineProperty(e, "which", { get: () => kc });
    guard(() => (document.activeElement && document.activeElement !== document.body ? document.activeElement : canvas() || document.body).dispatchEvent(e));
  }
  function pointer(type, x, y) {
    const c = canvas(); if (!c) return; const r = c.getBoundingClientRect(), o = { clientX: r.left + x / c.width * r.width, clientY: r.top + y / c.height * r.height, bubbles: true, cancelable: true, button: 0, buttons: /up|click/.test(type) ? 0 : 1, pointerId: 1, pointerType: "mouse", isPrimary: true };
    guard(() => c.dispatchEvent(/^pointer/.test(type) ? new PointerEvent(type, o) : new MouseEvent(type, o)));
  }
  async function act(steps) {
    for (const s of Array.isArray(steps) ? steps : []) {
      const [a, b, c] = Array.isArray(s) ? s : [s];
      if (a === "wait") await step(Math.min(MAX, +b || 0));
      else if (a === "tap") { key("keydown", b); await step(80); key("keyup", b); await step(60); }
      else if (a === "click") { for (const t of ["pointerdown", "mousedown"]) pointer(t, b, c); await step(60); for (const t of ["pointerup", "mouseup", "click"]) pointer(t, b, c); await step(60); }
      else { const ks = String(a).split("+"); ks.forEach(k => key("keydown", k)); await step(Math.min(MAX, +b || 100)); ks.forEach(k => key("keyup", k)); await step(DT); }
    }
  }
  // An autopilot: called every 100 ms of game time with the state, returns the keys to hold, null to stop.
  // How often the hero of a 3D game could not be seen: looks, outside the picture, looks for something in the way, behind something.
  const saw = [0, 0, 0, 0];
  function watch(i) {
    const s = state(), p = s?.player; if (!window.kit3d || s?.scene !== "play" || !Number.isFinite(p?.x) || !Number.isFinite(p?.z)) return;
    const behind = i % 3 === 0, r = window.kit3d.sight([p.x, +p.y || 0, p.z], behind); if (r === null) return;
    saw[0]++; if (r === "outside") saw[1]++; else if (behind) { saw[2]++; if (r) saw[3]++; }
  }
  async function drive(next, seconds, film) {
    quiet = !film; driving = true; const held = new Set(), log = [], n = Math.min(MAX / 100, Math.round((+seconds || 120) * 10));
    for (let i = 0; i < n; i++) {
      let want = next(i); if (want === null || want === undefined) break; want = [].concat(want).flatMap(k => String(k).split("+")).filter(Boolean); log.push(want.join("+"));
      for (const k of [...held]) if (!want.includes(k)) { held.delete(k); key("keyup", k); } for (const k of want) if (!held.has(k)) { held.add(k); key("keydown", k); }
      quiet = !film || film > 2 && (i + 1) % film > 0 && (i + 1) % film < film - 1; // of a film, only what leads up to a picture is painted
      await step(100, 100 / 3); watch(i);
    }
    for (const k of held) key("keyup", k); quiet = driving = false; await step(200); return log;
  }
  function shot(w = 640) { const c = canvas(); if (!c || !c.width) return null; const o = document.createElement("canvas"); o.width = w; o.height = Math.round(w * c.height / c.width); const x = o.getContext("2d"); x.fillStyle = "#000"; x.fillRect(0, 0, o.width, o.height); x.imageSmoothingEnabled = c.width > w; try { x.drawImage(c, 0, 0, o.width, o.height); } catch (e) { note(e); } return o; }
  function look(o) { if (!o) return { colors: 0 }; const s = document.createElement("canvas"); s.width = 96; s.height = 54; const x = s.getContext("2d", { willReadFrequently: true }); x.drawImage(o, 0, 0, 96, 54); const d = x.getImageData(0, 0, 96, 54).data, set = new Set(); for (let i = 0; i < d.length; i += 4) set.add(d[i] >> 4 << 8 | d[i + 1] >> 4 << 4 | d[i + 2] >> 4); return { colors: set.size, d }; }
  const differ = (a, b) => { if (!a.d || !b.d) return 0; let n = 0; for (let i = 0; i < a.d.length; i += 4) if (Math.abs(a.d[i] - b.d[i]) + Math.abs(a.d[i + 1] - b.d[i + 1]) + Math.abs(a.d[i + 2] - b.d[i + 2]) > 24) n++; return n / (a.d.length / 4); };
  const clone = v => { try { return v === undefined ? null : JSON.parse(JSON.stringify(v)); } catch (e) { return { unreadable: String(e) }; } };
  const state = () => { let s = null; guard(() => { s = clone(window.game?.state?.()); }); return s; };
  async function ready() {
    for (let i = 0; i < 100 && document.readyState !== "complete"; i++) await new Promise(r => real.st(r, 20));
    for (let i = 0; i < 100 && [...images].some(m => !m.complete); i++) await new Promise(r => real.st(r, 20));
    await breathe(); await step(400);
  }
  // The 3D files and videos that the game has shown so far, by their names in window.art.
  const shown = () => {
    const names = Object.keys(window.art || {}).filter(name => window.kit3d?.drawn.has(window.art[name]) || window.kitVideo?.used.has(name));
    if (window.kitNetwork?.used instanceof Set) for (const kind of window.kitNetwork.used) names.push("kitNetwork." + kind);
    return names;
  };
  const spoken = () => Object.keys(window.art || {}).filter(name => window.kit3d?.spoken?.has(window.art[name]));
  window.__kit = {
    async info() { await ready(); const g = window.game || {}; return { canvas: canvas() ? [canvas().width, canvas().height] : null, state: state(), plays: (Array.isArray(g.plays) ? g.plays : []).map(p => String(p?.name || "play")), views: ["map", "cast"].filter(() => typeof g.show === "function"), errors }; },
    // The page's own checks, which the game cannot influence: painted, moves by itself, answers the keys.
    async basics() {
      await ready(); const a = shot(), la = look(a), s0 = state(); await step(700); const lb = look(shot());
      const out = { title: a?.toDataURL("image/jpeg", .85), colors: la.colors, idle: differ(la, lb) };
      await act([["tap", "Enter"], ["wait", 300], ["tap", "Space"], ["wait", 900]]); const b = shot(), l0 = look(b), s1 = state(); out.start = b?.toDataURL("image/jpeg", .85); out.colors = Math.max(out.colors, l0.colors);
      const px = s => { const p = s?.player; return p && Number.isFinite(p.x) ? [p.x, p.y] : null; }; let moved = 0, seen = 0;
      for (const k of ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"]) { const p = px(state()), l = look(shot()); await act([[k, 500]]); const q = px(state()); if (p && q && Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-3) moved++; if (differ(l, look(shot())) > .01) seen++; }
      return { ...out, moved, seen, sound, shown: shown(), spoken: spoken(), voiced: window.kitNetwork?.voice?.spoken === true, end: shot()?.toDataURL("image/jpeg", .85), s0, s1, s2: state(), errors };
    },
    async play(i) {
      await ready(); const p = window.game?.plays?.[i]; const before = state(), t = real.now(); let ok = false, why = "";
      let log = null; if (typeof p?.steps === "function") log = await drive(i => { try { return p.steps(state(), i); } catch (e) { note("autopilot threw " + e); return null; } }, p.seconds); else await act(p?.steps); const after = state();
      try { const r = p.check(before, after); ok = r === true; why = ok ? "" : String(r).slice(0, 300); } catch (e) { why = "check threw " + e; }
      return { name: String(p?.name), log, ok, why, sound, shown: shown(), spoken: spoken(), voiced: window.kitNetwork?.voice?.spoken === true, lost: saw[0] > 10 ? saw[1] / saw[0] : 0, hidden: saw[2] > 5 ? saw[3] / saw[2] : 0, before, after, picture: shot()?.toDataURL("image/jpeg", .85), seconds: now / 1000, realMs: Math.round(real.now() - t), errors };
    },
    // The recorded keys again on a fresh page, without the autopilot: a win that was not played does not repeat.
    async replay(log, every = 0) { await ready(); const film = []; await drive(i => { if (every && i % every === 0) film.push(shot().toDataURL("image/jpeg", .8)); return i < log.length ? log[i] : null; }, log.length / 10 + 1, every); return { state: state(), picture: shot()?.toDataURL("image/jpeg", .85), film, errors }; },
    async view(name) { await ready(); let ok = true; try { const r = window.game.show(name); if (r?.then) await r; } catch (e) { ok = false; note("show(" + name + ") threw " + e); } if (frames.size && ok) { /* the picture is what show() left on the canvas */ } return { name, ok, picture: shot(960)?.toDataURL("image/jpeg", .88), colors: look(shot()).colors, errors }; },
    ...(survey && { survey }),
    // One picture of everything a playtest saw: [label, data URL] pairs.
    async sheet(tiles, width = 520) {
      const all = (await Promise.all(tiles.map(async ([label, src]) => { const image = new Image(); image.src = src; try { await image.decode(); return { label, image }; } catch { return null; } }))).filter(Boolean);
      if (!all.length) return null;
      const cols = Math.min(3, all.length), tall = i => Math.round(width * i.height / i.width), h = Math.max(...all.map(t => tall(t.image))) + 24;
      const c = document.createElement("canvas"); c.width = width * cols; c.height = h * Math.ceil(all.length / cols);
      const x = c.getContext("2d"); x.fillStyle = "#111"; x.fillRect(0, 0, c.width, c.height); x.font = "15px sans-serif";
      all.forEach(({ label, image }, k) => { const left = k % cols * width, top = Math.floor(k / cols) * h; x.drawImage(image, left + 2, top + 22, width - 4, tall(image) - 4); x.fillStyle = /^FAIL/.test(label) ? "#f77" : "#fff"; x.fillText(label.slice(0, 64), left + 6, top + 16); });
      return c.toDataURL("image/jpeg", .85);
    },
  };
  // In a frame the player asks by message. In a page of its own it calls the kit itself.
  if (parent !== window) {
    const kit = window.__kit, tell = m => parent.postMessage(m, "*");
    addEventListener("message", async e => {
      if (e.source !== parent || !Object.hasOwn(kit, e.data?.kit)) return;
      try { tell({ kit: "done", value: await kit[e.data.kit](...e.data.args) }); } catch (error) { tell({ kit: "failed", message: String(error) }); }
    });
    tell({ kit: "ready" });
  }
}

/** Nothing in a game's page may load or send anything. */
export const GAME_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:";

/** The names in window.art that hold 3D files. A page that has any also gets the 3D kit. */
export const modelNames = (art) => Object.keys(art).filter((name) => /^model\d*$/.test(name));
// Remove the private preview script when editing an older game.
const PREVIEW_VOICE = '<script id="nanoodle-voice">';
const KIT_INFO = '<script id="nanoodle-info">';
const KIT_SPRITE = '<script id="nanoodle-sprite">';
const KIT_3D = '<script id="nanoodle-3d">', KIT_VIDEO = '<script id="nanoodle-video">', END = "</script>";
/** The names in window.art that hold videos. */
export const videoNames = (art) => Object.keys(art).filter((name) => /^video\d*$/.test(name));

/**
 * Where the doctype of a page ends, or 0. Only spaces and comments may stand before it, read as a browser reads them:
 * "<!-->" is a whole comment, and after any other character the page has begun and its rules would not count.
 */
function afterDoctype(html) {
  const space = /[\t\n\f\r ]*/y, comment = /--!?>/g, doctype = /<!doctype[^>]*>/iy;
  for (let at = 0; ;) {
    space.lastIndex = at; space.exec(html); at = space.lastIndex;
    if (!html.startsWith("<!--", at)) { doctype.lastIndex = at; return doctype.test(html) ? doctype.lastIndex : 0; }
    comment.lastIndex = at + 2;
    if (!comment.test(html)) return 0;
    at = comment.lastIndex;
  }
}

/**
 * The page with the kit, or only its wired files under window.art, in front of everything else.
 * videos: name → { width, height, seconds, stills }, for the videos in art. A playtest shows the stills and never gets the files.
 */
export function gamePage(html, { art = {}, videos = {}, sprites = {}, artInfo = {}, networks = {}, playtest = false, survey = false } = {}) {
  const text = (value) => JSON.stringify(value).replace(/</g, "\\u003c"), clips = videoNames(art).filter((name) => videos[name]);
  const files = text(playtest ? { ...art, ...Object.fromEntries(clips.map((name) => [name, "data:video/mp4;base64," + name])) } : art);
  const facts = Object.fromEntries(clips.map((name) => { const { stills, ...plain } = videos[name]; return [name, playtest ? { ...plain, stills } : plain]; }));
  const info = Object.keys(artInfo).length ? `${KIT_INFO}window.artInfo=${text(artInfo)};</script>` : "";
  const sheets = Object.keys(sprites).length ? `${KIT_SPRITE}(${spriteKit})(${text(sprites)})</script>` : "";
  const models = modelNames(art);
  const csp = networks.voice && !playtest ? GAME_CSP + "; worker-src blob:" : GAME_CSP;
  // An embedded network can push the game's own charset beyond the HTML
  // sniffing window. Declare UTF-8 before the files in a local download.
  const head = `${Object.keys(networks).length ? '<meta charset="utf-8">' : ""}<meta http-equiv="Content-Security-Policy" content="${csp}"><script id="nanoodle-files">window.art=${files};${playtest ? `(${playKit})(true${survey ? ", " + assetSurvey : ""})` : ""}</script>${info}${sheets}${networkScript(networks, playtest)}${models.length ? `<script id="nanoodle-3d">${stageKitSource()}</script>` : ""}${clips.length ? `<script id="nanoodle-video">(${videoKit})(${text(facts)})</script>` : ""}`;
  html = html.replace(/^\ufeff/, ""); // the mark of a text file. Inside a page it would be a character
  const cut = afterDoctype(html);
  return (cut ? html.slice(0, cut) : "<!doctype html>") + head + html.slice(cut);
}

/** The supplied page after any file has been read by the host. */
export function gameText(start) {
  return /^\s*</.test(start) ? start : start && new TextDecoder().decode(dataUrlBytes(start).bytes);
}

/** A new trained input replaces the one of the same name. Only inspect a page already held locally. */
export function checkGameNetworks(start, ports) {
  const trained = new Set(ports.filter(port => TRAINED_PORT_RE.test(port)));
  checkTrainedCount(trained.size);
  if (!trained.size || typeof start !== "string" || (!isDataUrl(start) && !/^\s*</.test(start))) return;
  let page;
  try { page = gameText(start); } catch { return; } // An unreadable file cannot establish a saved slot count.
  if (!hasTrainedBlock(page)) return;
  for (const port of Object.keys(unpackGame(page).networks ?? {})) if (TRAINED_PORT_RE.test(port)) trained.add(port);
  checkTrainedCount(trained.size);
}

/** Check known network wires before any writer starts. A null value reserves a slot for a Train Network result. */
export function checkTrainedInputs(type, start, networks) {
  if (!networks.size) return;
  if (type === "game") checkGameNetworks(start, [...networks.keys()]);
  const read = type === "game" ? readTrained : sourceOf;
  for (const held of new Set(networks.values())) if (held !== null) read(held);
}

/** A page from gamePage() taken apart again: what the model wrote, and the files that came with it. */
export function unpackGame(page) {
  const head = /(?:<meta charset="utf-8">)?<meta http-equiv="Content-Security-Policy" content="[^"]*"><script id="nanoodle-files">window\.art=/.exec(page);
  const from = head && head.index + head[0].length, to = head ? page.indexOf(";" + END, from) : -1;
  if (to < 0) return { html: page, art: {} };
  let art = {};
  try { art = JSON.parse(page.slice(from, to)) ?? {}; } catch { /* not ours after all */ }
  const without = (html, start) => { const at = html.indexOf(start), end = at < 0 ? -1 : html.indexOf(END, at); return end < 0 ? html : html.slice(0, at) + html.slice(end + END.length); };
  let html = page.slice(0, head.index) + page.slice(to + 1 + END.length);
  if (html.startsWith(KIT_INFO, head.index)) html = without(html, KIT_INFO);
  if (html.startsWith(KIT_SPRITE, head.index)) html = without(html, KIT_SPRITE);
  let networks;
  if (html.startsWith(NETWORK_TAG, head.index)) {
    const end = html.indexOf(END, head.index);
    networks = savedNetworks(html.slice(head.index, end < 0 ? head.index : end));
    html = without(html, NETWORK_TAG);
  }
  if (modelNames(art).length) html = without(html, KIT_3D);
  if (html.startsWith(PREVIEW_VOICE, head.index)) html = without(html, PREVIEW_VOICE);
  if (videoNames(art).length) html = without(html, KIT_VIDEO);
  return { html, art, ...(networks && { networks }) };
}
