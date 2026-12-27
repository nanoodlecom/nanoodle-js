/**
 * A text that a wire brings to a setting becomes a value that the editor's control for it could hold: "about 8 seconds"
 * is the length 8, "portrait" the upright size of the list. Twin of the website's scripts/lib/wired-settings.js.
 *
 * The texts come from models. So every pattern here takes time in proportion to the length of the text, also when it
 * was made to be slow, and no name in them is looked up in a plain object.
 */
import { modelOpts } from "./catalog.mjs";
import { holdsFile } from "./data-url.mjs";
import { NanoodleError } from "./errors.mjs";
import { suitsStep } from "./image-options.mjs";
import { choicesOf } from "./model-settings.mjs";
import { OPTION_STEPS, optionKey } from "./setting-ports.mjs";
import { shapeOf, sidesOf } from "./source-shape.mjs";
import { jsNumber, yesNo } from "./values.mjs";

const refusal = (message) => new NanoodleError(message, { code: "invalid-setting" });
export const unread = () => refusal("This model’s settings are not known, so the value from the wire can’t be used. Check your connection or pick another model.");

/* ---- what a text says ---- */

/** Where the number ends that begins at `i`: digits, with one point or comma between them. A pattern for this runs out of stack in a long text. */
function numberEnd(s, i) {
  const isDigit = (at) => s[at] >= "0" && s[at] <= "9";
  while (isDigit(i) || ((s[i] === "." || s[i] === ",") && isDigit(i + 1))) i++;
  return i;
}

/**
 * The one number in a text: "8", "8 seconds", "about 8s", ".5". With `time`, minutes count too ("1:30", "2 min").
 * null when there is none, more than one, or one of something else: "3 shots" is no length. "30%" counts with `percent` only.
 */
export function numberIn(text, time, percent) {
  const s = text.toLowerCase(), clock = time && /^\s?(\d{1,2})(?::([0-5]\d)|\s?m(?:in[a-z]*)?\.?\s?(\d+)\s?s?(?:ec[a-z]*)?\.?)\s?$/.exec(s);
  if (clock) return clock[1] * 60 + +(clock[2] ?? clock[3]);
  const from = s.search(/\d/), to = numberEnd(s, from), digits = s.slice(from, to), rest = s.slice(to);
  if (from < 0 || /\d/.test(rest)) return null;
  // What stands right before the digits. Three characters hold a point, a sign, and what is before those.
  const before = s.slice(Math.max(0, from - 3), from), head = before.replace(/(^|[^\w.,])[.,]$/, "$1");
  const size = +(head !== before ? `.${digits}` : /^\d{1,3},/.test(digits) && !/\.|,(?!\d{3}(?:,|$))/.test(digits) ? digits.replaceAll(",", "") : digits.replace(",", "."));
  const x = /(?:^|[^\w.])[-−–]$/.test(head) ? -size : size;
  if (!Number.isFinite(x)) return null;
  if (/^\s?%/.test(rest)) return percent ? x : null;
  const unit = (time && /^\s?-?([a-zà-ÿ秒分]+)/.exec(rest)?.[1]) || "s";
  if (/^(?:s|se[ckg].*|秒.*)$/.test(unit)) return x;
  if (/^(?:m|min.*|分.*)$/.test(unit)) return x * 60;
  return /^(?:ms|milli.*)$/.test(unit) ? x / 1000 : null;
}

const SHAPE_WORDS = new Map([["landscape", 16 / 9], ["horizontal", 16 / 9], ["wide", 16 / 9], ["widescreen", 16 / 9],
  ["portrait", 9 / 16], ["vertical", 9 / 16], ["tall", 9 / 16], ["square", 1]]);

/**
 * The shape that a text names, "9:16", "1080 x 1920" or "portrait mode": { ratio, pixels, word }, pixels being null
 * without a size and `word` true for a word. null when it names none, or more than one.
 */
function shapeIn(text) {
  const s = text.toLowerCase(), [first, second] = s.matchAll(/(?<!\d)(\d+(?:\.\d+)?)\s?([:/x×*])\s?(\d+(?:\.\d+)?)/g);
  if (first) {
    const [, w, by, h] = first, ratio = w / h;
    return !second && ratio >= 0.25 && ratio <= 4 ? { ratio, pixels: /[x×*]/.test(by) && +w >= 64 && +h >= 64 ? w * h : null } : null;
  }
  const words = s.match(/[a-z]+/g) ?? [], named = new Set(words.map((w) => SHAPE_WORDS.get(w)).filter(Boolean));
  return named.size === 1 && words.length < 4 ? { ratio: [...named][0], pixels: null, word: true } : null;
}

/* ---- the choice that it means ---- */

/** The shape of a choice: "9:16", "1024x1536", "portrait_16_9", "720p_9:16" (tier 720p). 1k and 2k are sizes, not shapes. */
function choiceShape(value) {
  const [, tier, rest] = /^(\d+p|)_?(.*)$/.exec(String(value ?? "").trim().toLowerCase()) ?? [];
  if (!rest || /^[\d.]+k$/.test(rest)) return null;
  const ratio = /^([\d.]+):([\d.]+)$/.exec(rest), shape = ratio ? { ratio: ratio[1] / ratio[2], pixels: null } : shapeOf(rest);
  return shape && shape.ratio > 0 && Number.isFinite(shape.ratio) ? { ...shape, tier, exact: sidesOf(rest)?.bare === false } : null;
}
const listsShapes = (options = []) => new Set(options.map(([v]) => choiceShape(v)).filter(Boolean).map((s) => s.ratio.toFixed(2))).size > 1;

const least = (items, ...measures) => [...items].sort((a, b) => {
  for (const measure of measures) if (measure(a) !== measure(b)) return measure(a) - measure(b);
  return 0;
})[0];

/**
 * The choice nearest to a shape, always on its own side: a portrait never becomes a landscape or a square. Of those with
 * that shape, the largest that is no bigger than the size asked for, else than the saved one. A word such as "landscape"
 * never makes the picture bigger than the saved one while a smaller landscape is listed: bigger often costs more. That
 * goes by listed pixels only, because how big "portrait_4_3" is differs from model to model.
 */
function shapedChoice(options, want, saved) {
  const side = (ratio) => (Math.abs(ratio - 1) < 0.02 ? 0 : Math.sign(ratio - 1)), was = choiceShape(saved), pixels = want.pixels || was?.pixels;
  let fit = options.map(([value]) => ({ value, ...choiceShape(value) })).filter((o) => o.ratio && side(o.ratio) === side(want.ratio));
  const tier = was?.tier || "";
  if (fit.some((o) => o.tier === tier)) fit = fit.filter((o) => o.tier === tier); // the same resolution, so the price stays
  if (want.word && fit.every((o) => o.exact)) {
    const most = Math.max(was?.pixels || 1024 * 1024, Math.min(...fit.map((o) => o.pixels))) * 1.05;
    fit = fit.filter((o) => o.pixels <= most);
  }
  const off = (o) => Math.abs(Math.log(o.ratio / want.ratio)), best = Math.min(...fit.map(off));
  const grown = (o) => (!pixels || !o.pixels ? 0 : o.pixels <= pixels * 1.05 ? pixels / o.pixels : 100 * o.pixels / pixels);
  return least(fit.filter((o) => off(o) <= best + 0.03), grown, off)?.value ?? null;
}

/** The step nearest to a number of pixels, a tie to the smaller: "1k", "1.5K", "4mp", or "1080p", which is a wide frame. */
function sizeStep(options, pixels) {
  const wide = options.some(([v]) => /^\d+p$/i.test(v)) ? 9 / 16 : 1;
  const steps = options.map(([value]) => {
    const [, x, unit] = /^([\d.]+)(k|p|mp)$/i.exec(value) ?? [], by = unit?.toLowerCase();
    return { value, x, own: by === "p" ? x * x * 16 / 9 : by === "k" ? (x * 1024) ** 2 * wide : x * 2 ** 20 };
  }).filter(({ x }) => x > 0);
  return least(steps, (s) => Math.abs(Math.log(pixels / s.own)), (s) => s.x)?.value ?? null;
}

/** The choice that a text names word for word, in any case, or null. */
function namedChoice(text, options) {
  const flat = (v) => v.toLowerCase().replace(/[×*]/g, "x").replace(/[\s_]+|-(?!\d)/g, ""), s = flat(text);
  const [value] = options.find(([v]) => v === text) ?? options.find(([v]) => flat(v) === s) ?? options.find(([, label]) => flat(label) === s) ?? [null];
  return value;
}

/** The choice that a text means, or null. A number between two of them goes to the nearest, a tie to the lower. */
function choiceFor(text, { options, time, saved }) {
  const named = namedChoice(text, options);
  if (named != null) return named;
  const numberOf = ([v]) => (/^-?\d+(?:\.\d+)?\s*(?:s|sec|x|fps)?$/i.test(v) ? parseFloat(v) : null), numbers = options.filter((o) => numberOf(o) != null);
  if (numbers.length && options.every((o) => numbers.includes(o) || /^(?:auto|source|original|default)$/i.test(o[0]))) {
    const x = numberIn(text, time);
    return x == null ? null : least(numbers, (o) => Math.abs(numberOf(o) - x), numberOf)[0];
  }
  const want = shapeIn(text), shaped = want && listsShapes(options) ? shapedChoice(options, want, saved) : null;
  if (shaped != null) return shaped;
  const words = new Set(text.toLowerCase().split(/[^a-z0-9.:]+/)); // "720", "in 720p"
  const said = options.filter(([v]) => /\d/.test(v) && (words.has(v.toLowerCase()) || words.has(v.toLowerCase().replace(/p$/, ""))));
  return said.length === 1 ? said[0][0] : want?.pixels ? sizeStep(options, want.pixels) : null;
}

/* ---- the settings of a step ---- */

/** Options that have a port of their own, or that follow from what is wired in. In the table of image-options.mjs, such a name is something else. */
const NO_OPTION_WIRE = /^(?:task|duration|seconds|aspect_ratio|resolution|resolution_ratio|size|orientation|fps|frames_per_second|num_frames)$|^lora(?:_|$)/;

/** What a wire can put into an option of the model: its choices, a number, or on and off. null for a set, a free text and those above. */
function optionTakes({ entry, jobKey }, key) {
  const d = Object.hasOwn(entry.params, key) ? entry.params[key] : null;
  if (!d || typeof d !== "object" || d.hidden || (NO_OPTION_WIRE.test(key) && !d.more) || key === entry.pricing.multiplier_parameter || key === jobKey) return null;
  if (d.type === "number" || d.type === "integer") return { min: d.min, max: d.max, int: d.type === "integer" };
  if (d.type === "switch" || d.type === "boolean") return { onoff: true };
  const options = choicesOf(d);
  return options.length && /^(?:select|string|text)$/.test(d.type) ? { options, numeric: d.numeric } : null;
}

/** The texts that a wire can choose from at an option of the model. A number has none, and nothing about the inputs depends on one. */
export function optionChoices(port, kit) {
  const { options = [], onoff } = optionTakes(kit, optionKey(port)) ?? {};
  return onoff ? ["yes", "no"] : options.map(([value]) => value).filter(Boolean);
}

/**
 * Refuse a wire into an option of the model that no wire can fill, or that no model has. One that only other models have
 * is left out of the run, so that changing the model does not break the wire.
 */
export function checkOptionWire(port, kit) {
  const key = optionKey(port);
  if (!key || (Object.hasOwn(kit.entry.params, key) ? optionTakes(kit, key) : kit.elsewhere(key))) return;
  const label = (Object.hasOwn(kit.entry.params, key) && kit.entry.params[key]?.label) || key;
  throw refusal(`A wire can’t set “${label}” on this model. Remove that wire from the workflow.`);
}

/**
 * Refuse a wire from the yes or no of a step into a switch, before anything is paid. It brings the text that was judged,
 * and on the other answer the step does not run at all.
 */
export function checkSwitchWire(type, port, kit, fields) {
  const key = optionKey(port), d = key ? optionTakes(kit, key) : kit.settings(fields).find((own) => own.port === port);
  if (!d?.onoff || (key && !suitsStep(kit.entry.params[key], type))) return;
  const label = key ? kit.entry.params[key].label || key : d.label;
  throw refusal(`A yes or no only decides whether a step runs, so it can’t turn “${label}” on or off. Connect it to “run only if” instead.`);
}

/** The start of a long text for a message, never with half an emoji at its end. */
export const shortText = (text) => (text.length > 60 ? text.slice(0, 60).replace(/[\ud800-\udbff]$/, "") + "…" : text);

/** What stops the step when the text of a wire fits nothing. */
function misfit({ label, options = [], min, max, onoff }, text) {
  const says = (what) => refusal(`${String(label).replace(/^./u, (c) => c.toUpperCase())} got “${shortText(text)}” from its wire. Use ${what}.`);
  if (onoff) return says("yes or no");
  const values = options.map(([v]) => v).filter(Boolean), numbers = values.map(Number);
  const isRow = values.length > 8 && numbers.every((x, i) => Number.isFinite(x) && (!i || x - numbers[i - 1] === numbers[1] - numbers[0]));
  if (values.length && !isRow) return says(`one of these: ${values.slice(0, 24).join(", ")}${values.length > 24 ? " …" : ""}`);
  const [from, to] = isRow ? [numbers[0], numbers.at(-1)] : [jsNumber(min), jsNumber(max)];
  return says(from != null && to != null ? `one number from ${from} to ${to}` : "one number");
}

/** A number within the limits of a setting. */
function withinLimits(x, { min, max, int }) {
  const lo = jsNumber(min) ?? -Infinity, hi = jsNumber(max) ?? Infinity;
  return Math.min(hi, Math.max(lo, int ? Math.round(x) : x));
}

/** A text without the characters of `marks` around it, and without .,;! at its end. */
export function without(marks, text) {
  const after = `${marks}.,;!`;
  let from = 0, to = text.length;
  while (from < to && marks.includes(text[from])) from++;
  while (to > from && after.includes(text[to - 1])) to--;
  return text.slice(from, to);
}
export const MARKS = "\"'*_`";

const FROM_SOURCE = /^(?:auto|match|(?:match|same|same as|as)?[ _]?(?:the )?(?:source|input|input image|picture))$/i;

/**
 * The fields of a step with the texts of its setting wires put in. Throws `invalid-setting` for the first text that fits
 * nothing. A blank text clears the setting, but leaves a switch as it is. One for a setting that the model does not have is left out.
 * @param {string} type step type
 * @param {object} saved the fields without these wires, fitted to the model that runs
 * @param {Map<string, string>} texts port → text
 * @param {object|null} kit what the model takes, see settingKit
 */
export function fillWiredSettings(type, saved, texts, kit) {
  if (!texts.size) return saved;
  if (!kit) throw unread();
  const fields = { ...saved }, { entry } = kit, opts = { ...modelOpts({ fields }) };
  if (OPTION_STEPS.includes(type)) fields.modelOpts = opts; // filled in place, so that kit.settings sees each one
  const showWhenOf = (key) => (Object.hasOwn(entry.params, key) ? entry.params[key]?.showWhen : undefined);
  // The shape and size first, because other settings depend on them. Options that need another choice come last.
  const rank = (port) => (/^(?:size|aspect|resolution)$/.test(port) ? 0 : !optionKey(port) ? 1 : showWhenOf(optionKey(port)) ? 3 : 2);
  for (const port of [...texts.keys()].sort((a, b) => rank(a) - rank(b))) {
    checkOptionWire(port, kit);
    const key = optionKey(port), raw = texts.get(port).replace(/\s+/g, " ").trim(), text = without(MARKS, raw).trim(), settings = kit.settings(fields);
    const takes = key ? optionTakes(kit, key) : null;
    const own = !key ? settings.find((d) => d.port === port)
      : takes && takes.options?.length !== 1 && suitsStep(entry.params[key], type) && kit.applies(showWhenOf(key), fields) ? { port, label: entry.params[key].label || key, saved: opts[key], ...takes } : null;
    const fromSource = FROM_SOURCE.test(text);
    let d = own, step = null;
    // The shape goes by another name on some models: a wire names one, or the model was changed after the wire was drawn.
    // A size that lists steps such as 1k and 2k keeps the step that a text names, or the one nearest to its pixels.
    if (/^(?:size|aspect)$/.test(port) && !listsShapes(own?.options)
        && (!own || ((fromSource || shapeIn(text)) && namedChoice(text, own.options) == null))) {
      const other = settings.find((s) => /^(?:size|aspect|resolution)$/.test(s.port) && listsShapes(s.options) && !texts.has(s.port));
      if (other && (!own || !fromSource || other.match != null)) [d, step] = [other, own ? choiceFor(text, own) : null];
    }
    if (!d || d.locked) continue;
    if (holdsFile(raw)) throw misfit(d, raw); // a file is no text, but its base64 can hold a number or a shape by chance
    if (d.match != null && fromSource) {
      fields.matchSource = true;
      if (d.match) fields[d.port] = d.match;
      continue;
    }
    let value = "";
    if (d.onoff) {
      if (!text) continue;
      value = yesNo(text);
    } else if (text && d.options) {
      value = d.options.some(([v]) => v === raw) ? raw : choiceFor(text, d);
      if (value == null && (d.free || d.own?.(text))) value = text;
    } else if (text) {
      value = numberIn(text, d.time, d.percent);
      if (value != null) value = withinLimits(value, d);
    }
    if (value == null) throw misfit(d, raw);
    if (d.match != null && text) fields.matchSource = false;
    if (key && value === "") delete opts[key];
    else if (key) opts[key] = d.numeric ? Number(value) : value;
    else fields[d.port] = d.onoff ? value : String(value);
    if (d.port === "language") fields.languagePicked = value; // a wired language is a choice (audio-params.mjs)
    if (step != null) fields[port] = step;
  }
  // An option that does not apply beside the others that are now set stays out, as when they are picked by hand.
  const isIdle = (key) => !kit.applies(showWhenOf(key), fields);
  while (entry && Object.keys(opts).some(isIdle)) for (const key of Object.keys(opts).filter(isIdle)) delete opts[key];
  return fields;
}
