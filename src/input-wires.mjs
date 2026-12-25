import { isBranchDecider } from "./branches.mjs";
import { fieldValue } from "./values.mjs";

export const COMPETING_INPUT_WIRES = "competing-input-wires";

/** One logical input can receive one value. Repeated copies of a wire share a supplier. */
export function competingInputIssues(links) {
  const inputs = new Map();
  for (const { from, to } of links) {
    const inputKey = JSON.stringify([to.node, to.port]);
    if (!inputs.has(inputKey)) inputs.set(inputKey, { to, sources: new Set() });
    inputs.get(inputKey).sources.add(`${from.node}.${from.port}`);
  }
  const issues = [];
  for (const { to, sources } of inputs.values()) {
    if (sources.size < 2) continue;
    const suppliers = [...sources].sort().join(", ");
    issues.push(`input ${to.node}.${to.port} has competing wires from ${suppliers}. Leave one active wire for this input.`);
  }
  return issues.sort();
}

function canOmitOutput(node, port) {
  if (node.type === "endpoint" || node.type === "render3d" || node.type === "vframes") return true;
  if (node.type === "model3d") return port !== "model";
  if (["tvideo", "ivideo", "vedit"].includes(node.type)) return port !== "video";
  if (node.type === "sprite-stack-render") return port === "video";
  return port === "layers" && (node.type === "edit" || node.type === "inpaint");
}

/**
 * Steps a run may never reach, because a closed gate or an unchosen branch upstream can switch
 * them off. The Decide that does the switching always runs, so it is not one of them.
 */
export function conditionalNodes(graph, order, branches, fieldsFor = node => node.fields) {
  const inbound = linksBy("to", graph, order);
  const conditional = new Set(), gates = new Set();
  for (const node of order) {
    const links = inbound.get(node.id);
    if (branches?.isRouted(node.id) || links.some(({ from }) => gates.has(from.node) || conditional.has(from.node))) {
      conditional.add(node.id);
      continue;
    }
    if (node.type !== "decide" || isBranchDecider(node)) continue;
    const fields = fieldsFor(node);
    const canEnable = fields.gate === true || fields.gate === "true" || links.some(link => link.to.port === "gate");
    const canBeYesNo = fieldValue(node, "mode", fields.mode) === "yesno" || links.some(link => link.to.port === "mode");
    if (canEnable && canBeYesNo) gates.add(node.id);
  }
  return conditional;
}

/** node id → the wires that arrive at it ("to") or leave it ("from"), in graph order. */
export function linksBy(end, graph, nodes = graph.nodes) {
  const byNode = new Map(nodes.map(node => [node.id, []]));
  for (const link of graph.links) byNode.get(link[end].node)?.push(link);
  return byNode;
}

/** Defer to the run when an upstream output or the consumer can be inactive. */
export function staticCompetingInputIssues(graph, order, branches, fieldsFor = node => node.fields,
  conditional = conditionalNodes(graph, order, branches, fieldsFor)) {
  const byId = new Map(order.map(node => [node.id, node]));
  return competingInputIssues(graph.links.filter(link => {
    const supplier = byId.get(link.from.node);
    return byId.has(link.to.node) && !conditional.has(link.to.node) && supplier && !supplier.unknown
      && fieldsFor(supplier).onError !== "skip" && !canOmitOutput(supplier, link.from.port);
  }));
}
