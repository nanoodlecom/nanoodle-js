/**
 * What a Particle backdrop or Animate 2D step refuses, in the website's words. Its own modules, which draw the film later
 * (motion-film.mjs), read the settings here too.
 */
import { NanoodleError } from "./errors.mjs";
import { particlePreview } from "./page-assets/motion/card.mjs";
import { readParticles } from "./page-assets/motion/particles.mjs";
import { readLayout, readPlan } from "./page-assets/motion/plan.mjs";

/**
 * Throw when the film of a step can't be made, as far as that is known.
 * @param {"particles"|"animate2d"} type
 * @param {object} fields as they were saved or brought by a wire
 * @param {{ known: (field: string) => boolean, has: (port: string) => boolean, sources: (port: string) => { node: string, port: string, type: string }[] }} given
 *   known: whether the value is known by now. sources: the outputs that are wired to a port, and the types of their steps
 */
export function checkMotion(type, fields, given) {
  try { check(type, fields, given); }
  catch ({ message }) { throw new NanoodleError(message, { code: message.startsWith("Connect ") ? "missing-input" : "invalid-setting" }); }
}

function check(type, fields, { known, has, sources }) {
  const { plan, path, layout, clip, aspect, duration, backdrop, color, ...f } = Object.fromEntries(Object.entries(fields).filter(([field]) => known(field)));
  const isAlone = type === "particles";
  // As long as a plan or an effect can still bring particles, their other settings have to be right.
  const planned = isAlone || !known("plan") ? "fireflies" : readPlan(typeof plan === "string" ? plan.trim() || path : plan ?? path).effect;
  readParticles(f, known("effect") ? undefined : "fireflies", isAlone, planned);
  particlePreview({ aspect, duration, backdrop, color }, "fireflies"); // it reads the shape, the length and the background first
  if (isAlone) return;

  const drawn = (port) => (source) => source.type === "draw2d" && source.port === port, pictures = sources("image");
  const comeAs = (port) => pictures.length > 0 && pictures.every(drawn(port));
  if (comeAs("image") && pictures.every(({ node }) => sources("layout").some((source) => source.node === node))) {
    throw new Error("Connect the sprite sheet output of Draw 2D to the cutout or sheet input.");
  }
  if (!known("layout") || readLayout(layout, clip)) {
    if (!has("image")) throw new Error("Connect a sprite sheet with its layout.");
  } else if (comeAs("sheet")) throw new Error("Connect the layout output from Draw 2D as well as the sprite sheet.");
}
