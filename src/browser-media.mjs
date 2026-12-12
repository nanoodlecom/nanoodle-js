// Browser-only media helpers used by the editor, the player and offline exports.
// No DOM objects are created when importing the engine.
import { dataUrlBytes } from "./media.mjs";
import { MP4CAT as mp4 } from "./mp4cat.mjs";
import { editMp4Timeline, waitForMedia } from "./browser-mp4.mjs";

/** An uploaded data URL is already local. fetch(data:...) can violate connect-src. */
export async function mediaArrayBuffer(url, signal) {
  signal?.throwIfAborted();
  if (url.startsWith("data:")) {
    const { bytes } = dataUrlBytes(url);
    return bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
  }
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`could not read media (HTTP ${response.status})`);
  return response.arrayBuffer();
}

/**
 * Some browsers fail to read a local MP4 through a temporary URL, or
 * suspend it before metadata arrives. Retry that preview once with the
 * same bytes. Keep the download and the next step on the original URL.
 */
export function watchLocalVideo(video) {
  const src = video?.getAttribute("src");
  // WebKit can keep showing time zero when a local clip has native loop
  // enabled. Starting again on "ended" also lets a viewer pause mid-cycle.
  if (video?.loop && /^(blob:|data:video\/)/.test(src)) {
    video.loop = false;
    video.addEventListener("ended", () => {
      if (video.isConnected && video.ended && video.currentTime !== 0) video.play().catch(() => {});
    });
  }
  // A blob can report HAVE_ENOUGH_DATA and even "playing" with a
  // zero-size picture. WebKit then ends it immediately at time zero.
  // Conversely, WebKit can expose a nonzero size after a load error.
  // Require HAVE_CURRENT_DATA as well before dropping the fallback.
  const dimensions = () => video.videoWidth > 0 && video.videoHeight > 0;
  const picture = () => !video.error && video.readyState >= 2 && dimensions();
  if (!src?.startsWith("blob:") || picture() || video.preload === "none") return;
  const pending = () => video.isConnected && video.getAttribute("src") === src && !picture();
  const timer = setTimeout(() => {
    // A paused, metadata-only preview can wait for Play. Keep watching
    // for the first picture or an error without copying those bytes now.
    if (video.paused && !video.error && video.readyState === 1 && dimensions()) return;
    return retry();
  }, 3000);
  function inspect() {
    if (picture()) stop();
    else if (video.readyState >= 2) retry();
  }
  function stop() {
    clearTimeout(timer);
    video.removeEventListener("loadedmetadata", inspect);
    video.removeEventListener("loadeddata", inspect);
    video.removeEventListener("error", retry);
  }
  async function retry() {
    stop();
    if (!pending()) return;
    try {
      const response = await fetch(src, { credentials:"omit" });
      // Avoid making large base64 copies for long recordings.
      const limit = 32 * 1024 * 1024;
      if (!response.ok || Number(response.headers.get("content-length")) > limit) return;
      const blob = await response.blob();
      if (blob.type !== "video/mp4" || blob.size > limit || !pending()) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (!pending()) return;
        const playing = !video.paused || (video.ended && video.currentTime === 0);
        video.src = reader.result;
        if (playing) video.play().catch(() => {});
      };
      reader.readAsDataURL(blob);
    } catch {
      // A closed tab or replaced result may already have released the URL.
    }
  }
  video.addEventListener("loadedmetadata", inspect);
  video.addEventListener("loadeddata", inspect);
  video.addEventListener("error", retry);
}

/** Paint one prepared clip onto the shared recording canvas, fitting the first
 * clip's aspect ratio without stretching the next shot. The editor can start a
 * decoded audio buffer here. The player mixes audio from the element directly. */
function recordCanvasClip(video, ctx, track, { skipFirst, onFirstFrame, signal } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const { width, height } = ctx.canvas;
    const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
    const w = video.videoWidth * scale, h = video.videoHeight * scale;
    let finished = false, frame, timer;
    const finish = error => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", abort);
      clearTimeout(timer);
      video.onended = video.onerror = video.ontimeupdate = null;
      if (frame != null) video.cancelVideoFrameCallback(frame);
      video.pause();
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(signal.reason || new Error("recording cancelled"));
    const paint = () => {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(video, (width-w)/2, (height-h)/2, w, h);
      track.requestFrame();
    };
    const next = (_, metadata) => {
      if (finished) return;
      try {
        if (!skipFirst || metadata.mediaTime > 0) paint();
        frame = video.requestVideoFrameCallback(next);
      } catch (error) { finish(error); }
    };
    video.ontimeupdate = () => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(new Error("The clip stopped playing. Keep this tab visible and try again.")), 30000);
    };
    video.ontimeupdate();
    video.onended = () => finish();
    video.onerror = () => finish(new Error("could not play a clip"));
    signal?.addEventListener("abort", abort, { once:true });
    try {
      // loadeddata already supplied the first frame. A short, static clip can
      // finish before its first requestVideoFrameCallback is delivered.
      if (!skipFirst) paint();
      onFirstFrame?.();
      frame = video.requestVideoFrameCallback(next);
      video.play().catch(finish);
    } catch (error) { finish(error); }
  });
}


// A successful MediaRecorder stop can produce a valid audio-only file when
// the browser never painted the canvas. Don't publish that as a finished cut.
async function verifiedVideoUrl(blob, signal) {
  const url = URL.createObjectURL(blob);
  const video = document.createElement("video");
  try {
    await new Promise((resolve, reject) => {
      const fail = () => reject(new Error("No video frames were recorded. Keep this tab visible during Combine, or join the downloads with the Nanoodle CLI."));
      signal?.throwIfAborted();
      const abort = () => done(() => reject(signal.reason));
      const timer = setTimeout(() => done(fail), 10000);
      const done = fn => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        fn();
      };
      video.onloadedmetadata = () => done(video.videoWidth && video.videoHeight ? resolve : fail);
      video.onerror = () => done(fail);
      signal?.addEventListener("abort", abort, { once:true });
      video.preload = "metadata";
      video.src = url;
    });
    return url;
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  } finally {
    video.onloadedmetadata = video.onerror = null;
    video.removeAttribute("src");
    video.load();
  }
}

/** Join preloaded clips in real time. A silent keep-alive on the destination
 * guarantees the audio clock runs even across shots with no soundtrack. */
export async function recordCombinedVideo(clips, { mime, destination, buffers, dedup, onProgress, signal }) {
  signal?.throwIfAborted();
  const canvas = document.createElement("canvas");
  canvas.width = clips[0].videoWidth;
  canvas.height = clips[0].videoHeight;
  const ctx = canvas.getContext("2d", { alpha:false });
  if (!ctx || !canvas.captureStream) throw new Error("This browser can’t record a canvas.");
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0];
  let recorder;
  try {
    const audio = destination?.stream.getAudioTracks()[0];
    if (audio) stream.addTrack(audio);
    // ~0.2 bits/pixel/frame keeps the encoder running in real time at 720p.
    const rate = Math.round(canvas.width * canvas.height * 30 * 0.2);
    recorder = new MediaRecorder(stream, { mimeType:mime, videoBitsPerSecond:Math.max(3e6, Math.min(12e6, rate)) });
    const chunks = [];
    recorder.ondataavailable = e => { if (e.data?.size) chunks.push(e.data); };
    let failure;
    recorder.onerror = e => { failure = e.error || new Error("Recording failed"); };
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    for (const [i, video] of clips.entries()) {
      onProgress?.(`combining clip ${i + 1}/${clips.length}…`);
      let source;
      const onFirstFrame = buffers?.[i] && audio ? () => {
        source = destination.context.createBufferSource();
        source.buffer = buffers[i];
        source.connect(destination);
        source.start();
      } : null;
      try {
        await recordCanvasClip(video, ctx, track, { skipFirst:dedup && i > 0, onFirstFrame, signal });
      } finally { source?.disconnect(); }
      if (failure) throw failure;
    }
    recorder.stop();
    await waitForMedia(stopped, signal);
    if (failure) throw failure;
    return verifiedVideoUrl(new Blob(chunks, { type:mime.split(";")[0] }), signal);
  } finally {
    if (recorder?.state === "recording") recorder.stop();
    for (const t of stream.getTracks()) t.stop();
  }
}


const localSource = src => /^(?:data|blob):/.test(src);
const videoUrl = bytes => URL.createObjectURL(new Blob([bytes], { type:"video/mp4" }));

// A sandboxed player may only be allowed to play a provider URL with a
// media element. Keep it on that path. Never refetch clips on fallback.
export async function combineBrowserVideos(urls, { localize, record, dedup, onProgress, signal }) {
  const handles = [];
  try {
    for (const url of urls) {
      signal?.throwIfAborted();
      handles.push(await localize(url));
    }
    if (handles.every(h => localSource(h.src))) {
      try {
        const inputs = [];
        for (const h of handles) inputs.push(new Uint8Array(await mediaArrayBuffer(h.src, signal)));
        if (inputs.every(b => mp4.isMp4(b))) {
          if (!dedup && mp4.mp4ParamsMatch(inputs)) {
            // Never drop a keyframe on the lossless path.
            onProgress?.("combining clips…");
            return videoUrl(mp4.concatMp4(inputs, { dedup:false }));
          }
          const bytes = await editMp4Timeline(mp4, inputs, { dedup, onProgress, signal });
          if (bytes) return videoUrl(bytes);
        }
      } catch (error) {
        if (error?.name === "AbortError" || signal?.aborted) throw error;
        // Unsupported sample table or codec. The recorder may still play it.
      }
    }
    signal?.throwIfAborted();
    return await record(handles, dedup, onProgress);
  } finally { for (const h of handles) h.revoke?.(); }
}

export async function tryTimedSoundtrack(video, audio, loop, signal) {
  signal?.throwIfAborted();
  if (!localSource(video) || !localSource(audio) || !globalThis.AudioEncoder) return null;
  try {
    const input = new Uint8Array(await mediaArrayBuffer(video, signal));
    if (!mp4.isMp4(input)) return null;
    const music = new Uint8Array(await mediaArrayBuffer(audio, signal));
    const bytes = await editMp4Timeline(mp4, [input], { music, loop, signal });
    if (bytes) return videoUrl(bytes);
  } catch (error) {
    if (error?.name === "AbortError" || signal?.aborted) throw error;
  }
  return null;
}
