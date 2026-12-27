/** Texture maker recipes. The editor keeps one beside the picture of an Image input, and a share link carries only the recipe. */
import { savedLink } from "./public-link.mjs";

const row = (i) => Number.isInteger(i) && i >= 0 && i < 1024;
const end = (e) => row(e) || (typeof e === "string" && /^(?:[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]){1,2}$/.test(e));
const part = (v, max = 1) => typeof v === "number" && v >= 0 && v <= max;

/** Can a QR code be grown out of this recipe? It needs no seed and no size, which belong to a picture of the texture alone. */
export function textureMix({ a, b = -1, mix, pattern, surface, wear }) {
  return end(a) && (b === -1 || (end(b) && part(pattern ?? mix) && part(surface ?? mix))) && part(wear ?? 1, 3);
}

/** The same check as in page-assets/texture/recipe.mjs, which can't be asked before a browser runs. */
export function textureRecipe(r) {
  const first = r?.v === 1, known = first ? row : end;
  if (!first && r?.v !== 2 && r?.v !== 3) return null;
  if (!known(r.a) || !(r.b === -1 || known(r.b))) return null;
  if (!(first ? part(r.mix) : part(r.pattern) && part(r.surface) && part(r.wear, 3))) return null;
  if (!Number.isInteger(r.seed) || r.seed < 0 || r.seed > 0xffffffff || ![256, 512, 1024].includes(r.size)) return null;
  const { v, a, seed, size } = r, b = r.b === a ? -1 : r.b; // never blended with itself
  return first ? { v, a, b, mix: r.mix, seed, size }
    : { v, a, b, pattern: r.pattern, surface: r.surface, wear: r.wear, seed, size };
}

/**
 * A node's saved values. An Image, Audio or Video input without a file has its public link for one, and an Image
 * input its recipe, which is drawn when the step runs.
 */
export function savedFields({ type, fields }) {
  const linked = savedLink({ type, fields });
  if (linked) return { ...fields, [linked.field]: linked.link };
  const recipe = type === "upload" && String(fields.image ?? "").trim() === "" ? textureRecipe(fields.texture) : null;
  return recipe ? { ...fields, image: recipe } : { ...fields };
}
