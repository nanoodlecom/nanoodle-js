/**
 * What enters Motion director, Animate 2D and Particle backdrop. A graph that was written by hand can wire a picture to a
 * text, which would then be paid for as a prompt, and hold a plan as JSON in place of its text.
 */
import { RUN_IF } from "./branches.mjs";
import { MOTION_STEPS } from "./io-specs.mjs";

const isMotionStep = ({ type }) => MOTION_STEPS.includes(type);

/** What an output brings that the list of the step leaves out. */
function unlistedKind(source, port) {
  if (source.type === "endpoint") return port === "images" ? "image" : port;
  if (/^(?:decision|yes|no)$/.test(port)) return "text";
  return /^(?:images|layers|picture[1-9]\d?|frame[1-9]\d*)$/.test(port) ? "image" : "";
}

/** The website's words about a wire of the wrong kind into one of these steps, or undefined. `outputs`: those that the list of the source has. */
export function wrongMotionWire({ from, to }, source, target, outputs) {
  if (!isMotionStep(target) || to.port === RUN_IF) return undefined;
  const takesPicture = /^(?:image|background)$/.test(to.port), kind = outputs.find(({ name }) => name === from.port)?.type ?? unlistedKind(source, from.port);
  if (kind === (takesPicture ? "image" : "text")) return undefined;
  return takesPicture ? "Connect a picture to this animation input." : "Connect a text output to this motion setting.";
}

/** A plan or a layout that was saved as an object, as the text of it. */
export function plansAsText(node) {
  if (!isMotionStep(node)) return;
  for (const field of ["plan", "layout"]) {
    const value = node.fields[field];
    if (value && typeof value === "object" && !Array.isArray(value)) node.fields[field] = JSON.stringify(value);
  }
}
