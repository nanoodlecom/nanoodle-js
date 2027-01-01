import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { estimateGraphCost, Workflow } from "../src/index.mjs";
import { readCircuit } from "../src/circuit-text.mjs";
import { askKit } from "../src/circuit-kit.mjs";
import { NODE_TYPES } from "../src/graph.mjs";
import { hardwareCodeOf, hardwareVerdict } from "../src/hardware.mjs";
import { liveLine } from "../src/live-panel.mjs";
import { cliFolder, runCli } from "./harness/cli.mjs";
import { mockOpts, PNG_DATA_URL, startMockServer } from "./harness/mock-server.mjs";

/** It answers as the circuit kit does, without an engine. What its checks say stands in comments of the code. */
const KIT = fileURLToPath(new URL("../conformance/cases/media/fixtures/circuit-kit.mjs", import.meta.url));
process.env.NANOODLE_CIRCUIT_KIT = KIT;
const kitMode = (t, env) => { Object.assign(process.env, env); t.after(() => { for (const name of Object.keys(env)) delete process.env[name]; }); };

const board = (...notes) => `export default () => (\n  <board width="20mm" height="10mm">\n    <led name="D1" />\n  </board>\n)\n${notes.map((note) => "// " + note + "\n").join("")}`;
const CASE = `module.exports = function (kit, board) {\n  const wall = 2;\n  return { parts: [] };\n};\n`;
const fenced = (code) => "Here it is.\n```tsx\n" + code + "```";
const diffOf = (file, from, to) => `\`\`\`diff\n--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,1 @@\n-${from}\n+${to}\n\`\`\``;
const fix = (from, to) => diffOf("circuit.tsx", "// " + from, "// " + to);

const MODELS = { chat: [{ id: "test/engineer", capabilities: { vision: true }, pricing: { prompt: 1, completion: 2 } }, { id: "test/blind", capabilities: { vision: false } }] };
const step = (id, type, fields = {}) => ({ id, type, name: id, fields: { model: "test/engineer", prompt: "a lamp", ...fields } });
const wire = (from, to) => { const [a, b] = [from, to].map((end) => { const [node, port] = end.split("."); return { node, port }; }); return { from: a, to: b }; };

async function runWith(t, { nodes, links = [], answers = [], catalog, run = {} }) {
  const srv = await startMockServer(); t.after(() => srv.close());
  const asked = [], said = [];
  srv.script("POST /api/v1/chat/completions", (req) => {
    const answer = answers[asked.length] ?? "DONE";
    asked.push(req.json);
    return typeof answer === "string" ? { json: { choices: [{ message: { content: answer } }], cost: 0.01 } } : answer;
  });
  const wf = Workflow.fromJSON({ v: 1, nodes, links }, { ...mockOpts(srv), catalog });
  const ended = await wf.run({}, { onProgress: (event) => said.push(event), ...run }).then((result) => ({ result }), (error) => ({ error, result: error.result }));
  return { ...ended, asked, said, texts: asked.map((body) => JSON.stringify(body)) };
}
const picturesIn = (body) => body.messages.flatMap(({ content }) => content).filter((part) => part.type === "image_url").map((part) => part.image_url.url);

test("a failed check is repaired with a diff, and the finished circuit comes with its files", async (t) => {
  const sketch = { id: "sketch", type: "upload", fields: { image: PNG_DATA_URL } };
  const { result, asked, texts, said } = await runWith(t, {
    nodes: [sketch, step("lamp", "circuit")], links: [wire("sketch.image", "lamp.image")],
    answers: [fenced(board("leds: false D1 has no resistor")), fix("leds: false D1 has no resistor", "D1 has its resistor R1"), "DONE"],
  });
  const { out } = result.nodes.lamp;
  assert.match(out.report, /^finished: all 3 checks passed in simulation, no board was built or tested\n/);
  for (const port of NODE_TYPES.circuit.outputs) assert.ok(out[port.name], port.name);
  assert.match(out.files, /^data:application\/zip;base64,/);
  assert.match(readCircuit(out.circuit).code, /has its resistor R1/);
  assert.deepEqual(result.warnings, []);
  assert.equal(asked.length, 3, "one design, one repair, one comparison with the sketch");
  assert.match(texts[0], /CONTRACT OF A CIRCUIT/);
  assert.equal(picturesIn(asked[0]).length, 1, "the sketch");
  assert.match(texts[1], /FAILED leds: D1 has no resistor/);
  assert.equal(picturesIn(asked[1]).length, 2, "the schematic and the board, as they are now");
  assert.match(texts[2], /No check says whether this is the right circuit/);
  assert.equal(picturesIn(asked[2]).length, 3, "the sketch is there again to compare with");
  assert.ok(said.some((event) => event.type === "node-live" && /^data:image\/png/.test(event.picture)), "the person who waits sees the schematic");
});

test("a circuit with a failed check is shown and marked, and has no files for a factory", async (t) => {
  const bad = board("leds: false D1 burns", "voltages: null the range of U1 is not known");
  const { result, asked } = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 1 })], answers: [fenced(bad), "I cannot."] });
  const { out, status } = result.nodes.lamp;
  assert.equal(status, "done");
  assert.match(out.report, /^NOT FINISHED: 1 of 3 checks failed \(leds\)\. There are no files for the factory\n[\s\S]*FAILED leds: D1 burns/);
  assert.ok(out.board && out.schematic && out.model && out.parts && out.circuit);
  assert.equal(out.files, undefined);
  assert.deepEqual(result.warnings.map(({ code, nodeId }) => [code, nodeId]), [["not-finished", "lamp"]]);
  assert.equal(asked.length, 2);
});

test("a check that could not be made is no pass, and the model may not make up a number for it", async (t) => {
  const open = board("voltages: null the range of U1 is not known");
  const { result, asked, texts } = await runWith(t, { nodes: [step("lamp", "circuit")], answers: [fenced(open), "DONE"] });
  const { out } = result.nodes.lamp;
  assert.match(out.report, /^NOT FULLY CHECKED: 1 of 3 checks could not be made \(voltages\)\. This is not a pass/);
  assert.ok(out.files, "nothing failed, so the files are there, and the report says what is open");
  assert.equal(result.warnings[0].code, "not-finished");
  assert.match(texts[1], /Never make one up/);
  assert.equal(asked.length, 2, "and it is asked once, not until the rounds are used up");
  assert.match(hardwareVerdict({ checks: {} }, "circuit"), /^NOT FULLY CHECKED/);
});

test("the best attempt is kept, and a worse one is undone and named", async (t) => {
  const first = board("leds: false D1 burns", "routed: fine");
  const { result, texts } = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 2 })], answers: [fenced(first),
    diffOf("circuit.tsx", "// routed: fine", "// routed: false two wires cross\n+// nets: false GND is open"), "DONE"] });
  assert.match(texts[2], /made it worse and was undone:\\nleds: D1 burns\\nrouted: two wires cross\\nnets: GND is open/);
  assert.equal(readCircuit(result.nodes.lamp.out.circuit).code, first.trimEnd());
});

test("a failed check that the next attempt only hides is no repair", async (t) => {
  const { result, texts } = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 2 })],
    answers: [fenced(board("voltages: false MK1 gets 5 V and takes 3.6 V")), fix("voltages: false MK1 gets 5 V and takes 3.6 V", "voltages: null the range of MK1 is not known"), "DONE"] });
  const { out } = result.nodes.lamp;
  assert.match(out.report, /^NOT FINISHED: 1 of 3 checks failed \(voltages\)/);
  assert.equal(out.files, undefined, "nobody may order a board whose known fault only went out of sight");
  assert.match(texts[2], /undone:\\nvoltages: failed before, and now it cannot be checked: the range of MK1 is not known/);
});

test("with an earlier circuit the prompt is a change, and only the change is paid for", async (t) => {
  const made = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 0 })], answers: [fenced(board("one light"))] });
  const { result, asked, texts } = await runWith(t, {
    nodes: [{ id: "saved", type: "text", fields: { text: made.result.nodes.lamp.out.circuit } }, step("more", "circuit", { prompt: "add a button", rounds: 0 })],
    links: [wire("saved.text", "more.circuit")], answers: [fix("one light", "one light and a button")],
  });
  assert.match(readCircuit(result.nodes.more.out.circuit).code, /one light and a button/);
  assert.equal(asked.length, 1);
  assert.match(texts[0], /REQUESTED CHANGE\\nadd a button/);
});

test("the case goes around the board of the circuit, and says when that board is not finished", async (t) => {
  const graph = (notes) => ({ nodes: [step("lamp", "circuit", { rounds: 0 }), step("box", "case", { rounds: 2 })], links: [wire("lamp.circuit", "box.circuit"), wire("lamp.model", "box.mesh")],
    answers: [fenced(board(...notes)), fenced(CASE), "DONE"] });
  const good = await runWith(t, graph([])), { out } = good.result.nodes.box;
  assert.match(out.report, /^finished: all 2 checks passed in simulation, nothing was printed/);
  assert.match(good.texts[1], /CONTRACT OF A CASE, board 20 mm wide/);
  assert.match(Buffer.from(out.model.split(",")[1], "base64").toString("latin1"), /case with its board/);
  assert.ok(out.image && out.files);
  const bad = await runWith(t, graph(["leds: false D1 burns"]));
  assert.match(bad.result.nodes.box.out.report, /^NOT FINISHED: 1 of 3 checks failed \(circuit\)\. There are no files for the printer/);
  assert.equal(bad.result.nodes.box.out.files, undefined);
  assert.equal(bad.asked.length, 3, "no repair of the case can mend the board, so none is paid for");
});

test("an optional picture that was left out is no picture", async (t) => {
  const { result, asked } = await runWith(t, { nodes: [{ id: "sketch", type: "upload", fields: { image: "", optional: true } }, step("lamp", "circuit", { rounds: 0 })], links: [wire("sketch.image", "lamp.image")], answers: [fenced(board())] });
  assert.match(result.nodes.lamp.out.report, /^finished/);
  assert.equal(typeof asked[0].messages[1].content, "string");
});

test("an answer without code ends the step, and a circuit without a board too. What was written is not lost", async (t) => {
  const none = await runWith(t, { nodes: [step("lamp", "circuit")], answers: ["What voltage do you have?"] });
  assert.match(none.error.message, /answered without code for a circuit/);
  assert.deepEqual([none.result.errors[0].code, none.result.errors[0].text], ["empty-result", "What voltage do you have?"]);
  assert.equal(none.result.costUsd, 0.01);
  const empty = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 1 })], answers: [fenced(board("no board")), "DONE"] });
  assert.match(empty.error.message, /the circuit cannot be shown: compiles: the code has no board/);
  assert.equal(empty.result.errors[0].code, "empty-result", "as docs/SPEC-engine.md says");
  assert.match(empty.result.errors[0].text, /<led name="D1"/);
  assert.equal(hardwareCodeOf("Use `<board>` for it.\n```\nnpm install\n```", "circuit"), null);
  assert.equal(hardwareCodeOf(CASE, "case"), CASE);
});

test("without the kit, or with one that cannot work here, nothing is paid for", async (t) => {
  const nodes = [{ id: "text", type: "llm", fields: { model: "test/engineer", prompt: "an idea" } }, step("lamp", "circuit")], links = [wire("text.text", "lamp.prompt")];
  const refused = async (env, pattern, more = [], wires = []) => {
    Object.assign(process.env, env);
    try {
      const { error, asked } = await runWith(t, { nodes: [...nodes, ...more], links: [...links, ...wires] });
      assert.equal(error.code, "missing-tool"); assert.match(error.message, pattern); assert.equal(asked.length, 0);
    } finally { delete process.env.KIT_MODE; process.env.NANOODLE_CIRCUIT_KIT = KIT; }
  };
  await refused({ NANOODLE_CIRCUIT_KIT: "/nowhere" }, /needs the circuit kit \(not found where NANOODLE_CIRCUIT_KIT points\)[\s\S]*\(node lamp\)/);
  await refused({ KIT_MODE: "broken" }, /could not start its sandbox/);
  await refused({ KIT_MODE: "old" }, /speaks version 0/);
  await refused({ KIT_MODE: "flat" }, /cannot draw in 3D[\s\S]*\(node box\)/, [step("box", "case")], [wire("lamp.circuit", "box.circuit")]);
  delete process.env.NANOODLE_CIRCUIT_KIT;
  await refused({}, /not found\)/);
});

test("a kit that ends in the middle is asked again, and then the design goes along with the error", async (t) => {
  const log = join(mkdtempSync(join(tmpdir(), "kit-")), "log"); t.after(() => rmSync(join(log, ".."), { recursive: true }));
  kitMode(t, { KIT_MODE: "crash", KIT_LOG: log, TEST_API_KEY: "secret" });
  const { error, result, asked } = await runWith(t, { nodes: [step("lamp", "circuit")], answers: [fenced(board("a good lamp"))] });
  assert.match(error.message, /the circuit kit ended without an answer: out of memory/);
  assert.equal(result.errors[0].code, "media-failed");
  assert.match(result.errors[0].text, /a good lamp/);
  assert.equal(asked.length, 1, "no repair is paid for when none can be checked");
  const jobs = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(jobs.map((job) => job.do), ["hello", "contract", "circuit", "circuit"]);
  assert.deepEqual(jobs[0].env, [], "the kit gets no key");
});

test("a change or a repair that the kit could not check is paid for, so it is not lost", async (t) => {
  const made = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 0 })], answers: [fenced(board("one light"))] });
  const change = await runWith(t, {
    nodes: [{ id: "saved", type: "text", fields: { text: made.result.nodes.lamp.out.circuit } }, step("more", "circuit", { prompt: "add a button" })],
    links: [wire("saved.text", "more.circuit")], answers: [fix("one light", "one light and a button\n+// too much for the kit")],
  });
  assert.match(change.error.message, /the change could not be made: .*the circuit kit ended without an answer/);
  assert.equal(change.result.errors[0].code, "media-failed");
  assert.match(change.result.errors[0].text, /one light and a button/, "what the model wrote, not the circuit that came in");
  const none = await runWith(t, {
    nodes: [{ id: "saved", type: "text", fields: { text: made.result.nodes.lamp.out.circuit } }, step("more", "circuit", { prompt: "add a button", rounds: 1 })],
    links: [wire("saved.text", "more.circuit")], answers: ["Which button do you want?"],
  });
  assert.equal(none.result.errors[0].text, "Which button do you want?");
  const repair = await runWith(t, { nodes: [step("lamp", "circuit")], answers: [fenced(board("leds: false D1 burns")), fix("leds: false D1 burns", "D1 has its resistor R1\n+// too much for the kit")] });
  const { report } = repair.result.nodes.lamp.out;
  assert.match(report, /^NOT FINISHED[\s\S]*could not be checked, so it is not in this result:\n[\s\S]*D1 has its resistor R1[\s\S]*\nstopped early: .*ended without an answer/);
  assert.equal(repair.asked.length, 2);
});

test("a stop in the middle ends the kit too, and what was written stays in the report", async (t) => {
  const log = join(mkdtempSync(join(tmpdir(), "kit-")), "log"); t.after(() => rmSync(join(log, ".."), { recursive: true }));
  kitMode(t, { KIT_MODE: "slow", KIT_LOG: log });
  const stop = new AbortController(), wait = setInterval(() => { if (existsSync(log) && /"do":"circuit"/.test(readFileSync(log, "utf8"))) stop.abort(); }, 20);
  t.after(() => clearInterval(wait));
  const { error, asked } = await runWith(t, { nodes: [step("lamp", "circuit")], answers: [fenced(board())], run: { signal: stop.signal } });
  assert.equal(error.code, "aborted");
  assert.equal(asked.length, 1);
  assert.match(error.result.errors[0].text, /<led name="D1"/, "the design was paid for");
  const { pid } = JSON.parse(readFileSync(log, "utf8").trim().split("\n").at(-1));
  const isThere = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let i = 0; isThere() && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(isThere(), false);
});

test("wires and pictures that cannot work are refused before anything is paid for", async (t) => {
  const answers = [fenced(board())], lamp = step("lamp", "circuit"), box = step("box", "case");
  const refused = async (nodes, links, pattern) => {
    const { error, asked } = await runWith(t, { nodes, links, answers, catalog: MODELS }).catch((e) => ({ error: e, asked: [] }));
    assert.match(error?.message ?? "no error", pattern); assert.equal(asked.length, 0);
  };
  await refused([box], [], /no circuit — wire the circuit output/);
  await refused([lamp, box], [wire("lamp.netlist", "box.circuit")], /takes only the “circuit” output/);
  await refused([{ id: "say", type: "llm", fields: { model: "test/engineer", prompt: "x" } }, box], [wire("say.text", "box.circuit")], /takes only the “circuit” output/);
  await refused([{ id: "say", type: "text", fields: { text: "a lamp with two lights" } }, box], [wire("say.text", "box.circuit")], /is not a circuit/);
  await refused([lamp, step("write", "llm")], [wire("lamp.files", "write.document")], /are for you to save/);
  await refused([step("lamp", "circuit", { prompt: " " })], [], /describe what the circuit should do/);
  const stl = "data:model/stl;base64," + Buffer.from("solid lamp\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid lamp\n").toString("base64");
  await refused([lamp, box, { id: "shape", type: "mupload", fields: { model: stl } }], [wire("lamp.circuit", "box.circuit"), wire("shape.model", "box.mesh")], /This 3D file is STL, and box takes GLB/);
  await refused([{ id: "sketch", type: "upload", fields: { image: PNG_DATA_URL } }, step("lamp", "circuit", { model: "test/blind" })], [wire("sketch.image", "lamp.image")], /cannot see images/);
});

test("the command line saves pictures, model, archive and texts", async (t) => {
  const srv = await startMockServer(); t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", { json: { choices: [{ message: { content: fenced(board("voltages: null the range of U1 is not known")) } }], cost: 0.01 } });
  const cwd = await cliFolder(t, { "graph.json": { v: 1, nodes: [step("lamp", "circuit", { rounds: 0 })], links: [] } });
  const { status, report, stderr } = await runCli(["run", "graph.json", "--json", "--out", "out", "--save-step", "lamp"], { cwd, env: { NANOGPT_API_KEY: "test-key", NANOGPT_BASE_URL: srv.url } });
  assert.equal(status, 0, stderr);
  assert.match(report.outputs.lamp, /lamp\.png$/);
  const extra = report.extraOutputs.lamp;
  assert.match(extra.schematic, /lamp_schematic\.png$/); assert.match(extra.model, /lamp_model\.glb$/); assert.match(extra.files, /lamp_files\.zip$/);
  assert.equal(readFileSync(join(cwd, extra.files)).toString("latin1", 0, 2), "PK");
  assert.match(extra.parts, /^1 x LED/); assert.match(extra.report, /^NOT FULLY CHECKED/);
  assert.match(readFileSync(join(cwd, report.stepFiles.lamp.netlist), "utf8"), /^NETS/);
  assert.match(report.stepFiles.lamp.circuit, /\.json$/);
  assert.equal(report.warnings[0].code, "not-finished");
});

test("the kit itself is found as a folder too, and refuses what is no job", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kit-")); t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(join(dir, "kit.mjs"), readFileSync(KIT));
  process.env.NANOODLE_CIRCUIT_KIT = dir;
  try { assert.equal((await askKit({ do: "contract", step: "circuit" })).text, "CONTRACT OF A CIRCUIT"); await assert.rejects(askKit({ do: "nothing" }), { code: "media-failed" }); }
  finally { process.env.NANOODLE_CIRCUIT_KIT = KIT; }
});

test("the estimate counts a design, a repair and a comparison, and says that it is a guess", () => {
  const cost = (fields, type = "circuit", links = []) => estimateGraphCost({ nodes: [step("lamp", type, fields), { id: "saved", type: "text", fields: { text: "{}" } }], links }, MODELS);
  const usual = cost({});
  assert.equal(usual.usd.toFixed(4), "0.0620"); assert.equal(usual.items[0].basis, "guess");
  assert.equal(cost({}, "case").usd, usual.usd);
  assert.equal(cost({ rounds: 0 }).usd.toFixed(4), "0.0240");
  assert.equal(cost({ rounds: 1 }, "circuit", [wire("saved.text", "lamp.circuit")]).usd.toFixed(4), "0.0190");
  assert.ok(cost({ reasoningEffort: "high" }).usd > 2 * usual.usd);
  const pictures = (count, fields) => cost(fields, "circuit", Array.from({ length: count }, (_, i) => wire("sketch.image", `lamp.image${i ? i + 1 : ""}`))).usd;
  assert.equal(pictures(1), usual.usd, "one sketch is in the measured sizes");
  assert.equal((pictures(4) - usual.usd).toFixed(4), "0.0066", "three more, in the design and in the comparison");
  assert.equal((pictures(4, { rounds: 0 }) - pictures(1, { rounds: 0 })).toFixed(4), "0.0033");
});

test("the person who waits reads that a check is repaired, not that something is improved", () => {
  assert.equal(liveLine({ stage: "repair", round: 1, rounds: 4 }, "circuit"), "Repair 1 of 4");
  assert.equal(liveLine({ stage: "repair", round: 2, rounds: 4 }, "case"), "Repair 2 of 4");
});

test("the example for a candle light is a workflow that only lacks its kit and a key", () => {
  const graph = JSON.parse(readFileSync(new URL("../examples/candle-light.json", import.meta.url), "utf8")), wf = Workflow.fromJSON(graph);
  assert.deepEqual(wf.warnings ?? [], []);
  assert.deepEqual(graph.nodes.map((node) => node.type).sort(), ["case", "circuit", "join", "llm", "text", "upload"]);
});
