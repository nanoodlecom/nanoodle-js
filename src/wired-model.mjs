/**
 * A wire can name another model than the one whose settings are saved in the step. What that model is
 * known not to have is left out for the run. A model that the catalog does not list keeps everything.
 */
import { catItem, chatModelCan, reasoningEfforts } from "./catalog.mjs";

/** A copy of the fields for the model that a wire named. */
export function fitWiredModel(node, fields, catalog) {
  return FITS[node.type]?.(fields, catalog) ?? fields;
}

const FITS = {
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
