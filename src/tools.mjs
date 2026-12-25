/** Which programs a local step needs on this computer, and whether they are there. */
import { NanoodleError } from "./errors.mjs";
import { findProgram, h264Args, missingProgram } from "./ffmpeg.mjs";
import { IMG_PORT_RE } from "./graph.mjs";
import { textureRecipe } from "./texture-recipe.mjs";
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
  lettering: () => [CHROMIUM],
  upload: (f, { known }) => (known("image") && textureRecipe(f.image) ? [CHROMIUM] : []),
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

/** Load a module that draws in Chromium. Those and their assets stay out of the classic browser bundle. */
export async function headless(load) {
  if (!globalThis.process?.versions?.node) throw new NanoodleError("this step requires a Node.js executor with Chromium", { code: "missing-tool" });
  return load();
}

/** The error a step would end in without this tool, or null when it is there. */
export async function missingTool(tool, { signal } = {}) {
  if (tool !== H264 && tool !== CHROMIUM) return (await findProgram(tool)) ? null : missingProgram(tool);
  try {
    if (tool === CHROMIUM) return (await headless(() => import("./chromium.mjs"))).missingChromium();
    await h264Args({}, { signal });
    return null;
  } catch (e) {
    if (e.code === "missing-tool") return e;
    if (signal?.aborted) throw e;
    return null; // no answer in time: let the step find out
  }
}
