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
        const sources = Object.entries(wires).map(([port, source]) => ({ port, id: `s-${port}`, output: OUTPUT[source.type ?? source], ...(typeof source === "string" ? { type: source, fields: { optional: true } } : source) }));
        const graph = {
          nodes: [...sources.map(({ id, type, fields }) => ({ id, type, fields })), { id: "v", type, fields }],
          links: sources.map((source) => ({ id: `l-${source.port}`, from: { node: source.id, port: source.output }, to: { node: "v", port: source.port } })),
        };
        const catalogs = { image: sources.flatMap(({ row }) => row ?? []) };
        (catalogs[kind] ??= []).unshift(model);
        const item = estimateGraphCost(graph, catalogs).items.find(({ nodeId }) => nodeId === "v"), what = `step ${i + 1} ${which}`;
        assert.ok(Math.abs(item.usd - usd) < 1e-9, `${what}: ${item.usd}, not ${usd} (${item.guesses})`);
        assert.equal(item.basis, basis, `${what}: ${item.guesses}`);
      });
    });
  }
}
