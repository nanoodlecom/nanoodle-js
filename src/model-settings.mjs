/**
 * The settings of paid steps that only some models take. A step keeps them under one name (aspect,
 * steps, fps, …). The catalog row of its model says whether the model takes them, under which key
 * and with which values, as in the editor. The runners (nodes.mjs) send what is decided here and the
 * estimate (estimate.mjs) prices it, so the two cannot differ. Sound: audio-params.mjs.
 *
 * All of them return { send, notSent }: the request keys, and every chosen value that the model will
 * not use as it is, for a warning. { field, value } was left out because nothing says that the model
 * takes the setting; { field, value, used } gave way to a value that the model offers. With `copy`
 * the value stood in modelOpts and gave way to the step's own; with `filledIn` nobody chose it; with
 * `opens` it gave way because the next step opens only that kind of file, and `when` names the settings that it only counts
 * beside (model3d-request.mjs).
 * What a step saved for another model than the one a wire names is taken out first: wired-model.mjs.
 */
import { isAirModel } from "./air.mjs";
import { modelId, modelOpts } from "./catalog.mjs";
import { fabricVersion } from "./fabric.mjs";
import { ASPECT_RATIO_MODELS, EXTRA_IMAGE_SIZES, SAMPLE_COUNT_MODELS, TEMPERATURE_LOCKED_RE, ruleFor } from "./model-rules.mjs";
import { lostToMask, ownMask } from "./own-mask.mjs";
import { shapeOf, sidesOf, sourceShape } from "./source-shape.mjs";
import { isUnset } from "./unset.mjs";
import { jsNumber, yesNo } from "./values.mjs";

export const clamp = (n, { min, max }) => Math.min(max, Math.max(min, n));

/* ---- values that a row offers ---- */

/** { min, max } of a catalog entry that gives both, else null. */
export function rangeOf(d) {
  const min = jsNumber(d?.min), max = jsNumber(d?.max);
  return min != null && max != null && min < max ? { min, max } : null;
}

const farApart = (a, b) => Math.abs(Math.log(a / b));
/** How different two shapes are. The ratio counts four times as much as the pixels, which a bare ratio does not have. */
const unlike = (a, b) => 4 * farApart(a.ratio, b.ratio) + (a.pixels && b.pixels ? farApart(a.pixels, b.pixels) : 0);
const firstNumber = (text) => /-?\d+(?:\.\d+)?/.exec(text)?.[0] ?? null;

/** The option closest in shape, else closest to the first number in the text, else the first one. */
function closest(text, options) {
  const nearest = (measure, distance) => {
    const want = measure(text);
    let best = null, least = Infinity;
    if (want != null) for (const option of options) {
      const own = measure(option), far = own == null ? Infinity : distance(want, own);
      if (far < least) [best, least] = [option, far];
    }
    return best;
  };
  return nearest(shapeOf, unlike) ?? nearest(firstNumber, (a, b) => Math.abs(a - b)) ?? options[0];
}

/** The same text, or the same number ("3.0" is 3)? */
export function isSame(value, other) {
  const n = jsNumber(value);
  return String(value).trim() === String(other).trim() || (n != null && n === jsNumber(other));
}

/**
 * What goes out for a chosen value: itself when it is in the list, else the default. When that is
 * "auto", pixels of a listed shape keep their shape (older pictures were saved with pixels).
 */
export function fromList(value, options, def) {
  const text = String(value).trim(), listed = options.find((o) => isSame(text, o));
  if (listed !== undefined) return typeof value === "number" ? value : listed;
  if (def === "auto" && /^\d+\s*[x×*]/.test(text)) {
    const same = options.find((o) => o.includes(":") && shapeOf(o)?.ratio === shapeOf(text)?.ratio);
    if (same) return same;
  }
  return options.includes(def) ? def : closest(text, options);
}

/** More steps than this in a range are too many for a list of choices: the value is a number then. */
const LIST_STEPS = 120;

/** The choices that a video parameter lists, in options or else in enum, as [value, label]. Some are only there for some sizes. */
export const choicesOf = (param, size) => ([param?.options, param?.enum].find((list) => Array.isArray(list) && list.length > 0) ?? [])
  .filter((o) => !Array.isArray(o?.showWhen?.size) || o.showWhen.size.includes(size))
  .map((o) => (o && typeof o === "object" ? [o.value, o.label ?? o.value] : [o, o]))
  .filter(([value]) => value != null && value !== "").map((pair) => pair.map(String));
const listOf = (param, size) => choicesOf(param, size).map(([value]) => value);

const stepOf = (param) => (jsNumber(param.step) > 0 ? jsNumber(param.step) : 1);
/** Every value of a range that is short enough for a list, else []. */
export function rangeValues(param) {
  const min = jsNumber(param?.min), max = jsNumber(param?.max), values = [];
  if (min == null || max == null || max < min) return values;
  const step = stepOf(param);
  if ((max - min) / step > LIST_STEPS) return values;
  for (let i = 0; min + i * step <= max + 1e-9; i++) values.push(String(Math.round((min + i * step) * 1000) / 1000));
  return values;
}

/** How a video parameter of the catalog is chosen: { def, fit }, fit(value) being what goes out for a chosen value. */
function choiceOf(param, size) {
  const range = rangeOf(param);
  let listed = listOf(param, size);
  if (!listed.length && !range) return { def: param.default, fit: (value) => value };
  if (!listed.length) listed = rangeValues(param);
  if (!listed.length) {
    const step = stepOf(param), decimals = (String(step).split(".")[1] ?? "").length;
    const onStep = (n) => +clamp(range.min + Math.round((clamp(n, range) - range.min) / step) * step, range).toFixed(decimals);
    const def = onStep(jsNumber(param.default) ?? range.min);
    return { def: param.default == null ? null : def, fit: (value) => { const n = parseFloat(value); return Number.isFinite(n) ? onStep(n) : def; } };
  }
  const def = param.default == null ? null : String(param.default);
  return { def, fit: (value) => fromList(value, listed, def) };
}

/** The entries of notSent for values in modelOpts that give way to what the step itself sends. */
const overruled = (copies, send) => Object.keys(send).filter((key) => !isUnset(copies[key]) && !isSame(copies[key], send[key]))
  .map((key) => ({ field: key, value: copies[key], used: send[key], copy: true }));

/* ---- chat ---- */

/** A single provider's limit need not apply to another route for the same model. */
export function temperatureRange(row) {
  const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const spec = row?.sampling_parameters;
  if (!record(spec) || spec.status !== "declared" || spec.scope !== "automatic_routes" || TEMPERATURE_LOCKED_RE.test(row.id)) return null;
  const names = spec.supported_parameters, bounds = spec.constraints?.temperature;
  if (!Array.isArray(names) || !names.includes("temperature") || !record(spec.constraints) || !record(bounds)) return null;
  for (const name of names) if (typeof name !== "string") return null;
  const lower = Object.hasOwn(bounds, "minimum"), upper = Object.hasOwn(bounds, "maximum");
  if (!lower && !upper) return null;
  const min = lower ? bounds.minimum : 0, max = upper ? bounds.maximum : 2;
  return Number.isFinite(min) && Number.isFinite(max) && min >= 0 && min <= max && max <= 2 ? { min, max } : null;
}

/** A blank effort is left to the provider, and thinking is never switched off for want of the chosen effort. */
export function chatEffort(node, row) {
  const saved = node.fields.reasoningEffort, listed = row?.reasoning_efforts;
  const value = saved == null || typeof saved === "object" ? "" : String(saved).trim();
  if (!value || value === "default" || (row?.capabilities && !row.capabilities.reasoning)) return { send: {}, notSent: [] };
  const efforts = Array.isArray(listed) && listed.length ? listed.map(String) : [value];
  const instead = [row?.reasoning?.default_effort, "medium"].find((effort) => efforts.includes(effort)) ?? (efforts[0] === "none" ? null : efforts[0]);
  const used = efforts.find((effort) => isSame(value, effort)) ?? instead;
  return { send: used === null ? {} : { reasoning_effort: used }, notSent: used === value ? [] : [{ field: "reasoningEffort", value, used }] };
}

/** Fit the temperature once the model and all wired values are known. Only a chosen number can give a warning. */
export function chatSettings(node, row) {
  const { send, notSent } = chatEffort(node, row), range = temperatureRange(row);
  if (range) {
    const value = jsNumber(node.fields.temperature), used = clamp(value ?? 0.8, range);
    send.temperature = used;
    if (value != null && value !== used) notSent.push({ field: "temperature", value, used });
  }
  return { send, notSent };
}

/* ---- pictures ---- */

const texts = (list) => (Array.isArray(list) ? list : []).filter((s) => typeof s === "string" && !isUnset(s));
const ownMaskOf = (node) => (node.type === "inpaint" ? ownMask(modelId(node)) : null);

/**
 * What a picture model lists: its sizes, and the shapes it takes as aspect_ratio beside them, or null.
 * A list that only repeats the sizes is none: then the size carries the shape.
 */
export function imageLists(node, row) {
  if (ownMaskOf(node)) return { sizes: ["auto"], shapes: null };
  const sizes = texts(row?.supported_parameters?.resolutions), ratios = texts(row?.supported_parameters?.aspect_ratio);
  const shapes = ratios.length > 1 && ratios.some((s) => !sizes.includes(s)) ? ratios : null;
  if (sizes.length) sizes.push(...(ruleFor(EXTRA_IMAGE_SIZES, modelId(node)) ?? []));
  return { sizes, shapes };
}

/** The field of a picture step that holds the shape for the model of this row. */
export const shapeField = (node, row) => (imageLists(node, row).shapes ? "aspect" : "size");

const within = (d, round = (n) => n) => { const range = rangeOf(d); return range && ((n) => round(clamp(n, range))); };
const asChosen = (value) => value;
/** Field → its key (in the row and in the request), how a value is read, and what goes out for it when the row lists it. */
const IMAGE_KNOBS = [
  ["negativePrompt", "negative_prompt", (v) => String(v ?? "").trim() || null, (d) => d === true && asChosen],
  ["steps", "num_inference_steps", jsNumber, (d) => within(d, Math.round)],
  ["guidance", "guidance_scale", jsNumber, (d) => within(d)],
  ["promptExpansion", "enable_prompt_expansion", yesNo, (d) => (d === true || (d !== null && typeof d === "object")) && asChosen],
];

/**
 * For a picture step. A size always goes out. `taken` are the keys that already go out: modelOpts, LoRA and AIR
 * parameters. An edit with matchSource can also give `open`: { key, values }, what can go out for that key once
 * the size { w, h } of its first picture is known and passed in as `source`.
 */
export function imageSettings(node, row, taken = {}, source) {
  const f = node.fields, sp = row?.supported_parameters, send = {}, { sizes, shapes } = imageLists(node, row);
  let notSent = [];
  if (isUnset(f.size)) send.size = !sizes.length || sizes.includes("1024x1024") ? "1024x1024" : sizes[0];
  else {
    send.size = sizes.length ? fromList(f.size, sizes, sizes[0]) : f.size;
    if (!isSame(f.size, send.size)) notSent.push({ field: "size", value: f.size, used: send.size });
  }

  const copied = isUnset(f.aspect) && !isUnset(taken.aspect_ratio);
  const own = sp ? undefined : ruleFor(ASPECT_RATIO_MODELS, modelId(node)), mask = ownMaskOf(node);
  if (shapes && !copied) {
    // Older graphs keep their shape among the settings.
    const def = shapes.includes(taken.aspect_ratio) ? taken.aspect_ratio : shapes[0];
    const used = send.aspect_ratio = isUnset(f.aspect) ? def : fromList(String(f.aspect), shapes, def);
    if (!isUnset(f.aspect) && !isSame(f.aspect, used)) notSent.push({ field: "aspect", value: f.aspect, used });
  } else if (own && !copied) send.aspect_ratio = isUnset(f.aspect) ? own : String(f.aspect);
  else if (!sp && !own && !mask && !isUnset(f.aspect) && isUnset(taken.aspect_ratio)) notSent.push({ field: "aspect", value: f.aspect });

  const [field, key, listed] = shapes ? ["aspect", "aspect_ratio", shapes] : ["size", "size", sizes], follows = f.matchSource === true && node.type !== "image";
  const match = follows ? sourceShape(listed, send[key] ?? taken[key], source) : null;
  if (follows && !sp && !mask) notSent.push({ field: "matchSource", value: true });
  if (match?.value) {
    send[key] = match.value;
    notSent = notSent.filter((entry) => entry.field !== field);
  }
  notSent.push(...overruled(taken, send));
  if (mask) notSent.push(...lostToMask(mask, isUnset(f.aspect) ? taken : { ...taken, aspect_ratio: f.aspect }));

  for (const [field, key, read, offer] of IMAGE_KNOBS) {
    const value = read(f[field]);
    if (value == null || key in taken) continue;
    const fit = sp && offer(sp[key]);
    if (fit) send[key] = fit(value);
    // An AIR model of the FLUX family has no use for a negative prompt (air.mjs).
    if (!sp && !(field === "negativePrompt" && isAirModel(node))) notSent.push({ field, value });
    else if (fit && send[key] !== value) notSent.push({ field, value, used: send[key] });
  }
  return { send, notSent, ...(match?.open ? { open: { key, values: match.open } } : {}) };
}

/* ---- video ---- */

/** Field → the keys that catalogs use for it. */
const VIDEO_KEYS = [
  ["resolution", ["resolution"]],
  ["aspect", ["aspect_ratio", "orientation", "resolution_ratio"]],
  ["duration", ["duration", "seconds"]],
  ["fps", ["fps", "frames_per_second"]],
];

const VIDEO_SHAPES = { landscape: "16:9", portrait: "9:16", square: "1:1" };
/** "1080p_9:16", "720*1280" or "portrait" as { tier, shape, area }. The area is 0 where no pixels are named. */
function sizeParts(text) {
  const [, tier, rest] = /^(\d+p|)_?(.*)$/s.exec(text.trim()), sides = sidesOf(ruleFor(VIDEO_SHAPES, rest.toLowerCase()) ?? rest);
  return { tier, area: sides && !sides.bare ? sides.w * sides.h : 0, shape: sides && sides.w / sides.h };
}

/** The listed size with the shape of `value`, a size or an aspect, that is otherwise as large as the default. */
function sizeInShape(value, sizes, def) {
  const { shape } = sizeParts(value), { tier, area } = sizeParts(def);
  return shape && sizes.find((size) => { const own = sizeParts(size); return own.shape === shape && own.tier === tier && own.area === area; });
}

/** For a video step: tvideo, ivideo, vedit or lipsync. `copies` are its modelOpts, with the job that its wires ask for (video-reference.mjs). */
export function videoSettings(node, row, copies = modelOpts(node)) {
  const f = node.fields, sp = row?.supported_parameters, send = {}, notSent = [];
  const params = sp?.parameters ?? {};
  const resolution = fabricVersion(node.type, row, copies)?.default_resolution;
  // Text→Video and Image→Video always have a length, and an aspect when no row says anything. Those go out unlisted too.
  const makesClip = node.type === "tvideo" || node.type === "ivideo";
  // One list of sizes can hold the shape, and the resolution too: "720*1280", "720p_9:16". It takes the place of an aspect.
  const sizes = listOf(params.size);
  if (sizes.length) {
    const field = isUnset(f.size) ? "aspect" : "size", value = f[field], def = String(params.size.default ?? sizes[0]);
    if (!isUnset(value)) {
      const same = sizes.find((size) => isSame(value, size)) ?? sizeInShape(String(value), sizes, def);
      send.size = same ?? def;
      if (field === "size" ? !isSame(value, send.size) : !same) notSent.push({ field, value, used: send.size });
    } else if (isUnset(copies.size)) send.size = def;
  } else if (!sp && !isUnset(f.size) && !("size" in copies)) notSent.push({ field: "size", value: f.size });
  for (const [field, keys] of VIDEO_KEYS) {
    const value = f[field], key = keys.find((k) => params[k]), always = field === "aspect" || field === "duration";
    // Keep every listed tier so that a mismatched selection can be reported.
    const param = key === "resolution" && resolution ? { ...params[key], default: resolution } : params[key];
    const choice = key && choiceOf(param, send.size ?? copies.size);
    if (isUnset(value)) {
      const def = choice?.def;
      if (!isUnset(def) && (always || isUnset(copies[key]))) send[key] = def;
    } else if (key) {
      const used = send[key] = choice.fit(value);
      if (!isSame(value, used)) notSent.push({ field, value, used });
    } else if (makesClip && (field === "duration" || (field === "aspect" && !sp))) send[keys[0]] = value;
    else if (!sp && !keys.some((k) => k in copies)) notSent.push({ field, value });
  }
  const { key, count, def, warn } = samplesOf(node, row);
  if (count != null) send[key] = count;
  else if (def != null && isUnset(copies[key])) send[key] = def;
  if (warn && (count != null || !(key in copies))) notSent.push(warn);
  notSent.push(...overruled(copies, send));
  return { send, notSent };
}

/* ---- video and music ---- */

/** How the number of samples is set: { key, min, max, def }, null when the model has none, undefined when nothing says. */
export function sampleRule(node, row) {
  if (!row?.supported_parameters && !row?.pricing) return SAMPLE_COUNT_MODELS.find(([re]) => re.test(modelId(node)))?.[1];
  const p = row.pricing ?? {}, key = p.multiplier_parameter;
  if (typeof key !== "string" || !key) return null;
  const d = row.supported_parameters?.parameters?.[key] ?? {};
  const min = Math.max(1, jsNumber(p.multiplier_min ?? d.min) ?? 1);
  return { key, min, max: Math.max(min, jsNumber(p.multiplier_max ?? d.max) ?? Infinity), def: jsNumber(p.multiplier_default ?? d.default) };
}

/** The number of samples that a step asks for: { key, count, def, warn }. Each one is billed. `warn` is an entry for notSent. */
export function samplesOf(node, row) {
  const rule = sampleRule(node, row), key = rule?.key ?? "num_samples", def = rule?.def;
  const asked = isUnset(node.fields[key]) ? null : jsNumber(node.fields[key]);
  if (asked == null || rule === null) return { key, def };
  if (!rule) return { key, warn: { field: key, value: asked } };
  const count = clamp(Math.round(asked), rule);
  return { key, def, count, warn: count === asked ? undefined : { field: key, value: asked, used: count } };
}

/* ---- the warning ---- */

/** Was this entry of notSent left out only because no list has the model? */
export const nothingSays = ({ used, filledIn, opens, when }) => used === undefined && !filledIn && !opens && !when;

/** The warning for one entry of notSent. A `used` that is null is the model's own default, which the catalog does not name. */
export function notSentMessage(entry, model) {
  const { field, value, used, copy, filledIn, opens, when } = entry;
  const shown = JSON.stringify(String(value).slice(0, 60));
  // A step has no field that sends a language against the list.
  const byHand = field === "language" ? ` To ask for it all the same, put {"language": ${JSON.stringify(value)}} into extraJson.` : "";
  if (filledIn) return `${field} ${shown} was not sent, because the editor used to fill it in by itself. ${model} detects the language.${byHand}`;
  if (opens) return `${field} ${shown} was not sent, because the next step opens only ${opens}. Remove its wire to get ${shown}.`;
  if (when) return `${field} was not sent, because ${model} takes it only with ${Object.entries(when).map(([key, value]) => `${key} ${[value].flat().join(" or ")}`).join(" and ")}. Set that too, or clear ${field}.`;
  if (nothingSays(entry)) return `${field} was not sent, because nothing says that ${model} takes it. Pass a model catalog that has this model with --catalog.${byHand}`;
  if (copy) return `${field} ${shown} in modelOpts gave way to ${JSON.stringify(String(used))}, the step's own value. Remove it there, or change the step.`;
  return `${field} ${shown} is not offered by ${model}, so ${used === null ? "its default" : JSON.stringify(String(used))} is used. Change or clear the setting.${byHand}`;
}
