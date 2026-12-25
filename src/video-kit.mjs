/**
 * Videos in a game: runs inside the game's page, before the game's own code, and gives it
 * window.kitVideo. In real play a <video> element shows the file. In a playtest the clock is not the
 * real one and Chromium may lack the decoder, so still pictures taken beforehand stand in for it and
 * fade into each other: the same moment always looks the same.
 *
 * It is sent to the page as text, so it can use nothing from outside this function.
 *
 * info: { video: { width, height, seconds, stills?: [data URL, …] }, … } by the names in window.art.
 * With stills, they are spread evenly over the clip, the first one at 0.
 */
export function videoKit(info) {
  const used = new Set(), files = new Map(), nameOf = (src) => (Object.hasOwn(info, src) ? src : Object.keys(info).find((name) => window.art[name] === src));
  const pictures = {}; for (const name in info) if (info[name].stills) pictures[name] = info[name].stills.map((src) => { const image = new Image(); image.src = src; return image; });
  function fileOf(name) {
    if (files.has(name)) return files.get(name);
    const [head, data] = window.art[name].split(","), text = atob(data), bytes = new Uint8Array(text.length); for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: head.slice(5).split(";")[0] })); files.set(name, url); return url;
  }
  /** The clip on the playtest's clock. */
  function still(name) {
    const { width, height, seconds } = info[name], list = pictures[name], canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
    canvas.width = list[0]?.naturalWidth || 480; canvas.height = list[0]?.naturalHeight || Math.round(480 * height / width);
    let from = 0, since = null, loop = false;
    const time = () => { const t = from + (since === null ? 0 : (performance.now() - since) / 1000); return loop ? t % seconds : Math.min(seconds, t); };
    const clip = {
      name, width, height, seconds,
      get time() { return time(); }, get playing() { return since !== null && (loop || time() < seconds); }, get ended() { return !loop && time() >= seconds; },
      play(how = {}) { const t = clip.ended ? 0 : time(); loop = !!how.loop; from = t; since = performance.now(); return clip; },
      pause() { from = time(); since = null; return clip; },
      seek(t) { from = Math.max(0, Math.min(seconds, +t || 0)); if (since !== null) since = performance.now(); return clip; },
      get picture() {
        used.add(name); if (window.__nanoodleQuiet?.()) return canvas;
        const at = time() / seconds * list.length, i = Math.min(list.length - 1, Math.floor(at)), next = list[i + 1] || (loop ? list[0] : null);
        ctx.globalAlpha = 1; if (list[i]) ctx.drawImage(list[i], 0, 0, canvas.width, canvas.height); if (next && at > i) { ctx.globalAlpha = Math.min(1, at - i); ctx.drawImage(next, 0, 0, canvas.width, canvas.height); } return canvas;
      },
    };
    return clip;
  }
  /** The clip as a person sees and hears it. */
  function real(name) {
    const { width, height, seconds } = info[name], video = document.createElement("video");
    video.playsInline = true; video.preload = "auto"; video.src = fileOf(name); video.style.cssText = "position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none"; (document.body || document.documentElement).append(video); // some browsers decode only what is in the page
    // The last frame stays: a clip that has ended, or is being sought, still gives a picture.
    const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d"); let wanted = false; canvas.width = width; canvas.height = height;
    const clip = {
      name, width, height, seconds,
      get time() { return video.currentTime; }, get playing() { return wanted && !video.ended; }, get ended() { return video.ended; },
      play(how = {}) {
        wanted = true; video.loop = !!how.loop; video.muted = how.sound === false; video.volume = Math.max(0, Math.min(1, how.volume ?? 1)); if (video.ended) video.currentTime = 0;
        // A browser refuses sound before the first key press or click. Then the picture runs without it.
        video.play().catch(() => { if (!wanted) return; video.muted = true; video.play().catch(() => {}); }); return clip;
      },
      pause() { wanted = false; video.pause(); return clip; },
      seek(t) { video.currentTime = Math.max(0, Math.min(seconds, +t || 0)); return clip; },
      get picture() { used.add(name); if (video.readyState >= 2 && !video.seeking) ctx.drawImage(video, 0, 0, width, height); return canvas; },
    };
    return clip;
  }
  window.kitVideo = Object.assign((src) => { const name = nameOf(src); if (!name) throw new Error("kitVideo: this is not a video of window.art. Use kitVideo(art.video)"); return (pictures[name] ? still : real)(name); }, { used });
}

/** How the model reads about it. */
export const VIDEO_KIT = `VIDEO KIT
The page already has window.kitVideo. It plays these videos. Never make a <video> element yourself.
  const clip = kitVideo(art.video);      // { width, height, seconds, time, playing, ended }. One for each place that shows it, made once
  clip.play({ loop: false, sound: true, volume: 1 }); clip.pause(); clip.seek(seconds);      // sound can start only after a key press or click
  ctx.drawImage(clip.picture, x, y, w, h);      // in every frame that shows it: clip.picture is a canvas with the current picture. Keep the clip's shape
Pick the use that the brief asks for. Without a word about it, use a video where it fits what it shows: behind the title, as a cutscene before the start or after the win, as a living background, or on a screen in the world.
A cutscene runs once, the game waits until it has ended, and Enter or Space skips it. state().scene names it, for example "intro", and the plays get through it too. Dark or blur nothing that the player has to see: text over a video stands on a box of its own.`;
