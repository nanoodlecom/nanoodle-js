import { NanoodleError } from "./errors.mjs";
import { outputOf } from "./picture-sets.mjs";

/** The input port that only says whether a step runs. Its wires bring no value and set no field. */
export const RUN_IF = "runIf";
export const isRunIf = (link) => link.to.port === RUN_IF;
/** The steps that hold what the user puts in always run. */
export const takesRunIf = (type) => !/^(?:text|choice|upload|[avmd]upload|comment)$/.test(type);

/** Does this step answer on one of its two ports, yes and no? */
export const answersYesNo = (node) => node.type === "compare" || (node.type === "decide" && node.fields?.branch === true);

const branchPort = (port) => port === "yes" || port === "no";
/** Is this a wire from such an answer? */
export const isAnswer = (link, source) => branchPort(link.from.port) && answersYesNo(source);

const isBlank = (value) => (Array.isArray(value) ? value.every(isBlank) : value == null || String(value).trim() === "");

/**
 * Build per-run routing over a topologically ordered set of node IDs.
 * A step has up to two sets of wires that can keep it from running, and needs an open one in each:
 * its "run only if" wires, and, of the others, the Yes/No wires. Further downstream, where no Yes/No
 * wire arrives, any active routed input opens a join. Ordinary dependencies never open a branch.
 */
export function planBranches(graph, order) {
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const answers = new Set();
  for (const link of graph.links) {
    const source = byId.get(link.from.node);
    if (!branchPort(link.from.port) || !["decide", "compare"].includes(source?.type)) continue;
    if (!answersYesNo(source)) {
      throw new NanoodleError(`node ${source.id}: enable branching on Decide to wire ${link.from.port}`, { code: "decide-branch" });
    }
    answers.add(link);
  }
  if (!answers.size && !graph.links.some(isRunIf)) return null;

  const inbound = new Map(order.map(id => [id, []]));
  for (const link of graph.links) inbound.get(link.to.node)?.push(link);
  const selectors = new Map();
  for (const id of order) {
    const links = inbound.get(id), others = links.filter(link => !isRunIf(link));
    const sides = others.filter(link => answers.has(link));
    const sets = [links.filter(isRunIf), sides.length ? sides : others.filter(link => selectors.has(link.from.node))].filter(set => set.length);
    if (sets.length) selectors.set(id, sets);
  }
  const skipped = new Map();
  return {
    isRouted: id => selectors.has(id),
    /** The sets of wires of a step that each need an open one. */
    selectorsOf: id => selectors.get(id) ?? [],
    // Of a step that activeLinks passed over: was it "run only if" that said no, and not its branch?
    byRunIf: id => skipped.get(id) === true,
    // Call after this node's upstreams have settled. A failed router is left
    // to the usual upstream-error handling, which must also prevent execution.
    activeLinks(id, outFor, valueOf = ({ from }) => outputOf(byId.get(from.node).type, outFor(from.node), from.port)) {
      const closed = (link) => {
        if (skipped.has(link.from.node)) return true;
        const out = outFor(link.from.node);
        if (answers.has(link)) return branchPort(out?.decision?.branch) && out.decision.branch !== link.from.port;
        return isRunIf(link) && !!out && isBlank(valueOf(link));
      };
      const shut = selectors.get(id)?.find(set => set.every(closed));
      if (shut) {
        skipped.set(id, isRunIf(shut[0]));
        return null;
      }
      return inbound.get(id).filter(link => !closed(link));
    },
  };
}
