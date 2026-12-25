/**
 * A wire can name another model than the one whose settings are saved in the step. What that model is
 * known not to have is left out for the run, and a size or shape that it does not list becomes one that it
 * does. A model that the catalog does not list keeps everything.
 */
import { catItem, chatModelCan, modelId, reasoningEfforts } from "./catalog.mjs";
import { declaredOptions, fitOptions } from "./image-options.mjs";
import { leavesShapeToModel, listedShape } from "./source-shape.mjs";

/**
 * A copy of the fields for the model that a wire named.
 * @param {object} saved the fields before any wire replaced one
 * @param {Set<string>} wired the ports that a wire brought something to
 */
export function fitWiredModel(node, fields, { catalog, saved, wired }) {
  return FITS[node.type]?.(fields, catalog, { saved, wired }) ?? fields;
}

/** The size, the shape and the settings in modelOpts were chosen for the saved model. */
function image(fields, catalog, { saved, wired }) {
  const item = catItem(catalog, "image", fields.model);
  if (!item || modelId({ fields }) === modelId({ fields: saved })) return fields;
  const fitted = { ...fields, ...listedShape(catalog, fields) };
  if (!wired.has("modelOpts")) fitted.modelOpts = fitOptions(fields.modelOpts, declaredOptions(item.supported_parameters), fields.size);
  return fitted;
}

/** A shape that the saved model picks from the picture is a wish: the next model may name it differently. */
function edit(fields, catalog, given) {
  const fitted = image(fields, catalog, given);
  if (fields.matchSource === false || modelId({ fields }) === modelId({ fields: given.saved })
      || !leavesShapeToModel(catalog, { ...fields, model: given.saved.model })) return fitted;
  return { ...fitted, matchSource: true };
}

const FITS = {
  image,
  edit,
  inpaint: edit,
  llm(fields, catalog) {
    const fitted = { ...fields }, { model } = fields;
    if (!chatModelCan(catalog, model, "structured_output")) delete fitted.format;
    if (!chatModelCan(catalog, model, "reasoning")) {
      delete fitted.reasoningEffort;
      delete fitted.showThinking;
    }
    const efforts = reasoningEfforts(catalog, model);
    if (efforts.length && !efforts.includes(String(fields.reasoningEffort))) delete fitted.reasoningEffort;
    return fitted;
  },
};
