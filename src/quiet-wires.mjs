import { endpointResolveTarget } from "./endpoint.mjs";
import { isFieldWire, optionalNode } from "./graph.mjs";
import { isSettingPort } from "./setting-ports.mjs";

const isBlank = (value) => value == null || String(value).trim() === "";

/**
 * Wires that arrived but have nothing to say to the field they are wired to, so the value typed there stays:
 * - one from an optional Text step that was left empty
 * - one from the yes or no of a Decide that had no text to pass on, only its answer. It says whether the step runs.
 *   Where nothing is typed, the answer goes in, but not into a setting of the model: "yes" is no length.
 *
 * A data input has nothing typed below it, so it takes what comes. Two are different: the prompt of a custom endpoint
 * is also its text input, and a Decide does not judge the answer of another one.
 * @param {{ link: object, value: any }[]} supplied the wires that brought a value
 * @param {(id: string) => { node: object, out: object }} sourceOf the step before
 */
export function withoutQuietWires(node, fields, supplied, sourceOf) {
  const wired = (port) => supplied.find(({ link }) => link.to.port === port)?.value;
  const isPrompt = node.type === "endpoint" && supplied.some(({ link }) => link.to.port === "text")
    && endpointResolveTarget({ ...node, fields }, { url: wired("url"), mode: wired("mode") }).mode !== "json";

  return supplied.filter(({ link }) => {
    const field = isPrompt && link.to.port === "text" ? "prompt" : isFieldWire(node, link) ? link.to.port : null;
    const { node: source, out } = sourceOf(link.from.node);
    if (source.type === "text" && optionalNode(source) && isBlank(out.text)) return field === null;
    const isAnswer = source.type === "decide" && out.decision?.bare === true && link.from.port === out.decision.branch;
    if (!isAnswer) return true;
    if ((node.type === "decide" && link.to.port === "text") || isSettingPort(node.type, link.to.port)) return false;
    return field === null || typeof fields[field] !== "string" || isBlank(fields[field]);
  });
}
