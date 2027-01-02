import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { RunError, Workflow } from "../src/index.mjs";
import { gamePage } from "../src/game-kit.mjs";
import { readNetworks } from "../src/game-network-settings.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";

const network = await readFile(new URL("./fixtures/trainnet/ocean-network.json", import.meta.url), "utf8");
const writer = ["writer", "llm", { model: "chat", prompt: "Unrelated" }];
const game = ["g", "game", { model: "m", prompt: "Waves" }];
const train = ["t", "trainnet", { model: "m", prompt: "Waves" }];
const saved = ["n", "text", { text: network }];
const ports = ["trained", "trained2", "trained5", "trained20"];
const inputs = ports.map(port => `n.text > g.${port}`);
const malformed = /not a network from Train Network/;

async function refuses(nodes, wires, nodeId, message, inputs = {}) {
  const { opts, calls } = stubProvider();
  const workflow = Workflow.fromJSON(graphOf([writer, ...nodes], wires), opts);
  await assert.rejects(workflow.run(inputs, { maxConcurrency: 1 }), error => {
    assert.ok(!(error instanceof RunError), error.message);
    assert.equal(error.nodeId, nodeId);
    assert.equal(error.code, "invalid-input");
    assert.match(error.message, message);
    return true;
  });
  assert.deepEqual(calls, []);
}

// Positive controls stop at planning, before even checking for Chromium.
const plans = (nodes, wires, inputs = {}) => Workflow.fromJSON(graphOf([writer, ...nodes], wires), stubProvider().opts)._plan(inputs, {}, true);

test("Game counts four distinct trained ports, even when they share a source and the numbers have gaps", async () => {
  const recipes = Object.fromEntries(ports.map(port => [port, network]));
  assert.deepEqual(Object.keys(readNetworks(recipes)), ports);
  plans([saved, game], [...inputs, inputs[0]]);
  const limit = /A game takes at most 4 trained networks\./;
  await refuses([saved, game], [...inputs, "n.text > g.trained6"], "g", limit);
  await refuses([saved, train, game], [...inputs, "t.network > g.trained6"], "g", limit);
});

test("Saved networks are checked before a writer, including the source required only for editing", async () => {
  for (const text of ["hello", "   ", JSON.stringify({ ...JSON.parse(network), rows: 1 })]) {
    const bad = ["n", "text", { text, optional: true }];
    await refuses([bad, game], ["n.text > g.trained2"], "g", malformed);
    await refuses([bad, train], ["n.text > t.network"], "t", malformed);
  }
  const weights = ["n", "text", { text: JSON.stringify({ ...JSON.parse(network), source: undefined }) }];
  plans([weights, game], ["n.text > g.trained"]);
  plans([saved, train], ["n.text > t.network"]);
  await refuses([weights, train], ["n.text > t.network"], "t", malformed);
  plans([weights, train], ["n.text > t.network"], { Text: network });
  await refuses([saved, game], ["n.text > g.trained"], "g", malformed, { Text: "replaced" });
});

test("Unresolved, skipped and empty inputs do not force a fifth trained network", () => {
  const blank = ["b", "text", { text: "", optional: true }];
  const changing = ["b", "text", { text: "stale" }];
  const extra = [...inputs, "b.text > g.trained6"];
  plans([saved, blank, game], extra);
  plans([saved, changing, game], [...extra, "writer.text > b.text"]);
  plans([changing, train], ["b.text > t.network", "writer.text > b.text"]);
  plans([saved, game], [...inputs, "n.text > g.trained6", "writer.text > g.runIf"]);
  plans([saved, ["g", "game", { ...game[2], onError: "skip" }]], [...inputs, "n.text > g.trained6"]);
  plans([saved, ["t", "trainnet", { ...train[2], onError: "skip" }], game], [...inputs, "t.network > g.trained6"]);
});

test("A new trained wire replaces the same slot in a local Game and adds to all other occupied slots", async () => {
  const page = gamePage("<!doctype html><body>Waves</body>", { networks: Object.fromEntries(ports.map(port => [port, network])) });
  const data = html => "data:text/html;base64," + Buffer.from(html).toString("base64");
  const change = start => ["g", "game", { ...game[2], game: start }];
  const limit = /A game takes at most 4 trained networks\./;
  for (const start of [page, data(page), "data:text/html," + encodeURIComponent(page)]) {
    plans([saved, change(start)], ["n.text > g.trained20"]);
    await refuses([saved, change(start)], ["n.text > g.trained6"], "g", limit);
  }
  const source = text => ["page", "text", { optional: true, text }];
  const wires = ["n.text > g.trained6", "page.text > g.game"];
  await refuses([saved, source(data(page)), game], wires, "g", limit);
  await refuses([saved, source(""), change(page)], wires, "g", limit);
  plans([saved, source(data("<body>Fresh</body>")), change(page)], wires);
  plans([saved, source(data(page)), game], [...wires, "writer.text > page.text"]);
  plans([saved, source(""), change(page)], [...wires, "writer.text > page.text"]);
  plans([saved, change(page)], ["n.text > g.trained6", "writer.text > g.runIf"]);
  plans([saved, change("https://cdn.example/game.html")], ["n.text > g.trained6"]);
});
