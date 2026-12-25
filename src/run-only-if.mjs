/** What is known before a run about the wires into "run only if" that are no yes or no. How a run reads them: branches.mjs. */
import { takesRunIf } from "./branches.mjs";
import { NODE_TYPES } from "./graph.mjs";
import { canOmitOutput } from "./input-wires.mjs";
import { MAY_LACK } from "./missing-outputs.mjs";
import { sureText } from "./planned-settings.mjs";
import { REQUIRED_MEDIA_FIELD } from "./requirements.mjs";

/**
 * Does this wire open "run only if"? True or false when that is sure, undefined when only the run can tell.
 * @param {(id: string) => object} stepOf
 * @param {(id: string) => object} fieldsOf
 * @param {(id: string) => boolean} isFilled whether a wire fills the step
 */
export function opensRunIf({ from: { node, port } }, { stepOf, fieldsOf, isFilled }) {
  const source = stepOf(node), fields = fieldsOf(node);
  if (fields.onError === "skip") return undefined;
  if (takesRunIf(source.type)) {
    // Most files are there when their step has finished. A text can be blank.
    const [main] = NODE_TYPES[source.type].outputs;
    return (main?.name === port && main.type !== "text" && !canOmitOutput(source, port) && !MAY_LACK.has(source.type)) || undefined;
  }
  if (isFilled(node)) return undefined;
  const [field] = REQUIRED_MEDIA_FIELD[source.type] ?? [];
  const held = field && port !== "text" ? fields[field] ?? "" : sureText(source, port, fields, false);
  return held === undefined ? undefined : String(held ?? "").trim() !== "";
}
