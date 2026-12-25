/**
 * The settings of picture and video steps that only some models take. A step keeps them under one
 * name (aspect, steps, fps, …). The catalog row of its model says whether the model takes them,
 * under which key and with which values, as in the editor. The runners (nodes.mjs) send what is
 * decided here and the estimate (estimate.mjs) prices it, so the two cannot differ.
 *
 * Both functions return { send, notSent }: the request keys, and every chosen value that does not
 * go out as it is, for a warning. { field, value } was left out because the model has no row,
 * { field, value, sent } was replaced by a value the model offers.
 */
import { isAirModel } from "./air.mjs";
import { modelId } from "./catalog.mjs";
import { ASPECT_RATIO_MODELS, SAMPLE_COUNT_MODELS, ruleFor } from "./model-rules.mjs";
import { isUnset } from "./unset.mjs";
import { jsNumber, yesNo } from "./values.mjs";

const clamp = (n, { min, max }) => Math.min(max, Math.max(min, n));

/* ---- values that a row offers ---- */

/** { min, max } of a catalog entry that gives both, else null. */
function rangeOf(d) {
  const min = jsNumber(d?.min), max = jsNumber(d?.max);
  return min != null && max != null && min < max ? { min, max } : null;
}

/** Width over height of "16:9" or "1920x1080", else null. */
function shapeOf(text) {
  const m = /^(\d+)\s*[x×*:]\s*(\d+)$/i.exec(text);
  return m && +m[1] > 0 && +m[2] > 0 ? m[1] / m[2] : null;
}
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
  return nearest(shapeOf, (a, b) => Math.abs(Math.log(a / b))) ?? nearest(firstNumber, (a, b) => Math.abs(a - b)) ?? options[0];
}

/** The same text, or the same number ("3.0" is 3)? */
function isSame(value, other) {
  const n = jsNumber(value);
  return String(value).trim() === String(other) || (n != null && n === jsNumber(other));
}

/**
 * What goes out for a chosen value: itself when it is in the list, else the default. When that is
 * "auto", pixels of a listed shape keep their shape (older pictures were saved with pixels).
 */
function fromList(value, options, def) {
  const text = String(value).trim(), listed = options.find((o) => isSame(text, o));
  if (listed !== undefined) return typeof value === "number" ? value : listed;
  if (def === "auto" && /^\d+\s*[x×*]/.test(text)) {
    const same = options.find((o) => o.includes(":") && shapeOf(o) === shapeOf(text));
    if (same) return same;
  }
  return options.includes(def) ? def : closest(text, options);
}

/** More steps than this in a range are too many for a list of choices: the value is a number then. */
const LIST_STEPS = 120;

/** How a video parameter of the catalog is chosen: { def, fit }, fit(value) being what goes out for a chosen value. */
function choiceOf(param) {
  const listed = (Array.isArray(param.options) ? param.options : [])
    .map((o) => (o && typeof o === "object" ? o.value : o)).filter((v) => v != null && v !== "").map(String);
  const range = rangeOf(param), step = jsNumber(param.step) > 0 ? jsNumber(param.step) : 1;
  if (!listed.length && !range) return { def: param.default, fit: (value) => value };
  if (!listed.length && (range.max - range.min) / step > LIST_STEPS) {
    const decimals = (String(step).split(".")[1] ?? "").length;
    const onStep = (n) => +clamp(range.min + Math.round((clamp(n, range) - range.min) / step) * step, range).toFixed(decimals);
    const def = onStep(jsNumber(param.default) ?? range.min);
    return { def: param.default == null ? null : def, fit: (value) => { const n = parseFloat(value); return Number.isFinite(n) ? onStep(n) : def; } };
  }
  if (!listed.length) for (let i = 0; range.min + i * step <= range.max + 1e-9; i++) listed.push(String(Math.round((range.min + i * step) * 1000) / 1000));
  const def = param.default == null ? null : String(param.default);
  return { def, fit: (value) => fromList(value, listed, def) };
}

/* ---- pictures ---- */

/** The shapes a picture model takes as aspect_ratio beside its size. A list that only repeats the sizes is none. */
function aspectList(sp) {
  const sizes = Array.isArray(sp.resolutions) ? sp.resolutions : [];
  const shapes = (Array.isArray(sp.aspect_ratio) ? sp.aspect_ratio : []).filter((s) => typeof s === "string" && s !== "");
  return shapes.length > 1 && shapes.some((s) => !sizes.includes(s)) ? shapes : null;
}

const within = (d, round = (n) => n) => { const range = rangeOf(d); return range && ((n) => round(clamp(n, range))); };
const asChosen = (value) => value;
/** Field → its key (in the row and in the request), how a value is read, and what goes out for it when the row lists it. */
const IMAGE_KNOBS = [
  ["negativePrompt", "negative_prompt", (v) => String(v ?? "").trim() || null, (d) => d === true && asChosen],
  ["steps", "num_inference_steps", jsNumber, (d) => within(d, Math.round)],
  ["guidance", "guidance_scale", jsNumber, (d) => within(d)],
  ["promptExpansion", "enable_prompt_expansion", yesNo, (d) => (d === true || (d !== null && typeof d === "object")) && asChosen],
];

/** For a picture step. `taken` are the keys that already go out: modelOpts, LoRA and AIR parameters. */
export function imageSettings(node, row, taken = {}) {
  const f = node.fields, sp = row?.supported_parameters ?? {}, send = {}, notSent = [];
  const copied = isUnset(f.aspect) && !isUnset(taken.aspect_ratio);
  const shapes = aspectList(sp), own = row ? undefined : ruleFor(ASPECT_RATIO_MODELS, modelId(node));
  if (shapes && !copied) {
    send.aspect_ratio = isUnset(f.aspect) ? shapes[0] : fromList(String(f.aspect), shapes, shapes[0]);
    if (!isUnset(f.aspect) && !isSame(f.aspect, send.aspect_ratio)) notSent.push({ field: "aspect", value: f.aspect, sent: send.aspect_ratio });
  } else if (own && !copied) send.aspect_ratio = isUnset(f.aspect) ? own : String(f.aspect);
  else if (!row && !own && !isUnset(f.aspect)) notSent.push({ field: "aspect", value: f.aspect });

  for (const [field, key, read, offer] of IMAGE_KNOBS) {
    const value = read(f[field]);
    if (value == null || key in taken || (!row && field === "negativePrompt" && isAirModel(node))) continue;
    const fit = row && offer(sp[key]);
    if (fit) send[key] = fit(value);
    if (!row) notSent.push({ field, value });
    else if (fit && send[key] !== value) notSent.push({ field, value, sent: send[key] });
  }
  return { send, notSent };
}

/* ---- video ---- */

/** Field → the keys that catalogs use for it. */
const VIDEO_KEYS = [
  ["resolution", ["resolution"]],
  ["aspect", ["aspect_ratio", "orientation", "resolution_ratio"]],
  ["duration", ["duration", "seconds"]],
  ["fps", ["fps", "frames_per_second"]],
];

/** The count of samples that a model bills: { key, min, max, def }, or null. */
function sampleRule(node, row) {
  if (!row) return SAMPLE_COUNT_MODELS.find(([re]) => re.test(modelId(node)))?.[1] ?? null;
  const p = row.pricing ?? {}, key = p.multiplier_parameter;
  if (typeof key !== "string" || !key) return null;
  const d = row.supported_parameters?.parameters?.[key] ?? {};
  const min = Math.max(1, jsNumber(p.multiplier_min ?? d.min) ?? 1);
  return { key, min, max: Math.max(min, jsNumber(p.multiplier_max ?? d.max) ?? Infinity), def: jsNumber(p.multiplier_default ?? d.default) };
}

/** For a video step: tvideo, ivideo, vedit or lipsync. */
export function videoSettings(node, row) {
  const f = node.fields, send = {}, notSent = [];
  const copies = f.modelOpts && typeof f.modelOpts === "object" ? f.modelOpts : {};
  const params = row?.supported_parameters?.parameters ?? {};
  // Text→Video and Image→Video always show an aspect and a length, so those go out unlisted too.
  const makesClip = node.type === "tvideo" || node.type === "ivideo";
  for (const [field, keys] of VIDEO_KEYS) {
    const value = f[field], key = keys.find((k) => params[k]), always = field === "aspect" || field === "duration";
    if (isUnset(value)) {
      const def = key && choiceOf(params[key]).def;
      if (!isUnset(def) && (always || isUnset(copies[key]))) send[key] = def;
    } else if (key) {
      const sent = send[key] = choiceOf(params[key]).fit(value);
      if (!isSame(value, sent)) notSent.push({ field, value, sent });
    } else if (always && makesClip) send[keys[0]] = value;
    else if (!row) notSent.push({ field, value });
  }
  const samples = sampleRule(node, row), field = samples?.key ?? "num_samples";
  const count = isUnset(f[field]) ? null : jsNumber(f[field]);
  if (samples && count != null) {
    send[field] = clamp(Math.round(count), samples);
    if (send[field] !== count) notSent.push({ field, value: count, sent: send[field] });
  } else if (samples && samples.def != null && isUnset(copies[field])) send[field] = samples.def;
  else if (!row && count != null) notSent.push({ field, value: count });
  return { send, notSent };
}

/** The warning for one entry of notSent. `listed`: a catalog with models of this kind was given. */
export function notSentMessage({ field, value, sent }, model, listed) {
  if (sent !== undefined) return `${field} ${JSON.stringify(String(value).slice(0, 60))} is not offered by ${model}, so ${JSON.stringify(String(sent))} was sent`;
  return `${field} was not sent, because nothing says that ${model} takes it. ` +
    (listed ? "It is not in the model catalog. Pass a newer one with --catalog." : "Pass a model catalog with --catalog.");
}
