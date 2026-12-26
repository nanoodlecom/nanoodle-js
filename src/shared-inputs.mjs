/**
 * Two wires into one input, before a run. They may share it when a yes or no, or "run only if", lets only one of them
 * through. A step where two are open whatever is answered would stop once the steps before it are paid for.
 */
import { isAnswer, isRunIf } from "./branches.mjs";
import { canOmitOutput, competingInputIssues, conditionalNodes, isGate, linksBy } from "./input-wires.mjs";

/** With more open answers than this before a step, they are not tried in all their combinations. */
const MAX_ASKED = 8;
/** What a step or a wire does for one set of answers. MAYBE: a gate, or a wire that nobody has read yet, can still switch it off. */
const OFF = 0, ON = 1, MAYBE = 2;

/**
 * The messages for the inputs that are sure to get two values. `known`: see conditionalNodes. A wire that may bring
 * nothing and a step that a gate may switch off are left to the run.
 */
export function staticCompetingInputIssues(graph, order, branches, known = {}, conditional = conditionalNodes(graph, order, known)) {
  const { fieldsFor = node => node.fields, brings } = known, byId = new Map(order.map(node => [node.id, node]));
  const isSure = link => {
    const supplier = byId.get(link.from.node);
    return byId.has(link.to.node) && supplier && !supplier.unknown
      && fieldsFor(supplier).onError !== "skip" && !canOmitOutput(supplier, link.from.port);
  };
  const sure = graph.links.filter(isSure), issues = competingInputIssues(sure.filter(link => !conditional.has(link.to.node)));
  if (!branches || !competingInputIssues(sure).length) return issues;
  return [...issues, ...neverOneWire(graph, order, branches, { byId, isSure, conditional, fieldsFor, brings })].sort();
}

/**
 * The same for the steps on a route: two wires into one input for every set of answers with which the step runs. Only
 * the open answers before a step count, so the work is 2 ** MAX_ASKED looks at each wire at most, however large the graph.
 */
function neverOneWire(graph, order, branches, { byId, isSure, conditional, fieldsFor, brings }) {
  const inbound = linksBy("to", graph, order), answers = link => isAnswer(link, byId.get(link.from.node));
  const numbers = openAnswers(order, linksBy("from", graph, order), answers, brings);
  const plans = new Map(), issues = [];
  for (const node of order) {
    const links = inbound.get(node.id), plan = planStep(links, branches.selectorsOf(node.id), { plans, numbers, answers, brings });
    plans.set(node.id, { ...plan, isGate: isGate(node, links, fieldsFor) });
    if (!branches.isRouted(node.id) || !conditional.has(node.id)) continue;
    const sure = links.filter(isSure);
    const issue = plan.does ? clashOf(sure, plan)
      : !plan.isUnsure && competingInputIssues(sure.filter(link => !answers(link) && !conditional.has(link.from.node)))[0];
    if (issue) issues.push(issue);
  }
  return issues;
}

/**
 * What only the run can tell: the side that a step answers, and whether a wire that is no yes or no opens "run only if".
 * link → the number of its answer.
 */
function openAnswers(order, outbound, answers, brings) {
  const numbers = new Map(), byKey = new Map();
  for (const { id } of order) {
    for (const link of outbound.get(id)) {
      if (!answers(link) && !(brings && isRunIf(link) && brings(link) === undefined)) continue;
      const key = JSON.stringify(answers(link) ? [id] : [id, link.from.port]);
      if (!byKey.has(key)) byKey.set(key, byKey.size);
      numbers.set(link, byKey.get(key));
    }
  }
  return numbers;
}

/**
 * What a step does for every set of the open answers before it: `does[set]`, and `wires.get(link)[set]` for its wires.
 * Bit i of `set` is the answer number `asked[i]`: 1 for yes, or for a wire that opens "run only if". With too many
 * answers there is only `isUnsure`: whether something that is no answer can switch the step off.
 */
function planStep(links, selectors, { plans, numbers, answers, brings }) {
  const isUnread = link => !brings && isRunIf(link) && !answers(link);
  const before = links.map(link => plans.get(link.from.node)), all = new Set();
  for (const [i, link] of links.entries()) {
    if (numbers.has(link)) all.add(numbers.get(link));
    for (const number of before[i].asked ?? []) all.add(number);
    if (before[i].does && all.size <= MAX_ASKED) continue;
    return { isUnsure: links.some(isUnread) || before.some(plan => plan.isGate || (plan.does?.includes(MAYBE) ?? plan.isUnsure)) };
  }
  const asked = [...all].sort((a, b) => a - b), sets = 1 << asked.length, does = new Uint8Array(sets).fill(ON), wires = new Map();
  for (const [i, link] of links.entries()) {
    const { asked: own, does: done, isGate: isClosable } = before[i], bits = asked.map(number => (own.includes(number) ? 1 << own.indexOf(number) : 0));
    const wire = new Uint8Array(sets), same = new Uint8Array(sets); // same[set]: these answers, as the step before counts them
    const place = asked.indexOf(numbers.get(link)), opens = answers(link) && link.from.port === "no" ? 0 : 1;
    const isShut = isRunIf(link) && !answers(link) && brings?.(link) === false;
    for (let set = 0; set < sets; set++) {
      if (set) same[set] = same[set & (set - 1)] | bits[31 - Math.clz32(set & -set)];
      if (isShut || !done[same[set]] || (place >= 0 && ((set >> place) & 1) !== opens)) continue;
      wire[set] = isClosable ? MAYBE : done[same[set]];
      if (wire[set] === MAYBE) does[set] = MAYBE;
    }
    wires.set(link, wire);
  }
  for (const some of selectors) {
    const lets = new Uint8Array(sets), isRead = new Uint8Array(sets);
    for (const link of some) {
      const wire = wires.get(link), read = isUnread(link) ? 0 : 1;
      for (let set = 0; set < sets; set++) if (wire[set]) { lets[set] = 1; isRead[set] |= read; }
    }
    for (let set = 0; set < sets; set++) if (!lets[set]) does[set] = OFF; else if (!isRead[set] && does[set]) does[set] = MAYBE;
  }
  return { asked, does, wires };
}

/** The message for a step that never runs with one open wire into each input, or undefined. */
function clashOf(links, { does, wires }) {
  const inputs = new Map(), clashes = new Uint8Array(does.length);
  for (const link of links) {
    if (isRunIf(link)) continue;
    if (!inputs.has(link.to.port)) inputs.set(link.to.port, new Map());
    inputs.get(link.to.port).set(JSON.stringify([link.from.node, link.from.port]), wires.get(link));
  }
  for (const suppliers of inputs.values()) {
    const taken = new Uint8Array(does.length);
    for (const wire of suppliers.values()) for (let set = 0; set < does.length; set++) if (wire[set]) { clashes[set] |= taken[set]; taken[set] = 1; }
  }
  if (does.some((state, set) => state !== OFF && !clashes[set])) return undefined;
  const last = does.lastIndexOf(ON);
  return last < 0 ? undefined : competingInputIssues(links.filter(link => wires.get(link)[last]))[0];
}
