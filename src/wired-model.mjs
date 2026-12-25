/**
 * A wire can name another model than the one whose settings are saved in the step. What was saved for that
 * one and means nothing to the new one is left out for the run. The rest is fitted as always
 * (model-settings.mjs). A model that the catalog does not list keeps everything.
 */
import { catItem, modelId, modelOpts } from "./catalog.mjs";
import { declaredOptions, fitOptions } from "./image-options.mjs";
import { chatSettings, shapeField } from "./model-settings.mjs";
import { isAutomatic } from "./source-shape.mjs";
import { isUnset } from "./unset.mjs";

/** Step type → the catalog list with its models. */
const LISTS = { llm: "chat", image: "image", edit: "image", inpaint: "image" };

/**
 * The fields for the model that a wire named: { fields, notSent }, where notSent is as in model-settings.mjs.
 * @param {object} saved the fields before any wire replaced one
 * @param {Set<string>} wired the ports that a wire brought something to
 */
export function fitWiredModel({ type }, fields, { catalog, saved, wired }) {
  const rowOf = (own) => LISTS[type] && catItem(catalog, LISTS[type], modelId({ fields: own }));
  const row = rowOf(fields);
  if (!row || modelId({ fields }) === modelId({ fields: saved })) return { fields, notSent: [] };
  return type === "llm" ? forChat(fields, row) : { fields: forPictures(type, fields, row, { savedRow: rowOf(saved), wired }), notSent: [] };
}

/** An effort that the model does not list is left to the model. */
function forChat(fields, row) {
  const { notSent } = chatSettings({ fields }, row), fitted = { ...fields };
  if (notSent.length) delete fitted.reasoningEffort;
  if (row.capabilities && !row.capabilities.reasoning) delete fitted.showThinking;
  return { fields: fitted, notSent: notSent.map((entry) => ({ ...entry, used: null })) };
}

/** The settings in modelOpts were chosen for the saved model, and so was the shape. */
function forPictures(type, fields, row, { savedRow, wired }) {
  const fitted = { ...fields }, opts = modelOpts({ fields });
  // An older graph keeps its shape among the settings.
  if (isUnset(fields.aspect) && !isUnset(opts.aspect_ratio)) fitted.aspect = opts.aspect_ratio;
  if (!wired.has("modelOpts")) fitted.modelOpts = fitOptions(opts, declaredOptions(row.supported_parameters), fields.size);
  // A shape that is left to the saved model is a wish: the next model may name it differently. One that came by wire
  // was chosen for the next model.
  const next = shapeField({ fields }, row), chosen = wired.has(next) ? next : savedRow && shapeField({ fields }, savedRow);
  if (type !== "image" && fields.matchSource !== false && isAutomatic(fields[chosen])) fitted.matchSource = true;
  return fitted;
}
