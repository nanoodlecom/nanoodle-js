import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { estimateGraphCost, Workflow } from "../src/index.mjs";
import { readCircuit } from "../src/circuit-text.mjs";
import { askKit } from "../src/circuit-host.mjs";
import { NODE_TYPES } from "../src/graph.mjs";
import { hardwareCodeOf, hardwareVerdict, measured, pointsOf, sizeOf } from "../src/hardware.mjs";
import { liveLine } from "../src/live-panel.mjs";
import { checkCircuitInput } from "../src/browser.mjs";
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

/** What a model answers to the two questions around a design: what is asked for, and how the result compares with it. */
const listOf = (asked, search) => JSON.stringify({ asked, ...(search && { search }) });
const found = (...states) => "My answer:\n```json\n" + JSON.stringify({ points: states.map((state, i) => { const [is, why = "I looked"] = state.split(": "); return { n: i + 1, state: is, why }; }) }) + "\n```";

/**
 * plans and looks answer those questions, each list in its order. Unless a test says otherwise one thing is asked for, and it is there.
 * answers are for the requests that write code. Of these are asked and texts, and order has all of them.
 */
async function runWith(t, { nodes, links = [], answers = [], plans = [], looks = [], catalog, run = {} }) {
  const srv = await startMockServer(); t.after(() => srv.close());
  const asked = [], planned = [], compared = [], order = [], said = [];
  srv.script("POST /api/v1/chat/completions", (req) => {
    const words = JSON.stringify(req.json.messages[0]), [kind, list, mine, usual] = /You prepare the work of/.test(words) ? ["plan", planned, plans, listOf(["a lamp"], [])]
      : /You compare a finished design/.test(words) ? ["compare", compared, looks, found("there")] : ["code", asked, answers, "DONE"];
    const answer = mine[list.length] ?? usual;
    list.push(req.json); order.push(kind);
    return typeof answer === "string" ? { json: { choices: [{ message: { content: answer } }], cost: 0.01 } } : answer;
  });
  const wf = Workflow.fromJSON({ v: 1, nodes, links }, { ...mockOpts(srv), catalog });
  const ended = await wf.run({}, { onProgress: (event) => said.push(event), ...run }).then((result) => ({ result }), (error) => ({ error, result: error.result }));
  return { ...ended, asked, planned, compared, order, said, texts: asked.map((body) => JSON.stringify(body)) };
}
const all = (bodies) => bodies.map((body) => JSON.stringify(body)).join("\n");
const picturesIn = (body) => body.messages.flatMap(({ content }) => content).filter((part) => part.type === "image_url").map((part) => part.image_url.url);

test("a failed check is repaired with a diff, and the finished circuit comes with its files", async (t) => {
  const sketch = { id: "sketch", type: "upload", fields: { image: PNG_DATA_URL } };
  const { result, asked, planned, compared, order, texts, said } = await runWith(t, {
    nodes: [sketch, step("lamp", "circuit")], links: [wire("sketch.image", "lamp.image")],
    answers: [fenced(board("leds: false D1 has no resistor")), fix("leds: false D1 has no resistor", "D1 has its resistor R1")],
  });
  const { out } = result.nodes.lamp;
  assert.match(out.report, /^finished: all 3 checks passed in simulation, no board was built or tested\n/);
  for (const port of NODE_TYPES.circuit.outputs) assert.ok(out[port.name], port.name);
  assert.match(out.files, /^data:application\/zip;base64,/);
  assert.match(readCircuit(out.circuit).code, /has its resistor R1/);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(order, ["plan", "code", "code", "compare"], "a list, a design, a repair, and a comparison as soon as the checks hold");
  assert.match(texts[0], /CONTRACT OF A CIRCUIT/);
  assert.equal(picturesIn(asked[0]).length, 1, "the sketch");
  assert.match(texts[1], /FAILED leds: D1 has no resistor/);
  assert.equal(picturesIn(asked[1]).length, 2, "the schematic and the board, as they are now");
  assert.equal(picturesIn(planned[0]).length, 1, "the list is read from the sketch too");
  assert.doesNotMatch(all(planned), /CONTRACT OF A CIRCUIT/, "and does without the long contract");
  assert.match(all(planned), /How the finished object looks, and where something sits on it[^.]*, is for the case: leave that out/, "a flat board cannot have a button on the side of a candle");
  assert.match(all(compared), /for a point about where something sits on the finished object, judge whether the part is on the board/);
  assert.equal(picturesIn(compared[0]).length, 3, "the sketch is there again to compare with");
  assert.match(all(compared), /1 x LED[\s\S]*GND D1\.cathode[\s\S]*has its resistor R1/, "with parts, wires and code");
  assert.ok(said.some((event) => event.type === "node-live" && /^data:image\/png/.test(event.picture)), "the person who waits sees the schematic");
});

test("a circuit with a failed check is shown and marked, and has no files for a factory", async (t) => {
  const bad = board("leds: false D1 burns", "voltages: null the range of U1 is not known");
  const { result, asked, compared } = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 1 })], answers: [fenced(bad), "I cannot."] });
  const { out, status } = result.nodes.lamp;
  assert.equal(status, "done");
  assert.match(out.report, /^NOT FINISHED: 1 of 3 checks failed \(leds\)\. There are no files for the factory\n[\s\S]*FAILED leds: D1 burns/);
  assert.ok(out.board && out.schematic && out.model && out.parts && out.circuit);
  assert.equal(out.files, undefined);
  assert.deepEqual(result.warnings.map(({ code, nodeId }) => [code, nodeId]), [["not-finished", "lamp"]]);
  assert.equal(asked.length, 2);
  assert.equal(compared.length, 0, "there is nothing to compare before the checks hold");
  assert.match(out.report, /ASKED FOR, AND NOT COMPARED WITH THIS RESULT[^\n]*\n- a lamp\n/);
});

test("a check that could not be made is no pass, and the model may not make up a number for it", async (t) => {
  const open = board("voltages: null the range of U1 is not known");
  const { result, texts, order } = await runWith(t, { nodes: [step("lamp", "circuit")], answers: [fenced(open), "DONE"], looks: [found("missing: there is no lamp")] });
  const { out } = result.nodes.lamp;
  assert.match(out.report, /^NOT AS ASKED: [^\n]*Besides, 1 of 3 checks could not be made \(voltages\)\n/);
  assert.ok(out.files, "nothing failed, so the files are there, and the report says what is open");
  assert.equal(result.warnings[0].code, "not-finished");
  assert.match(texts[1], /Never make one up/);
  assert.deepEqual(order, ["plan", "code", "compare", "code"], "and it is asked once, not until the rounds are used up");
  const alone = await runWith(t, { nodes: [step("lamp", "circuit")], answers: [fenced(open)] });
  assert.match(alone.result.nodes.lamp.out.report, /^NOT FULLY CHECKED: 1 of 3 checks could not be made \(voltages\)\. This is not a pass: make them yourself before you order it\n/);
  assert.deepEqual(alone.order, ["plan", "code", "compare"], "a check that only a person can make is left to the person, and no repair is paid for it");
  assert.match(hardwareVerdict({ checks: {} }, "circuit"), /^NOT FULLY CHECKED/);
});

test("the best attempt is kept, and a worse one is undone and named", async (t) => {
  const first = board("leds: false D1 burns", "routed: fine");
  const { result, texts } = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 2 })], answers: [fenced(first),
    diffOf("circuit.tsx", "// routed: fine", "// routed: false two wires cross\n+// nets: false GND is open"), "DONE"] });
  assert.match(texts[2], /made it worse and was undone:\\nleds: D1 burns\\nrouted: two wires cross\\nnets: GND is open/);
  assert.equal(readCircuit(result.nodes.lamp.out.circuit).code, first.trimEnd());
});

test("a part of the table that has run out undoes no repair and starts none", async (t) => {
  const sold = "parts: null too few in stock, and the table has nothing else for the job. U1 has 3";
  const { result, order } = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 3 })],
    answers: [fenced(board("parts: false C1 is not sold any more")), fix("parts: false C1 is not sold any more", sold)] });
  const { out } = result.nodes.lamp;
  assert.match(out.report, /^NOT FULLY CHECKED: 1 of 4 checks could not be made \(parts\)/);
  assert.match(readCircuit(out.circuit).code, /too few in stock/, "the repair stays");
  assert.deepEqual(order, ["plan", "code", "code", "compare"], "no other round is paid for it");
});

test("a failed check that the next attempt only hides is no repair", async (t) => {
  const { result, texts } = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 2 })],
    answers: [fenced(board("voltages: false MK1 gets 5 V and takes 3.6 V")), fix("voltages: false MK1 gets 5 V and takes 3.6 V", "voltages: null the range of MK1 is not known"), "DONE"] });
  const { out } = result.nodes.lamp;
  assert.match(out.report, /^NOT FINISHED: 1 of 3 checks failed \(voltages\)/);
  assert.equal(out.files, undefined, "nobody may order a board whose known fault only went out of sight");
  assert.match(texts[2], /undone:\\nvoltages: failed before, and now it cannot be checked: the range of MK1 is not known/);
});

/** A board with so many lights, one line for each, and with the notes that say how its checks end. */
const lights = (count, ...notes) => board(...notes).replace(/ +<led name="D1" \/>\n/, Array.from({ length: count }, (_, i) => `    <led name="D${i + 1}" />\n`).join(""));
/** The diff from one file to another that share their first and last lines. */
function diffTo(a, b, file = "circuit.tsx") {
  const [from, to] = [a, b].map((text) => text.trimEnd().split("\n"));
  let top = 0, end = 0;
  while (from[top] === to[top]) top++;
  while (from.at(-1 - end) === to.at(-1 - end) && end < Math.min(from.length, to.length) - top) end++;
  const old = from.slice(top, from.length - end), now = to.slice(top, to.length - end);
  return `\`\`\`diff\n--- a/${file}\n+++ b/${file}\n@@ -${top},${old.length + 1} +${top},${now.length + 1} @@\n ${from[top - 1]}\n${[...old.map((l) => "-" + l), ...now.map((l) => "+" + l)].join("\n")}\n\`\`\``;
}
const ledsOf = (out) => readCircuit(out.circuit).code.match(/<led /g).length;
const CANDLE = listOf(["6 lights in a ring", "flame: 3 groups of lights that flicker separately", "goes together without soldering"], ["pdm microphone"]);
const STUCK = "routed: false the circuit was not finished after 60 s";

test("the trial of the candle: 12 lights that cannot be routed do not become 6 that can", async (t) => {
  const first = lights(12, STUCK), fewer = lights(6), moved = lights(12, "a larger board");
  const looks = [found("missing: there are only 3 lights in the ring", "missing: there are 2 groups", "there"), found("there", "there", "there")];
  const { result, order, texts } = await runWith(t, { nodes: [step("candle", "circuit")], plans: [CANDLE], answers: [fenced(first), diffTo(first, fewer), diffTo(first, moved)], looks });
  const { out } = result.nodes.candle;
  assert.equal(ledsOf(out), 12);
  assert.match(out.report, /^finished: all 3 checks passed/);
  assert.deepEqual(order, ["plan", "code", "code", "compare", "code", "compare"]);
  assert.match(texts[1], /FAILED routed[\s\S]*Nothing on the list may be taken away or made less to make a check pass/);
  assert.match(texts[2], /took away parts that are asked for, and was undone\. LED: 12 before, 6 now\.[\s\S]*6 lights in a ring: there are only 3 lights/, "and it learns why");

  // When no other repair comes, the board with a fault stands, and it gets no files.
  const ended = (await runWith(t, { nodes: [step("candle", "circuit", { rounds: 1 })], plans: [CANDLE], answers: [fenced(first), diffTo(first, fewer)], looks })).result;
  assert.match(ended.nodes.candle.out.report, /^NOT FINISHED: 1 of 4 checks failed \(routed\)/);
  assert.equal(ledsOf(ended.nodes.candle.out), 12);
  assert.equal(ended.nodes.candle.out.files, undefined);
});

test("a result whose checks hold but that lacks what was asked for is repaired, and compared again", async (t) => {
  const sketch = { id: "sketch", type: "upload", fields: { image: PNG_DATA_URL } };
  const { result, order, asked, texts, compared } = await runWith(t, { nodes: [sketch, step("candle", "circuit")], links: [wire("sketch.image", "candle.image")], plans: [CANDLE],
    answers: [fenced(lights(6)), diffTo(lights(6), lights(12))], looks: [found("missing: 3 of 6", "there", "there"), found("there: D7 to D12", "there", "cannot tell: that is up to the module")] });
  assert.deepEqual(order, ["plan", "code", "compare", "code", "compare"]);
  assert.match(texts[1], /This was asked for and is missing:\\n- 6 lights in a ring: 3 of 6/);
  assert.equal(picturesIn(asked[1]).length, 3, "the sketch is there again when something is missing from it");
  assert.match(all(compared), /1\. 6 lights in a ring\\n2\. flame: 3 groups[\s\S]*NUMBER OF PARTS\\n12 LED/);
  const { out } = result.nodes.candle;
  assert.match(out.report, /^NOT FULLY CHECKED: all 3 checks passed in simulation, but 1 of 3 points that were asked for could not be judged \(goes together without soldering\)\. Look at them yourself before you order it\n/);
  assert.match(out.report, /\nCANNOT TELL[^\n]*\n- goes together without soldering: that is up to the module\n[\s\S]*\nTHERE[^\n]*\n- 6 lights in a ring: D7 to D12\n/);
  assert.deepEqual(result.warnings.map(({ code }) => code), ["not-finished"]);
});

test("what is still missing when a repair had to be undone is named, and the result is not finished", async (t) => {
  const { result, order, texts } = await runWith(t, { nodes: [step("candle", "circuit", { rounds: 2 })], plans: [CANDLE], answers: [fenced(lights(6)), diffTo(lights(6), lights(12, STUCK)), "DONE"], looks: [found("missing: 3 of 6", "there", "there")] });
  assert.deepEqual(order, ["plan", "code", "compare", "code", "code"]);
  assert.match(texts[2], /made it worse and was undone:\\nrouted: the circuit was not finished/);
  const { out } = result.nodes.candle;
  assert.match(out.report, /^NOT AS ASKED: 1 point that was asked for is missing \(6 lights in a ring\)\. All 3 checks passed in simulation, but they do not look for that\n\nMISSING[^\n]*\n- 6 lights in a ring: 3 of 6\n/);
  assert.ok(out.files && out.board, "its checks hold, so it is shown with its files");
  assert.deepEqual(result.warnings.map(({ code, message }) => [code, message]), [["not-finished", out.report.split("\n")[0]]]);
  assert.deepEqual(JSON.parse(out.circuit).missing, ["6 lights in a ring"]);
});

test("a repair may do with fewer parts when nothing that was asked for is missing then", async (t) => {
  const bad = lights(12, "voltages: false 5 V is too much"), chip = board().replace("led name", "chip name");
  const swapped = await runWith(t, { nodes: [step("candle", "circuit", { rounds: 1 })], plans: [CANDLE], answers: [fenced(bad), diffTo(bad, chip)], looks: [found("there: in one chip", "there", "there")] });
  assert.deepEqual(swapped.order, ["plan", "code", "code", "compare"]);
  assert.match(JSON.stringify(swapped.compared[0]), /TAKEN AWAY BY THE LAST CHANGE\\nLED: 12 before, 0 now\\n/, "the comparison knows what went");
  // Whoever took the lights away also says that none is missing, so a person has to count.
  const { out } = swapped.result.nodes.candle;
  assert.match(out.report, /^NOT COMPARED: all 3 checks passed in simulation, but a repair took parts away \(LED: 12 before, 0 now\), and only the model that did it says that nothing is missing\. Count them yourself before you order it\n[\s\S]*\nREMARKS\n- A repair did with fewer parts[^\n]*LED: 12 before, 0 now/);
  assert.equal(swapped.result.warnings[0].code, "not-finished"); assert.ok(out.files);
  assert.equal(JSON.parse(out.circuit).compared, false, "a case around it says so too");
  // A resistor only serves the others. The comparison comes when the checks hold, and not for its sake.
  const resistors = (count, ...notes) => board(...notes).replace("  </board>", "    <resistor name=\"R1\" />\n".repeat(count) + "  </board>"), worn = resistors(2, "leds: false D1 burns", "voltages: false too much"), less = resistors(1, "leds: false D1 burns");
  const one = async (...plan) => (await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 1 })], plans: [listOf(plan)], answers: [fenced(worn), diffTo(worn, less)], looks: [found("missing: there is one")] }));
  const free = await one("a lamp"), drawn = await one("R1 and R2, 330 ohm each");
  assert.deepEqual(free.order, ["plan", "code", "code"]);
  assert.match(free.result.nodes.lamp.out.report, /^NOT FINISHED: 1 of 3/);
  assert.deepEqual(drawn.order, ["plan", "code", "code", "compare"]);
  assert.match(drawn.result.nodes.lamp.out.report, /^NOT FINISHED: 2 of 3/, "undone");
});

test("the same way out is not compared, and paid for, a second time", async (t) => {
  const first = lights(12, STUCK), fewer = lights(6), again = lights(6, "in other places"), none = lights(3);
  const { result, order, texts } = await runWith(t, { nodes: [step("candle", "circuit")], plans: [CANDLE], answers: [fenced(first), diffTo(first, fewer), diffTo(first, again), diffTo(first, none), diffTo(first, lights(12))],
    looks: [found("missing: there are only 3 lights in the ring", "there", "there"), found("there", "there", "there")] });
  assert.deepEqual(order, ["plan", "code", "code", "compare", "code", "code", "code", "compare"]);
  for (const text of [texts[3], texts[4]]) assert.match(text, /took away parts that are asked for, and was undone\. LED: 12 before, \d now\.[\s\S]*there are only 3 lights in the ring/, "the reason is known already");
  assert.equal(ledsOf(result.nodes.candle.out), 12); assert.match(result.nodes.candle.out.report, /^finished/);
});

test("a plug that goes is judged by the points that speak of plugs, and not by what was missing before", async (t) => {
  const plugs = (count, ...notes) => board(...notes).replace("  </board>", "    <pinheader name=\"J1\" />\n".repeat(count) + "  </board>"), list = [listOf(["the lights lie free in the middle", "power from USB-C"])];
  const three = plugs(3, "nets: false nothing plugs into J3", "leds: false D1 burns"), two = plugs(2, "leds: false D1 burns");
  const one = async (...states) => (await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 1 })], plans: list, answers: [fenced(three), diffTo(three, two)], looks: [found(...states)] })).result.nodes.lamp.out.report;
  assert.match(await one("missing: the module lies there", "there"), /^NOT FINISHED: 1 of 3 checks failed \(leds\)[^\n]*Besides, 1 point that was asked for is missing/, "the repair stands");
  assert.match(await one("there", "missing: no plug is left"), /^NOT FINISHED: 2 of 4 checks failed/, "and this one is undone");
});

test("a good repair is not refused because an earlier one that took away more was", async (t) => {
  const plugs = (count, leds, ...notes) => lights(leds, ...notes).replace("  </board>", "    <pinheader name=\"J1\" />\n".repeat(count) + "  </board>"), first = plugs(3, 12, STUCK);
  const { result, order } = await runWith(t, { nodes: [step("candle", "circuit")], plans: [listOf(["12 lights", "power from USB-C"])], answers: [fenced(first), diffTo(first, plugs(2, 6)), diffTo(first, plugs(2, 12))],
    looks: [found("missing: 6 of 12", "there"), found("there", "there")] });
  assert.deepEqual(order, ["plan", "code", "code", "compare", "code", "compare"], "without the spare plug, and with all lights, it is a repair of its own");
  assert.equal(ledsOf(result.nodes.candle.out), 12); assert.match(result.nodes.candle.out.report, /^finished/);
});

test("a comparison that leaves points out does not make a result finished", async (t) => {
  const { result, order } = await runWith(t, { nodes: [step("candle", "circuit")], plans: [CANDLE], answers: [fenced(lights(6))], looks: [found("there")] });
  assert.deepEqual(order, ["plan", "code", "compare"], "and it is not asked again");
  assert.match(result.nodes.candle.out.report, /^NOT COMPARED: all 3 checks passed in simulation, but the comparison with the request left out 2 of 3 points\. Go through them yourself before you order it\n\nCANNOT TELL[^\n]*\n- flame: 3 groups[^\n]*: the comparison did not say\n/);
  assert.equal(result.warnings[0].code, "not-finished");
  const states = (points) => pointsOf(JSON.stringify({ points }), ["a", "b", "c"]).map(({ state }) => state);
  assert.deepEqual(states([{ n: 1, state: "Missing." }, { n: 2, state: "partly there" }, { n: 3, state: "There." }]), ["missing", "missing", "there"], "a word of its own is not waved through");
  assert.deepEqual(states([{ n: 0, state: "missing" }, { n: 1, state: "there" }, { n: 2, state: "there" }]), ["missing", "there", "there"], "counted from 0");
  assert.deepEqual(states([{ n: "1.", state: "there" }, { n: "point 2", state: "not there" }, { n: 1, state: "missing" }, { n: 3, state: "there, I think" }]), ["missing", "missing", "cannot tell"]);
  // A list that is longer than it should be holds all the same.
  const many = Array.from({ length: 25 }, (_, i) => "point " + i), long = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 0 })], plans: [listOf(many)], answers: [fenced(board())], looks: [found(...many.map((_, i) => (i === 24 ? "missing: none" : "there")))] });
  assert.match(long.result.nodes.lamp.out.report, /^NOT AS ASKED: [^\n]*\(point 24\)/);
});

test("a point that the comparison could not judge keeps a result from being finished", async (t) => {
  const graph = { nodes: [step("lamp", "circuit", { rounds: 0 }), step("box", "case", { rounds: 0 })], links: [wire("lamp.circuit", "box.circuit")] };
  const { result, order } = await runWith(t, { ...graph, plans: [CANDLE, listOf(["a pillar", "it looks warm"])], answers: [fenced(board()), fenced(CASE)], looks: [found("there", "cannot tell: no picture shows it", "cannot tell"), found("there", "cannot tell")] });
  assert.deepEqual(order, ["plan", "code", "compare", "plan", "code", "compare"], "nobody pays for a repair of it");
  const { lamp, box } = result.nodes;
  assert.match(lamp.out.report, /^NOT FULLY CHECKED: all 3 checks passed in simulation, but 2 of 3 points that were asked for could not be judged \(flame: 3 groups[^\n]*\)\. Look at them yourself before you order it\n/);
  assert.ok(lamp.out.files, "as with an open check, the files are there");
  assert.equal(readCircuit(lamp.out.circuit).compared, false, "the board was not compared in full");
  assert.match(box.out.report, /^NOT COMPARED: [^\n]*the board inside was not compared with the request, or not all of it/);
  assert.deepEqual(result.warnings.map(({ code, nodeId }) => [code, nodeId]), [["not-finished", "lamp"], ["not-finished", "box"]]);
  const alone = { checks: { leds: { ok: true, why: "" } } }, points = [{ what: "a", state: "there", why: "" }, { what: "b", state: "cannot tell", why: "dark" }];
  assert.match(hardwareVerdict(alone, "case", { points }), /^NOT FULLY CHECKED: [^\n]*1 of 2 points[^\n]*\(b\)[^\n]*before you print it$/);
  assert.match(hardwareVerdict({ checks: { ...alone.checks, size: { ok: null, why: "" } } }, "case", { points }), /^NOT FULLY CHECKED: 1 of 2 checks could not be made \(size\)[^\n]*Besides, 1 of 2 points/);
});

/** The texts in an archive that the kit made: name → text. Read from its list, as any program for archives does. */
async function textsIn(url) {
  const bytes = Buffer.from(url.split(",")[1], "base64"), out = {}, { inflateRawSync } = await import("node:zlib");
  let end = bytes.length - 22; while (bytes.readUInt32LE(end) !== 0x06054b50) end--;
  for (let i = bytes.readUInt16LE(end + 10), at = bytes.readUInt32LE(end + 16); i--;) {
    const name = bytes.toString("utf8", at + 46, at + 46 + bytes.readUInt16LE(at + 28)), from = bytes.readUInt32LE(at + 42), body = from + 30 + bytes.readUInt16LE(from + 26) + bytes.readUInt16LE(from + 28), packed = bytes.subarray(body, body + bytes.readUInt32LE(at + 20));
    assert.equal(bytes.readUInt32LE(from), 0x04034b50, name); assert.equal(bytes.toString("utf8", from + 30, from + 30 + bytes.readUInt16LE(from + 26)), name);
    assert.ok(!(name in out), name + " is there once");
    const text = bytes.readUInt16LE(at + 10) ? inflateRawSync(packed) : packed; assert.equal(crc32(text), bytes.readUInt32LE(at + 16), name); assert.equal(text.length, bytes.readUInt32LE(at + 24));
    out[name] = text.toString("utf8"); at += 46 + bytes.readUInt16LE(at + 28) + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return out;
}

test("the archive for the factory or the printer says how the result ended, as the step does", async (t) => {
  const graph = { nodes: [step("lamp", "circuit", { rounds: 0 }), step("box", "case", { rounds: 0 })], links: [wire("lamp.circuit", "box.circuit")] };
  const { result } = await runWith(t, { ...graph, plans: [CANDLE, listOf(["a pillar"])], answers: [fenced(board()), fenced(CASE)], looks: [found("there", "missing: no groups", "there"), found("there")] });
  for (const [name, code] of [["lamp", "circuit.tsx"], ["box", "case.js"]]) {
    const { files, report } = result.nodes[name].out, texts = await textsIn(files), [verdict] = report.split("\n");
    assert.match(verdict, /^NOT AS ASKED: [^\n]*flame: 3 groups/); assert.equal(texts["report.txt"], report);
    assert.ok(texts["READ ME.txt"].startsWith(verdict + "\n\n"), texts["READ ME.txt"]); assert.match(texts["READ ME.txt"], /\n\nWhat to do with these files: ü\n$/, "and then what the kit wrote");
    assert.ok(texts[code], "all other files stay as they are");
  }
  const good = await runWith(t, { nodes: [step("lamp", "circuit")], answers: [fenced(board())] });
  assert.match((await textsIn(good.result.nodes.lamp.out.files))["READ ME.txt"], /^finished: all 3 checks passed in simulation, no board was built or tested\n\n/);
});

test("a board that came as a text and not from a Circuit step of the run is named as such", async (t) => {
  const { result } = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 0 }), step("box", "case", { rounds: 0 })], links: [wire("lamp.circuit", "box.circuit")], answers: [fenced(board()), fenced(CASE)] });
  assert.doesNotMatch(result.nodes.box.out.report, /came as a text/);
  const text = result.nodes.lamp.out.circuit, again = (nodes, links) => runWith(t, { nodes: [...nodes, step("box", "case", { rounds: 0 })], links, answers: [fenced(CASE)] });
  const saved = await again([{ id: "saved", type: "text", fields: { text } }], [wire("saved.text", "box.circuit")]);
  assert.match(saved.result.nodes.box.out.report, /^finished: [\s\S]*\nREMARKS\n- The board inside came as a text and not straight from a Circuit step\. What that text says of its checks was believed and not checked again\.\n/);
});

test("a repair that loses more of the request than it brings is undone", async (t) => {
  const two = board("a light and a button"), { result, texts } = await runWith(t, { nodes: [step("candle", "circuit", { rounds: 2 })], plans: [CANDLE], answers: [fenced(two), fix("a light and a button", "a ring and nothing else"), "DONE"],
    looks: [found("missing: no ring", "there", "there"), found("there", "missing: no groups", "missing: it has to be soldered")] });
  assert.match(texts[2], /left out more of what is asked for than there was missing before, and was undone/);
  assert.equal(readCircuit(result.nodes.candle.out.circuit).code, two.trimEnd());
  assert.match(result.nodes.candle.out.report, /^NOT AS ASKED: [^\n]*\(6 lights in a ring\)/);
});

test("an answer without a list does not stop the run, and the report says so", async (t) => {
  const own = JSON.stringify({ points: [{ point: "a lamp", state: "there", why: "D1" }, { point: "a button", state: "missing", why: "there is none" }] });
  for (const plan of ["I would use an LED.", "{\"asked\": [\"a lamp\"", "", "[]", "{\"asked\": \"a lamp\", \"search\": [3, null]}"]) {
    const { result, order, texts, compared } = await runWith(t, { nodes: [step("lamp", "circuit")], plans: [plan], answers: [fenced(board("one light")), fix("one light", "one light and a button")], looks: [own, found("there", "there")] });
    assert.deepEqual(order, ["plan", "code", "compare", "code", "compare"], plan);
    assert.doesNotMatch(texts[0], /ASKED FOR\./);
    assert.match(JSON.stringify(compared[0]), /Make a list first/);
    assert.match(JSON.stringify(compared[1]), /1\. a lamp\\n2\. a button/, "the list of the first comparison stands from then on");
    assert.match(result.nodes.lamp.out.report, /^finished[\s\S]*\nREMARKS\n- The model gave no list of what is asked for before it began/);
  }
});

test("a comparison that says nothing is none, and is not paid for twice", async (t) => {
  for (const look of ["It looks great!", "", found("cannot tell", "maybe", "probably there")]) {
    const { result, order } = await runWith(t, { nodes: [step("candle", "circuit")], plans: [CANDLE], answers: [fenced(lights(6))], looks: [look] });
    assert.deepEqual(order, ["plan", "code", "compare"]);
    assert.match(result.nodes.candle.out.report, /^NOT COMPARED: all 3 checks passed in simulation, but the result was not compared with the request\. Do that yourself before you order it\n/);
    assert.equal(result.warnings[0].code, "not-finished");
  }
  const failed = await runWith(t, { nodes: [step("candle", "circuit")], plans: [CANDLE], answers: [fenced(lights(6))], looks: [{ status: 500, json: { error: { message: "busy" } } }] });
  assert.deepEqual(failed.order, ["plan", "code", "compare"]);
  assert.match(failed.result.nodes.candle.out.report, /^NOT COMPARED[\s\S]*ASKED FOR, AND NOT COMPARED WITH THIS RESULT[^\n]*\n- 6 lights in a ring\n[\s\S]*\nstopped early: .*busy/, "the design was paid for and stays");
  assert.deepEqual(pointsOf(JSON.stringify({ points: [{ n: 2, state: "Missing", why: " a\n b " }, { n: "1", state: "there" }, null, { n: 9, state: "there" }] }), ["a", "b", "c"]),
    [{ what: "a", state: "there", why: "" }, { what: "b", state: "missing", why: "a b" }, { what: "c", state: "cannot tell", why: "the comparison did not say" }]);
});

test("there is an end to comparing, and no repair is paid for that nobody would compare", async (t) => {
  const steps = Array.from({ length: 9 }, (_, i) => "attempt " + i), never = found("missing: no ring", "there", "there");
  const { result, order } = await runWith(t, { nodes: [step("candle", "circuit", { rounds: 8 })], plans: [CANDLE], answers: [fenced(board(steps[0])), ...steps.slice(1).map((name, i) => fix(steps[i], name))], looks: Array(9).fill(never) });
  assert.deepEqual(order, ["plan", "code", "compare", "code", "compare", "code", "compare", "code", "compare"]);
  assert.match(result.nodes.candle.out.report, /^NOT AS ASKED/);
  // The easy way out again and again: one comparison is kept for the board that holds in the end.
  const bad = lights(12, STUCK), easy = [1, 2, 3, 4].map((n) => diffTo(bad, lights(n)));
  const last = await runWith(t, { nodes: [step("candle", "circuit", { rounds: 5 })], plans: [CANDLE], answers: [fenced(bad), ...easy, diffTo(bad, lights(12))], looks: [never, never, never, found("there", "there", "there")] });
  assert.deepEqual(last.order, ["plan", "code", "code", "compare", "code", "compare", "code", "compare", "code", "code", "compare"]);
  assert.match(last.result.nodes.candle.out.report, /^finished/);
});

test("parts that the table lacks are looked up before the design, and stay known in every repair", async (t) => {
  const log = join(mkdtempSync(join(tmpdir(), "kit-")), "log"); t.after(() => rmSync(join(log, ".."), { recursive: true }));
  kitMode(t, { KIT_LOG: log });
  const long = "a phrase that is a good deal longer than the sixty characters that the kit takes", many = ["pdm  microphone", long, ...Array.from({ length: 9 }, (_, i) => "part " + i)], bad = board("leds: false D1 burns");
  const plans = [listOf(["a lamp"], many)], answers = [fenced(bad), fix("leds: false D1 burns", "D1 has its resistor R1")];
  const { result, texts } = await runWith(t, { nodes: [step("lamp", "circuit")], plans, answers });
  const jobs = readFileSync(log, "utf8").trim().split("\n").map((entry) => JSON.parse(entry));
  assert.deepEqual(jobs.map((job) => job.do), ["hello", "contract", "parts", "circuit", "circuit"]);
  assert.deepEqual(jobs[2].queries, ["pdm microphone", long.slice(0, 60), ...many.slice(2, 8)]);
  for (const text of texts) assert.match(text, /FOUND IN THE PARTS SHOP[^"]*pdm microphone\\n- C9000, maker's name X0/);
  assert.doesNotMatch(result.nodes.lamp.out.report, /REMARKS/);
  for (const mode of ["offline", "no-parts"]) {
    process.env.KIT_MODE = mode;
    try {
      const without = await runWith(t, { nodes: [step("lamp", "circuit")], plans, answers });
      assert.match(without.texts[0], /The parts shop could not be asked for: pdm microphone,[^"]*Never make up a part number/, mode);
      assert.match(without.result.nodes.lamp.out.report, /^finished[\s\S]*\nREMARKS\n- Nobody could look up these parts: pdm microphone, /, mode);
    } finally { delete process.env.KIT_MODE; }
  }
});

test("the case has a list of its own, knows where things sit and what the thing does, and takes over what its board lacks", async (t) => {
  const round = listOf(["a round pillar", "button SW1 can be pressed from outside"]), graph = { nodes: [step("lamp", "circuit", { rounds: 0, prompt: "a light that goes out when you blow" }), step("box", "case", { rounds: 1, prompt: "like a pillar" })], links: [wire("lamp.circuit", "box.circuit")] };
  const { result, order, planned, texts, compared } = await runWith(t, { ...graph, plans: [listOf(["a lamp"]), round], answers: [fenced(board()), fenced(CASE), diffOf("case.js", "  const wall = 2;", "  const wall = 2, hole = 8;")], looks: [found("there"), found("there", "missing: the lid covers it"), found("there", "there")] });
  assert.deepEqual(order, ["plan", "code", "compare", "plan", "code", "compare", "code", "compare"]);
  for (const text of [JSON.stringify(planned[1]), texts[1], texts[2], JSON.stringify(compared[1])]) assert.match(text, /REQUEST\\nlike a pillar\\n\\nWHAT THE FINISHED THING DOES[^"]*\\na light that goes out when you blow\\n\\nWHERE THINGS SIT ON THE BOARD[^"]*\\n- LED red, switched together as RING: D1 at 3, 4\\n- push button: SW1 at -5, 0(?:\\n|")/);
  assert.doesNotMatch(JSON.stringify(planned[1]), /CONTRACT|resistor: R1/);
  assert.match(texts[2], /button SW1 can be pressed from outside: the lid covers it/);
  assert.match(result.nodes.box.out.report, /^finished: all 2 checks passed in simulation, nothing was printed\n/);

  const lacks = await runWith(t, { ...graph, plans: [CANDLE, round], answers: [fenced(board()), fenced(CASE)], looks: [found("missing: no ring", "there", "there"), found("there", "there")] });
  assert.match(lacks.result.nodes.box.out.report, /^NOT AS ASKED: 1 point that was asked for is missing \(on the board: 6 lights in a ring\)\. All 2 checks/);
  assert.equal(lacks.asked.length, 2, "the case cannot mend that");
  assert.deepEqual(lacks.result.warnings.map(({ nodeId }) => nodeId), ["lamp", "box"]);
  const unseen = await runWith(t, { ...graph, plans: [CANDLE, round], answers: [fenced(board()), fenced(CASE)], looks: ["no idea", found("there", "there")] });
  assert.match(unseen.result.nodes.box.out.report, /^NOT COMPARED: all 2 checks passed in simulation, but the board inside was not compared/);
  // The text of a circuit that says nothing of a comparison, because it comes from somewhere else, had none.
  const { compared: _, ...silent } = JSON.parse(result.nodes.lamp.out.circuit);
  const saved = await runWith(t, { nodes: [{ id: "saved", type: "text", fields: { text: JSON.stringify(silent) } }, graph.nodes[1]], links: [wire("saved.text", "box.circuit")], plans: [round], answers: [fenced(CASE)], looks: [found("there", "there")] });
  assert.match(saved.result.nodes.box.out.report, /^NOT COMPARED: [^\n]*the board inside was not compared/);
});

test("the size of the thing is measured: a flat board for a slim pillar is not as asked, whatever the model says of it", async (t) => {
  const plan = (...size) => JSON.stringify({ asked: ["a pillar"], size: { w: size[0], d: size[1], h: size[2], round: true } }), wide = board().replace('width="20mm" height="10mm"', 'width="46mm" height="72mm"');
  const graph = { nodes: [step("lamp", "circuit", { rounds: 1 }), step("box", "case", { rounds: 1 })], links: [wire("lamp.circuit", "box.circuit")] }, puck = CASE + "// size: 92 93 66\n", drum = CASE + "// size: 167 168 115\n";
  const slim = diffOf("circuit.tsx", '  <board width="46mm" height="72mm">', '  <board width="40mm" height="40mm">');
  const good = await runWith(t, { ...graph, plans: [plan(76, 76, 120), plan(200, 200, 30)], answers: [fenced(wide), slim, fenced(puck), diffOf("case.js", "// size: 92 93 66", "// size: 78 78 125")] });
  assert.match(good.texts[0], /HOW LARGE\\nThe finished object is about 76 x 76 x 120 mm[^"]*lies flat in it[^"]*at most 66 mm across and round/);
  assert.match(good.texts[1], /is missing:\\n- the board lies flat in the finished object, so it is at most 66 mm across and round: measured: 46 x 72 mm/);
  assert.match(good.texts[2], /The finished object is about 76 x 76 x 120 mm/, "the case takes over the size that its board was made for");
  for (const name of ["lamp", "box"]) assert.match(good.result.nodes[name].out.report, /^finished: /);
  assert.match(good.result.nodes.box.out.report, /- the object is about 76 x 76 x 120 mm large \(wide, deep, high\): measured: 78 x 78 x 125 mm/);

  const bad = await runWith(t, { ...graph, plans: [plan(76, 76, 120), plan(90, 90, 130)], answers: [fenced(wide), "DONE", fenced(drum), "DONE"] });
  assert.match(bad.result.nodes.lamp.out.report, /^NOT AS ASKED: 1 point that was asked for is missing \(the board lies flat/);
  assert.match(bad.result.nodes.box.out.report, /^NOT AS ASKED: 2 points[^\n]*the object is about 90 x 90 x 130 mm large/, "a board that does not fit says nothing about the size of its case");
  const silent = await runWith(t, { ...graph, plans: [plan(76, 76, 120)], answers: [fenced(board()), fenced(CASE)], looks: ["no idea"] });
  assert.match(silent.result.nodes.lamp.out.report, /^NOT COMPARED: /, "what is measured is no comparison");
});

test("a size is only judged when there is one, and a place for the board is measured around its middle", () => {
  for (const no of [undefined, null, "75", { w: 75, d: 75 }, { w: 5, d: 75, h: 90 }, { w: 75, d: 75, h: 1e9 }]) assert.equal(sizeOf(no), null);
  const circuit = (width, height, outline) => ({ outputs: { circuit: JSON.stringify({ format: "nanoodle-circuit/1", code: "", board: { width, height, outline } }) } });
  const square = [[-25, -25], [25, -25], [25, 25], [-25, 25]], state = (size, result, kind = "circuit") => measured(kind, sizeOf(size), result).map((p) => p.state).join();
  assert.equal(state({ w: 70, d: 70, h: 90 }, circuit(50, 50, square)), "there"); assert.equal(state({ w: 70, d: 70, h: 90, round: true }, circuit(50, 50, square)), "missing");
  assert.equal(state({ w: 40, d: 90, h: 20 }, circuit(75, 28)), "there", "it may lie the other way round"); assert.equal(state(null, circuit(900, 900)), "");
  assert.equal(state({ w: 80, d: 80, h: 120 }, {}, "case"), "", "an older kit does not say how large a case is"); assert.equal(state({ w: 80, d: 80, h: 120 }, { size: [110, 110, 90] }, "case"), "missing", "not of another shape");
});

test("a list that was paid for goes along with the error when no design follows", async (t) => {
  const { error, result, order } = await runWith(t, { nodes: [step("candle", "circuit")], plans: [CANDLE], answers: [{ status: 500, json: { error: { message: "busy" } } }] });
  assert.match(error.message, /busy/);
  assert.deepEqual(order, ["plan", "code"]);
  assert.match(result.errors[0].text, /6 lights in a ring/);
});

test("with an earlier circuit the prompt is a change, and no design is paid for", async (t) => {
  const made = await runWith(t, { nodes: [step("lamp", "circuit", { rounds: 0 })], answers: [fenced(board("one light"))] });
  const saved = { id: "saved", type: "text", fields: { text: made.result.nodes.lamp.out.circuit } };
  const red = "data:image/png;base64," + readFileSync(new URL("fixtures/media/nn-red.png", import.meta.url), "base64");
  const sketches = [PNG_DATA_URL, red].map((image, i) => ({ id: "sketch" + i, type: "upload", fields: { image } }));
  const nodes = [saved, ...sketches, step("more", "circuit", { prompt: "add a button", rounds: 0 })];
  const links = [wire("saved.text", "more.circuit"), wire("sketch0.image", "more.image"), wire("sketch1.image", "more.image2")];
  const { result, order, planned, asked, compared, texts } = await runWith(t, { nodes, links, answers: [fix("one light", "one light and a button")] });
  for (const body of [...planned, ...asked, ...compared]) assert.ok(picturesIn(body).includes(red), "the extra sketch goes with the list, the change and the comparison");
  const cost = (links) => estimateGraphCost({ nodes, links }, MODELS).usd;
  assert.equal((cost(links) - cost(links.slice(0, -1))).toFixed(4), "0.0033", "an extra sketch in all three requests");
  assert.match(readCircuit(result.nodes.more.out.circuit).code, /one light and a button/);
  assert.deepEqual(order, ["plan", "code", "compare"], "no new design, and the change is compared like one");
  assert.match(texts[0], /REQUESTED CHANGE\\nadd a button/);
  assert.match(all(compared), /made for this request:\\na lamp\\n\\nKeep it as it is, except for this change:\\nadd a button/, "what the circuit was made for goes along with it");
  assert.equal(JSON.parse(result.nodes.more.out.circuit).request, "a lamp Then changed: add a button");
});

test("a saved board that failed its checks stops a Case before even an unrelated request", async (t) => {
  const text = JSON.stringify({ format: "nanoodle-circuit/1", code: board(), board: {}, status: "failed", failed: ["design_rules"] });
  assert.doesNotThrow(() => checkCircuitInput("circuit", text), "a Circuit can repair this board");
  assert.throws(() => checkCircuitInput("case", JSON.stringify({ ...JSON.parse(text), status: "passed" })), /checks failed \(design rules\)/);
  const nodes = [step("writer", "llm"), { id: "saved", type: "text", fields: { text } }, step("box", "case")];
  const { error, order } = await runWith(t, { nodes, links: [wire("saved.text", "box.circuit")] });
  assert.equal(error.code, "invalid-input");
  assert.match(error.message, /checks failed \(design rules\).*A case around it would not fit/);
  assert.deepEqual(order, []);
});

test("the case goes around the board of the circuit, and is not paid for when that board failed its checks", async (t) => {
  const graph = (notes) => ({ nodes: [step("lamp", "circuit", { rounds: 0 }), step("box", "case", { rounds: 2 })], links: [wire("lamp.circuit", "box.circuit"), wire("lamp.model", "box.mesh")],
    answers: [fenced(board(...notes)), fenced(CASE)] });
  const good = await runWith(t, graph([])), { out } = good.result.nodes.box;
  assert.match(out.report, /^finished: all 2 checks passed in simulation, nothing was printed/);
  assert.match(good.texts[1], /CONTRACT OF A CASE, board 20 mm wide/);
  assert.match(Buffer.from(out.model.split(",")[1], "base64").toString("latin1"), /case with its board/);
  assert.ok(out.image && out.files);
  const bad = await runWith(t, graph(["leds: false D1 burns"]));
  const error = bad.result.errors.find(({ nodeId }) => nodeId === "box");
  assert.equal(error.code, "invalid-input"); assert.match(error.message, /the board is not finished: its checks failed[^\n]*nothing was paid for this step\. Run the Circuit step again first/);
  assert.equal(bad.asked.length, 1, "only the circuit was paid for");
  assert.match(bad.result.nodes.lamp.out.report, /^NOT FINISHED: 1 of 3 checks failed \(leds\)/, "the circuit's own result stays");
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
  assert.equal(none.result.costUsd, 0.02, "the list and the answer");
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
  await refused({}, /needs the circuit kit \(NANOODLE_CIRCUIT_KIT is not set\)[\s\S]*vendor\/circuit-kit of https:\/\/github\.com\/nanoodlecom\/nanoodle/);
});

test("a kit that ends in the middle is asked again, and then the design goes along with the error", async (t) => {
  const log = join(mkdtempSync(join(tmpdir(), "kit-")), "log"); t.after(() => rmSync(join(log, ".."), { recursive: true }));
  kitMode(t, { KIT_MODE: "crash", KIT_LOG: log, TEST_API_KEY: "secret" });
  const { error, result, order } = await runWith(t, { nodes: [step("lamp", "circuit")], answers: [fenced(board("a good lamp"))] });
  assert.match(error.message, /the circuit kit ended without an answer: out of memory/);
  assert.equal(result.errors[0].code, "media-failed");
  assert.match(result.errors[0].text, /a good lamp/);
  assert.deepEqual(order, ["plan", "code"], "no repair is paid for when none can be checked");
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

test("the price uses the same repair limit and effort as the requests, including literal wires", async (t) => {
  const effort = { id: "effort", type: "choice", fields: { options: "low\nhigh", selected: "high" } }, limit = { id: "limit", type: "text", fields: { text: "1" } };
  const initial = { reasoningEffort: "low", rounds: 0 }, nodes = [effort, limit, step("lamp", "circuit", initial)];
  const links = [wire("effort.text", "lamp.reasoningEffort"), wire("limit.text", "lamp.rounds")];
  const { asked } = await runWith(t, { nodes, links, answers: [fenced(board("leds: false D1 burns")), fix("leds: false D1 burns", "safe")] });
  assert.deepEqual(asked.map((body) => body.reasoning_effort), ["high", "high"]);
  for (const type of ["circuit", "case", "program"]) {
    const price = (fields, inputs = [], wires = []) => {
      const { usd, items } = estimateGraphCost({ nodes: [step("lamp", type, fields), ...inputs], links: wires }, MODELS);
      return [usd, items[0].guesses];
    };
    assert.deepEqual(price(initial, [effort, limit], links), price({ reasoningEffort: "high", rounds: 1 }), type);
    const empty = [effort, limit].map(({ id }) => ({ id, type: "text", fields: { text: " ", optional: true } }));
    const saved = { reasoningEffort: "high", rounds: 0 };
    assert.deepEqual(price(saved, empty, links), price(saved), "an empty optional input leaves the setting alone");
    for (const rounds of ["bad", "1e999", true, [0]]) assert.deepEqual(price({ rounds }), price({}), "a limit the step ignores means four repairs");
    if (type === "circuit") assert.deepEqual(price(saved, empty, [wire("limit.text", "lamp.circuit")]), price(saved), "a blank circuit means a new design");
  }
});

test("the estimate counts the list, a design, a repair and two comparisons, and says that it is a guess", () => {
  const cost = (fields, type = "circuit", links = []) => estimateGraphCost({ nodes: [step("lamp", type, fields), { id: "saved", type: "text", fields: { text: "{}" } }], links }, MODELS);
  const usual = cost({});
  assert.equal(usual.usd.toFixed(4), "0.0688"); assert.equal(usual.items[0].basis, "guess"); // 41,800 tokens in, 13,500 out
  assert.equal(cost({}, "case").usd, usual.usd);
  assert.equal(cost({ rounds: 0 }).usd.toFixed(4), "0.0373", "the list, the design and one comparison");
  const change = (rounds) => cost({ rounds }, "circuit", [wire("saved.text", "lamp.circuit")]).usd.toFixed(4);
  assert.deepEqual([0, 1, 4].map(change), ["0.0353", "0.0353", "0.0668"], "the list, the change and a comparison, then a repair and another one");
  assert.ok(cost({ reasoningEffort: "high" }).usd > 2 * usual.usd);
  const most = (fields, type, links) => cost(fields, type, links).items[0].guesses.join(" ").match(/With (all \d+|the 1) repairs? it can come to about \$([\d.]+)/)?.slice(1);
  assert.deepEqual(most({}), ["all 4", "0.152"], "100,800 tokens in, 25,500 out: 4 repairs and 4 comparisons"); // 1,800 + 9,000 + 4 x 14,000 + 4 x 8,500 and 1,000 + 6,500 + 4 x 3,000 + 4 x 1,500
  assert.deepEqual([most({ rounds: 1 }), most({ rounds: 99 }), most({ rounds: 0 })], [undefined, ["all 8", "0.232"], undefined], "no more than the estimate itself, no more than the step allows, and none");
  assert.deepEqual(most({ rounds: 1 }, "program"), ["the 1", "0.0278"]); assert.deepEqual(most({}, "program"), ["all 4", "0.0710"]); assert.equal(most({ rounds: 0 }, "program"), undefined);
  const pictures = (count, fields) => cost(fields, "circuit", Array.from({ length: count }, (_, i) => wire("sketch.image", `lamp.image${i ? i + 1 : ""}`))).usd;
  assert.equal(pictures(1), usual.usd, "one sketch is in the measured sizes");
  assert.equal((pictures(4) - usual.usd).toFixed(4), "0.0132", "three more, for the list, the design and both comparisons");
  assert.equal((pictures(4, { rounds: 0 }) - pictures(1, { rounds: 0 })).toFixed(4), "0.0099");
});

test("the person who waits reads that a check is repaired, not that something is improved", () => {
  assert.equal(liveLine({ stage: "repair", round: 1, rounds: 4 }, "circuit"), "Repair 1 of 4");
  assert.equal(liveLine({ stage: "repair", round: 2, rounds: 4 }, "case"), "Repair 2 of 4");
  assert.equal(liveLine({ stage: "plan", thinking: 40 }, "circuit"), "Planning · 40 words of thought");
  assert.equal(liveLine({ stage: "compare" }, "case"), "Comparing it with the request");
});

test("the example for a candle light is a workflow that only lacks its kit and a key", () => {
  const graph = JSON.parse(readFileSync(new URL("../examples/candle-light.json", import.meta.url), "utf8")), wf = Workflow.fromJSON(graph);
  assert.deepEqual(wf.warnings ?? [], []);
  assert.deepEqual(graph.nodes.map((node) => node.type).sort(), ["case", "circuit", "program", "text", "upload"]);
});
