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

// Match the normal primary output, plus extracted frames and animated
// sprite videos. Runtime settings and wires can change the actual ports.
export function* stepValues(node, result, fetch) {
  const rec = result.nodes[node.id];
  if (!rec?.out || !["done", "gated"].includes(rec.status)) return;
  const out = rec.out;
  const ports = NODE_TYPES[node.type].outputs;
  let primary = ports[0];
  if (node.type === "endpoint") primary = endpointOutPort(node, out);
  if (node.type === "render3d" || node.type === "model3d") primary = ports.find(p => Object.hasOwn(out, p.name)) ?? primary;
  const value = out[primary.name];
  if (value == null) return;
  const media = raw => new MediaRef(raw, { fetch });
  yield { port: primary.name, value: primary.type === "text" ? value : media(value), suffix: "" };
  if (node.type === "sprite-stack-render" && out.video) {
    yield { port: "video", value: media(out.video), suffix: "_video" };
  }
  if (node.type === "vframes") {
    for (let frame = 2; out["frame"+frame]; frame++) {
      const port = "frame"+frame;
      yield { port, value: media(out[port]), suffix: "_"+port, frame };
    }
  }
}
