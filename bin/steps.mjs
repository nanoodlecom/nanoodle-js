// --save-step reads completed results. Turning a step into a new sink
// would change the graph, which can change what runs and what it costs.
import { NODE_TYPES, NanoodleError } from "../src/index.mjs";
import { endpointOutPort } from "../src/endpoint.mjs";
import { MediaRef } from "../src/media.mjs";

export function selectSteps(graph, ids) {
  return Array.from(new Set(ids), id => {
    const node = graph.nodes.find(n => n.id === id);
    if (!node || !NODE_TYPES[node.type]?.outputs?.length) {
      throw new NanoodleError(`--save-step: no step with output for ID "${id}". Check Nodes in inspect.`, { code: "invalid-input" });
    }
    return node;
  });
}

/** Of those ports, the ones that carry words. They go into extraOutputs as they are. */
export const isTextPort = (type, port) => NODE_TYPES[type].outputs.some((output) => output.name === port && output.type === "text");

/** Ports besides the first that have their own file: an animated sheet's video, a game's pictures and report, a drawing's sheet. */
export function morePorts(type, out) {
  const ports = type === "sprite-stack-render" ? ["video"] : type === "game" ? ["image", "map", "cast", "report"] : type === "draw2d" ? ["sheet", "layout", "report"] : type === "build3d" ? ["image", "sheet", "report"] : [];
  return ports.filter((port) => out[port]);
}

// Match the normal primary output, plus extracted frames and animated
// sprite videos. Runtime settings and wires can change the actual ports.
export function* stepValues(node, result, fetch) {
  const rec = result.nodes[node.id];
  if (!rec?.out || !["done", "gated"].includes(rec.status)) return;
  const out = rec.out;
  const ports = NODE_TYPES[node.type].outputs;
  let primary = ports[0];
  if (node.type === "endpoint") primary = endpointOutPort(node, out);
  if (node.type === "render3d") primary = ports.find(p => Object.hasOwn(out, p.name)) ?? primary;
  const value = out[primary.name];
  if (value == null) return;
  const media = raw => new MediaRef(raw, { fetch });
  yield { port: primary.name, value: primary.type === "text" ? value : media(value), suffix: "" };
  for (const port of morePorts(node.type, out)) {
    yield { port, value: isTextPort(node.type, port) ? out[port] : media(out[port]), suffix: "_" + port };
  }
  if (node.type === "vframes") {
    for (let frame = 2; out["frame"+frame]; frame++) {
      const port = "frame"+frame;
      yield { port, value: media(out[port]), suffix: "_"+port, frame };
    }
  }
}
