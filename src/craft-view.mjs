/**
 * Shows the results of Draw 2D, Build 3D, Animated, Face Rig, Lip Sync 3D and the local game assets moving, in the editor and the app player: a sprite sheet or a
 * 3D model, with a list of its clips. All 3D stages share one WebGL canvas, because a page may only have a few.
 */
import { stageKit } from "./stage-kit.mjs";
import { voicePreview } from "./voice/player.mjs";

const mounted = new WeakMap();
let shared;

/** Draws on a canvas inside host while it is on the screen. draw(ctx, w, h, clip, seconds) */
function stage(host, { clips, label, words = {}, size, draw, turnable, voice, speech, speaker }) {
  mounted.get(host)?.close();
  const doc = host.ownerDocument, view = doc.defaultView, canvas = doc.createElement("canvas"), ctx = canvas.getContext("2d");
  const still = view.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", label);
  canvas.style.cssText = `display:block;width:100%;height:100%;object-fit:contain;touch-action:none;${turnable ? "cursor:grab" : ""}`;
  const box = doc.createElement("div"), bar = doc.createElement("div"), pick = doc.createElement("select"), button = doc.createElement("button");
  box.style.cssText = "position:relative;width:100%;height:100%"; bar.style.cssText = "position:absolute;left:8px;bottom:8px;display:flex;gap:6px;max-width:calc(100% - 16px)";
  pick.setAttribute("aria-label", words.clip || "animation");
  pick.style.cssText = "min-width:0;max-width:100%;width:auto"; pick.dataset.noI18n = "";
  for (const { name } of clips) { const option = doc.createElement("option"); option.value = option.textContent = name; pick.append(option); }
  button.type = "button";
  bar.append(button, pick);
  const scrub = doc.createElement("input");
  scrub.type = "range"; scrub.min = "0"; scrub.step = ".01"; scrub.value = "0";
  scrub.setAttribute("aria-label", speech || "Speech");
  scrub.style.cssText = "width:94px;min-width:42px;accent-color:#e19746";
  const speaks = () => voice && pick.value === speech;
  const live = () => speaker && pick.selectedIndex === 0;
  const ratio = host.style.aspectRatio;
  // An audition belongs to this preview only. Trying another line never edits
  // the graph, writes words into the GLB or starts a new workflow run.
  let phrase;
  if (speaker) {
    phrase = doc.createElement("input");
    phrase.type = "text";
    phrase.maxLength = 320;
    phrase.value = "Ready to play?";
    phrase.placeholder = words.line || "Try an English line";
    phrase.setAttribute("aria-label", words.line || "Try an English line");
    phrase.style.cssText = "min-width:0;flex-basis:100%;width:100%;box-sizing:border-box";
    phrase.dataset.noI18n = "";
    phrase.addEventListener("keydown", e => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); startLine(); }
    });
    // Reserve space beneath the face. Even on a narrow card both the mouth
    // and the entire input row need to be visible during an audition.
    host.style.aspectRatio = "auto";
    box.style.height = "auto";
    canvas.style.height = "auto";
    canvas.style.aspectRatio = "4/3";
    bar.replaceChildren(phrase, pick, button);
    bar.dataset.dialogue = "";
    bar.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;padding:7px;align-items:center";
    pick.style.flex = "1 1 0";
  }
  if (voice) bar.append(scrub);
  scrub.hidden = !speaks();
  box.append(canvas);
  if (clips.length) box.append(bar);
  host.replaceChildren(box);
  let playing = !still && clips.length > 0 && !speaks() && !live(), ended = false, at = 0, last = 0, frame = 0, seen = true, closed = false, away = 0;
  const say = () => {
    button.textContent = live() ? playing ? words.stop || "Stop" : words.speak || "Speak" : playing ? "⏸" : "▶";
    button.setAttribute("aria-label", live() ? playing ? words.stop || "Stop" : words.speak || "Speak" : playing ? words.pause || "pause" : words.play || "play");
  };
  function startLine() {
    speaker.say(phrase.value, { muted: speaker.silent });
    playing = speaker.active;
    last = 0; at = 0; say(); again();
  }
  const paint = (now) => {
    frame = 0;
    if (closed) return;
    // A page may take its cards out and put them back. After two seconds only coming into view wakes this one.
    if (!host.isConnected) {
      if (speaks()) { voice.pause(); playing = false; say(); }
      if (live()) { speaker.stop(); playing = false; say(); }
      return void (++away < 120 && again());
    }
    away = 0;
    if (speaks()) {
      at = voice.currentTime;
      scrub.value = String(at);
    } else if (playing) at += Math.min(.1, (now - (last || now)) / 1000);
    last = now;
    const [w, h] = size(canvas);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.clearRect(0, 0, w, h);
    const clip = clips[pick.selectedIndex] || null;
    if (live() && playing && !speaker.active) { playing = false; say(); }
    if (turnable && clip?.loop === false && at >= clip.seconds) {
      at = clip.seconds;
      playing = false;
      ended = true;
      say();
    }
    draw(ctx, w, h, clip, at);
    if (playing && seen) again();
  };
  const again = () => { if (!frame && !closed) frame = view.requestAnimationFrame(paint); };
  const watch = view.IntersectionObserver ? new view.IntersectionObserver((all) => { seen = all.at(-1).isIntersecting; last = 0; if (seen) again(); }) : null;
  const resize = view.ResizeObserver ? new view.ResizeObserver(again) : null;
  function close() { closed = true; voice?.pause(); speaker?.stop(); if (frame) view.cancelAnimationFrame(frame); watch?.disconnect(); resize?.disconnect(); if (mounted.get(host) === handle) { if (speaker) host.style.aspectRatio = ratio; mounted.delete(host); } }
  const handle = { close, destroy: close, again };
  // The card moves when someone drags it. These controls are not a handle for that.
  for (const el of [bar, ...(turnable ? [canvas] : [])]) el.addEventListener("pointerdown", (e) => e.stopPropagation());
  pick.addEventListener("change", () => {
    if (speaker) { speaker.stop(); phrase.hidden = !live(); }
    if (voice) { voice.pause(); voice.currentTime = 0; scrub.hidden = !speaks(); }
    if (ended) playing = !still;
    if (speaks() || live()) playing = false;
    ended = false; at = 0; last = 0; say(); again();
  });
  button.addEventListener("click", () => {
    if (live()) {
      if (!playing) return startLine();
      speaker.stop();
    }
    if (ended) { at = 0; ended = false; if (speaks()) voice.currentTime = 0; }
    playing = !playing; last = 0;
    if (speaks()) {
      if (playing) voice.play().catch(() => { if (speaks() && voice.paused) { playing = false; say(); } });
      else voice.pause();
    }
    say(); again();
  });
  if (voice) {
    scrub.max = String(clips.find(c => c.name === speech).seconds);
    scrub.addEventListener("input", () => { ended = false; voice.currentTime = +scrub.value; again(); });
    voice.addEventListener("seeked", again);
    voice.addEventListener("ended", () => { if (speaks()) { playing = false; ended = true; say(); again(); } });
  }
  if (turnable) turnable(canvas, again);
  say(); watch?.observe(host); resize?.observe(host); mounted.set(host, handle); again();
  return handle;
}

/** A sprite sheet rests for a moment before its preview starts again. */
const phase = (clip, seconds) => { const rest = clip.loop === false ? .6 : 0, t = seconds % (clip.seconds + rest); return Math.min(t, clip.seconds * .999); };

/** A GLB file that can be turned with the pointer. → { close, clips } */
export function modelStage(host, glb, { label = "3D model", words, audio, voiceNetwork } = {}) {
  const view = host.ownerDocument.defaultView;
  if (!view.kit3d) stageKit();
  const kit = view.kit3d, model = kit.model(glb);
  shared ??= kit.view(16, 16);
  const lo = [...model.min], hi = [...model.max];
  for (const c of model.clips.slice(0, 12)) for (const t of new Set([0, .25, .5, .75, 1, ...c.peaks])) { const b = kit.bounds(model, { clip: c.name, time: t * c.seconds }); for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], b.min[i]); hi[i] = Math.max(hi[i], b.max[i]); } }
  const middle = lo.map((v, i) => (v + hi[i]) / 2), reach = Math.hypot(...hi.map((v, i) => v - lo[i])) / 2 || 1, b = kit.build;
  const world = model.json?.asset?.extras?.nanoodleWorld?.kind === "world";
  const floor = !world && kit.make(b.tube(reach * 1.05, reach * 1.05, reach * .02, { color: "#8792a5", rough: 1 }, { at: [0, -reach * .0105, 0], detail: 64 }));
  const face = model.face, speech = face?.clip;
  const voice = speech && typeof audio === "string" && /^(?:data:audio\/|blob:)/i.test(audio) ? new view.Audio(audio) : null;
  const clips = model.clips.slice();
  let speaker;
  if (face?.dialogue) {
    speaker = voicePreview(view, voiceNetwork, model);
    speaker.silent = !voiceNetwork;
    if (speaker.silent) words = { ...words, speak: words?.lips || "Preview lips" };
    clips.unshift({ name: words?.dialogue || "Game dialogue", speaker });
  }
  if (speech) clips.unshift(...clips.splice(clips.findIndex(c => c.name === speech), 1));
  if (face) for (const name of face.gestures) clips.push({ name: "• " + name, seconds: 1, loop: false, face: { [name]: 1 } });
  let turn = face ? ({ "+Z": 0, "-Z": Math.PI, "+X": Math.PI/2, "-X": -Math.PI/2 })[face.front] ?? 0 : world ? .4 : .6;
  const idle = face && model.clips.find(c => /^idle$/i.test(c.name));
  const extent = hi.map((x, i) => x - lo[i]);
  let lift = face ? 0 : world ? .53 : .25, away = 1;
  const handle = stage(host, {
    label, words, clips, voice, speech, speaker,
    size: (canvas) => { const r = canvas.getBoundingClientRect(), dense = Math.min(2, view.devicePixelRatio || 1); return [Math.max(64, Math.min(1400, Math.round(canvas.clientWidth * dense || r.width))), Math.max(64, Math.min(1400, Math.round(canvas.clientHeight * dense || r.height)))]; },
    draw(ctx, w, h, clip, at) {
      if (shared.canvas.width !== w || shared.canvas.height !== h) { shared.canvas.width = w; shared.canvas.height = h; }
      const far = reach / Math.sin(15 * Math.PI / 180) * Math.max(1, h / w) * .92 * away;
      const eye = [middle[0] + far * Math.sin(turn) * Math.cos(lift), middle[1] + far * Math.sin(lift), middle[2] + far * Math.cos(turn) * Math.cos(lift)];
      const actor = { model, ...(clip?.face ? { face: clip.face } : clip && { clip: clip.name, time: at }) };
      if (face) {
        // Use even light for the lips and lids, as on the Face Rig pose sheet.
        // Keep the head inside the frame as the user turns or resizes it.
        const width = Math.hypot(extent[0] * Math.cos(turn), extent[2] * Math.sin(turn));
        const vertical = Math.hypot(extent[1] * Math.cos(lift), Math.max(extent[0], extent[2]) * Math.sin(lift));
        const flat = Math.max(vertical, width * h / w) * 1.13 * away;
        if (speech && clip?.name === speech) Object.assign(actor, { clip: idle?.name, speech: at });
        if (clip?.speaker) Object.assign(actor, { clip: idle?.name, speech: clip.speaker });
        shared.draw({ eye, look: middle, flat, near: far / 1000, far: far * 4, sky: ["#35456a", "#19243c"],
          shadows: false, light: ["#dae5ff", "#b497a0"],
          sun: { from: [Math.sin(turn - .55) * 5, 4, Math.cos(turn - .55) * 5], power: 1.9 }, things: [actor] });
      } else if (world) {
        // Islands have their own base and a wide horizon. Let it float.
        const width = Math.hypot(extent[0] * Math.cos(turn), extent[2] * Math.sin(turn));
        const rise = Math.hypot(extent[1] * Math.cos(lift), Math.max(extent[0], extent[2]) * Math.sin(lift));
        const flat = Math.max(rise, width * h / w) * 1.12 * away;
        shared.draw({ eye, look: middle, flat, near: far / 1000, far: far * 4, shadowSize: 8,
          sky: ["#263c61", "#132039"],
          light: ["#a8bfce", "#97827e"],
          sun: { from: [Math.sin(turn + .65) * 5, 7, Math.cos(turn + .65) * 5], power: 1.6 }, things: [actor] });
      } else {
        shared.draw({ eye, look: middle, fov: 30, near: far / 100, far: far * 4, sky: ["#dfe7f2", "#b9c3d3"], shadowSize: reach * 1.3,
          sun: { from: [Math.sin(turn + .7) * 5, 7, Math.cos(turn + .7) * 5] }, things: [actor, { model: floor, at: [middle[0], model.min[1], middle[2]] }] });
      }
      ctx.drawImage(shared.canvas, 0, 0);
    },
    turnable(canvas, again) {
      const held = new Map(); let gap = 0;
      canvas.addEventListener("pointerdown", (e) => { held.set(e.pointerId, e); gap = 0; canvas.setPointerCapture?.(e.pointerId); });
      canvas.addEventListener("pointermove", (e) => {
        const was = held.get(e.pointerId); if (!was) return; held.set(e.pointerId, e);
        if (held.size === 1) { turn -= (e.clientX - was.clientX) * .01; lift = Math.max(-.3, Math.min(1.5, lift + (e.clientY - was.clientY) * .01)); }
        else { const [p, q] = [...held.values()], now = Math.hypot(p.clientX - q.clientX, p.clientY - q.clientY); if (gap) away = Math.max(.25, Math.min(3, away * gap / now)); gap = now; }
        again();
      });
      for (const end of ["pointerup", "pointercancel", "lostpointercapture"]) canvas.addEventListener(end, (e) => { held.delete(e.pointerId); gap = 0; });
      canvas.addEventListener("wheel", (e) => { e.preventDefault(); e.stopPropagation(); away = Math.max(.25, Math.min(3, away * Math.exp(e.deltaY * .001))); again(); }, { passive: false });
    },
  });
  // Its pictures arrive a moment later than its shape.
  for (const part of model.parts) if (part.look.picture && !part.look.picture.complete) part.look.picture.addEventListener("load", handle.again, { once: true });
  return { ...handle, clips: model.clips.map((c) => c.name) };
}

/** A sprite sheet, clip by clip. layout: { cell: [w, h], clips: { name: { row, frames, seconds, loop } } } */
export function sheetStage(host, sheet, layout, { label = "drawing", words } = {}) {
  const image = new (host.ownerDocument.defaultView.Image)(), [cw, ch] = layout.cell;
  const clips = Object.entries(layout.clips).map(([name, c]) => ({ name, ...c }));
  const handle = stage(host, { label, words, clips, size: () => [cw, ch], draw(ctx, w, h, clip, at) {
    if (!clip || !image.complete || !image.naturalWidth) return;
    ctx.drawImage(image, Math.floor(phase(clip, at) / clip.seconds * clip.frames) * cw, clip.row * ch, cw, ch, 0, 0, cw, ch);
  } });
  image.addEventListener("load", handle.again, { once: true });
  image.src = sheet;
  return { ...handle, clips: clips.map((c) => c.name) };
}
