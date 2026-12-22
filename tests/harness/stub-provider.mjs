import { PNG_B64 } from "./mock-server.mjs";

/** Graph shorthand: links written as "from.port > to.port". */
export function graphOf(nodes, wires = []) {
  const end = (address) => {
    const dot = address.lastIndexOf(".");
    return { node: address.slice(0, dot), port: address.slice(dot + 1) };
  };
  return {
    nodes: nodes.map(([id, type, fields = {}, name]) => ({ id, type, fields, ...(name ? { name } : {}) })),
    links: wires.map((wire, i) => {
      const [from, to] = wire.split(">").map((s) => end(s.trim()));
      return { id: "l" + i, from, to };
    }),
  };
}

/**
 * An in-process provider keyed by model id, for tests that need no socket.
 * `models[id]` = { text, cost, status, delayMs, throws, json }; an unlisted model answers
 * "ok:<prompt>" for $0.01. Records every request body, and the most requests in flight.
 */
export function stubProvider(models = {}) {
  const calls = [];
  const stats = { inFlight: 0, peak: 0 };
  const fetch = async (url, init = {}) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), body });
    const plan = models[body?.model] || {};
    stats.peak = Math.max(stats.peak, ++stats.inFlight);
    try {
      if (plan.delayMs) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, plan.delayMs);
          init.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(init.signal.reason); }, { once: true });
        });
      }
      if (plan.throws) throw plan.throws;
      const cost = "cost" in plan ? { cost: plan.cost } : { cost: 0.01 };
      const json = plan.json ?? (/images/.test(url)
        ? { data: [{ b64_json: PNG_B64 }], ...cost }
        : { choices: [{ message: { content: plan.text ?? "ok:" + body?.messages?.at(-1)?.content } }], ...cost });
      return new Response(JSON.stringify(json), {
        status: plan.status || 200, headers: { "content-type": "application/json" },
      });
    } finally {
      stats.inFlight--;
    }
  };
  return { fetch, calls, stats, opts: { apiKey: "test-key", baseUrl: "https://stub.invalid", fetch, quiet: true } };
}
