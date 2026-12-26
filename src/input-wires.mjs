import { answersYesNo, isAnswer, isRunIf } from "./branches.mjs";
import { fieldValue } from "./values.mjs";

export const COMPETING_INPUT_WIRES = "competing-input-wires";

/** One logical input can receive one value. Repeated copies of a wire share a supplier. "Run only if" brings none, so it takes several. */
export function competingInputIssues(links) {
  const inputs = new Map();
  for (const link of links) {
    if (isRunIf(link)) continue;
    const { from, to } = link;
    const inputKey = JSON.stringify([to.node, to.port]);
    if (!inputs.has(inputKey)) inputs.set(inputKey, { to, sources: new Map() });
    // An id and a port can both have dots in them.
    inputs.get(inputKey).sources.set(JSON.stringify([from.node, from.port]), `${from.node}.${from.port}`);
  }
  const issues = [];
  for (const { to, sources } of inputs.values()) {
    if (sources.size < 2) continue;
    const suppliers = [...sources.values()].sort().join(", ");
    issues.push(`input ${to.node}.${to.port} has competing wires from ${suppliers}. Leave one active wire for this input.`);
  }
  return issues.sort();
}

export function canOmitOutput(node, port) {
  if (node.type === "endpoint" || node.type === "render3d" || node.type === "vframes") return true;
  if (node.type === "model3d") return port !== "model";
  if (["tvideo", "ivideo", "vedit"].includes(node.type)) return port !== "video";
  if (node.type === "sprite-stack-render") return port === "video";
  return port === "layers" && (node.type === "edit" || node.type === "inpaint");
}

/** Can this step close a gate behind it? `links`: the wires into it. */
export function isGate(node, links, fieldsFor) {
  if (node.type !== "decide" || answersYesNo(node)) return false;
  const fields = fieldsFor(node), isWired = port => links.some(({ to }) => to.port === port);
  return (fields.gate === true || fields.gate === "true" || isWired("gate")) && (fieldValue(node, "mode", fields.mode) === "yesno" || isWired("mode"));
}

/**
 * Steps a run may never reach, because a closed gate, an unchosen branch or a blank wire into "run only if" can
 * switch them off. The step that does the switching always runs, so it is not one of them.
 * @param {{ fieldsFor?: (node: object) => object, brings?: (link: object) => boolean | undefined }} [known]
 *   brings: whether a wire that is no yes or no opens "run only if", undefined when only the run can tell. It is there
 *   as soon as the inputs of the run have been read
 */
export function conditionalNodes(graph, order, { fieldsFor = node => node.fields, brings = () => undefined } = {}) {
  const inbound = linksBy("to", graph, order), byId = new Map(order.map(node => [node.id, node]));
  const answers = link => isAnswer(link, byId.get(link.from.node));
  const conditional = new Set(), gates = new Set();
  for (const node of order) {
    const links = inbound.get(node.id), opens = links.filter(isRunIf);
    const isAsked = opens.length > 0 && !opens.some(link => !answers(link) && brings(link));
    if (isAsked || links.some(link => !isRunIf(link) && answers(link)) || links.some(({ from }) => gates.has(from.node) || conditional.has(from.node))) conditional.add(node.id);
    else if (isGate(node, links, fieldsFor)) gates.add(node.id);
  }
  return conditional;
}

/** node id → the wires that arrive at it ("to") or leave it ("from"), in graph order. */
export function linksBy(end, graph, nodes = graph.nodes) {
  const byNode = new Map(nodes.map(node => [node.id, []]));
  for (const link of graph.links) byNode.get(link[end].node)?.push(link);
  return byNode;
}
