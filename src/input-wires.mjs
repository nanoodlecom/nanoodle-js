import { isBranchDecider, planBranches } from "./branches.mjs";
import { fieldValue } from "./values.mjs";

export const COMPETING_INPUT_WIRES = "competing-input-wires";

/** One logical input can receive one value. Repeated copies of a wire share a supplier. */
export function competingInputIssues(links) {
  const inputs = new Map();
  for (const { from, to } of links) {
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

/** With more Decides than this, a broken join is only found when the run gets there. */
const MAX_ROUTERS = 8;

/**
 * Two wires may share an input when a Decide runs only one of them. Steps where both are active whatever is
 * answered stop with "competing wires" once the steps before them are paid for. Each set of answers is tried the
 * way a run reads it. Steps behind a gate are left alone, because they may not run at all.
 */
function brokenJoins(graph, order, links, fieldsFor) {
  const routers = order.filter(isBranchDecider).map(node => node.id);
  if (routers.length > MAX_ROUTERS || !competingInputIssues(links).length) return [];
  const ids = order.map(node => node.id), sure = new Set(links);
  const behindGate = conditionalNodes(graph, order, null, fieldsFor);
  const stuck = new Map(), fine = new Set();
  for (let set = 0; set < 1 << routers.length; set++) {
    const branches = planBranches(graph, ids);
    const answer = id => ({ decision: { branch: (set >> routers.indexOf(id)) & 1 ? "yes" : "no" } });
    for (const id of ids) {
      const active = branches.activeLinks(id, answer);
      if (!active || !branches.isRouted(id) || behindGate.has(id)) continue;
      const [issue] = competingInputIssues(active.filter(link => sure.has(link)));
      if (issue) stuck.set(id, issue); else fine.add(id);
    }
  }
  return [...stuck].filter(([id]) => !fine.has(id)).map(([, issue]) => issue);
}

/** Defer to the run when an upstream output or the consumer can be inactive. */
export function staticCompetingInputIssues(graph, order, branches, fieldsFor = node => node.fields,
  conditional = conditionalNodes(graph, order, branches, fieldsFor)) {
  const byId = new Map(order.map(node => [node.id, node]));
  const sure = graph.links.filter(link => {
    const supplier = byId.get(link.from.node);
    return byId.has(link.to.node) && supplier && !supplier.unknown
      && fieldsFor(supplier).onError !== "skip" && !canOmitOutput(supplier, link.from.port);
  });
  const issues = competingInputIssues(sure.filter(link => !conditional.has(link.to.node)));
  return branches ? [...issues, ...brokenJoins(graph, order, sure, fieldsFor)].sort() : issues;
}
