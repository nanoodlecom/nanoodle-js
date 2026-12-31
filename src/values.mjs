/**
 * How a field's value is read, in one place: text fields carry strings, number fields carry a
 * finite number or nothing. Inspection, overrides, wires and runners all go through here.
 */
import { normalizeTimeoutMs } from "./deadline.mjs";
import { coerceDocument } from "./documents.mjs";
import { NanoodleError } from "./errors.mjs";
import { ASSET_STEPS, GAME_NETWORK_STEPS, INPUT_SPECS, MOTION_FILMS, SETTING_SPECS } from "./io-specs.mjs";
import { designTarget, targetProblem as designTargetProblem } from "./atelier/settings.mjs";
import { safeJson } from "./json-depth.mjs";
import { coerceMediaInput } from "./media.mjs";

export const MEDIA_INPUT_KINDS = new Set(["image", "audio", "video", "model3d", "document", "inpaint"]);
const TEXT_KINDS = new Set(["textarea", "text", "model", "choice"]);

// Text the runners read that is not listed as an input or a setting.
const UNLISTED_TEXT = { choice: ["options", "selected"], split: ["names"], edit: ["negativePrompt"], inpaint: ["prompt", "negativePrompt"], endpoint: ["system"],
  upload: ["url"], aupload: ["url"], vupload: ["url"] };

const BOOLEAN_WORDS = new Map([
  ["true", "true"], ["1", "true"], ["yes", "true"], ["on", "true"],
  ["false", "false"], ["0", "false"], ["no", "false"], ["off", "false"],
]);

/** The words a yes/no setting or a closed list knows: a lookup from lower case to the spelling the steps compare. */
function wordsOf({ kind, options, open }) {
  if (kind === "boolean") return BOOLEAN_WORDS;
  return kind === "select" && options && !open ? new Map(options.map((o) => [o.toLowerCase(), o])) : null;
}

/** A word in the spelling the steps compare. Blank is not set, and what fits nothing stays as it is. */
function knownWord(words, value) {
  if (value == null || isObject(value)) return value;
  const word = String(value).trim().toLowerCase();
  return word === "" ? undefined : words.get(word) ?? value;
}

/** type → Map(field → "text" | "number" | "color" | the words it knows). Other kinds keep whatever the graph stores. */
const FIELD_KINDS = new Map();
for (const type of new Set([...Object.keys(INPUT_SPECS), ...Object.keys(SETTING_SPECS), ...Object.keys(UNLISTED_TEXT)])) {
  if (MOTION_FILMS.includes(type) || GAME_NETWORK_STEPS.includes(type) || type === "transitionvideo") continue; // These steps validate what was saved.
  const kinds = new Map((UNLISTED_TEXT[type] || []).map((field) => [field, "text"]));
  for (const spec of [...(INPUT_SPECS[type] || []), ...(SETTING_SPECS[type] || [])]) {
    const { f, kind } = spec, words = wordsOf(spec);
    if (TEXT_KINDS.has(kind)) kinds.set(f, "text");
    else if (kind === "number" || kind === "color") kinds.set(f, kind);
    // A gate stops everything below it, so only true and "true" switch it on.
    else if (words && !(type === "decide" && f === "gate")) kinds.set(f, words);
  }
  FIELD_KINDS.set(type, kinds);
}

// The target determines which plan a paid edit will change. Only a missing field can use the default.
const targetWords = FIELD_KINDS.get("motiondirector").get("target");
const targetProblem = "Choose Animate 2D, Particle morph or Ink transition.";
const targetWord = (value) => typeof value === "string" ? targetWords.get(value.trim().toLowerCase()) : undefined;

export function directorTarget(value = "animate2d", nodeId) {
  const target = targetWord(value);
  if (!target) throw new NanoodleError(nodeId == null ? targetProblem : `${targetProblem} (node ${nodeId})`, { code: "invalid-setting", nodeId });
  return target;
}

const isObject = (value) => value !== null && typeof value === "object" && !(value instanceof String);
const describe = (value) => (Array.isArray(value) ? "an array" : "an object");

/** A scalar in JavaScript spelling (0 → "0", true → "true"). Missing stays missing, objects pass through. */
export function scalarText(value) {
  return value == null || typeof value === "string" || isObject(value) ? value : String(value);
}

/** A number in JavaScript syntax, trimmed and finite, else null. Blank text is not zero. */
export function jsNumber(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** A color as #rrggbb, or null. The # may be missing, so 336699 may have been saved as a number. */
function hexColor(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const digits = /^#?([0-9a-f]{6})$/i.exec(String(value).trim());
  return digits && "#" + digits[1].toLowerCase();
}

/** How each kind that not every text can be is read (null: it can't), and what messages call it. */
const READERS = { number: [jsNumber, "a number"], color: [hexColor, "a color such as #efe6d2"] };

/** A stored count, rounded down, or `fallback` when it is not a number. */
export function wholeNumber(value, fallback) {
  const n = jsNumber(value);
  return n == null ? fallback : Math.trunc(n);
}

/** The options of a Choice node, one per line. */
export function choiceOptions(fields) {
  return typeof fields?.options === "object" ? [] : String(fields?.options || "").split("\n").map((s) => s.trim()).filter(Boolean);
}

/**
 * Bring a node's stored fields to the types its runner expects, in place. A stored number or color
 * that does not parse counts as unset, as does a blank yes/no or choice. A list or object where text
 * belongs has no single meaning, so it is refused. Fields in `wired` are left alone: their value is decided upstream.
 */
export function normalizeFields(node, fields, wired) {
  if (node.type === "artdirector") fields.target = designTarget(fields.target, node.id);
  if (node.type === "motiondirector" && fields.target !== undefined) fields.target = directorTarget(fields.target, node.id);
  const kinds = FIELD_KINDS.get(node.type);
  if (!kinds) return;
  for (const [field, kind] of kinds) {
    const value = fields[field];
    if (value === undefined || wired?.has(field)) continue;
    if (kind === "text" && isObject(value)) {
      throw new NanoodleError(`node ${node.id}: fields.${field} expects text — got ${describe(value)}`,
        { code: "invalid-input", nodeId: node.id });
    }
    const read = fieldValue(node, field, value);
    // A malformed repair count must not turn a single edit into several paid calls.
    if (ASSET_STEPS.includes(node.type) && kind === "number" && read == null && (isObject(value) || String(value ?? "").trim())) {
      const title = { spellforge: "Spell Forge", livingworlds: "Living Worlds" }[node.type];
      throw new NanoodleError("node " + node.id + ": " + title + " needs a number for " + field + ".", { code: "invalid-setting", nodeId: node.id });
    }
    if (node.type === "lipsync3d" && kind === "number" && read == null && (isObject(value) || String(value ?? "").trim()))
      throw new NanoodleError("node " + node.id + ": Lip Sync 3D needs a number for " + field + ".", { code: "invalid-setting", nodeId: node.id });
    if (node.type === "animated" && kind === "number" && read == null && (isObject(value) || String(value ?? "").trim()))
      throw new NanoodleError("node " + node.id + ": Animated needs a number for " + field + ".", { code: "invalid-setting", nodeId: node.id });
    if (node.type === "moveset" && kind === "number" && read == null && (isObject(value) || String(value ?? "").trim()))
      throw new NanoodleError("node " + node.id + ": Moveset needs a number for " + field + ".", { code: "invalid-setting", nodeId: node.id });
    if (read == null && kind !== "text") delete fields[field];
    else fields[field] = read;
  }
}

/**
 * A stored value whose wire brought nothing, as it would have been read without the wire: with the
 * default of an input when it is unset. The run is under way, so what cannot be read counts as unset
 * instead of stopping it.
 */
export function storedFieldValue(node, field, value, { defaults = true } = {}) {
  const read = fieldValue(node, field, value);
  if (!defaults || (read != null && read !== "")) return read;
  const { def } = INPUT_SPECS[node.type]?.find(({ f }) => f === field) ?? {};
  return def != null && String(def) !== "" ? def : read;
}

/** A stored value as the step will read it. What cannot be read counts as unset. */
export function fieldValue(node, field, value = node.fields?.[field]) {
  if (node.type === "motiondirector" && field === "target") return targetWord(value) ?? value;
  if (field === "timeoutMs") {
    try { normalizeTimeoutMs(value, field); return value; } catch { return undefined; }
  }
  const kind = FIELD_KINDS.get(node.type)?.get(field);
  if (READERS[kind]) return READERS[kind][0](value) ?? undefined;
  if (kind === "text") return isObject(value) ? undefined : scalarText(value);
  return kind ? knownWord(kind, value) : value;
}

const jsonText = (fits) => (text) => {
  try {
    const value = safeJson(text);
    return fits(value) ? value : null;
  } catch { return null; }
};

/** Fields that hold a list or an object. By wire they arrive as JSON text. */
const WIRED_JSON = {
  modelOpts: [jsonText((value) => isObject(value) && !Array.isArray(value)), "a JSON object"],
  loras: [jsonText(Array.isArray), "a JSON list"],
};

/**
 * A value arriving on a wire that overrides `field`. Unlike a stored value, a number, a color or JSON
 * that does not parse is an error: something upstream produced it, and dropping it would bill for another setting.
 */
export function wiredFieldValue(node, field, value) {
  const kind = FIELD_KINDS.get(node.type)?.get(field), reader = READERS[kind] ?? WIRED_JSON[field];
  if (!kind && !reader) return value;
  const text = wiredText(value);
  if (kind === "text") return text;
  if (text.trim() === "") return undefined;
  if (!reader) return knownWord(kind, text);
  const [read, what] = reader, result = read(text);
  if (result == null) {
    throw new NanoodleError(`${field} expects ${what} — got ${JSON.stringify(text.slice(0, 60))}`, { code: "invalid-setting" });
  }
  return result;
}

/** Can a text on a wire into this field be one that the step cannot use? The last three are read elsewhere. For an endpoint a url can be the path alone. */
export const mayMisread = (type, field) => !!(READERS[FIELD_KINDS.get(type)?.get(field)] || WIRED_JSON[field]) || ["extraJson", "timeoutMs"].includes(field) || (field === "url" && type !== "endpoint");

/** Text ports carry strings, so an object such as a Decide's `decision` arrives as compact JSON. */
export function wiredText(value) {
  return isObject(value) ? JSON.stringify(value) : String(value);
}

/** A yes/no value from the graph as true or false, or null when it is neither. */
export function yesNo(value) {
  const word = knownWord(BOOLEAN_WORDS, value);
  return word === "true" ? true : word === "false" ? false : null;
}

/** The option a Choice step passes on. */
export function chosenOption(fields) {
  const options = choiceOptions(fields), selected = String(fields.selected ?? "");
  return options.includes(selected) ? selected : options[0];
}

/* ---- values supplied by the caller ---- */

/**
 * Why a setting override can't run as given, or null. Only what is knowable offline:
 * a number or color that doesn't parse, a number outside its limits, a flag that isn't yes/no, and a value outside a closed
 * option list. Model ids and model-dependent lists (sizes, durations) are left to the
 * provider. A saved value is usually accepted. A director must still choose a valid animation.
 */
export function settingValueProblem(entry, value, node) {
  if (node?.type === "artdirector" && entry.field === "target") {
    if (typeof value !== "string" || !ASSET_STEPS.includes(value.trim().toLowerCase())) return 'setting "' + entry.key + '": ' + designTargetProblem;
    return null;
  }
  if (node?.type === "motiondirector" && entry.field === "target") return targetWord(value) ? null : `setting "${entry.key}": ${targetProblem}`;
  if (value == null) return null;
  if (isObject(value)) return `setting "${entry.key}" expects a scalar — got ${describe(value)}`;
  const s = String(value).trim(), stored = node?.fields?.[entry.field];
  if (s === "" || (!isObject(stored) && s === String(stored ?? "").trim())) return null;
  const shown = JSON.stringify(String(value));
  if (READERS[entry.kind]?.[0](s) === null) {
    return `setting "${entry.key}" expects ${READERS[entry.kind][1]} — got ${shown}`;
  }
  if (entry.kind === "number" && (jsNumber(s) < entry.min || jsNumber(s) > entry.max)) {
    return `setting "${entry.key}" expects ${jsNumber(s) < entry.min ? `at least ${entry.min}` : `at most ${entry.max}`} — got ${shown}`;
  }
  if (entry.kind === "boolean" && !BOOLEAN_WORDS.has(s.toLowerCase())) {
    return `setting "${entry.key}" expects true or false — got ${shown}`;
  }
  if (entry.kind === "select" && wordsOf(entry)?.has(s.toLowerCase()) === false) {
    return `setting "${entry.key}" expects one of ${entry.options.join(", ")} — got ${shown}`;
  }
  return null;
}

/** An override in the form the graph stores it. Check it with settingValueProblem first. */
export function coerceSetting(entry, value) {
  if (value == null) return value;
  const s = String(value), words = wordsOf(entry);
  if (entry.kind === "color") return hexColor(s) ?? s;
  return s.trim() !== "" && words ? knownWord(words, s) : s;
}

/** A supplied input in the form the graph stores it. */
export function coerceInput(entry, value, mediaOpts) {
  if (MEDIA_INPUT_KINDS.has(entry.kind)) {
    // Blank is no file: an optional input runs without one, a required one keeps the saved file.
    if (value == null || (typeof value === "string" && value.trim() === "")) return "";
    if (entry.kind === "document") return coerceDocument(value, `input "${entry.key}"`);
    // Images may shrink before sending. A model can stay local in Slice 3D
    // even when another branch uses NanoGPT. The client caps actual POST bodies.
    const localOrResizable = entry.kind === "model3d" || entry.kind === "image";
    return coerceMediaInput(value, `input "${entry.key}"`, localOrResizable ? { ...mediaOpts, enforceInlineMax: false } : mediaOpts);
  }
  if (entry.kind === "choice") {
    const v = String(value);
    if (entry.options?.length && !entry.options.includes(v)) {
      throw new NanoodleError(`input "${entry.key}": "${v}" is not one of the choices (${(entry.options || []).join(", ")})`, { code: "invalid-input" });
    }
    return v;
  }
  if (isObject(value)) {
    throw new NanoodleError(`input "${entry.key}" expects text — got ${describe(value)}`, { code: "invalid-input" });
  }
  return value == null ? value : String(value);
}
