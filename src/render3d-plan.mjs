/**
 * What a Render 3D step asks for, read and checked without a browser, so that a run can refuse a
 * bad size or length before it pays for the model. render3d.mjs does the drawing.
 */
import { NanoodleError } from "./errors.mjs";
import { jsNumber } from "./values.mjs";

const MIN_SIDE = 16, MAX_SIDE = 2048, MAX_FRAMES = 240, MAX_VIDEO_PIXELS = 200_000_000;
const AXES = ["x", "y", "z"];

const badSetting = (message) => new NanoodleError(message, { code: "invalid-setting" });
const text = (value) => (value == null ? "" : String(value).trim());
/** A part or clip given by number or by name. */
const nameOrIndex = (value) => (/^-?\d+$/.test(value) ? parseInt(value, 10) : value);

/** Node fields (strings) → scene fields (typed). */
export function render3dSceneFields(fields = {}) {
  const num = (field, fallback) => jsNumber(fields[field]) ?? fallback;
  const out = {
    azimuth: num("azimuth", 35),
    elevation: num("elevation", 18),
    distance: num("distance", 1.9),
    width: Math.max(MIN_SIDE, Math.round(num("width", 800))),
    height: Math.max(MIN_SIDE, Math.round(num("height", 600))),
    background: fields.background || "dark",
    explode: num("explode", 0),
    animTime: num("animTime", 0),
  };
  const axis = text(fields.clipAxis);
  if (axis && axis !== "none") {
    if (!AXES.includes(axis)) throw badSetting("render3d clipAxis must be none, x, y or z");
    out.clipAxis = axis;
    out.clipPos = num("clipPos", 0);
  }
  if (text(fields.isolate)) out.isolate = nameOrIndex(text(fields.isolate));
  if (text(fields.animClip)) out.animClip = nameOrIndex(text(fields.animClip));
  return out;
}

/** The fields render3dPlan decides by. */
export const RENDER3D_CHECKED = ["mode", "width", "height", "clipAxis", "fps", "duration"];

/** Scene, mode and frames of a render, or an invalid-setting error. */
export function render3dPlan(fields = {}) {
  const scene = render3dSceneFields(fields);
  const { width, height } = scene;
  if (width > MAX_SIDE || height > MAX_SIDE) throw badSetting(`render3d dimensions must be ${MIN_SIDE}–${MAX_SIDE} pixels`);
  if (fields.mode !== "video") return { mode: "image", scene };
  const fps = Math.round(jsNumber(fields.fps) ?? 24), duration = jsNumber(fields.duration) ?? 2;
  const frames = Math.round(fps * duration);
  if (fps < 1 || fps > 60 || duration < 0.1 || duration > 10 || frames > MAX_FRAMES ||
      width * height * frames > MAX_VIDEO_PIXELS || width % 2 || height % 2) {
    throw badSetting("render3d video needs even dimensions, 1–60 fps, 0.1–10 seconds, at most 240 frames and 200 million pixels");
  }
  if (fps * duration < 1) throw badSetting("render3d video duration must be at least one frame at the selected fps");
  // A video has no transparency. Drawn on black, soft edges blend; dropped later, they would keep their full colour.
  if (scene.background === "transparent") scene.background = "#000000";
  return {
    mode: "video", scene, fps, duration, frames,
    turntable: jsNumber(fields.turntable) ?? 360,
    clipSweep: fields.clipSweep === true || fields.clipSweep === "true",
  };
}
