/**
 * What a 3D model is asked with: the views, the reference picture and the settings, under the names that its catalog
 * row lists. Shared by the checks before a run, the step and the estimate.
 */
import { catItem, model3dInputMods } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";

const VIEW_KEYS = ["images", "image_urls", "view_images", "multiview_image_urls"];
const REFERENCE_KEYS = ["texture_image", "texture_image_url", "style_image", "ref_image"];
/** The keys that a list of views takes the place of. */
export const SINGLE_PICTURE_KEYS = ["images", "image_urls", "imageDataUrl", "image_url"];

const missing = (message) => new NanoodleError(message, { code: "missing-input" });
const unsupported = (message) => new NanoodleError(message, { code: "unsupported-model-input" });

/** The wired 3D file as this model takes it. Meshy refuses a data URL that names a 3D type. */
export const meshFor = (model, url) => (model.startsWith("meshy/") ? url.replace(/^\s*data:[^,]*?(;base64)?,/i, "data:application/octet-stream$1,") : url);

const paramsOf = (row) => row?.supported_parameters?.parameters || row?.supported_parameters || {};

/**
 * How a model takes several pictures, or null when it takes one. `sides` are what the ports show, in order, when the
 * model names them: image is the first, imageN the Nth. `named` says that each picture goes out with its side.
 * @returns {{ key: string, min: number, max: number, named: boolean, sides: string[] | null } | null}
 */
export function model3dViews(row) {
  const params = paramsOf(row);
  const key = VIEW_KEYS.find((k) => params[k]?.type === "array");
  if (!key) return null;
  const { minItems, maxItems, items, description } = params[key];
  const views = items?.properties?.view?.enum;
  const named = Array.isArray(views);
  const sides = named ? ["front", ...views]
    : /\bfront(, (back|left|right|top|bottom))+/.exec(String(description || "").toLowerCase())?.[0].split(", ") ?? null;
  const max = named ? sides.length : Number.isSafeInteger(maxItems) ? maxItems : 4;
  return { key, min: named || !Number.isSafeInteger(minItems) ? 1 : minItems, max, named, sides };
}

const view = (side) => `${side.replaceAll("_", " ")} view`;

/**
 * Which picture goes where. Throws when the model cannot take the pictures as they are wired: it would be paid for a
 * result that lacks one.
 * @param {{ catalog, model: string, wired: number[], mesh: boolean, reference: boolean }} given `wired`: the numbers of
 *   the image ports that bring a picture, in order; `mesh` and `reference`: whether those are wired, also when the
 *   model takes none
 * @returns {{ image: number | null, key: string | null, views: { port: number, side?: string }[], reference: string | null, left: number }}
 *   `image` is the port of the single picture, `views` go into the list `key`, `reference` is the key for the reference
 *   picture, and `left` counts the pictures that stay here because nothing is known about the model
 */
export function planPictures({ catalog, model, wired, mesh, reference }) {
  const row = catItem(catalog, "model3d", model), params = paramsOf(row), takes = model3dInputMods(catalog, model);
  // The website leaves out the picture at `image` for such a model and says so. It refuses the others, and so do we.
  if (!takes.image && wired.some((port) => port > 1)) throw unsupported("this 3D model takes no pictures — remove the image wires, or pick a model that does");
  const ports = takes.image ? wired : [];
  const plan = { image: ports[0] ?? null, key: null, views: [], reference: null, left: 0 };
  const spec = model3dViews(row);
  if (reference) {
    plan.reference = REFERENCE_KEYS.find((key) => params[key]) ?? null;
    if (!plan.reference) {
      throw unsupported(row ? "this 3D model takes no reference picture — remove that wire, or pick a model that does"
        : "without a model catalog nanoodle cannot tell how this 3D model takes a reference picture — give one, or remove that wire");
    }
  }
  if (ports.length && ports[0] !== 1 && (!row || spec?.sides)) {
    throw missing(spec?.sides ? `connect the ${view(spec.sides[0])} to the image port too — the other views cannot be sent without it`
      : "connect the first view to the image port before adding other views");
  }
  if (ports.length < 2) return plan;
  if (!row) return { ...plan, left: ports.length - 1 };
  if (mesh && spec?.key !== "multiview_image_urls") {
    throw unsupported(takes.mesh === false ? "this model takes no 3D file — remove the model wire, or pick a model that takes one"
      : "this model takes a 3D file or several pictures, not both — remove one of them");
  }
  if (!spec) throw unsupported(`this 3D model takes one picture, and ${ports.length} are wired — remove the others, or pick a model that takes several`);
  const tooMany = () => unsupported(`this 3D model takes at most ${spec.max} pictures — remove the others, or pick a model that takes more`);
  if (plan.reference === "texture_image_url" && params.texture_image_urls) plan.reference = "texture_image_urls";
  if (spec.named) {
    if (ports.at(-1) > spec.max) throw tooMany();
    return { ...plan, key: spec.key, views: ports.slice(1).map((port) => ({ port, side: spec.sides[port - 1] })) };
  }
  if (ports.length > spec.max) throw tooMany();
  const gap = spec.sides?.find((_, i) => i < ports.length && !ports.includes(i + 1));
  if (gap) throw missing(`connect the ${view(gap)} too — this model takes the views in a fixed order`);
  if (ports.length < spec.min) throw missing(`this 3D model needs at least ${spec.min} pictures, or a single one`);
  return { ...plan, image: null, key: spec.key, views: ports.map((port) => ({ port })) };
}

/** The settings of a request: without what the views replace, and with the pictures `urlOf(port)` in their places. */
export function placePictures(settings, plan, urlOf, reference) {
  const extra = { ...settings };
  if (plan.views.length) {
    for (const key of SINGLE_PICTURE_KEYS) delete extra[key];
    for (const { side } of plan.views) if (side) delete extra["view_" + side];
    extra[plan.key] = plan.views.map(({ port, side }) => (side ? { view: side, image_url: urlOf(port) } : urlOf(port)));
  }
  if (plan.reference) extra[plan.reference] = plan.reference === "texture_image_urls" ? [reference] : reference;
  return extra;
}

/** A setting that must be a list or an object and is still text has a mistake in its JSON. */
export function checkJsonSettings(settings, catalog, model) {
  const params = paramsOf(catItem(catalog, "model3d", model));
  for (const [key, value] of Object.entries(settings)) {
    if (typeof value === "string" && /^(array|object)$/.test(params[key]?.type)) {
      throw new NanoodleError(`there is a mistake in the JSON of "${params[key].label || key}"`, { code: "invalid-setting" });
    }
  }
}

/**
 * When a model was wired in, the ports still show the sides of the one that was chosen in the step. Where both name
 * their sides, each picture moves to the port that has its side on the model that runs.
 */
export function moveViews(inp, chosen, runs, catalog) {
  const sidesOf = (model) => model3dViews(catItem(catalog, "model3d", String(model ?? "").trim()))?.sides;
  const from = sidesOf(chosen), to = sidesOf(runs);
  if (!from || !to || String(from) === String(to)) return inp;
  const moved = {};
  for (const [port, value] of Object.entries(inp)) {
    const side = /^image\d*$/.test(port) ? from[(+port.slice(5) || 1) - 1] : null;
    if (!side) { moved[port] = value; continue; }
    const at = to.indexOf(side) + 1;
    if (!at) throw unsupported(`the model ${runs} takes no ${view(side)} — remove that wire, or name another model`);
    moved[at === 1 ? "image" : "image" + at] = value;
  }
  return moved;
}

/** The steps that open a 3D file here, and the port for it. They read GLB. */
const OPENS_GLB = { "render3d": /^model$/, "slice-3d": /^model$/, game: /^mesh\d*$/, build3d: /^mesh$/ };
export const feedsGlbStep = (links, typeOf) => links.some(({ from, to }) => from.port === "model" && OPENS_GLB[typeOf(to.node)]?.test(to.port));

/**
 * The setting to change so that the model is exported as GLB, or null when it is already, or cannot be.
 * @returns {{ key: string, value: any, was: any } | null}
 */
export function glbSetting(settings, catalog, model) {
  const row = catItem(catalog, "model3d", model), defaults = row?.supported_parameters?.defaults || {};
  for (const [key, param] of Object.entries(paramsOf(row))) {
    if (!/(^|_)format$|^target_formats$/.test(key) || !Array.isArray(param?.options)) continue;
    const isGlb = (option) => /^glb$/i.test(option?.value ?? option);
    const glb = param.options.find(isGlb);
    if (!glb) continue;
    const value = glb.value ?? glb, was = settings[key] ?? defaults[key] ?? param.default;
    if (param.type === "multiselect") {
      if (Array.isArray(was) && was.length && !was.some(isGlb)) return { key, value: [...was, value], was };
    } else if (was != null && was !== "" && !isGlb(was)) return { key, value, was };
  }
  return null;
}
