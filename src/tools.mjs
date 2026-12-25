/** Which programs a local step needs on this computer, and whether they are there. */
import { findProgram, h264Args, missingProgram } from "./ffmpeg.mjs";
import { IMG_PORT_RE, VID_PORT_RE } from "./graph.mjs";
import { dropsSeam } from "./video-ops.mjs";

const H264 = "an H.264 encoder", CHROMIUM = "chromium";

/** Step type → the programs it cannot do without. A step not listed may still use one for unusual files. */
const NEEDS = {
  extractaudio: () => ["ffmpeg"],
  soundtrack: () => ["ffmpeg"],
  vframes: () => ["ffmpeg", "ffprobe"],
  depthshift: () => ["ffmpeg", H264],
  // Matching clips are joined without ffmpeg when every picture stays.
  combine: (f, { known }) => (known("dedup") && dropsSeam(f.dedup) ? ["ffmpeg", "ffprobe", H264] : []),
  render3d: (f, { known }) => [CHROMIUM, ...(known("mode") && f.mode === "video" ? ["ffmpeg", H264] : [])],
  // The model and the playtest see still pictures of a video.
  game: (f, { ports }) => [CHROMIUM, ...([...ports.keys()].some((port) => VID_PORT_RE.test(port)) ? ["ffmpeg", "ffprobe"] : [])],
  draw2d: () => [CHROMIUM],
  build3d: () => [CHROMIUM],
  // Pictures are made smaller for the decision model.
  decide: (f, { ports }) => ([...ports].some(([port, ok]) => ok && IMG_PORT_RE.test(port)) ? ["ffmpeg", "ffprobe"] : []),
};

/**
 * @param {string} type node type
 * @param {object} fields as they will run
 * @param {{ ports: Map<string, boolean>, pending?: Set<string> }} given as for checkRequirements
 */
export function neededTools(type, fields, { ports, pending = new Set() }) {
  return NEEDS[type]?.(fields, { ports, known: (field) => !pending.has(field) }) ?? [];
}

/** The error a step would end in without this tool, or null when it is there. */
export async function missingTool(tool, { signal } = {}) {
  // The driver and its assets stay out of the classic browser bundle.
  if (tool === CHROMIUM) return (await import("./render3d.mjs")).missingChromium();
  if (tool !== H264) return (await findProgram(tool)) ? null : missingProgram(tool);
  try {
    await h264Args({}, { signal });
    return null;
  } catch (e) {
    if (e.code === "missing-tool") return e;
    if (signal?.aborted) throw e;
    return null; // no answer in time: let the step find out
  }
}
