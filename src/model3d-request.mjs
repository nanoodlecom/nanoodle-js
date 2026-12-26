/**
 * What a 3D model is asked with: the views, the reference picture and the settings, under the names that its catalog
 * row lists. Shared by the checks before a run, the step and the estimate.
 */
import { catItem, model3dInputMods } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { displayName, EDIT_IMG_RE, portIdx } from "./graph.mjs";
import { heldMesh, written } from "./mesh-file.mjs";
import { MESH_KINDS, ONE_MESH_FORMAT, QUAD_FBX_RE, ruleFor } from "./model-rules.mjs";
import { countPictures, firstOfEach } from "./picture-sets.mjs";
import { paramsOf } from "./video-jobs.mjs";
import { isLinkOnly } from "./video-reference.mjs";

const VIEW_KEYS = ["images", "image_urls", "view_images", "multiview_image_urls"];
const REFERENCE_KEYS = ["texture_image", "texture_image_url", "style_image", "ref_image"];
/** The keys that a list of views takes the place of. */
export const SINGLE_PICTURE_KEYS = ["images", "image_urls", "imageDataUrl", "image_url"];

const missing = (message) => new NanoodleError(message, { code: "missing-input" });
const unsupported = (message) => new NanoodleError(message, { code: "unsupported-model-input" });

/** The wired 3D file as this model takes it. Meshy refuses a data URL that names a 3D type. */
export const meshFor = (model, url) => (model.startsWith("meshy/") ? url.replace(/^\s*data:[^,]*?(;base64)?,/i, "data:application/octet-stream$1,") : url);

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

/**
 * The wired pictures with one at each port. Of a list, a port with a side of its own takes the first picture. Where the
 * views have no fixed sides all pictures go out one after the other, and `note` is told of those over the limit.
 */
export function spreadPictures(inp, row, note) {
  if (!Object.values(inp).some(Array.isArray)) return inp;
  const views = model3dViews(row), one = firstOfEach(inp);
  if (!views || views.sides) return one;
  const ports = Object.keys(inp).filter((port) => EDIT_IMG_RE.test(port)).sort((a, b) => portIdx(a) - portIdx(b));
  const all = ports.flatMap((port) => inp[port]).filter(Boolean);
  if (all.length > views.max) note(`dropped ${all.length - views.max} reference image(s) over this model's limit of ${views.max}`);
  for (const port of ports) delete one[port];
  return Object.assign(one, Object.fromEntries(all.slice(0, views.max).map((url, i) => [i ? `image${i + 1}` : "image", url])));
}

/**
 * The same before a run, for the numbers of the ports: as many as there are pictures for sure. A list that nobody has
 * counted yet can bring those that are still missing for the least number. `lists`: see countPictures.
 */
export function spreadPorts(wired, row, lists) {
  const views = model3dViews(row), several = new Map([...lists].filter(([port]) => EDIT_IMG_RE.test(port)));
  if (!several.size || !views || views.sides || wired.length > views.max) return wired;
  const { least } = countPictures(wired.length, several);
  const count = least > 1 && [...several.values()].includes(0) ? Math.max(least, views.min) : least;
  return Array.from({ length: Math.min(views.max, count) }, (_, i) => i + 1);
}

const view = (side) => `${side.replaceAll("_", " ")} view`;

/**
 * Which picture goes where. Throws when the model cannot take the pictures as they are wired: it would be paid for a
 * result that lacks one.
 * @param {{ catalog, model: string, wired: number[], mesh: boolean, reference: boolean }} given `wired`: the numbers of
 *   the image ports that bring a picture, in order; `mesh` and `reference`: whether those are wired
 * @returns {{ image: number | null, key: string | null, views: { port: number, side?: string }[], reference: string | null, left: number }}
 *   `image` is the port of the single picture, `views` go into the list `key`, `reference` is the key for the reference
 *   picture, and `left` counts the pictures that stay here because nothing is known about the model
 */
export function planPictures({ catalog, model, wired, mesh, reference }) {
  const row = catItem(catalog, "model3d", model), params = paramsOf(row), takes = model3dInputMods(catalog, model);
  // The website leaves out the picture at `image` for such a model and says so. It refuses the others, and so do we.
  if (!takes.image && wired.some((port) => port > 1)) throw unsupported("this 3D model takes no pictures — remove the image wires, or pick a model that does");
  if (mesh && takes.mesh === false) throw unsupported("Choose a model that accepts a 3D file.");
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
  if (mesh && spec?.key !== "multiview_image_urls") throw unsupported("this model takes a 3D file or several pictures, not both — remove one of them");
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

/** Does this wire bring a link to a 3D file as text to the `model` port of a 3D step, and not the name of a model? `read()` gives what it brings. */
export function isMeshLink(node, { to }, read) {
  if (node.type !== "model3d" || to.port !== "model") return false;
  const text = read();
  return typeof text === "string" && /^https:\/\/\S+$/i.test(text.trim());
}

/** Meshy N1 paints from a picture. `pictured`: whether one is wired. */
export function checkPaintModel(settings, pictured, catalog, model) {
  const paints = paramsOf(catItem(catalog, "model3d", model)).texture_model && settings.texture_model === "meshy-n1" && String(settings.should_texture) !== "false";
  if (paints && !pictured) throw missing("Meshy N1 paints from a picture. Connect one, or pick another texture model.");
}

/** The steps that open a 3D file here: the port for it, and the kinds of file they read. */
const READS_MESH = { render3d: [/^model$/, ["GLB", "GLTF"]], "slice-3d": [/^model$/, ["GLB", "GLTF", "PLY"]], game: [/^mesh\d*$/, ["GLB"]], build3d: [/^mesh$/, ["GLB"]] };

/** What the 3D inputs on these wires hold (mesh-file.mjs), "" where nobody knows. `fieldsOf(id)`: null when a wire brings the file into the input step. */
export const wiredMeshes = (wires, stepOf, fieldsOf) =>
  wires.map(({ from }) => (stepOf(from.node).type === "mupload" ? heldMesh(fieldsOf(from.node) ?? {}) : ""));

/**
 * Refuse a 3D file that this step or its model cannot open. A paid step would send it for nothing.
 * @param {string} model the model of a 3D step, or undefined when it is not known yet
 * @param {{ ports: Iterable<string>, meshes: (port: string) => string[], link: (port: string) => string|undefined, catalog?: object }} given
 *   meshes: the kinds of file that the wires into a port bring, "" where nobody knows. link: "file" when it has no public link
 */
export function checkMeshes({ type, name }, model, { ports, meshes, link, catalog }) {
  if (type === "model3d" && link("model") === "file" && isLinkOnly({ params: paramsOf(catItem(catalog, "model3d", model)) }, "model_url")) {
    throw new NanoodleError("“model” only takes a file with a public web link. Connect one made by another step, or pick another model.", { code: "invalid-input" });
  }
  const [port, reads] = type === "model3d" ? [/^model$/, MESH_KINDS.find(([id]) => id.test(model))?.[1]] : READS_MESH[type] ?? [];
  for (const own of reads ? ports : []) {
    const kind = port.test(own) && meshes(own).find((held) => held && !reads.includes(held.toUpperCase()));
    if (!kind) continue;
    throw new NanoodleError(`This 3D file is ${written(kind)}, and ${displayName({ type, name })} takes ${reads.map((k) => written(k.toLowerCase())).join(", ")}. `
      + "Save it as GLB, or convert it with a 3D model step first.", { code: type === "model3d" ? "unsupported-model-input" : "media-failed" });
  }
}

/** Those that take the 3D file of a step on these wires: [{ name, reads }]. */
export function meshReaders(links, stepOf) {
  const readers = [];
  for (const { from, to } of links) {
    const step = stepOf(to.node), [port, reads] = READS_MESH[step?.type] ?? [];
    if (from.port === "model" && port?.test(to.port)) readers.push({ name: displayName(step), reads });
  }
  return readers;
}

/** The only kind of file that a model makes, or undefined. Tripo makes its quad meshes as FBX. */
const onlyFormat = (model, settings) => (settings.quad && settings.quad !== "false" && QUAD_FBX_RE.test(model) ? "FBX" : ruleFor(ONE_MESH_FORMAT, model));

/** What to say when the next step cannot open what this model makes, or "". The file is still good to save, so the run goes on. */
export function unopenedMesh(settings, model, readers) {
  const made = onlyFormat(model, settings), reader = made && readers.find(({ reads }) => !reads.includes(made));
  if (!reader) return "";
  return made === "FBX" ? `Quads make this an FBX file, which ${reader.name} can’t open. Turn quads off.`
    : `This model makes a ${made} file, which ${reader.name} can’t open. Pick another model.`;
}

/**
 * The setting to change so that the model is exported as GLB, or as glTF where it has no GLB and one of the next steps
 * reads that. null when it is already, or cannot be.
 * @returns {{ key: string, value: any, was: any, opens: string } | null}
 */
export function glbSetting(settings, catalog, model, readers) {
  if (!readers.length || onlyFormat(model, settings)) return null;
  const row = catItem(catalog, "model3d", model), defaults = row?.supported_parameters?.defaults || {};
  for (const [key, param] of Object.entries(paramsOf(row))) {
    if (!/(^|_)format$|^target_formats$/.test(key) || !Array.isArray(param?.options)) continue;
    const isKind = (option, kind) => String(option?.value ?? option).toUpperCase() === kind;
    const opens = ["GLB", "GLTF"].find((kind) => readers.some(({ reads }) => reads.includes(kind)) && param.options.some((option) => isKind(option, kind)));
    if (!opens) continue;
    const found = param.options.find((option) => isKind(option, opens)), value = found.value ?? found, was = settings[key] ?? defaults[key] ?? param.default;
    if (param.type === "multiselect") {
      if (Array.isArray(was) && was.length && !was.some((option) => isKind(option, opens))) return { key, value: [...was, value], was, opens };
    } else if (was != null && was !== "" && !isKind(was, opens)) return { key, value, was, opens };
  }
  return null;
}
