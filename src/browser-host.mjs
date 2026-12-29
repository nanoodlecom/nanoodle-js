import { isNode } from "./http.mjs";
import { textureRecipe } from "./texture-recipe.mjs";

/** A real page can use its own media APIs. Do not let a DOM shim in a Node process disable CLI preflight. */
export function inBrowserPage() {
  const doc = globalThis.document;
  return !isNode() && !!doc?.body && doc.defaultView?.document === doc;
}

const LOCAL = new Set([
  "lettering", "vlettering", "qr", "mixaudio", "vframes", "render3d",
  "particles", "animate2d", "transitionimage", "transitionvideo", "overlayvideo", "trimvideo",
  "combine", "soundtrack", "depthshift",
]);

/** Use the same dispatch decision when checking tools and when executing the node. */
export const browserLocal = (type, fields) => inBrowserPage() &&
  (LOCAL.has(type) || (type === "upload" && !!textureRecipe(fields?.image)));
