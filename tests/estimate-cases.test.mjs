/** The shared prices of conformance/estimates, which the command line cannot show. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { estimateGraphCost } from "../src/index.mjs";

const DIR = new URL("../conformance/estimates/", import.meta.url);
const OUTPUT = { upload: "image", vupload: "video", aupload: "audio", mupload: "model", text: "text", choice: "text" };

/** The steps in front of `to`, each with those before it. */
const before = (wires = {}, to) => Object.entries(wires).flatMap(([port, given]) => {
  const source = typeof given === "string" ? { type: given, fields: { optional: true } } : given, id = `${to}-${port}`;
  return [{ ...source, id, to, port, output: source.output ?? OUTPUT[source.type] }, ...before(source.wires, id)];
});

for (const file of readdirSync(DIR)) {
  const kind = file.replace(".json", "");
  for (const { name, note, model, steps } of JSON.parse(readFileSync(new URL(file, DIR)))) {
    test(`${kind}#${name}: ${note}`, () => {
      steps.forEach(({ note: which = "", type, fields, wires, usd, basis }, i) => {
        const sources = before(wires, "v");
        const graph = {
          nodes: [...sources.map(({ id, type, fields }) => ({ id, type, fields })), { id: "v", type, fields }],
          links: sources.map(({ id, output, to, port }) => ({ id: `l-${id}`, from: { node: id, port: output }, to: { node: to, port } })),
        };
        const catalogs = { image: sources.flatMap(({ row }) => row ?? []) };
        (catalogs[kind] ??= []).unshift(model);
        const item = estimateGraphCost(graph, catalogs).items.find(({ nodeId }) => nodeId === "v"), what = `step ${i + 1} ${which}`;
        if (usd === null) assert.equal(item.usd, null, what);
        else assert.ok(item.usd !== null && Math.abs(item.usd - usd) < 1e-9, `${what}: ${item.usd}, not ${usd} (${item.guesses})`);
        assert.equal(item.basis, basis, `${what}: ${item.guesses}`);
      });
    });
  }
}
