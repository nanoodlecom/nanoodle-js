/**
 * How a field's value is read, in one place: text fields carry strings, number fields carry a
 * finite number or nothing. Inspection, overrides, wires and runners all go through here.
 */
import { normalizeTimeoutMs } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { INPUT_SPECS, SETTING_SPECS } from "./io-specs.mjs";
import { coerceMediaInput } from "./media.mjs";

export const MEDIA_INPUT_KINDS = new Set(["image", "audio", "video", "model3d", "inpaint"]);
const TEXT_KINDS = new Set(["textarea", "text", "model", "choice"]);

// Text the runners read that is not listed as an input or a setting.
const UNLISTED_TEXT = { choice: ["options", "selected"], inpaint: ["prompt"], endpoint: ["system"] };

/** type → Map(field → "text" | "number" | "color"). Other kinds keep whatever the graph stores. */
const FIELD_KINDS = new Map();
for (const type of new Set([...Object.keys(INPUT_SPECS), ...Object.keys(SETTING_SPECS), ...Object.keys(UNLISTED_TEXT)])) {
  const kinds = new Map((UNLISTED_TEXT[type] || []).map((field) => [field, "text"]));
  for (const { f, kind } of [...(INPUT_SPECS[type] || []), ...(SETTING_SPECS[type] || [])]) {
    if (TEXT_KINDS.has(kind)) kinds.set(f, "text");
    else if (kind === "number" || kind === "color") kinds.set(f, kind);
  }
  FIELD_KINDS.set(type, kinds);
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
  return String(fields?.options || "").split("\n").map((s) => s.trim()).filter(Boolean);
}

/**
 * Bring a node's stored fields to the types its runner expects, in place. A stored number or color
 * that does not parse counts as unset. A list or object where text belongs has no single meaning, so
 * it is refused. Fields in `wired` are left alone: their value is decided upstream.
 */
export function normalizeFields(node, fields, wired) {
  const kinds = FIELD_KINDS.get(node.type);
  if (!kinds) return;
  for (const [field, kind] of kinds) {
    const value = fields[field];
    if (value === undefined || wired?.has(field)) continue;
    if (READERS[kind]) {
      const read = READERS[kind][0](value);
      if (read == null) delete fields[field];
      else fields[field] = read;
    } else if (isObject(value)) {
      throw new NanoodleError(`node ${node.id}: fields.${field} expects text — got ${describe(value)}`,
        { code: "invalid-input", nodeId: node.id });
    } else {
      fields[field] = scalarText(value);
    }
  }
}

/**
 * A stored value whose wire brought nothing, as it would have been read without the wire: with the
 * default of an input when it is unset. The run is under way, so what cannot be read counts as unset
 * instead of stopping it.
 */
export function storedFieldValue(node, field, value, { defaults = true } = {}) {
  const read = readableValue(node, field, value);
  if (!defaults || (read != null && read !== "")) return read;
  const { def } = INPUT_SPECS[node.type]?.find(({ f }) => f === field) ?? {};
  return def != null && String(def) !== "" ? def : read;
}

function readableValue(node, field, value) {
  if (field === "timeoutMs") {
    try { normalizeTimeoutMs(value, field); return value; } catch { return undefined; }
  }
  const kind = FIELD_KINDS.get(node.type)?.get(field);
  if (READERS[kind]) return READERS[kind][0](value) ?? undefined;
  if (kind === "text") return isObject(value) ? undefined : scalarText(value);
  return value;
}

/**
 * A value arriving on a wire that overrides `field`. Unlike a stored value, a number or color that
 * does not parse is an error: something upstream produced it, and dropping it would bill for another setting.
 */
export function wiredFieldValue(node, field, value) {
  const kind = FIELD_KINDS.get(node.type)?.get(field);
  if (!kind) return value;
  const text = wiredText(value);
  if (kind === "text" || text.trim() === "") return kind === "text" ? text : undefined;
  const [read, what] = READERS[kind], result = read(text);
  if (result == null) {
    throw new NanoodleError(`${field} expects ${what} — got ${JSON.stringify(text.slice(0, 60))}`, { code: "invalid-setting" });
  }
  return result;
}

/** Text ports carry strings, so an object such as a Decide's `decision` arrives as compact JSON. */
export function wiredText(value) {
  return isObject(value) ? JSON.stringify(value) : String(value);
}

/* ---- values supplied by the caller ---- */

const BOOLEAN_WORDS = new Map([
  ["true", "true"], ["1", "true"], ["yes", "true"], ["on", "true"],
  ["false", "false"], ["0", "false"], ["no", "false"], ["off", "false"],
]);

/** A saved, wired or supplied yes/no value as true or false, or null when it is neither. */
export function yesNo(value) {
  const word = BOOLEAN_WORDS.get(String(value ?? "").trim().toLowerCase());
  return word == null ? null : word === "true";
}

/**
 * Why a setting override can't run as given, or null. Only what is knowable offline:
 * a number or color that doesn't parse, a number outside its limits, a flag that isn't yes/no, and a value outside a closed
 * option list. Model ids and model-dependent lists (sizes, durations) are left to the
 * provider. The value the graph already stores is always accepted.
 */
export function settingValueProblem(entry, value, node) {
  if (value == null) return null;
  if (isObject(value)) return `setting "${entry.key}" expects a scalar — got ${describe(value)}`;
  const s = String(value).trim();
  if (s === "" || s === String(node?.fields?.[entry.field] ?? "").trim()) return null;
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
  if (entry.kind === "select" && entry.options && !entry.open
      && !entry.options.some((o) => o.toLowerCase() === s.toLowerCase())) {
    return `setting "${entry.key}" expects one of ${entry.options.join(", ")} — got ${shown}`;
  }
  return null;
}

/** An override in the form the graph stores it. Check it with settingValueProblem first. */
export function coerceSetting(entry, value) {
  if (value == null) return value;
  const s = String(value);
  if (s.trim() === "") return s;
  // Runners read a flag as true only when it is true or "true".
  if (entry.kind === "boolean") return BOOLEAN_WORDS.get(s.trim().toLowerCase()) ?? s;
  // A closed select matches its options without regard to case ("json" → "JSON").
  if (entry.kind === "select" && entry.options && !entry.open) {
    return entry.options.find((o) => o.toLowerCase() === s.trim().toLowerCase()) ?? s;
  }
  return s;
}

/** A supplied input in the form the graph stores it. */
export function coerceInput(entry, value, mediaOpts) {
  if (MEDIA_INPUT_KINDS.has(entry.kind)) {
    // Blank is no file: an optional input runs without one, a required one keeps the saved file.
    if (value == null || (typeof value === "string" && value.trim() === "")) return "";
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
