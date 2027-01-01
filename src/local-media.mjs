/**
 * Local media ops that the browser runs with canvas / Web Audio / MediaRecorder / MP4CAT.
 *
 * Common formats are handled in JavaScript with the algorithms of the app (matching MP4 joins, WAV
 * trims, PNG pictures). Anything else goes through ffmpeg/ffprobe on PATH: a soft dependency, not
 * an npm package. Outputs are data: URLs, like the results of the network steps.
 *
 * This is the one entry for callers. The work is in the modules below.
 */
export { throwIfAborted } from "./deadline.mjs";
export { MAX_FRAMES } from "./graph.mjs";
export { MP4CAT } from "./mp4cat.mjs";
export {
  compositeImages, compositePlan, fitImageJpeg, maskToSource, MAX_IMAGE_DIM, resizeCropImage, resizePlan,
} from "./image-ops.mjs";
export { fitImageInline, INLINE_IMAGE_BUDGET } from "./image-fit.mjs";
export { encodeWavMono, extractAudioToWav, soundFor, trimAudioToWav } from "./audio-ops.mjs";
export { mixSounds } from "./audio-mix.mjs";
export { transitionVideo } from "./video-transition.mjs";
export { overlayPlan, overlayVideo } from "./video-overlay.mjs";
export { trimPlan, trimVideo } from "./video-trim.mjs";
export { concatVideos, depthShiftFrame, depthShiftVideo, extractVideoFrames, muxSoundtrack, videoStills } from "./video-ops.mjs";
// PNG codec internals — used by the nanoodle repo's dual-engine parity harness
// (pixel-level mask comparison + headless canvas shim). Not part of the stable API.
export { decodePng, encodePngRgba, pngChunk } from "./image-ops.mjs";
export { catBytes, crc32 } from "./zlib.mjs";
