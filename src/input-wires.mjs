import { answersYesNo, isAnswer, isRunIf, planBranches } from "./branches.mjs";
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

/**
 * Steps a run may never reach, because a closed gate, an unchosen branch or a blank wire into "run only if" can
 * switch them off. The step that does the switching always runs, so it is not one of them.
 * @param {{ fieldsFor?: (node: object) => object, brings?: (link: object) => boolean | undefined, activeFor?: (id: string) => object[] | null }} [known]
 *   brings: whether a wire that is no yes or no opens "run only if", undefined when only the run can tell.
 *   activeFor: when every yes or no is given, the wires into a step that deliver then
 */
export function conditionalNodes(graph, order, { fieldsFor = node => node.fields, brings = () => undefined, activeFor } = {}) {
  const inbound = linksBy("to", graph, order), byId = new Map(order.map(node => [node.id, node]));
  const answers = link => isAnswer(link, byId.get(link.from.node));
  const conditional = new Set(), gates = new Set();
  for (const node of order) {
    const links = activeFor ? activeFor(node.id) ?? [] : inbound.get(node.id), opens = links.filter(isRunIf);
    const isAsked = opens.length > 0 && !opens.some(link => (answers(link) ? activeFor : brings(link)));
    if (isAsked || (!activeFor && links.some(link => !isRunIf(link) && answers(link))) || links.some(({ from }) => gates.has(from.node) || conditional.has(from.node))) {
      conditional.add(node.id);
      continue;
    }
    if (node.type !== "decide" || answersYesNo(node)) continue;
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

/** With more steps that answer yes or no than this, a broken join is only found when the run gets there. */
const MAX_ROUTERS = 8;

/**
 * Two wires may share an input when a yes or no runs only one of them. Steps where both are active whatever is
 * answered stop with "competing wires" once the steps before them are paid for. Each set of answers is tried the
 * way a run reads it. Steps behind a gate are left alone, because they may not run at all, and so are those that
 * only a wire that can turn out blank opens.
 */
function brokenJoins(graph, order, links, known) {
  const routers = order.filter(answersYesNo).map(node => node.id);
  if (routers.length > MAX_ROUTERS || !competingInputIssues(links).length) return [];
  const ids = order.map(node => node.id), sure = new Set(links);
  const blank = new Set(graph.links.filter(link => isRunIf(link) && known.brings?.(link) === false).map(link => link.from.node));
  const stuck = new Map(), fine = new Set();
  for (let set = 0; set < 1 << routers.length; set++) {
    const branches = planBranches(graph, ids);
    const answer = id => {
      if (!routers.includes(id)) return blank.has(id) ? {} : null;
      return { decision: { branch: (set >> routers.indexOf(id)) & 1 ? "yes" : "no" } };
    };
    const activeFor = new Map(ids.map(id => [id, branches.activeLinks(id, answer)]));
    const unsure = conditionalNodes(graph, order, { ...known, activeFor: id => activeFor.get(id) });
    for (const [id, active] of activeFor) {
      if (!active || !branches.isRouted(id)) continue;
      const [issue] = competingInputIssues(active.filter(link => sure.has(link)));
      if (!issue) fine.add(id); else if (!unsure.has(id)) stuck.set(id, issue);
    }
  }
  return [...stuck].filter(([id]) => !fine.has(id)).map(([, issue]) => issue);
}

/** Defer to the run when an upstream output or the consumer can be inactive. `known`: see conditionalNodes. */
export function staticCompetingInputIssues(graph, order, branches, known = {}, conditional = conditionalNodes(graph, order, known)) {
  const { fieldsFor = node => node.fields } = known, byId = new Map(order.map(node => [node.id, node]));
  const sure = graph.links.filter(link => {
    const supplier = byId.get(link.from.node);
    return byId.has(link.to.node) && supplier && !supplier.unknown
      && fieldsFor(supplier).onError !== "skip" && !canOmitOutput(supplier, link.from.port);
  });
  const issues = competingInputIssues(sure.filter(link => !conditional.has(link.to.node)));
  return branches ? [...issues, ...brokenJoins(graph, order, sure, known)].sort() : issues;
}
