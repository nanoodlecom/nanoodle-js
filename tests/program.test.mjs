// The Program step: what is read from a program without running it, and the conversation around it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { estimateGraphCost, Workflow } from "../src/index.mjs";
import { liveLine } from "../src/live-panel.mjs";
import { programOf } from "../src/program.mjs";
import { checkProgram, wiringOf } from "../src/program-check.mjs";
import { PythonError, readPython } from "../src/python-code.mjs";
import { cliFolder, runCli } from "./harness/cli.mjs";
import { mockOpts, PNG_DATA_URL, startMockServer } from "./harness/mock-server.mjs";

const fixture = (name) => readFileSync(new URL("fixtures/program/" + name, import.meta.url), "utf8");
const CANDLE = fixture("candle-circuit.json"), CODE = fixture("candle-code.py"), circuit = JSON.parse(CANDLE), wiring = wiringOf(circuit);
const put = (from, to, text = CODE) => { assert.ok(text.includes(from), from); return text.replace(from, to); };
const states = (code, board = wiring) => Object.fromEntries(Object.entries(checkProgram(code, board).checks).map(([name, { ok }]) => [name, ok]));
const why = (code, name, board = wiring) => checkProgram(code, board).checks[name].why;
/** A board in a few words: what each pin of a module goes to. */
const boardWith = (nets, parts = [], module = "Seeed Studio XIAO RP2040") => wiringOf({ parts: [{ ref: "U1", what: module, plugsInto: ["J1"] }, ...parts], nets: Object.entries(nets).map(([name, pins]) => ({ name, pins })) });
const lines = (...list) => ["import board, pwmio, digitalio", ...list].join("\n") + "\n";

test("Python is read to its end, whatever its form, and what is no Python is told with its line", () => {
  readPython(`from audiobusio import (PDMIn, I2SOut as Out,)
import board as b, time
@dec
async def f(a, *, b: int = 3, **more) -> None:
    """text
    over lines"""
    x: int = 3; y = x if a else [q for q in range(3) if q]
    async for i in g(): yield i
    return {**more, "a": 1}, {k: v for k, v in z}, {1, 2}
class A(B, key=1):
\tdef __init__(self): self.a, *self.b = 1, 2
with open("x") as f, lock: pass
with (open("x") as f, open("y")): pass
with (lock): pass
try:
    a = b = c[1:2, ::3]
except (ValueError, OSError) as e:
    raise RuntimeError("x") from e
else: pass
finally:
    del a[0]
if (n := 3) > 2 and not a is not b or c not in d: a **= 2
elif a: pass
else:
    lambda x, *y: (x, y)
while True:
    if a: break
    a = 0x1F + 1_000 + 1e-3 + .5 + 3j; print(f"{a!r:>{b}}", r'\\n', b"\\x00" b"a")
else: a = -b ** -c @ d // e
assert a, "no"
x = a if b else c, *d
v[i], w.x = 1, 2
é = 1 \\
  + 2
# the end, without a line of its own`);
  const at = (code, line, pattern) => assert.throws(() => readPython(code), (error) => { assert.ok(error instanceof PythonError, code); assert.equal(error.line, line, code); assert.match(error.message, pattern); return true; });
  at("a = 1\nb = foo(1,\nc = 2\n", 2, /opened here and never closed.*cut off/); at("x = 'abc\n", 1, /no closing quote/); at('"""a\nb', 1, /no closing quote/);
  at("if a:\nb = 1\n", 2, /has to follow/); at("a = 1\n  b = 2\n", 2, /does not open a block/); at("if a:\n    b\n  c\n", 3, /indented less/); at("def f(:):\n  pass\n", 1, /does not fit here/);
  at("a = )\n", 1, /closes nothing/); at("a = 1 +\n", 1, /ends too early/); at("while True\n  pass\n", 1, /ends too early/); at("1 = a\n", 1, /no name/); at("a = $b\n", 1, /no place/);
  at("Here is the program you asked for.\n", 1, /does not fit|is/); at("try:\n  a\nb = 1\n", 1, /neither/); at("for x in y:", 1, /./);
  assert.deepEqual(readPython(""), []);
});

test("the wires say what hangs on each pin, through resistors and transistors", () => {
  assert.deepEqual([wiring.ref, wiring.chip], ["U1", "RP2040"]);
  assert.deepEqual(wiring.pins.map(({ pin, role }) => `${pin} ${role}`), ["D0 drive", "D1 drive", "D2 drive", "D3 drive", "D4 button", "D7 pdm data", "D8 pdm clock"]);
  assert.equal(wiring.pins[3].on, "D7, D8, D9, D10, D11, D12 through Q4, wire GLOW_RING");
  assert.equal(wiring.pins[4].pressed, "low");
  const arm = boardWith({ PUMP: ["J1.D0", "Q1.gate"], DRAIN: ["Q1.drain", "J2.1"], SEEN: ["J1.D2", "J3.OUT"], SDA: ["J1.D4", "U2.SDA"], SCL: ["J1.D5", "U2.SCL"], GND: ["J1.GND", "Q1.source", "SW1.2"], KEY: ["J1.D6", "R1.1"], FAR: ["R1.2", "SW1.1", "R2.1"], V3V3: ["R2.2"], ONE: ["J1.D7", "R3.1"], LAMP: ["R3.2", "D1.anode"], FREE: ["J1.D8"], ROW: ["J1.D9", "D9.DIN"], BOTH: ["J1.D10", "SW1.1", "D1.anode"] },
    [{ ref: "P1", what: "pump", plugsInto: ["J2"] }, { ref: "S1", what: "card sensor", plugsInto: ["J3"] }, { ref: "U2", what: "servo driver" }, { ref: "SW1", what: "push button" }, { ref: "D1", what: "LED" }, { ref: "D9", what: "RGB LED WS2812B" }, ...["R1", "R2", "R3"].map((ref) => ({ ref, what: "resistor" }))], "Seeed Studio XIAO ESP32-C3");
  assert.equal(arm.chip, "ESP32-C3");
  assert.deepEqual(arm.pins.map(({ pin, role }) => `${pin} ${role}`), ["D0 drive", "D2 listen", "D4 i2c data", "D5 i2c clock", "D6 button", "D7 drive", "D9 led data", "D10 signal"], "D8 is free, and what D10 is meant for nobody can tell");
  assert.match(arm.pins[0].on, /^pump \(P1 in J2\) through Q1/);
  assert.deepEqual([arm.pins[4].pressed, arm.pins[4].pulled], ["low", "high"]);
  assert.equal(wiringOf({ parts: [{ ref: "U1", what: "timer NE555" }], nets: [{ name: "OUT", pins: ["U1.OUT", "D1.anode"] }] }), null);
  for (const odd of [null, {}, { parts: "x", nets: 3 }, { parts: [null, 3], nets: [{ name: "a" }, { name: "b", pins: [3, null, {}] }] }]) assert.equal(wiringOf(odd), null);
});

test("a program that fits its board passes, and each mistake is found by the check that is for it", () => {
  const fine = { reads: true, names: true, modules: true, pins: true, uses: true, every_pin: true, pull_ups: true };
  assert.deepEqual(states(CODE), fine);
  const wrong = (code, failed, pattern) => {
    const now = states(code), [first] = failed;
    assert.deepEqual(Object.entries(now).filter(([, ok]) => ok === false).map(([name]) => name), failed, code.slice(0, 200)); assert.match(why(code, first), pattern);
  };
  wrong(put("RING = board.D3", "RING = board.D10"), ["pins", "every_pin"], /nothing on this board hangs on D10 \(RING\)/);
  wrong(put("RING = board.D3", "RING = board.D12"), ["pins", "every_pin"], /has no pin board\.D12/);
  wrong(put("TIP = board.D0 ", "TIP = board.GP26 "), ["pins", "every_pin"], /has no pin board\.GP26/);
  wrong(put("MIC_DATA = board.D7\nMIC_CLK = board.D8", "MIC_DATA = board.D8\nMIC_CLK = board.D7"), ["uses"], /D7 \(MIC_CLK\) is used as PDM clock, and it is the PDM data/);
  wrong(put("digitalio.Pull.UP", "digitalio.Pull.DOWN"), ["pull_ups"], /so it needs digitalio\.Pull\.UP/);
  wrong(put("button.switch_to_input(pull=digitalio.Pull.UP)", "button.switch_to_input()"), ["pull_ups"], /nothing holds D4/);
  wrong(put("button.switch_to_input(pull=digitalio.Pull.UP)", "pass"), ["pull_ups"], /nothing holds D4/);
  wrong(put("button.switch_to_input(pull=digitalio.Pull.UP)", "button.switch_to_output()"), ["uses", "pull_ups"], /D4 \(BUTTON\) is used as an output, and it reads the button/);
  wrong(put("(TIP, MIDDLE, LOW)]", "(TIP, MIDDLE)]"), ["every_pin"], /D2 is wired and never used. It switches D4, D5, D6/);
  wrong(put("import random\n", "import random\nimport neopixel\nfrom adafruit_debouncer import Debouncer\n"), ["modules"], /neopixel does not come with CircuitPython for the RP2040\. neopixel_write .*adafruit_debouncer does not/);
  wrong(put("import board\n", "import bord\n"), ["names", "modules"], /line \d+: board is used and never made/);
  const cut = CODE.slice(0, CODE.indexOf("dt / 1.5)"));
  wrong(cut, ["reads"], /^line \d+ cannot be read/);
  assert.deepEqual(states(cut), { reads: false, names: null, modules: null, pins: null, uses: null, every_pin: null, pull_ups: null });
});

test("pins are followed through tuples, dictionaries, loops, functions and classes", () => {
  const two = boardWith({ A: ["J1.D0", "R1.1"], AA: ["R1.2", "D1.anode"], B: ["J1.D1", "R2.1"], BB: ["R2.2", "D2.anode"], K: ["J1.D2", "SW1.1"], GND: ["SW1.2", "D1.cathode", "D2.cathode", "J1.GND"] },
    [{ ref: "D1", what: "LED" }, { ref: "D2", what: "LED" }, { ref: "SW1", what: "push button" }, { ref: "R1", what: "resistor" }, { ref: "R2", what: "resistor" }]);
  const key = "k = digitalio.DigitalInOut(board.D2)\nk.pull = digitalio.Pull.UP\nx = k.value", all = (...code) => states(lines(...code, key), two), good = { reads: true, names: true, modules: true, pins: true, uses: true, every_pin: true, pull_ups: true };
  for (const code of [
    ["lights = {name: pwmio.PWMOut(pin, duty_cycle=9) for name, pin in {'a': board.A0, 'b': board.A1}.items()}"],
    ["P = [('a', board.D0)]", "P.append(('b', board.D1))", "for i, (name, pin) in enumerate(P):", "    pwmio.PWMOut(pin, frequency=2000).duty_cycle = 9"],
    ["def light(pin=board.D0):", "    out = digitalio.DigitalInOut(pin)", "    out.direction = digitalio.Direction.OUTPUT", "    out.value = True", "    return out", "a, b = light(), light(pin=board.D1)"],
    ["class Base:", "    def __init__(self, pin): self.out = digitalio.DigitalInOut(pin); self.go()", "    def go(self): self.out.switch_to_output(value=False)", "class Light(Base):", "    PINS = (board.D0, board.D1)", "    def __init__(self, n):", "        super().__init__(self.PINS[n])", "for n in range(2): Light(n)"],
    ["from pwmio import PWMOut as Out", "from board import D0, D1 as second", "for light in list(map(Out, [D0, second])): light.duty_cycle = 9"],
    ["def make(*pins, **more):", "    return [pwmio.PWMOut(p, **more) for p in pins]", "make(*(board.D0, board.D1), frequency=2000, duty_cycle=9)"],
    ["import microcontroller", "pwmio.PWMOut(microcontroller.pin.GPIO26, 9)", "pwmio.PWMOut(getattr(board, 'D1'), 9)"],
    ["PINS = (board.D0, board.D1)", "outs = []", "for i in range(len(PINS)):", "    outs.append(pwmio.PWMOut(PINS[i]))", "outs[0].duty_cycle = outs[1].duty_cycle = 9"],
    ["def main():", "    global led", "    led = pwmio.PWMOut(board.D0)", "    pwmio.PWMOut(pin=board.D1, duty_cycle=9)", "    while True:", "        led.duty_cycle = 1", "main()"],
  ]) assert.deepEqual(all(...code), good, code.join("\n"));
  const keys = (args) => states(lines("import keypad", "pwmio.PWMOut(board.D0), pwmio.PWMOut(board.D1)", `keys = keypad.Keys((board.D2,), ${args})`), two).pull_ups;
  assert.deepEqual([keys("value_when_pressed=False"), keys("value_when_pressed=False, pull=True"), keys("value_when_pressed=True"), keys("value_when_pressed=False, pull=False"), keys("value_when_pressed=LEVEL")], [true, true, false, false, null]);
});

test("what cannot be told from reading stays open, and is no pass and no failure", () => {
  const ON = "pwmio.PWMOut(board.D0).duty_cycle = 9";
  const nothing = { ref: "U1", what: "XIAO RP2040", chip: "RP2040", pins: [{ pin: "D0", net: "A", role: "drive", on: "D1" }] };
  assert.deepEqual(states(lines("from helpers import *", "pwmio.PWMOut(pick_a_pin())"), nothing), { reads: true, names: null, modules: false, pins: true, uses: null, every_pin: null });
  assert.deepEqual(states(lines("def driver(x): return x.go(y)", "from ulab import numpy as y", "y.thing(board.D0)"), nothing), { reads: true, names: true, modules: true, pins: true, uses: null, every_pin: true }, "handed to something that nobody here knows");
  assert.equal(states(lines("fast = 1", "pwmio.PWMOut(board.D0 if fast else board.D1).duty_cycle = 9"), nothing).every_pin, null);
  assert.equal(states(lines("def setup():", "    " + ON), nothing).every_pin, null, "nobody calls it");
  assert.equal(states(lines("try:", "    import neopixel", "except ImportError:", "    neopixel = None", ON), nothing).modules, true, "it does without the library");
  assert.equal(states(lines("import os", "pin = os.getenv('PIN') or board.D0", "pwmio.PWMOut(pin).duty_cycle = 9"), nothing).uses, null, "it may be another one");
  const other = { ...nothing, what: "XIAO SAMD21", chip: null };
  assert.equal(states(lines(ON, "x = board.BLUE_LED"), other).pins, null);
  assert.equal(states(lines(ON, "x = pwmio.PWMOut(board.LED_RED)"), nothing).pins, true, "a light on the module itself");
  assert.deepEqual(states(lines("def f(n):", "    return f(n) or f(n)", "f(1)", ON), nothing), { reads: true, names: true, modules: true, pins: true, uses: true, every_pin: true }, "a call that never ends");
  const heap = lines("x = [board.D0]", ...Array.from({ length: 40 }, () => "x = [x, x, x, x, x, x, x, x]"), "y = {i: x for i in range(64)}", "import storage", "for i in y: storage.thing(y, x, [y, x])", "pwmio.PWMOut(y[i][z])", "z = 1"), busy = () => { const { user, system } = process.cpuUsage(); return (user + system) / 1000; }, since = busy(); // ms of processor time: a busy computer is no fault
  checkProgram(heap, nothing); assert.ok(busy() - since < 5000, "values in values");
  const long = lines(...Array.from({ length: 12 }, (_, i) => `${"    ".repeat(i)}for a${i} in range(60):`), "    ".repeat(12) + "x = 1", ON), from = busy();
  assert.equal(states(long, nothing).every_pin, null, "too much to follow"); assert.ok(busy() - from < 5000);
});

test("the program inside an answer", () => {
  assert.equal(programOf("Use this:\n```\npip\n```\n```python\nimport board\n```\nDone."), "import board");
  assert.equal(programOf("```python\nimport board\nx = (1,"), "import board\nx = (1,", "a cut answer is still paid for");
  assert.equal(programOf("import board\nx = 1\n"), "import board\nx = 1");
  assert.equal(programOf("I cannot do that."), null);
});

const step = (id, fields = {}) => ({ id, type: "program", name: id, fields: { model: "test/engineer", prompt: "a candle", ...fields } });
const wire = (from, to) => { const [a, b] = [from, to].map((end) => { const [node, port] = end.split("."); return { node, port }; }); return { from: a, to: b }; };
const MODELS = { chat: [{ id: "test/engineer", capabilities: { vision: true }, pricing: { prompt: 1, completion: 2 } }, { id: "test/blind", capabilities: { vision: false } }] };
const fenced = (code) => "```python\n" + code + "```";
const edit = (from, to) => `\`\`\`diff\n--- a/code.py\n+++ b/code.py\n@@ -1,1 +1,1 @@\n-${from}\n+${to}\n\`\`\``;
async function runWith(t, { text = CANDLE, answers = [], fields, nodes = [], links = [], catalog }) {
  const srv = await startMockServer(); t.after(() => srv.close());
  const asked = [], said = [];
  srv.script("POST /api/v1/chat/completions", (req) => { asked.push(req.json); return { json: { choices: [{ message: { content: answers[asked.length - 1] ?? "DONE" } }], cost: 0.01 } }; });
  const graph = { v: 1, nodes: [{ id: "board", type: "text", fields: { text } }, step("light", fields), ...nodes], links: [wire("board.text", "light.circuit"), ...links] };
  const ended = await Workflow.fromJSON(graph, { ...mockOpts(srv), catalog }).run({}, { onProgress: (event) => said.push(event) }).then((result) => ({ result }), (error) => ({ error, result: error.result }));
  return { ...ended, out: ended.result?.nodes?.light?.out, asked, said, texts: asked.map((body) => JSON.stringify(body)) };
}

test("a program is written, mended where it does not fit, and the report says that nobody ran it", async (t) => {
  const pull = "button.switch_to_input(pull=digitalio.Pull.UP)", none = "button.switch_to_input()";
  const { result, out, asked, texts, said } = await runWith(t, { answers: [fenced(put(pull, none)), edit(none, pull)], nodes: [{ id: "sketch", type: "upload", fields: { image: PNG_DATA_URL } }], links: [wire("sketch.image", "light.image")] });
  assert.match(out.report, /^finished, but nobody has run it: all 8 checks passed by reading the program\. Whether it does what was asked for, nobody has checked\. Try it on the board/);
  assert.match(out.report, /\nNOT TRIED BY ANYBODY\n/); assert.match(out.report, /- D4 \(BUTTON\): an input\. It reads the button SW1\. Pressed it is low/);
  assert.equal(out.program, "# Nobody has run this program yet. It was only read against the wires of its board.\n" + CODE);
  assert.equal(result.outputs.light, out.program); assert.deepEqual(result.warnings, []);
  assert.equal(asked.length, 2); assert.equal(asked[0].reasoning_effort, "low");
  assert.match(texts[0], /board\.D3, wire J1_D3: switches D7, D8, D9, D10, D11, D12 through Q4, wire GLOW_RING/); assert.match(texts[0], /D1, D2, D3, [^:]*D12: LED yellow/); assert.match(texts[0], /WHAT THE BOARD WAS MADE FOR/);
  assert.match(texts[0], /image_url/); assert.match(texts[0], /Do not set it back to 0/);
  assert.match(texts[1], /pull_ups: line \d+: nothing holds D4 \(BUTTON\)/); assert.match(texts[1], /The board is right and cannot be changed/);
  assert.deepEqual([...new Set(said.filter((e) => e.type === "node-live").map((e) => e.stage))], ["write", "look", "repair", "again"]);
});

test("the advice fits the board: no word of microphones where there is none", async (t) => {
  const text = JSON.stringify({ ...circuit, nets: circuit.nets.filter(({ name }) => !/^(?:J2_D7|J2_D8|J1_D4)$/.test(name)) });
  const { texts, out } = await runWith(t, { text, fields: { rounds: 0 }, answers: [fenced(CODE)] });
  assert.doesNotMatch(texts[0], /PDMIn|Give each button/); assert.match(texts[0], /Dim with pwmio/);
  assert.match(out.report, /^NOT FINISHED: 1 of 7 checks failed \(pins\), and nobody has run the program/);
});

test("what does not fit in the end is said at once, in the program too, and as a warning", async (t) => {
  const bad = put("RING = board.D3", "RING = board.D10"), worse = edit("import board", "import bord");
  const { result, out, asked, texts } = await runWith(t, { fields: { rounds: 2 }, answers: [fenced(bad), worse, "I have no idea."] });
  assert.equal(asked.length, 3); assert.match(texts[2], /Your last diff made it worse and was undone/);
  assert.match(out.report, /^NOT FINISHED: 2 of 8 checks failed \(pins, every pin\)/); assert.match(out.program, /^# NOT FINISHED, see its report\. Nobody has run this program\.\n/); assert.match(out.program, /RING = board\.D10/);
  assert.equal(result.warnings[0].code, "not-finished");
});

test("a saved board marked passed still discloses open checks and stops on a named failure", async (t) => {
  const text = (failed) => JSON.stringify({ ...circuit, status: "passed", failed, notChecked: ["high_current"] });
  const open = await runWith(t, { text: text([]), answers: [fenced(CODE)] });
  assert.match(open.out.report, /the board itself is not fully checked: high current/);
  const { error, asked } = await runWith(t, { text: text(["design_rules"]) });
  assert.equal(error.code, "invalid-input");
  assert.match(error.message, /checks failed \(design rules\)/);
  assert.equal(asked.length, 0);
});

test("the state of the board goes along: what it lacks, and what nobody could check", async (t) => {
  const open = await runWith(t, { text: JSON.stringify({ ...circuit, status: "not fully checked", notChecked: ["high_current"], missing: ["a second button"] }), answers: [fenced(CODE)] });
  assert.match(open.out.report, /^NOT AS ASKED: the board lacks 1 point that was asked for \(a second button\), [^\n]*Besides, 1 of 8 checks could not be made \(circuit\), and nobody has run it\n/); assert.match(open.out.report, /the board itself is not fully checked: high current/);
  assert.match(open.out.report, /MISSING ON THE BOARD, so no program can do it\n- a second button/);
  const writer = { id: "writer", type: "llm", fields: { model: "test/engineer", prompt: "a candle" } };
  const { error, asked } = await runWith(t, { text: JSON.stringify({ ...circuit, status: "failed", failed: ["design_rules"] }), nodes: [writer] });
  assert.equal(error.code, "invalid-input");
  assert.match(error.message, /the board is not finished: its checks failed \(design rules\)[^\n]*nothing was paid for this step/);
  assert.equal(asked.length, 0, "even an unrelated request waits until the board is checked");
});

test("a board that lacks what was asked for, or that nobody compared, has no finished program", async (t) => {
  const first = async (more) => { const { out, result } = await runWith(t, { text: JSON.stringify({ ...circuit, ...more }), answers: [fenced(CODE)] }); return [out.report.split("\n")[0], result.warnings.map(({ code }) => code), out.program.split("\n")[0]]; };
  const [lacks, warned, top] = await first({ missing: ["a second button", "a buzzer"], compared: false });
  assert.match(lacks, /^NOT AS ASKED: the board lacks 2 points that were asked for \(a second button; a buzzer\), and no program can make up for that\. All 8 checks passed by reading the program, and nobody has run it$/);
  assert.deepEqual(warned, ["not-finished"]); assert.match(top, /Nobody has run this program yet/);
  for (const compared of [false, undefined, "yes"]) { const [line, codes] = await first({ compared }); assert.match(line, /^NOT COMPARED: [^\n]*the board was not compared with the request, or not all of it/); assert.deepEqual(codes, ["not-finished"]); }
  assert.match((await first({}))[0], /^finished, but nobody has run it: all 8 checks passed by reading the program\. Whether it does what was asked for, nobody has checked\. Try it on the board before you close the case$/);
  assert.match((await runWith(t, { answers: [fenced(CODE)] })).out.report, /\nREMARKS\n- The board came as a text and not straight from a Circuit step\./);
});

test("a pin that is opened and then left alone is not used", () => {
  // The candle that does nothing: each pin is opened once, the lights stay dark, and nobody listens to the button or the microphone.
  const idle = `import time
import board
import pwmio
import digitalio
import audiobusio
lights = [pwmio.PWMOut(pin, frequency=2000) for pin in (board.D0, board.D1, board.D2, board.D3)]
button = digitalio.DigitalInOut(board.D4)
button.switch_to_input(pull=digitalio.Pull.UP)
mic = audiobusio.PDMIn(board.D8, board.D7, sample_rate=24000, bit_depth=16)
while True:
    time.sleep(0.01)
`;
  assert.equal(states(idle).every_pin, false);
  const said = why(idle, "every_pin");
  assert.match(said, /D0 \(pin\) is opened and never set\. It switches/); assert.match(said, /D4 is opened and never read\. It reads the button/); assert.match(said, /D7 is opened and never read/); assert.match(said, /D8 is opened and never read/);
  const good = idle.replace("    time", `    for light in lights: light.duty_cycle = 0 if button.value else 65535
    mic.record(buffer, 256)
    time`).replace("lights =", "buffer = bytearray(512)\nlights =");
  assert.equal(states(good).every_pin, true);
  // However a program gets there, a device that it reads or sets somewhere is used.
  const two = { ref: "U1", what: "XIAO RP2040", chip: "RP2040", pins: [{ pin: "D0", net: "A", role: "drive", on: "D1" }, { pin: "D1", net: "B", role: "button", on: "SW1", pressed: "low" }] };
  const used = (...code) => states(lines(...code), two).every_pin, open = "a, b = pwmio.PWMOut(board.D0), digitalio.DigitalInOut(board.D1, pull=digitalio.Pull.UP)";
  assert.equal(used(open), false); assert.equal(used(open, "a.duty_cycle = 1"), false); assert.equal(used(open, "a.duty_cycle = 1", "x = b.value"), true);
  assert.equal(used("a = digitalio.DigitalInOut(board.D0)", "a.direction = digitalio.Direction.OUTPUT", "b = digitalio.DigitalInOut(board.D1)", "b.pull = digitalio.Pull.UP", "x = b.value"), false, "its direction sets no level");
  for (const code of [
    ["a.duty_cycle += 1", "if not b.value: pass"],
    ["def show(out, key): out.duty_cycle = 5 if key.value else 0", "show(a, b)"],
    ["class Key:", "    def __init__(self, pin): self.pin = pin", "    @property", "    def down(self): return not self.pin.value", "k = Key(b)", "a.duty_cycle = 9 if k.down else 0"],
    ["class Lamp:", "    def __init__(self, out): self.out = out", "    def update(self, v): self.out.duty_cycle = v", "for lamp in [Lamp(a)]: lamp.update(b.value)"],
    ["parts = {'lamp': a, 'key': b}", "parts['lamp'].duty_cycle = 3", "x = [p.value for p in (parts['key'],)]"],
    ["setattr(a, 'duty_cycle', 3)", "x = getattr(b, 'value')"],
    ["import supervisor", "supervisor.runtime.thing = (a, {'x': [b]})"],
    ["import displayio", "displayio.Thing(a, key=b)"],
    ["a[0] = (1, 2, 3)", "x = b[0]"],
    ["lamp = a if fast else None", "lamp[0] = 3", "x = b.value"],
    ["class Lamp:", "    def __init__(self, out): self.fns = {'on': self.on}; self.out = out", "    def on(self): self.out.value = 1", "Lamp(a).fns['on' if b.value else 'x']()"],
    ["def reader():", "    def read(): return b.value", "    return read", "a.duty_cycle = 9 if reader()() else 0"],
    ["def later(): a.duty_cycle = 1 if b.value else 2", "import atexit", "atexit.register(later)"],
  ]) assert.notEqual(used(open, ...code), false, code.join("\n"));
  assert.equal(used("with digitalio.DigitalInOut(board.D0) as a:", "    a.switch_to_output(value=True)", "    b = digitalio.DigitalInOut(board.D1, pull=digitalio.Pull.UP)", "    print(b.value)"), true, "the first value of an output is one that somebody chose");
  assert.equal(used("import keypad", "keys = keypad.Keys((board.D1,), value_when_pressed=False)", "pwmio.PWMOut(board.D0).duty_cycle = 9"), true, "its own reader");
});

test("what cannot work is refused before anything is paid for, and a paid answer is never lost", async (t) => {
  const refused = async (text, pattern, more) => { const { error, asked } = await runWith(t, { text, ...more }).catch((e) => ({ error: e, asked: [] })); assert.match(error?.message ?? "no error", pattern); assert.equal(asked.length, 0); };
  await refused("a lamp with two lights", /is not a circuit/);
  await refused(JSON.stringify({ ...circuit, parts: circuit.parts.filter((p) => p.ref !== "U1") }), /no module that runs a program/);
  await refused(CANDLE, /describe what the finished thing should do/, { fields: { prompt: " " } });
  await refused(CANDLE, /cannot see images/, { catalog: MODELS, fields: { model: "test/blind" }, nodes: [{ id: "sketch", type: "upload", fields: { image: PNG_DATA_URL } }], links: [wire("sketch.image", "light.image")] });
  const none = await runWith(t, { answers: ["I would rather talk about candles."] });
  assert.equal(none.result.errors[0].code, "empty-result"); assert.match(none.result.errors[0].text, /rather talk about candles/); assert.match(none.error.message, /answered without a program/);
});

test("the command line saves the program as a file of its own", async (t) => {
  const srv = await startMockServer(); t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", { json: { choices: [{ message: { content: fenced(CODE) } }], cost: 0.01 } });
  const cwd = await cliFolder(t, { "graph.json": { v: 1, nodes: [{ id: "board", type: "text", fields: { text: CANDLE } }, step("light")], links: [wire("board.text", "light.circuit")] } });
  const { status, report, stderr } = await runCli(["run", "graph.json", "--json", "--out", "out", "--save-step", "light"], { cwd, env: { NANOGPT_API_KEY: "test-key", NANOGPT_BASE_URL: srv.url } });
  assert.equal(status, 0, stderr);
  assert.match(report.outputs.light, /^# Nobody has run this program yet/); assert.match(report.extraOutputs.light.report, /^finished, but nobody has run it/);
  assert.match(readFileSync(join(cwd, report.stepFiles.light.program ?? Object.values(report.stepFiles.light)[0]), "utf8"), /RING = board\.D3/);
});

test("the estimate counts one request at the measured size, and the panel speaks of repairs", () => {
  const cost = (fields, links = []) => estimateGraphCost({ nodes: [step("light", fields)], links }, MODELS).usd.toFixed(4);
  assert.equal(cost({}), "0.0134"); assert.equal(cost({ reasoningEffort: "medium" }), "0.0134"); assert.equal(cost({ reasoningEffort: "high" }), "0.0334");
  assert.equal(liveLine({ stage: "repair", round: 1, rounds: 4 }, "program"), "Repair 1 of 4");
});
