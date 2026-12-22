/** Running a graph costs time in proportion to its size. */
import test from "node:test";
import { Workflow } from "../src/index.mjs";
import { assertLinear } from "./harness/scale.mjs";
import { graphOf } from "./harness/stub-provider.mjs";

const opts = { quiet: true, apiKey: "" };
const each = (n, f) => Array.from({ length: n }, (_, i) => f(i));

const LIMIT = 1.8; // rescanning every wire for each step measured 1.96

const chain = (n) => graphOf([["t", "text", { text: "x" }], ...each(n, (i) => ["j" + i, "join"])],
  each(n, (i) => `${i ? "j" + (i - 1) : "t"}.text > j${i}.a`));

test("running a chain, a wide graph and a failed chain is linear", async () => {
  await assertLinear("chain", 4000, (n) => { const wf = Workflow.fromJSON(chain(n), opts); return () => wf.run(); }, LIMIT);
  await assertLinear("wide", 4000, (n) => {
    const wf = Workflow.fromJSON(graphOf(each(n, (i) => ["t" + i, "text", { text: "x" }])), opts);
    return () => wf.run();
  }, LIMIT);
  await assertLinear("cancelled chain", 4000, (n) => {
    const wf = Workflow.fromJSON(chain(n), opts);
    return () => wf.run({}, { signal: AbortSignal.abort("no") }).catch(() => {});
  }, LIMIT);
});

test("supplying every input and setting by name is linear", async () => {
  await assertLinear("inputs and settings", 1000, (n) => {
    const wf = Workflow.fromJSON(graphOf([
      ...each(n, (i) => ["t" + i, "text", { text: "x" }, "Name " + i]), ...each(n, (i) => ["j" + i, "join", {}, "Join " + i]),
    ], each(n, (i) => `t${i}.text > j${i}.a`)), opts);
    const inputs = Object.fromEntries(each(n, (i) => [i % 2 ? `t${i}.text` : `Name ${i}`, "v"]));
    const settings = Object.fromEntries(each(n, (i) => [i % 2 ? `j${i}.sep` : `Join ${i}.sep`, "-"]));
    return () => wf.run(inputs, { settings });
  }, LIMIT);
});
