import { UNDECLARED_IMAGE_OPTIONS } from "./model-rules.mjs";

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

/* ---------- the settings that a model declares ---------- */

/** Not a setting of modelOpts: what the step has a field for, and limits. */
const NO_OPTION = new RegExp("^(?:resolutions|aspect_ratio|image_size|seed|loras|markup|negative_prompt|num_inference_steps|guidance_scale|enable_prompt_expansion)$"
  + "|^(?:max|min|fixed|target|exact|quote|input|optional|prompt)_|_(?:algorithms|dimensions|constraints)$");

/**
 * The settings that an image model declares in its supported_parameters: name → { values } (a list of
 * texts), { min, max }, { onoff: true } or {} (anything goes), with the default. `only` is the other choice that one needs:
 * its name ("size" is the step's own) and the values that will do. `hidden`: the editor does not offer it. Each of
 * its values comes with inputs and prices of its own.
 */
function declaredOptions(parameters) {
  const listed = Object.entries(parameters || {}).filter(([, d]) => d != null && typeof d === "object");
  const texts = (list) => (Array.isArray(list) ? list.filter((v) => typeof v === "string" && v) : []);
  const range = (d) => {
    const min = d.min ?? d.minimum, max = d.max ?? d.maximum;
    return typeof min === "number" && typeof max === "number" && max > min ? { min, max, int: d.type === "integer", default: d.default } : null;
  };
  const out = {};
  for (const [name, d] of listed) {
    if (NO_OPTION.test(name)) continue;
    const values = [d, d.values, d.options].map(texts).find((list) => list.length);
    // Without a default there is one more choice: a blank leaves it to the model.
    if (values) out[name] = { values: values.length > 1 && d.default == null ? ["", ...values] : values, default: d.default, hidden: !!d.settings };
    else if (d.type === "boolean" || d.type === "string") out[name] = { onoff: d.type === "boolean", default: d.default };
    else if (range(d)) out[name] = range(d);
  }
  const sizes = texts(parameters?.resolutions);
  const choiceWith = (value) => (sizes.includes(value) ? "size" : Object.keys(out).find((name) => out[name].values?.includes(value)));
  for (const [name, d] of listed) {
    if (Array.isArray(d)) continue;
    const only = [d.applies_to || d.formats || []].flat(), on = only.length && choiceWith(only[0]);
    if (on && out[name]) out[name].only = [on, only];
    // One value of a choice can have settings of its own: "gif" holds those of that output_format.
    const owner = !out[name] && choiceWith(name);
    if (owner) for (const [key, r] of Object.entries(d)) if (r && typeof r === "object" && range(r)) out[key] = { ...range(r), only: [owner, [name]] };
  }
  return out;
}

/** The same for a catalog row, with the settings of its model that the catalog leaves out. */
export function rowOptions({ id, supported_parameters: declared }) {
  return declaredOptions({ ...UNDECLARED_IMAGE_OPTIONS.find(([ids]) => ids.test(id))?.[1], ...declared });
}

/** The settings saved for one model, cut to what another declares: its names, its values, and what the other choices allow. */
export function fitOptions(opts, declared, size) {
  const out = {};
  for (const [name, value] of Object.entries(opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {})) {
    const d = Object.hasOwn(declared, name) && declared[name];
    if (!d) continue;
    if (d.values ? d.values.some((v) => v === String(value)) : d.min == null || (Number(value) >= d.min && Number(value) <= d.max)) out[name] = value;
  }
  for (const name of Object.keys(out)) {
    const [on, values] = declared[name].only ?? [];
    if (!on) continue;
    const now = on === "size" ? size : out[on] ?? declared[on].default;
    if (!values.some((v) => String(v) === String(now))) delete out[name];
  }
  return out;
}
