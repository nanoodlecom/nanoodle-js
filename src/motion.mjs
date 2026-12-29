/**
 * What an animation or transition refuses, in the website's words. Its own modules, which draw the film later
 * (motion-film.mjs), read the settings here too.
 */
import { NanoodleError } from "./errors.mjs";
import { particlePreview, transitionEffect, transitionPreview } from "./page-assets/motion/card.mjs";
import { readParticles } from "./page-assets/motion/particles.mjs";
import { readLayout, readPlan, readTransitionPlan } from "./page-assets/motion/plan.mjs";

/**
 * Throw when the film of a step can't be made, as far as that is known.
 * @param {"particles"|"animate2d"|"transitionimage"} type
 * @param {object} fields as they were saved or brought by a wire
 * @param {{ known: (field: string) => boolean, has: (port: string) => boolean, surePicture?: (port: string) => boolean, sources: (port: string) => { node: string, port: string, type: string, conditional?: boolean }[] }} given
 *   known: whether the value is known by now. sources: the outputs that are wired to a port, and the types of their steps
 */
export function checkMotion(type, fields, given) {
  try { check(type, fields, given); }
  catch ({ message }) { throw new NanoodleError(message, { code: message.startsWith("Connect ") ? "missing-input" : "invalid-setting" }); }
}

function animationPlan(settings, known) {
  try { return readPlan(settings.plan, settings); }
  catch (error) {
    if (known("path") || Object.hasOwn(settings, "path")) throw error;
    // A path that has yet to arrive could be custom. A plan containing points
    // can work in that case, even though it fails with the default drift.
    return readPlan(settings.plan, { ...settings, path: "custom" });
  }
}

function check(type, fields, { known, has, sources, surePicture = has }) {
  const settings = Object.fromEntries(Object.entries(fields).filter(([field]) => known(field)));
  // A director always returns JSON object text. Its exact keys do not matter
  // to a scalar control. Give the editor's validator that shape, only in this
  // preflight copy and only where no unknown plan or effect could hide it.
  const checkScalarWires = (...controls) => {
    for (const field of controls) {
      if (known(field)) continue;
      const inputs = sources(field);
      if (inputs.length && inputs.every(source => source.type === "motiondirector" && !source.conditional)) settings[field] = "{}";
    }
  };
  checkScalarWires("aspect");
  // A director writes every motion setting. Other sources can supply a
  // partial plan, so their fallback settings have to work on their own.
  const writers = known("plan") ? [] : sources("plan");
  const complete = writers.length && writers.every(({ type }) => type === "motiondirector");
  if (type === "transitionimage" || type === "particlemorph" || type === "inktransition") {
    // The painter reads only the controls of the chosen effect. When a
    // wire chooses it later, check both possibilities with the same inputs.
    checkScalarWires("color", "mode", "backdrop", "fit");
    if (known("plan")) checkScalarWires("scatter", "detail", "direction", "duration", "playback", "hold", "seed");
    if (has("image2") && surePicture("image2")) checkScalarWires("morphFit");
    const preview = (effect) => transitionPreview({ type, fields: settings }, {
      effect,
      plan: complete ? readTransitionPlan(effect) : settings.plan,
      image2: has("image2"),
      word: known("mode") ? settings.word : "",
    });
    if (type === "transitionimage" && !known("effect")) {
      // Until a wire chooses the effect, only refuse a graph that neither can render.
      try { preview("particlemorph"); } catch { preview("inktransition"); }
    } else preview(transitionEffect(type, settings.effect));
    return;
  }

  const isAlone = type === "particles";
  checkScalarWires("duration");
  if (!isAlone) {
    checkScalarWires("backdrop", "color");
    if (known("plan")) checkScalarWires("path", "size", "travel");
  }
  const { layout, clip, aspect, duration, backdrop, color } = settings;
  const plan = isAlone || complete ? null : animationPlan(settings, known);
  // When an effect might still be "none", a wired particle control might
  // never be read. A known "none" is handled directly by readParticles.
  const explicit = typeof settings.effect === "string" && !/^(?:plan)?$/i.test(settings.effect.trim());
  if (isAlone || (known("effect") && (known("plan") || explicit))) checkScalarWires("density", "cycles", "seed");
  // As long as a plan or an effect can still bring particles, their other settings have to be right.
  const planned = known("plan") ? plan?.effect : "fireflies";
  readParticles(settings, known("effect") ? undefined : "fireflies", isAlone, planned);
  particlePreview({ aspect, duration, backdrop, color }, "fireflies"); // it reads the shape, the length and the background first
  if (isAlone) return;

  const drawn = (port) => sources("image").find((source) => (source.type === "draw2d" || source.type === "spellforge") && source.port === port), still = drawn("image");
  const name = (source) => source.type === "spellforge" ? "Spell Forge" : "Draw 2D";
  if (still && sources("layout").some(({ node }) => node === still.node)) {
    throw new Error("Connect the sprite sheet output of " + name(still) + " to the cutout or sheet input.");
  }
  if (!known("layout") || readLayout(layout, clip)) {
    if (!has("image")) throw new Error("Connect a sprite sheet with its layout.");
  } else if (drawn("sheet")) throw new Error("Connect the layout output from " + name(drawn("sheet")) + " as well as the sprite sheet.");
}
