/**
 * Local rendering for the browser SDK. The website uses these same drawing modules.
 * Browser helpers can return blob URLs. The SDK keeps portable data URLs so that
 * another step, or the caller, can use the result after this page has gone away.
 */
import { mediaTools } from "./browser-assets/media-tools.mjs";
import { indexedFrames, render3d } from "./browser-assets/rotoscope-local.mjs";
import { combineBrowserVideos, extractBrowserFrames, mediaArrayBuffer, recordCombinedVideo, tryTimedSoundtrack } from "./browser-media.mjs";
import { waitForMedia } from "./browser-mp4.mjs";
import { NanoodleError } from "./errors.mjs";
import { bytesToDataUrl, dataUrlBytes, isDataUrl, mediaBytes, sniffMime } from "./media.mjs";
import { MP4CAT } from "./mp4cat.mjs";
import { ownSides, plainQr } from "./qr-code.mjs";
import { depthShiftFrame, depthShiftPlan, dropsSeam, wiredClips } from "./video-ops.mjs";

const unavailable = message => new NanoodleError(message, { code: "missing-tool" });
const enabled = value => /^(?:true|1)$/i.test(String(value));
const encodeVideo = new Set(["animate2d", "particles", "transitionimage", "transitionvideo", "overlayvideo",
  "trimvideo", "vlettering", "render3d-video", "soundtrack", "depthshift"]);

// Some clips play in a video element but cannot be edited from MP4 sample tables.
function recordingType() {
  if (!globalThis.AudioContext || !globalThis.MediaRecorder?.isTypeSupported ||
      !HTMLCanvasElement.prototype.captureStream || !HTMLVideoElement.prototype.requestVideoFrameCallback) return null;
  const types = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"];
  return types.find(type => MediaRecorder.isTypeSupported(type));
}

/** Test capabilities before sending any request to a model feeding a local step. */
export async function missingBrowserTool(type) {
  if (type === "soundtrack" && recordingType()) return null;
  if (encodeVideo.has(type)) {
    try { await mediaTools().animationReady({ width: 1280, height: 720, fps: 24, seconds: 1 }); }
    catch (error) { return unavailable(error.message); }
  }
  if (["transitionvideo", "overlayvideo", "trimvideo", "soundtrack"].includes(type) && !globalThis.VideoDecoder) {
    return unavailable("This step needs a browser with WebCodecs video decoding.");
  }
  if (["mixaudio", "audio", "soundtrack"].includes(type) && !globalThis.OfflineAudioContext) {
    return unavailable("This step needs a browser with Web Audio.");
  }
  if (type === "soundtrack" && !globalThis.AudioEncoder) return unavailable("This browser cannot encode the soundtrack.");
  if (type.startsWith("render3d") && !globalThis.WebGL2RenderingContext) return unavailable("Render 3D needs WebGL 2.");
  return null;
}

async function titleTools() {
  const [lettering, film] = await Promise.all([
    import("./page-assets/lettering/lettering.mjs"), import("./page-assets/lettering/film.mjs"),
  ]);
  return { lettering, film, engine: { MP4CAT, dataUrlBytes } };
}

export async function checkFilm(fields, wired) {
  const { blocked } = await import("./page-assets/lettering/card.mjs");
  const node = { id: "title", type: "vlettering", fields };
  const links = wired.map(port => ({ to: { node: node.id, port } }));
  const error = await blocked({ nodes: [node], links }, new Set([node.id]), titleTools);
  if (error) throw new NanoodleError(error.message, { code: "invalid-setting" });
}

// Only call this with a URL that the just-finished operation owns.
async function saved(url, signal) {
  if (!url.startsWith("blob:")) return url;
  try {
    const data = await (await fetch(url, { signal })).blob();
    return bytesToDataUrl(await data.arrayBuffer(), data.type);
  } finally { URL.revokeObjectURL(url); }
}

/** Fall back to recording the already-local files. Never ask a provider for the same clip twice. */
async function record(handles, { dedup, progress, signal, music, loop }) {
  const mime = recordingType();
  if (!mime) throw unavailable("This browser cannot record these clips. Try short H.264 MP4 files.");
  const videos = [], context = new AudioContext();
  try {
    if (context.state === "suspended") {
      try { await waitForMedia(context.resume(), signal, 3000); }
      catch {
        signal?.throwIfAborted();
        throw unavailable("Sound is paused. Start the workflow from a click or tap to enable recording.");
      }
    }
    const destination = context.createMediaStreamDestination();
    const keep = context.createConstantSource();
    keep.offset.value = 0;
    keep.connect(destination);
    keep.start();
    const buffers = music ? [await waitForMedia(context.decodeAudioData(await mediaArrayBuffer(music, signal)), signal)] : undefined;
    for (const { src } of handles) {
      signal?.throwIfAborted();
      const video = document.createElement("video");
      videos.push(video);
      video.playsInline = true;
      video.muted = !!music;
      video.preload = "auto";
      await waitForMedia(new Promise((resolve, reject) => {
        video.onloadeddata = resolve;
        video.onerror = () => reject(new Error("Could not load a clip for recording."));
        video.src = src;
      }), signal);
      if (!music) context.createMediaElementSource(video).connect(destination);
    }
    return await recordCombinedVideo(videos, { mime, destination, buffers, loop, dedup, signal, onProgress: progress });
  } finally {
    for (const video of videos) {
      video.onloadeddata = video.onerror = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
    await context.close();
  }
}

async function shifted(fields, inp, options) {
  const { media, toData, signal } = options;
  const pixels = async src => {
    const image = await media.readPicture(src, toData, signal);
    const { naturalWidth: w, naturalHeight: h } = image;
    const pen = new OffscreenCanvas(w, h).getContext("2d");
    pen.drawImage(image, 0, 0);
    return { w, h, rgba: pen.getImageData(0, 0, w, h).data };
  };
  const source = await pixels(inp.image), depth = await pixels(inp.depth);
  const { frames, fps, shiftX, shiftY } = depthShiftPlan(fields);
  const size = { width: source.w, height: source.h, seconds: frames / fps, fps };
  return media.animateFrames(size, (pen, phase) => {
    const scale = frames === 2 ? (phase ? -1 : 1) : Math.sin(phase * Math.PI * 2);
    const { w, h, rgba } = depthShiftFrame(source, depth, shiftX * scale, shiftY * scale);
    pen.putImageData(new ImageData(rgba, w, h), 0, 0);
  }, { ...options, recipe: fields, pictures: [] });
}

export async function runLocal(n, inp, ctx = {}) {
  const { type, fields } = n, { signal, progress } = ctx;
  const media = mediaTools();
  const toData = async src => {
    if (!src || isDataUrl(src)) return src;
    const bytes = await mediaBytes(src, { fetch: ctx.fetch, signal, noPage: true });
    return bytesToDataUrl(bytes, sniffMime(bytes));
  };
  const localize = async src => ({ src: await toData(src) });
  const options = { media, mp4: MP4CAT, toData, signal, progress, localize, load: ctx.fetch };
  const movie = async url => ({ video: await saved(await url, signal) });
  switch (type) {
    case "upload": {
      const { recipePicture } = await import("./page-assets/texture/recipe.mjs");
      return { image: await recipePicture(fields.image) };
    }
    case "qr": {
      if (fields.look === "plain" && !ownSides(fields, port => inp[port])) {
        return { image: await plainQr(fields.text, inp.image, fields.place, { fetch: ctx.fetch, signal }) };
      }
      const { code } = await import("./page-assets/qr/qr.mjs");
      const onNote = message => ctx.note?.("qr-colors", message);
      return { image: await code({ ...fields, picture: inp.image, material: inp.material, background: inp.background, toData, signal, onNote }) };
    }
    case "lettering": {
      const { letter } = await import("./page-assets/lettering/lettering.mjs");
      return { image: await letter({ ...fields, material: inp.material, background: inp.background, signal, toData }) };
    }
    case "vlettering": {
      const { run } = await import("./page-assets/lettering/card.mjs");
      const { video } = await run(n, inp, options, await titleTools());
      return movie(video);
    }
    case "animate2d": case "particles": case "transitionimage": {
      const { animate } = await import("./page-assets/motion/card.mjs");
      const { video } = await animate(n, inp, options);
      return movie(video);
    }
    case "mixaudio": return { audio: await saved(await media.mixAudio(inp, fields, options), signal) };
    case "trimvideo": return movie(media.trimVideo(await toData(inp.video), fields, options));
    case "transitionvideo": return movie(media.transitionVideo(await toData(inp.video), await toData(inp.video2), fields, options));
    case "overlayvideo": return movie(media.overlayVideo(await toData(inp.video), await toData(inp.top), fields, options));
    case "depthshift": return movie(shifted(fields, inp, options));
    case "vframes": {
      const exact = [fields.stride, fields.startSec, fields.endSec].some(value => value != null && value !== "");
      return extractBrowserFrames(await toData(inp.video), fields, { count: Number(fields.frames) || 1, exact,
        localize, indexedFrames, signal, onProgress: progress });
    }
    case "render3d": return render3d(await toData(inp.model), fields, { decodeData: dataUrlBytes, signal, progress, mp4Writer: MP4CAT.writer });
    case "combine": {
      return movie(combineBrowserVideos(wiredClips(inp), {
        dedup: dropsSeam(fields.dedup), localize, onProgress: progress, signal,
        record: (handles, dedup) => record(handles, { signal, progress, dedup }),
      }));
    }
    case "soundtrack": {
      const video = await toData(inp.video), audio = await toData(inp.audio), loop = enabled(fields.loop);
      const mix = enabled(fields.keepSound) && await media.soundtrackMix(video, audio, { ...fields, loop, signal });
      try {
        const out = await tryTimedSoundtrack(video, mix || audio, !mix && loop, signal);
        return await movie(out || record([{ src: video }], { signal, progress, music: mix || audio, loop: !mix && loop }));
      } finally { if (mix) URL.revokeObjectURL(mix); }
    }
    default: throw new Error("No local renderer for " + type);
  }
}
