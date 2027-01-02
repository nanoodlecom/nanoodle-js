// --save-step reads completed results. Turning a step into a new sink
// would change the graph, which can change what runs and what it costs.
import { NanoodleError } from "../src/index.mjs";
import { mediaOutputKeys } from "../src/engine.mjs";
import { outputPorts } from "../src/graph.mjs";
import { GAME_NETWORK_STEPS } from "../src/io-specs.mjs";
import { mainPort } from "../src/io.mjs";
import { MediaRef } from "../src/media.mjs";
import { wiredText } from "../src/values.mjs";

export function selectSteps(graph, ids) {
  return Array.from(new Set(ids), id => {
    const node = graph.nodes.find(n => n.id === id);
    if (!node || !outputPorts(node).length) {
      throw new NanoodleError(`--save-step: no step with output for ID "${id}". Check Nodes in inspect.`, { code: "invalid-input" });
    }
    return node;
  });
}

/**
 * Everything a step returned, its main output first: { port, value, text, json }. The rules are in
 * SPEC-report "All results of a step". A media port that was left empty has the value "".
 */
export function* stepResults(node, result, fetch) {
  const { status, out } = result.nodes[node.id] ?? {};
  if (!out || !["done", "gated"].includes(status)) return;
  const main = mainPort(node, out), value = out[main.name];
  if (value == null) return;
  const media = (link) => link && new MediaRef(link, { fetch });
  const text = main.type === "text";
  yield { port: main.name, value: text ? value : media(value), text, ...((["artdirector", "trainnet"].includes(node.type) || GAME_NETWORK_STEPS.includes(node.type)) && { json: true }) };
  if (node.type === "split") {
    for (const { name: port } of outputPorts(node).slice(1)) yield { port, value: out[port], text: true };
    return;
  }

  // Except for pick, the picture of a Decide step is only the one that it was asked about.
  const asked = node.type === "decide" && out.decision?.mode !== "pick";
  for (const port of mediaOutputKeys(node, out)) {
    if (port === main.name || port === "images" || (asked && port === "image") || !out[port]) continue;
    yield { port, value: media(out[port]) };
  }
  const others = [...out.images ?? []];
  if (others.includes(value)) others.splice(others.indexOf(value), 1);
  for (const [i, link] of others.entries()) yield { port: `image${i + 2}`, value: media(link) };
  for (const port of ["text", "guide", "layout", "report", "layers", "assets", "decision", "controls", "cues", "plan", "parts", "netlist", "circuit", "program", ...(node.type === "livingworlds" ? ["map"] : [])]) {
    if (port !== main.name && out[port]) yield { port, value: wiredText(out[port]), text: true, json: !/^(?:text|guide|report|parts|netlist|program)$/.test(port) };
  }
}
