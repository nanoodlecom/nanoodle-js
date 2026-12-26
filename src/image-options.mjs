import { MORE } from "./more-image-settings.mjs";
import { ownMask } from "./own-mask.mjs";
import { jsNumber } from "./values.mjs";

// Model knobs may tune generation, but cannot replace node-owned request fields
// or smuggle routing/authentication settings into an image request.
export function imageModelOpts(opts) {
  const out = {};
  if (!opts || typeof opts !== "object" || Array.isArray(opts)) return out;
  for (const [key, value] of Object.entries(opts)) {
    if (/^(?:model|prompt|size|n|responseformat|image|images|imageurl|imagedataurl|mask|maskurl|maskdataurl|key|apikey|xapikey|token|accesstoken|authorization|auth|headers|url|endpoint|baseurl|method|body|credentials|proxy|runid|requestid|isapirequest|paymentsource|paymentid|tojson|proto|prototype|constructor)$/i.test(key.replace(/[_-]/g, ""))) continue;
    out[key] = value;
  }
  return out;
}

/* ---------- the settings of a model ---------- */

/** Not a setting of modelOpts: what the step has a field for, and limits. */
const NO_OPTION = new RegExp("^(?:resolutions|aspect_ratio|image_size|seed|loras|markup|negative_prompt|num_inference_steps|guidance_scale|enable_prompt_expansion)$"
  + "|^(?:max|min|fixed|target|exact|quote|input|optional|prompt)_|_(?:algorithms|dimensions|constraints)$");

const labelOf = (key) => (key[0].toUpperCase() + key.slice(1)).replaceAll("_", " ");

/**
 * The settings that an image model declares in its supported_parameters, in the form that video models have: name →
 * { type, label, options, min, max, default, showWhen }. `showWhen`: the other choices that one needs, "size" being the
 * step's own. `hidden`: the editor does not offer it. Each of its values comes with inputs and prices of its own.
 */
function declaredOptions(parameters) {
  const listed = Object.entries(parameters || {}).filter(([, d]) => d != null && typeof d === "object");
  const texts = (list) => (Array.isArray(list) ? list.filter((v) => typeof v === "string" && v) : []);
  const range = (name, d, showWhen) => {
    const min = d.min ?? d.minimum, max = d.max ?? d.maximum;
    if (typeof min !== "number" || typeof max !== "number" || max <= min) return;
    out[name] = { type: d.type === "integer" ? "integer" : "number", label: labelOf(name), min, max, default: d.default, showWhen };
  };
  const out = {};
  for (const [name, d] of listed) {
    if (NO_OPTION.test(name)) continue;
    const label = labelOf(name), values = [d, d.values, d.options].map(texts).find((list) => list.length);
    // Without a default there is one more choice: a blank leaves it to the model.
    if (values) out[name] = { type: "select", label, options: (values.length > 1 && d.default == null ? ["", ...values] : values).map((value) => ({ value })), default: d.default, hidden: !!d.settings };
    else if (d.type === "boolean" || d.type === "string") out[name] = { type: d.type === "boolean" ? "boolean" : "text", label, default: d.default };
    else range(name, d);
  }
  const sizes = texts(parameters?.resolutions);
  const choiceWith = (value) => (sizes.includes(value) ? "size" : Object.keys(out).find((name) => out[name].options?.some((o) => o.value === value)));
  for (const [name, d] of listed) {
    if (Array.isArray(d)) continue;
    const only = [d.applies_to || d.formats || []].flat(), on = only.length && choiceWith(only[0]);
    if (on && out[name]) out[name].showWhen = { [on]: only };
    // One value of a choice can have settings of its own: "gif" holds those of that output_format.
    const owner = !out[name] && choiceWith(name);
    if (owner) for (const [key, r] of Object.entries(d)) if (r && typeof r === "object") range(key, r, { [owner]: [name] });
  }
  return out;
}

const ROWS = new Map(Object.entries(MORE.settings).flatMap(([row, ids]) => ids.split(" ").map((id) => [id, row])));
const read = new Map();

/**
 * The settings of a model that the catalog leaves out, in the same form. How a row of the table is written: SPEC-engine.md.
 * `more`: it comes from the table. `numeric`: its choices are numbers. `scope`: "+" only for a step that gets a picture,
 * "-" only for one that gets none. `cost`: value → what it does to the listed price, see optionCost.
 */
function moreOptions(id) {
  if (!ROWS.has(id)) return {};
  if (!read.has(id)) read.set(id, Object.fromEntries(ROWS.get(id).split(";").map(readOption)));
  return read.get(id);
}

function readOption(text) {
  const [, scope, key, takes, when, cost] = /^([+-]?)(\w+)=([^?$]*)((?:\?[^?$]+)*)(\$.*)?$/.exec(text);
  const label = MORE.names[key] ?? labelOf(key.replace(/([a-z])([A-Z])/g, "$1 $2"));
  const range = /^(-?[\d.]+)\.\.(-?[\d.]+)(?:\/([\d.]+))?(?:@(-?[\d.]+))?$/.exec(takes), pairs = when.split("?").filter(Boolean).map((pair) => pair.split("="));
  const d = { label, more: true, scope, showWhen: pairs.length ? Object.fromEntries(pairs.map(([on, values]) => [on, values.split("|")])) : undefined };
  if (/^(?:on|off)$/.test(takes)) Object.assign(d, { type: "boolean", default: takes === "on" });
  else if (range) {
    const [min, max, step = 1, usual] = range.slice(1).map((x) => (x === undefined ? x : Number(x)));
    Object.assign(d, { type: step % 1 ? "number" : "integer", min, max, default: usual });
  } else if (takes === "text") d.type = "text";
  else {
    const values = takes.replace("#", "").split("|"), usual = (values.find((v) => v.startsWith("*")) ?? values[0]).replace("*", "");
    Object.assign(d, { type: "select", numeric: takes.startsWith("#"), options: values.map((v) => ({ value: v.replace("*", "") })), default: usual || undefined });
  }
  if (cost) d.cost = Object.fromEntries(cost.slice(1).split(",").filter(Boolean).map((part) => {
    const [, value, by, x, more] = /^([^*+~]+)(?:([*+])([\d.]+))?(~?)$/.exec(part);
    return [value, { times: by === "*" ? Number(x) : 1, plus: by === "+" ? Number(x) : 0, more: !!more }];
  }));
  return [key, d];
}

/** All settings of the model of a catalog row. What the row declares wins, but a plain number there is a limit and no setting. `noMask`: not for Inpaint. */
export function rowOptions({ id, supported_parameters: declared }) {
  const out = declaredOptions(declared);
  for (const [name, d] of Object.entries(moreOptions(id))) {
    if (!Object.hasOwn(out, name) && declared?.[name] !== true && (declared?.[name] == null || typeof declared[name] !== "object")) out[name] = d;
  }
  for (const name of ownMask(id)?.without ?? []) if (Object.hasOwn(out, name)) out[name] = { ...out[name], noMask: true };
  return out;
}

/** Can a step of this type use the setting? */
export const suitsStep = ({ scope, noMask }, type) => (!scope || (scope === "+") === (type !== "image")) && !(noMask && type === "inpaint");

/** The value as this setting takes it, or undefined when it does not. */
function valueFor(d, value) {
  if (d.options) {
    const listed = d.options.find((o) => o.value === String(value))?.value;
    return d.numeric && listed !== undefined ? Number(listed) : listed;
  }
  if (d.min == null) return value;
  const x = jsNumber(value);
  return x != null && x >= d.min && x <= d.max && (d.type !== "integer" || Number.isInteger(x)) ? x : undefined;
}

/** The settings saved for one model, cut to what another has: its names, its values in its own type, and what the other choices allow. */
export function fitOptions(opts, declared, size) {
  const out = {};
  for (const [name, saved] of Object.entries(opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {})) {
    const value = Object.hasOwn(declared, name) ? valueFor(declared[name], saved) : undefined;
    if (value !== undefined) out[name] = value;
  }
  for (const name of Object.keys(out)) for (const [on, values] of Object.entries(declared[name].showWhen ?? {})) {
    const now = on === "size" ? size : out[on] ?? declared[on]?.default;
    if (!values.some((v) => String(v) === String(now))) delete out[name];
  }
  return out;
}

/**
 * What the settings of a model that the catalog leaves out do to its listed price: { times, plus, more, known }. The price is
 * multiplied first. `more`: it can be more than that. `known`: the settings that this answers for.
 */
export function optionCost(id, opts) {
  const all = { times: 1, plus: 0, more: false, known: [] };
  for (const [name, d] of Object.entries(moreOptions(id))) {
    if (opts?.[name] == null || opts[name] === "") continue;
    const value = d.type === "boolean" ? String(opts[name]) === "true" : valueFor(d, opts[name]);
    if (value !== undefined || d.cost) all.known.push(name);
    if (!d.cost) continue;
    if (value === undefined) { all.more = true; continue; }
    const at = (v) => (d.options ? d.options.findIndex((o) => o.value === String(v)) : Number(v));
    const { times, plus, more } = (Object.hasOwn(d.cost, value) && d.cost[value]) || { times: 1, plus: 0, more: !Object.keys(d.cost).length && at(value) > at(d.default) };
    all.times *= times;
    all.plus += plus;
    all.more ||= more;
  }
  return all;
}
