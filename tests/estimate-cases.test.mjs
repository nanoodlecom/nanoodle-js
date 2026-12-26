/** The shared prices of conformance/estimates, which the command line cannot show. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { estimateGraphCost } from "../src/index.mjs";

const DIR = new URL("../conformance/estimates/", import.meta.url);
const OUTPUT = { upload: "image", vupload: "video", aupload: "audio", mupload: "model", text: "text", choice: "text" };

for (const file of readdirSync(DIR)) {
  const kind = file.replace(".json", "");
  for (const { name, note, model, steps } of JSON.parse(readFileSync(new URL(file, DIR)))) {
    test(`${kind}#${name}: ${note}`, () => {
      steps.forEach(({ note: which = "", type, fields, wires = {}, usd, basis }, i) => {
        const sources = Object.entries(wires).map(([port, source]) => ({ port, id: `s-${port}`, ...(typeof source === "string" ? { type: source, fields: { optional: true } } : source) }));
        const graph = {
          nodes: [...sources.map(({ id, type, fields }) => ({ id, type, fields })), { id: "v", type, fields }],
          links: sources.map((source) => ({ id: `l-${source.port}`, from: { node: source.id, port: OUTPUT[source.type] }, to: { node: "v", port: source.port } })),
        };
        const [item] = estimateGraphCost(graph, { [kind]: [model] }).items, what = `step ${i + 1} ${which}`;
        assert.ok(Math.abs(item.usd - usd) < 1e-9, `${what}: ${item.usd}, not ${usd} (${item.guesses})`);
        assert.equal(item.basis, basis, `${what}: ${item.guesses}`);
      });
    });
  }
}
