/**
 * A wire can name another model than the one whose settings are saved in the step. What was saved for that
 * one and means nothing to the new one is left out for the run. The rest is fitted as always
 * (model-settings.mjs). A model that the catalog does not list keeps everything.
 */
import { catItem, MODEL_KINDS, modelId, modelOpts } from "./catalog.mjs";
import { fitOptions, rowOptions } from "./image-options.mjs";
import { TEMPERATURE_LOCKED_RE } from "./model-rules.mjs";
import { chatSettings, choicesOf, fromList, shapeField } from "./model-settings.mjs";
import { isAutomatic } from "./source-shape.mjs";
import { isUnset } from "./unset.mjs";
import { isOtherTalk, paramsOf, showWhenOK, withNamedSwitch } from "./video-jobs.mjs";
import { videoEntry, videoLostMode, videoModeOK } from "./video-reference.mjs";

/**
 * The fields for the model that a wire named: { fields, notSent }, where notSent is as in model-settings.mjs.
 * @param {object} saved the fields before any wire replaced one
 * @param {Set<string>} wired the ports that a wire brought something to
 */
export function fitWiredModel({ type }, fields, { catalog, saved, wired }) {
  const kind = MODEL_KINDS[type], rowOf = (own) => catItem(catalog, kind, modelId({ fields: own })), row = rowOf(fields);
  if (!row || modelId({ fields }) === modelId({ fields: saved })) return { fields, notSent: [] };
  if (type === "llm") return forChat(fields, row);
  if (kind === "image") return { fields: forPictures(type, fields, row, { savedRow: rowOf(saved), wired }), notSent: [] };
  const entry = kind === "video" ? videoEntry(catalog, row.id) : kind === "model3d" ? { params: paramsOf(row), defaults: row.supported_parameters?.defaults ?? {} } : null;
  return { fields: entry && !wired.has("modelOpts") ? { ...fields, modelOpts: forEntry(type, modelOpts({ fields }), entry, kind === "video") } : fields, notSent: [] };
}

/** An effort that the model does not list is left to the model. */
function forChat(fields, row) {
  const { notSent } = chatSettings({ fields }, row), fitted = { ...fields };
  if (notSent.length) delete fitted.reasoningEffort;
  if (row.capabilities && !row.capabilities.reasoning) delete fitted.showThinking;
  if (TEMPERATURE_LOCKED_RE.test(row.id)) delete fitted.temperature;
  return { fields: fitted, notSent: notSent.map((entry) => ({ ...entry, used: null })) };
}

/** The settings in modelOpts were chosen for the saved model, and so was the shape. */
function forPictures(type, fields, row, { savedRow, wired }) {
  const fitted = { ...fields }, opts = modelOpts({ fields });
  // An older graph keeps its shape among the settings. To a few models that is a setting of its own.
  if (!(savedRow && Object.hasOwn(rowOptions(savedRow), "aspect_ratio")) && isUnset(fields.aspect) && !isUnset(opts.aspect_ratio)) fitted.aspect = opts.aspect_ratio;
  if (!wired.has("modelOpts")) fitted.modelOpts = fitOptions(opts, rowOptions(row), fields.size);
  // A shape that is left to the saved model is a wish: the next model may name it differently.
  const chosen = savedRow && shapeField({ type, fields }, savedRow);
  if (type !== "image" && fields.matchSource !== false && isAutomatic(fields[chosen])) fitted.matchSource = true;
  return fitted;
}

/**
 * The options that the new model describes too, each with one of its values. One that needs another choice goes with that
 * choice. A job that this video step cannot do is no value, but one that another step does stays, and stops the run.
 */
function forEntry(type, saved, entry, clips) {
  const opts = {};
  for (const [key, value] of Object.entries(clips ? withNamedSwitch(entry, saved) : saved)) {
    const d = Object.hasOwn(entry.params, key) ? entry.params[key] : null;
    if (!d || typeof d !== "object" || value == null || value === "" || (clips && isOtherTalk(entry, key, value))) continue;
    // Several of a list, such as the file types of a 3D model.
    const several = d.type === "multiselect" ? choicesOf(d).map(([v]) => v) : d.type === "array" ? d.items?.enum : null;
    if (Array.isArray(several)) {
      const kept = Array.isArray(value) ? value.filter((v) => several.includes(v)) : [];
      if (kept.length) opts[key] = kept;
      continue;
    }
    const listed = /^(?:select|string|text)$/.test(d.type) ? choicesOf(d).map(([v]) => v) : [], values = listed.filter((v) => !clips || videoModeOK(type, entry, key, v));
    if (!listed.length || values.includes(String(value)) || (clips && videoLostMode(type, entry, { [key]: value }))) opts[key] = value;
    // One value alone is no choice, so it is left to the model.
    else if (values.length > 1) opts[key] = fromList(value, values, String(entry.defaults[key] ?? d.default ?? values[0]));
  }
  for (const key of Object.keys(opts)) if (!showWhenOK(entry.params[key].showWhen, opts, entry)) delete opts[key];
  return opts;
}
