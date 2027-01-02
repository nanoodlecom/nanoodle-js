/** Which programs a local step needs on this computer, and whether they are there. */
import { modelId } from "./catalog.mjs";
import { findProgram, h264Args, headless, missingProgram } from "./ffmpeg.mjs";
import { browserLocal, inBrowserPage } from "./browser-host.mjs";
import { missingKit } from "./circuit-host.mjs";
import { canPlayInFrame } from "./game-frame.mjs";
import { EDIT_IMG_RE, IMG_PORT_RE, NODE_TYPES, VID_PORT_RE } from "./graph.mjs";
import { isSvgUrl } from "./media.mjs";
import { ownSides } from "./qr-code.mjs";
import { textureRecipe } from "./texture-recipe.mjs";
import { dropsSeam } from "./video-ops.mjs";
import { needsConverting } from "./voice-sample.mjs";

const H264 = "an H.264 encoder", CHROMIUM = "chromium", SANDBOX = "chromium with its sandbox", KIT = "the circuit kit", KIT_3D = "the circuit kit for a case";

/** Step type → the programs it cannot do without. A step not listed may still use one for unusual files. */
const NEEDS = {
  extractaudio: () => ["ffmpeg"],
  soundtrack: () => ["ffmpeg"],
  mixaudio: () => ["ffmpeg"],
  vframes: () => ["ffmpeg", "ffprobe"],
  trimvideo: () => ["ffmpeg", "ffprobe", H264],
  transitionvideo: () => ["ffmpeg", "ffprobe", H264],
  overlayvideo: () => ["ffmpeg", "ffprobe", H264],
  depthshift: () => ["ffmpeg", H264],
  // Without it there is still the video.
  videosound: (f, { taken }) => (taken?.has("audio") ? ["ffmpeg"] : []),
  // Matching clips are joined without ffmpeg when every picture stays.
  combine: (f, { known }) => (known("dedup") && dropsSeam(f.dedup) ? ["ffmpeg", "ffprobe", H264] : []),
  render3d: (f, { known }) => [CHROMIUM, ...(known("mode") && f.mode === "video" ? ["ffmpeg", H264] : [])],
  lettering: () => [CHROMIUM],
  vlettering: (f, { ports }) => [CHROMIUM, "ffmpeg", H264, ...(ports.get("video") ? ["ffprobe"] : [])],
  particles: () => [CHROMIUM, "ffmpeg", H264],
  animate2d: () => [CHROMIUM, "ffmpeg", H264],
  transitionimage: () => [CHROMIUM, "ffmpeg", H264],
  qr: (f, { known, ports }) => ((known("look") && f.look !== "plain") || ownSides(f, (port) => ports.get(port)) ? [CHROMIUM] : []),
  upload: (f, { known }) => (known("image") && textureRecipe(f.image) ? [CHROMIUM] : []),
  // The model and the playtest see still pictures of a video.
  game: (f, { ports }) => [SANDBOX, ...([...ports.keys()].some((port) => VID_PORT_RE.test(port)) ? ["ffmpeg", "ffprobe"] : [])],
  draw2d: () => [SANDBOX],
  skeleton: () => [SANDBOX],
  localskeleton: () => [SANDBOX],
  moveset: () => [SANDBOX],
  build3d: () => [SANDBOX],
  trainnet: () => [SANDBOX],
  animated: () => [SANDBOX],
  facerig: () => [SANDBOX],
  circuit: () => [KIT],
  case: () => [KIT_3D], // it draws in 3D, which a browser may not be able to
  lipsync3d: () => [SANDBOX],
  spellforge: () => [SANDBOX],
  livingworlds: () => [SANDBOX],
  // Pictures are made smaller for the decision model.
  decide: (f, { ports }) => ([...ports].some(([port, ok]) => ok && IMG_PORT_RE.test(port)) ? ["ffmpeg", "ffprobe"] : []),
  tts: (f, { known, media, catalog }) => (known("model") && needsConverting(modelId({ fields: f }), media?.get("audio"), catalog) ? ["ffmpeg"] : []),
};

/** Step type → the ports whose pictures it draws, also those behind a link. For an SVG that takes Chromium. */
const DRAWS = { resize: /^image$/, mask: /^image$/, qr: /^image$/, inpaint: /^(?:image|mask)$/, composite: EDIT_IMG_RE, depthshift: /^(?:image|depth)$/, decide: IMG_PORT_RE };
/** The picture ports of the other steps at the provider. They draw an SVG that they have as a file, and send a link on. */
const SENDS = /^(?:image|img|ref|keyframe|middle)\d*$|^(?:endframe|look|reference|(?:presenter|guest)_image)$/;
/** Step type → the fields that can hold a picture instead of the port. */
const PICTURE_FIELDS = { inpaint: ["image", "mask"], model3d: ["image"] };

/**
 * @param {string} type node type
 * @param {object} fields as they will run
 * @param {{ ports: Map<string, boolean>, pending?: Set<string>, svg?: Map<string, "file"|"result">, media?: Map<string, string>, taken?: Set<string>, shrinks?: boolean, catalog?: object }} given as for
 *   checkRequirements. taken: the outputs that lead to another step. shrinks: whether it has to make a smaller copy of a sound that is no WAV, or parts of it. svg: the ports that are sure to get an SVG, and whether the graph holds the file
 */
export function neededTools(type, fields, { ports, pending = new Set(), svg = new Map(), ...given }) {
  // The same host handles the sandbox, video frames and reference pictures in a browser.
  if (["game", "draw2d", "build3d", "trainnet", "skeleton", "localskeleton", "moveset", "animated", "facerig", "lipsync3d", "spellforge", "livingworlds"].includes(type) && canPlayInFrame()) return [];
  if (browserLocal(type, fields)) return ["browser:" + type + (type === "render3d" && fields.mode === "video" ? "-video" : "")];
  const tools = NEEDS[type]?.(fields, { ...given, ports, known: (field) => !pending.has(field) }) ?? [];
  if (given.shrinks) tools.push("ffmpeg");
  if (inBrowserPage()) {
    // Web Audio decodes compressed samples and the sound of a video. Pictures use canvas.
    if (given.shrinks || (["extractaudio", "videosound", "tts"].includes(type) && tools.includes("ffmpeg"))) return ["browser:audio"];
    if (type === "decide") return [];
    return tools;
  }
  const drawn = ([port, from]) => (DRAWS[type] ? DRAWS[type].test(port) : NODE_TYPES[type].network && from === "file" && SENDS.test(port));
  const saved = PICTURE_FIELDS[type]?.some((port) => !ports.has(port) && isSvgUrl(fields[port]));
  return saved || [...svg].some(drawn) ? [...tools, CHROMIUM] : tools;
}

/** The error that a step with the name `step` would end in without this tool, or null when it is there. */
export async function missingTool(tool, { signal, step, circuitKit } = {}) {
  if (tool.startsWith("browser:")) {
    const { missingBrowserTool } = await import("./browser-local.mjs");
    return missingBrowserTool(tool.slice("browser:".length));
  }
  if (tool === KIT || tool === KIT_3D) return missingKit(tool === KIT ? "circuit" : "case", { kit: circuitKit, signal, step });
  if (![H264, CHROMIUM, SANDBOX].includes(tool)) return (await findProgram(tool)) ? null : missingProgram(tool);
  try {
    if (tool === CHROMIUM) return (await headless(() => import("./chromium.mjs"))).missingChromium();
    if (tool === SANDBOX) {
      // Only a start tells whether this computer allows the sandbox.
      const { openGameHost } = await headless(() => import("./game-host.mjs"));
      await (await openGameHost({ signal, step })).close();
    } else await h264Args({}, { signal });
    return null;
  } catch (e) {
    if (e.code === "missing-tool") return e;
    if (signal?.aborted) throw e;
    return null; // no answer in time: let the step find out
  }
}
