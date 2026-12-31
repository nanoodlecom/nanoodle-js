/**
 * What enters Motion director, animations and transitions. A graph that was written by hand can wire a picture to a
 * text, which would then be paid for as a prompt.
 */
import { NanoodleError } from "./errors.mjs";
import { RUN_IF } from "./branches.mjs";
import { ASSET_STEPS, GAME_NETWORK_STEPS, IMAGE_TRANSITIONS, MOTION_STEPS } from "./io-specs.mjs";
import { checkDesignLink } from "./atelier/settings.mjs";
import { directorTarget } from "./values.mjs";

const isMotionStep = ({ type }) => MOTION_STEPS.includes(type) || IMAGE_TRANSITIONS.includes(type);

/** What an output brings that the list of the step leaves out. */
function unlistedKind(source, port) {
  if (source.type === "endpoint") return port === "images" ? "image" : port;
  if (/^(?:decision|yes|no)$/.test(port)) return "text";
  return /^(?:images|layers|picture[1-9]\d?|frame[1-9]\d*)$/.test(port) ? "image" : "";
}

/** The website's words about a wire of the wrong kind into one of these steps, or undefined. `outputs`: those that the list of the source has. */
export function wrongMotionWire({ from, to }, source, target, outputs) {
  if (to.port === RUN_IF) return undefined;
  if (GAME_NETWORK_STEPS.includes(target.type)) {
    const kind = outputs.find(({ name }) => name === from.port)?.type ?? unlistedKind(source, from.port);
    return kind === "text" ? undefined : "Connect text to this network setting.";
  }
  if (ASSET_STEPS.includes(target.type) || target.type === "artdirector") {
    const kind = outputs.find(({ name }) => name === from.port)?.type ?? unlistedKind(source, from.port);
    if (to.port === "image") return kind === "image" ? undefined : "Connect a picture to Palette image.";
    return kind === "text" ? undefined : "Connect text to this design setting.";
  }
  if (["animated", "facerig", "lipsync3d"].includes(target.type)) {
    const kind = outputs.find(({ name }) => name === from.port)?.type ?? (source.type === "model3d" && /^model\d+$/.test(from.port) ? "model3d" : unlistedKind(source, from.port));
    if (to.port === "mesh") return kind === "model3d" ? undefined : target.type === "facerig" ? "Connect a GLB model to Face Rig." : target.type === "lipsync3d" ? "Connect a face rig to Lip Sync 3D." : "Connect a GLB model to Animated.";
    if (to.port === "audio") return kind === "audio" ? undefined : "Connect a voice to Lip Sync 3D.";
    if (/^image\d*$/.test(to.port)) return kind === "image" ? undefined : "Connect a picture to this animation input.";
    return kind === "text" ? undefined : "Connect a text output to this motion setting.";
  }
  if (target.type === "skeleton" || target.type === "localskeleton" || target.type === "moveset") {
    const kind = outputs.find(({ name }) => name === from.port)?.type ?? (source.type === "model3d" && /^model\d+$/.test(from.port) ? "model3d" : unlistedKind(source, from.port));
    if (to.port === "mesh") return kind === "model3d" ? undefined : "Connect a GLB model to this character input.";
    return kind === "text" ? undefined : "Connect text to this character setting.";
  }
  if (target.type === "transitionvideo") {
    const video = to.port === "video" || to.port === "video2";
    const kind = outputs.find(({ name }) => name === from.port)?.type ?? unlistedKind(source, from.port);
    if (kind === (video ? "video" : "text")) return undefined;
    return video ? "Connect a video to this clip input." : "Connect text to this transition setting.";
  }
  if (!isMotionStep(target)) return undefined;
  const takesPicture = /^(?:image|image2|background)$/.test(to.port), kind = outputs.find(({ name }) => name === from.port)?.type ?? unlistedKind(source, from.port);
  if (kind === (takesPicture ? "image" : "text")) return undefined;
  return takesPicture ? "Connect a picture to this animation input." : "Connect a text output to this motion setting.";
}

/** Match director outputs to the active target before the run pays for the plan. */
export function checkMotionTargets(type, fields, sources, effectKnown = true) {
  const directed = source => source.type === "motiondirector" && !source.conditional;
  for (const port of ["word", "effect", "layout", "clip"]) {
    if (sources(port).some(directed)) {
      throw new NanoodleError("Connect Motion director to Motion plan.", { code: "invalid-input" });
    }
  }
  for (const source of sources("plan")) {
    if (source.conditional) continue;
    const issue = checkDesignLink(source, source.port, { type, fields }, "plan");
    if (issue) throw new NanoodleError(issue, { code: "invalid-setting" });
  }
  if (type === "transitionimage" && !effectKnown) return;
  const target = type === "motiondirector" ? directorTarget(fields.target)
    : type === "transitionimage" ? fields.effect || "particlemorph" : type;
  for (const source of sources("plan")) {
    if (directed(source) && directorTarget(source.target, source.node) !== target) {
      throw new NanoodleError("Choose the matching animation in Motion director before running.", { code: "invalid-setting" });
    }
  }
}

/** Keep an object in an editable plan field as its JSON text. */
export function planAsText({ type, fields }) {
  const { plan } = fields;
  if (["motiondirector", "transitionimage", "artdirector", ...ASSET_STEPS].includes(type) && plan && typeof plan === "object" && !Array.isArray(plan)) {
    fields.plan = JSON.stringify(plan);
  }
}
