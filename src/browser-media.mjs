// Browser-only media helpers used by the editor, the player and offline exports.
// No DOM objects are created when importing the engine.
import { MAX_FRAMES } from "./graph.mjs";
import { dataUrlBytes } from "./media.mjs";
import { MP4CAT as mp4 } from "./mp4cat.mjs";
import { editMp4Timeline, gameVideoStills, MediaStallError, waitForMedia } from "./browser-mp4.mjs";
import { webmTrack } from "./browser-webm.mjs";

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
  // Wait for both dimensions and HAVE_CURRENT_DATA.
  const dimensions = () => video.videoWidth > 0 && video.videoHeight > 0;
  const picture = () => !video.error && video.readyState >= 2 && dimensions();
  if (!src?.startsWith("blob:") || video.preload === "none") return;
  // A failure after genuine playback must not rewind the viewer.
  const pending = () => video.isConnected && video.getAttribute("src") === src &&
    video.currentTime === 0 && !picture();
  const timer = setTimeout(() => {
    // A paused, metadata-only preview can wait for Play. Keep watching
    // for the first picture or an error without copying those bytes now.
    if (video.paused && !video.error && video.readyState === 1 && dimensions()) return;
    return retry();
  }, 3000);
  function inspect() {
    if (picture()) {
      // WebKit can report a full-size picture and then fail at time zero
      // on Play. Don't copy a healthy paused clip, but keep the error
      // listener until the clock moves so the first Play can recover.
      clearTimeout(timer);
      if (video.currentTime > 0) stop();
    } else if (video.readyState >= 2) retry();
  }
  function stop() {
    clearTimeout(timer);
    video.removeEventListener("loadedmetadata", inspect);
    video.removeEventListener("loadeddata", inspect);
    video.removeEventListener("timeupdate", inspect);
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
  video.addEventListener("timeupdate", inspect);
  video.addEventListener("error", retry);
  if (picture()) inspect();
}

// A paused video can report seeked and HAVE_ENOUGH_DATA while drawImage
// still sees black or the previous picture. Listen before seeking because
// the new frame may reach the compositor before the seeked event.
async function seekPicture(video, time, signal) {
  signal?.throwIfAborted();
  const start = video.currentTime;
  let callback, fallback;
  try {
    await waitForMedia(new Promise((resolve, reject) => {
      let sought = false, presented = false;
      function frame(now, { mediaTime }) {
        // A callback for the old position can already be in flight.
        if (mediaTime > time + 1e-6 || (time > start && mediaTime <= start)) {
          callback = video.requestVideoFrameCallback(frame);
          return;
        }
        presented = true;
        if (sought) resolve();
      }
      function seeked() {
        video.onseeked = null;
        sought = true;
        if (presented) resolve();
        // The target may share the same picture as the old position.
        // Older browsers and background tabs may send no callback.
        else fallback = setTimeout(resolve, 200);
      }
      video.onerror = () => reject(new Error("The browser could not decode this video frame."));
      callback = video.requestVideoFrameCallback?.(frame);
      if (Math.abs(start - time) < 1e-6 && !video.seeking && video.readyState >= 2) seeked();
      else {
        video.onseeked = seeked;
        video.currentTime = time;
      }
    }), signal, 10000);
    if (video.seeking || video.readyState < 2) throw new Error("The video frame is not ready. Try opening the clip again.");
  } finally {
    video.onseeked = video.onerror = null;
    if (callback != null) video.cancelVideoFrameCallback(callback);
    clearTimeout(fallback);
  }
}

// Some WebKit video surfaces report ready but paint a transparent canvas.
// An opaque codec must give us opaque pixels, even for an all-black scene.
// Keep the ordinary path for browsers without a VideoFrame constructor.
function paintPicture(ctx, video, width, height) {
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(video, 0, 0, width, height);
  const transparent = () => ctx.getImageData(0, 0, 1, 1).data[3] === 0;
  if (typeof VideoFrame === "undefined" || !transparent()) return;
  const frame = new VideoFrame(video);
  try {
    ctx.drawImage(frame, 0, 0, width, height);
    if (frame.format && !frame.format.includes("A") && transparent()) {
      throw new Error("The browser could not draw this video. Try uploading an H.264 MP4 or using the Nanoodle CLI.");
    }
  } finally {
    frame.close();
  }
}

/** One download for the editor, shared player and offline app. Exact
 * ranges go straight to the bounded reader. By-time sampling tries
 * that reader on a local handle, then reuses the handle for native seeks. */
export async function extractBrowserFrames(url, fields, {
  count, localize, indexedFrames, exact, onProgress, signal,
}) {
  signal?.throwIfAborted();
  if (!Number.isInteger(count) || count < 1 || count > MAX_FRAMES) throw new Error("Choose between 1 and " + MAX_FRAMES + " frames.");
  const media = exact ? { src:url } : await localize(url);
  let video;
  try {
    signal?.throwIfAborted();
    if (indexedFrames) {
      const frames = await indexedFrames(media.src, fields, {
        parseMp4:mp4.parseMp4, parseWebM:webmTrack, decodeData:dataUrlBytes, count, signal, progress:onProgress || (() => {}),
      });
      if (frames) return frames;
    }
    if (exact) throw new Error("The video reader could not load. Refresh Nanoodle and try again.");
    signal?.throwIfAborted();
    video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    await waitForMedia(new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve;
      video.onerror = () => reject(new Error("Could not load that video."));
      video.src = media.src;
    }), signal);
    return await sampleByTime(video, fields, { count, onProgress, signal });
  } finally {
    media.revoke?.();
    if (video) {
      video.onloadedmetadata = video.onerror = null;
      video.removeAttribute("src");
      video.load();
    }
  }
}

// A zero gap or a time beyond either end repeats the boundary picture.
async function sampleByTime(video, fields, { count, onProgress, signal }) {
  const { duration, videoWidth:width, videoHeight:height } = video;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("Video has no readable duration.");
  if (!width || !height) throw new Error("Choose a video with a picture track.");
  const gap = parseFloat(fields.gap);
  const step = Number.isFinite(gap) ? Math.max(0, gap) : 0.5;
  const fromEnd = (fields.dir || "end") === "end";
  // Stay inside the last picture even at 60 or 120 fps.
  const end = Math.max(0, duration - 0.001);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently:true });
  const out = {};
  let previous, picture;
  for (let i = 0; i < count; i++) {
    signal?.throwIfAborted();
    onProgress?.("Extracting frame " + (i + 1) + "/" + count + "…");
    const time = fromEnd ? Math.max(0, end - i * step) : Math.min(end, i * step);
    if (time !== previous) {
      await seekPicture(video, time, signal);
      paintPicture(ctx, video, width, height);
      picture = canvas.toDataURL("image/jpeg", 0.9);
      if (picture === "data:,") throw new Error("This video frame is too large for the browser. Try a smaller clip.");
      previous = time;
    }
    out["frame" + (i + 1)] = picture;
  }
  return out;
}

/** Still pictures spread evenly over a clip, small, with what a page has to know of it. The twin of videoStills (video-ops.mjs). */
export async function browserStills(url, { count = 16, side = 480, signal } = {}) {
  signal?.throwIfAborted();
  const { bytes, mime } = dataUrlBytes(url);
  try {
    const frames = await gameVideoStills(mp4, bytes, { count, side, signal, parseWebM:webmTrack });
    if (frames) return frames;
  } catch {
    // Unsupported timing, geometry or decoder. Reuse the bytes for native seeks.
    signal?.throwIfAborted();
  }
  const src = URL.createObjectURL(new Blob([bytes], { type: mime || "video/mp4" })), video = document.createElement("video");
  try {
    video.muted = true; video.playsInline = true; video.preload = "auto";
    await waitForMedia(new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error("This browser cannot read the wired video. Use an MP4 file with H.264 video."));
      video.src = src;
    }), signal);
    const { duration, videoWidth, videoHeight } = video;
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("Video has no readable duration.");
    if (!videoWidth || !videoHeight) throw new Error("Choose a video with a picture track.");
    const scale = Math.min(1, side / Math.max(videoWidth, videoHeight)), canvas = document.createElement("canvas"), stills = [];
    canvas.width = Math.max(1, Math.round(videoWidth * scale)); canvas.height = Math.max(1, Math.round(videoHeight * scale));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    for (let i = 0; i < count; i++) {
      signal?.throwIfAborted();
      await seekPicture(video, duration * i / count, signal);
      paintPicture(ctx, video, canvas.width, canvas.height);
      stills.push(canvas.toDataURL("image/jpeg", 0.8));
    }
    return { width: videoWidth, height: videoHeight, seconds: Math.round(duration * 100) / 100, stills };
  } finally {
    video.onloadeddata = video.onerror = null; video.removeAttribute("src"); video.load();
    URL.revokeObjectURL(src);
  }
}

/** Paint one prepared clip onto the shared recording canvas, fitting the first
 * clip's aspect ratio without stretching the next shot. The editor can start a
 * decoded audio buffer here. The player mixes audio from the element directly. */
function recordCanvasClip(video, ctx, requestFrame, { skipFirst, onFirstFrame, signal } = {}) {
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
      requestFrame?.();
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
export async function recordCombinedVideo(clips, { mime, destination, buffers, loop = false, dedup, onProgress, signal }) {
  signal?.throwIfAborted();
  const canvas = document.createElement("canvas");
  canvas.width = clips[0].videoWidth;
  canvas.height = clips[0].videoHeight;
  const ctx = canvas.getContext("2d", { alpha:false });
  if (!ctx || !canvas.captureStream) throw new Error("This browser can’t record a canvas.");
  let stream = canvas.captureStream(0);
  // Firefox exposes requestFrame on the stream, Chromium on the track.
  // Without either method, let canvas changes drive the capture.
  const [track] = stream.getVideoTracks();
  const requestFrame = track?.requestFrame?.bind(track) ?? stream.requestFrame?.bind(stream);
  if (!requestFrame) {
    for (const t of stream.getTracks()) t.stop();
    stream = canvas.captureStream();
  }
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
        source.loop = loop;
        source.connect(destination);
        source.start();
      } : null;
      try {
        await recordCanvasClip(video, ctx, requestFrame, { skipFirst:dedup && i > 0, onFirstFrame, signal });
      } finally { source?.stop(); source?.disconnect(); }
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

// On browsers without a recorder, give a stalled codec one fresh attempt.
// Reuse the local bytes. Never repeat a workflow step or download a clip.
async function editLocalTimeline(inputs, options) {
  try {
    return await editMp4Timeline(mp4, inputs, options);
  } catch (error) {
    if (!(error instanceof MediaStallError) || globalThis.MediaRecorder || options.signal?.aborted) throw error;
    options.onProgress?.("retrying the local edit…");
    // A second probe may report the stalled codec as unsupported. Keep
    // the original guidance instead of blaming a missing MediaRecorder.
    try {
      const bytes = await editMp4Timeline(mp4, inputs, options);
      if (bytes) return bytes;
    } catch (retryError) {
      if (options.signal?.aborted || retryError?.name === "AbortError") throw retryError;
    }
    throw error;
  }
}

function canRecordInstead(error, signal) {
  if (signal?.aborted || error?.name === "AbortError") return false;
  return !(error instanceof MediaStallError) || !!globalThis.MediaRecorder;
}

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
          const bytes = await editLocalTimeline(inputs, { dedup, onProgress, signal });
          if (bytes) return videoUrl(bytes);
        }
      } catch (error) {
        if (!canRecordInstead(error, signal)) throw error;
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
    const bytes = await editLocalTimeline([input], { music, loop, signal });
    if (bytes) return videoUrl(bytes);
  } catch (error) {
    if (!canRecordInstead(error, signal)) throw error;
  }
  return null;
}
