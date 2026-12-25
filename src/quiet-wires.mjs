import { answersYesNo } from "./branches.mjs";
import { endpointResolveTarget } from "./endpoint.mjs";
import { isFieldWire, optionalNode } from "./graph.mjs";
import { isSettingPort } from "./setting-ports.mjs";

const isBlank = (value) => value == null || String(value).trim() === "";

/** Is this what an optional Text or Document input gives as text when it was left empty? */
export const isQuietText = (source, port, text) => port === "text" && ["text", "dupload"].includes(source.type) && optionalNode(source) && isBlank(text);

/**
 * Wires that arrived but have nothing to say to the field they are wired to, so the value typed there stays:
 * - one from the text of an optional Text or Document input that was left empty
 * - one from the yes or no of a Decide or Compare that had no text to pass on, only its answer. It says whether the
 *   step runs. Where nothing is typed, the answer goes in, but not into a setting of the model: "yes" is no length.
 *
 * A data input has nothing typed below it, so it takes what comes. Two are different: the prompt of a custom endpoint
 * is also its text input, and a Decide or Compare does not judge the answer of another one.
 * @param {{ link: object, value: any }[]} supplied the wires that brought a value
 * @param {(id: string) => { node: object, out: object }} sourceOf the step before
 */
export function withoutQuietWires(node, fields, supplied, sourceOf) {
  const wired = (port) => supplied.find(({ link }) => link.to.port === port)?.value;
  const isPrompt = node.type === "endpoint" && supplied.some(({ link }) => link.to.port === "text")
    && endpointResolveTarget({ ...node, fields }, { url: wired("url"), mode: wired("mode") }).mode !== "json";

  return supplied.filter(({ link }) => {
    const { node: source, out } = sourceOf(link.from.node);
    const field = isPrompt && link.to.port === "text" ? "prompt" : isFieldWire(node, link, source) ? link.to.port : null;
    if (isQuietText(source, link.from.port, out.text)) return field === null;
    const isBare = answersYesNo(source) && out.decision?.bare === true && link.from.port === out.decision.branch;
    if (!isBare) return true;
    if ((["decide", "compare"].includes(node.type) && link.to.port === "text") || isSettingPort(node.type, link.to.port)) return false;
    return field === null || typeof fields[field] !== "string" || isBlank(fields[field]);
  });
}
