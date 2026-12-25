/** The shared prices of conformance/estimates, which the command line cannot show. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { estimateGraphCost } from "../src/index.mjs";

const DIR = new URL("../conformance/estimates/", import.meta.url);
const OUTPUT = { upload: "image", vupload: "video", aupload: "audio" };

for (const file of readdirSync(DIR)) {
  for (const { name, note, model, steps } of JSON.parse(readFileSync(new URL(file, DIR)))) {
    test(`${file.replace(".json", "")}#${name}: ${note}`, () => {
      steps.forEach(({ type, fields, wires = {}, usd, basis }, i) => {
        const sources = Object.entries(wires).map(([port, source]) => ({ port, source, id: `s-${port}` }));
        const graph = {
          nodes: [...sources.map(({ id, source }) => ({ id, type: source, fields: { optional: true } })), { id: "v", type, fields }],
          links: sources.map(({ id, port, source }) => ({ id: `l-${port}`, from: { node: id, port: OUTPUT[source] }, to: { node: "v", port } })),
        };
        const [item] = estimateGraphCost(graph, { video: [model] }).items;
        assert.ok(Math.abs(item.usd - usd) < 1e-9, `step ${i + 1}: ${item.usd}, not ${usd} (${item.guesses})`);
        assert.equal(item.basis, basis, `step ${i + 1}: ${item.guesses}`);
      });
    });
  }
}
