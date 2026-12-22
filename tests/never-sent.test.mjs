import { test } from "node:test";
import assert from "node:assert/strict";
import { Workflow } from "../src/index.mjs";
import { selectSteps } from "../bin/steps.mjs";
import { runErrorOf } from "../bin/report.mjs";

const graph = { nodes: [{ id: "a", type: "llm", fields: { model: "m", prompt: "hi" } }], links: [] };

test("an address on a port that fetch refuses sends nothing, so the cost stays exact", async () => {
  const wf = Workflow.fromJSON(graph, { apiKey: "k", baseUrl: "http://127.0.0.1:1" });
  const error = await wf.run().then(() => assert.fail("the run worked"), (e) => e);
  assert.equal(error.code, "network");
  assert.match(error.message, /does not allow this port/);
  assert.equal(error.result.costExact, true);
});

test("--save-step with an unknown step has a code in the report", () => {
  assert.throws(() => selectSteps(graph, ["zz"]), (e) => runErrorOf(e).code === "invalid-input");
  assert.equal(runErrorOf(new Error("no code")).code, "error");
});
