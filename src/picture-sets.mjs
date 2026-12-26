/**
 * Picture sets: an Image, Edit or Inpaint step can make several pictures at once. `image` is the chosen one, `images` all of
 * them, and picture1 to picture99 one each, by their place in the answer. How many there will be is known before the run in
 * most cases, so that a wire from a picture that nobody makes stops it before anything is paid.
 */
import { catItem, modelId, modelOpts } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { optionKey } from "./setting-ports.mjs";
import { wholeNumber } from "./values.mjs";

const PICTURE_STEPS = new Set(["image", "edit", "inpaint"]);
const PICTURE_PORT_RE = /^picture([1-9]\d?)$/;
/** The most pictures in a set. */
export const MAX_PICTURES = 99;

/** Which picture of the set this output is: 1 to 99, or 0 for another output. */
export const pictureNumber = (type, port) => (PICTURE_STEPS.has(type) ? Number(PICTURE_PORT_RE.exec(port)?.[1] ?? 0) : 0);

const variationsOf = ({ fields }) => Math.max(1, wholeNumber(fields.variations, 1));

/**
 * How many pictures a step asks its model for, which is what it pays for. Some models always make the same number, and a
 * conversion always makes one. Without a catalog row nothing says what the model takes, so the step asks for what is set.
 */
export function picturesAsked(node, row) {
  if (!row) return variationsOf(node);
  const { fixed_image_count: fixed, max_output_images: most } = row.supported_parameters ?? {};
  if (fixed > 1) return fixed;
  return modelOpts(node).vector_operation === "convert" ? 1 : Math.min(most || 1, variationsOf(node));
}

/** The options of a model that decide how many pictures it makes. */
const DECIDES = ["vector_operation", "nano_banana_3_mode"];

/**
 * The same number before the run, or 0 when only the run can tell: for a model that the catalog does not have, one that splits
 * a picture into layers or makes a set of its own size, and while a wire still has to bring what decides it.
 * @param {{ node: object, pending: Set<string> }} settled pending: the fields that a wire will decide later
 */
export function picturesPlanned({ node, pending }, catalog) {
  const model = modelId(node), row = pending.has("model") ? null : catItem(catalog, "image", model);
  if (!row || pending.has("modelOpts") || [...pending].some((port) => DECIDES.includes(optionKey(port)))) return 0;
  if (/layer/i.test(model) || modelOpts(node).nano_banana_3_mode === "layer-decomposition") return 0;
  const asked = picturesAsked(node, row), isFixed = row.supported_parameters?.fixed_image_count > 1;
  if (!isFixed && (pending.has("variations") || (asked === 1 && /sequential/i.test(model)))) return 0;
  return asked;
}

/** Does it matter for the run how many pictures this step makes? Then its model is looked up before the first payment. */
export const countsPictures = (node, wires) => PICTURE_STEPS.has(node.type)
  && (variationsOf(node) > 1 || wires.some(({ from }) => pictureNumber(node.type, from.port) > 1));

/** How many pictures the list `images` will bring: 1, or 0 when it can be more. An edit can bring more than it was asked for. */
export const plannedList = (settled, catalog) => (listAskedFor(settled, catalog) === 1 ? 1 : 0);

/** The number that an Image step asks for, or 0. A model that takes no list is not worth a set of pictures. */
export const listAskedFor = (settled, catalog) => (settled.node.type === "image" ? picturesPlanned(settled, catalog) : 0);

/** The inputs with one value each: the first of a list. */
export const firstOfEach = (inp) => Object.fromEntries(Object.entries(inp).map(([port, value]) => [port, [value].flat()[0]]));

/**
 * How many pictures these ports bring when some of them bring a list. `lists`: port → how many, 0 as long as nobody knows.
 * @returns {{ least: number, likely: number }} likely: a list that nobody has counted yet can be enough for two
 */
export function countPictures(ports, lists) {
  const counts = [...lists.values()], least = counts.reduce((sum, count) => sum + Math.max(1, count) - 1, ports);
  return { least, likely: counts.includes(0) ? Math.max(2, least) : least };
}

/**
 * Throw for a wire that is sure to stay empty.
 * @param {object[]} links the wires into one step
 * @param {{ settled: Map<string, { node: object, pending: Set<string> }>, nameOf: (id: string) => string, catalog?: object }} known
 *   settled: the steps with their fields as far as they are known
 */
export function checkPicturesPlanned(links, { settled, nameOf, catalog }) {
  for (const { from } of links) {
    const source = settled.get(from.node), k = pictureNumber(source.node.type, from.port), planned = k > 1 && picturesPlanned(source, catalog);
    if (planned && k > planned) {
      throw new NanoodleError(`There will be no picture ${k}: ${nameOf(from.node)} is set to make ${planned}. Change that or remove the wire.`, { code: "missing-input" });
    }
  }
}

/**
 * What an output of a finished step holds. A picture that could not be collected is no longer in `images`, and the ones after
 * it keep their number: `isLost(k)` says which those are.
 */
export function outputOf(type, out, port, isLost = () => false) {
  const k = pictureNumber(type, port);
  if (!k || !out) return out?.[port];
  if (isLost(k)) return undefined;
  let place = k - 1;
  for (let i = 1; i < k; i++) if (isLost(i)) place--;
  return (out.images ?? [out.image])[place];
}
