/**
 * Program: a chat model writes the CircuitPython program for a board that a Circuit step made. It is never run, here or
 * anywhere else: program-check.mjs reads it against the wires of the board, the model repairs what does not fit with a
 * Patchling diff, and the report says what was read and that nobody has run it. The host supplies `chat`.
 */
import { patchPictures } from "./asset-references.mjs";
import { PASTED } from "./circuit-text.mjs";
import { NanoodleError } from "./errors.mjs";
import { applyParts, EMPTY, GAME_REPAIR_MODEL } from "./game.mjs";
import { liveReport } from "./live.mjs";
import { HARDWARE_ROUNDS } from "./model-rules.mjs";
import { boardOf, checkProgram, pinWords } from "./program-check.mjs";

const FILE = "code.py";

/** The program inside a reply: the longest fenced block that looks like one, or a bare one. */
export function programOf(reply) {
  const text = String(reply), writes = /^[ \t]*(?:import|from)\s+\w/m;
  const [block] = [...text.matchAll(/```[a-z]*[ \t]*\r?\n([\s\S]*?)(?:\r?\n```|$)/gi)].map((m) => m[1]).filter((b) => writes.test(b)).sort((a, b) => b.length - a.length);
  return block ?? (!/```/.test(text) && writes.test(text) ? text.trim() : null);
}

const line = (value, most = 300) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, most) : "");
const records = (list) => (Array.isArray(list) ? list : []).filter((v) => v && typeof v === "object");

/** What the model gets to know of the board: its pins, its parts and its wires. Anybody may have edited the text. */
function boardWords({ parts, nets }, { ref, pins }) {
  const kinds = new Map(); // what there is several times is said once
  for (const p of records(parts)) { const is = [line(p.what, 80), line(p.value, 80), p.description && `(${line(p.description, 160)})`].filter(Boolean).join(" "); kinds.set(is, [...kinds.get(is) ?? [], line(p.ref, 20)]); }
  return `PINS OF THE CONTROLLER ${ref}. Nothing else is wired to it\n${pins.map((p) => `- board.${p.pin}, wire ${p.net}: ${pinWords(p)}`).join("\n")}

PARTS\n${[...kinds].map(([is, refs]) => `- ${refs.join(", ")}: ${is}`).join("\n")}

WIRES, each with the pins on it\n${records(nets).filter((n) => Array.isArray(n.pins)).map((n) => `- ${line(n.name, 60)}: ${n.pins.map((p) => line(p, 60)).join(", ")}`).join("\n")}`.slice(0, 40000);
}

/** What a beginner's board needs of its program, and what a run of several programs in a simulated room taught about a microphone. */
function rules({ what, chip, pins }) {
  const has = (role) => pins.some((p) => p.role === role);
  return [
    "Take the pins from the list of pins and from nowhere else. Name each of them once at the top, after what hangs on it, and use every one of them for what hangs on it.",
    `Import only what comes with CircuitPython${chip ? ` for the ${chip}` : ""}, such as time, math, random, array, board, digitalio, analogio, pwmio, keypad, busio, audiobusio, neopixel_write. Nothing that has to be copied to the board first: no neopixel, no asyncio, no adafruit_ library.`,
    "One loop runs the whole thing and never waits for longer than a few hundredths of a second, so that everything answers at once. Work with the time that has passed since the last turn, from time.monotonic_ns(): time.monotonic() gets coarse after some hours.",
    "Put the numbers that a person may want to change at the top, each with a unit and a comment that says what happens when it is made larger.",
    "Work out from the parts whether high or low turns a thing on. An N-channel transistor whose source is on GND conducts while its gate is high.",
    has("drive") && "Dim with pwmio.PWMOut, frequency=2000 for all of them: below 1000 Hz an eye or a phone camera sees it flicker. An eye sees a fifth of the light as half as bright, so work with the brightness that is seen, 0 to 1, and set the duty cycle to 65535 times its power of 2.2. What moves like something in nature glides from value to value, with small changes often and large ones seldom, and its parts do not all move at the same moment. A flame is one thing on a spring: a draft presses it down, it comes back and a little too high before it settles. Its foot moves first and least, its tip last and most, about 0.1 s later, and what it shines on follows slowly.",
    has("button") && "Give each button its pull: digitalio.Pull.UP when it joins its pin to GND, and then it reads False while it is pressed. Believe a change only when it has lasted 0.02 s. A tap counts when the button is let go, and only if it was not a hold.",
    (has("pdm clock") || has("i2c clock") || has("listen")) && "A sensor, chip or microphone may be missing or broken. Open it and read it inside try and except, print what went wrong, and let the rest work on without it.",
    has("pdm clock") && `The microphone: audiobusio.PDMIn(clock, data, sample_rate=24000, bit_depth=16), and record() into array.array("H") of 256 samples, 0.011 s of sound. At 16000 its clock is too slow for many microphones. record() says how many samples came: skip a block with fewer than 64. Silence lies near 32768 and not at 0, so take a slow average away that starts at the average of the first block. A block whose samples are all the same comes from a dead microphone and is no sound.
  In steps (root mean square), speech at a table is about 200, a loud voice 900 and a breath at the hole 2000 to 6000. A clap is louder still, for a moment. Somebody who blows is loud, low and uneven. What counts is the rumble below 200 Hz: average every 16 samples to one value x, which leaves 1500 a second, and send those through two soft filters in a row, a += 0.73 * (x - a) and b += 0.73 * (a - b), which keep their values from block to block. The rumble is the root mean square of b. A block sounds like a breath when its rumble is above 700, several times louder than the room usually is, and more than half of all the sound (compare the squares). Speech, music and claps are mostly higher and fail the last one.
  One block is never enough, and a breath comes in gusts: between two loud blocks there are quiet ones. So count the time up while it sounds like a breath, and down by the same time while it does not, never below 0. Do not set it back to 0: then a real breath never gets there. Act at 0.17 s, which a clap or a knock on the table does not reach. Do not listen for 0.25 s after the button, which clicks right beside the microphone. Add a switch, off at first, that prints rumble, room, share and time, so that a person can find the right numbers.`,
  ].filter(Boolean).map((rule) => "- " + rule).join("\n");
}

const own = ({ checks }) => Object.entries(checks).filter(([name]) => name !== "circuit"); // the board is finished, and no program mends it
const failedOf = (list) => list.filter(([, { ok }]) => ok === false), openOf = (list) => list.filter(([, { ok }]) => ok !== true && ok !== false);
/** A program that can be read comes first, whatever else is wrong with it. Then a failed check weighs more than one that holds. */
const scoreOf = (result) => (result.checks.reads.ok ? 100 : 0) + own(result).filter(([, { ok }]) => ok === true).length - 2 * failedOf(own(result)).length;
const names = (list) => list.map(([name]) => name.replaceAll("_", " ")).join(", ");

/** What the circuit says of itself. */
function boardCheck({ status, failed, notChecked }) {
  const said = (list) => (Array.isArray(list) ? list.map((v) => line(typeof v === "string" ? v : v?.name, 60)).filter(Boolean).join(", ").replaceAll("_", " ") : "");
  if (status === "passed") return { ok: true, why: "the board passed its own checks" };
  return status === "failed" ? { ok: false, why: `the board itself failed its checks${said(failed) && ": " + said(failed)}. Make a new one in the Circuit step` }
    : { ok: null, why: `the board itself is not fully checked${said(notChecked) && ": " + said(notChecked)}` };
}

/**
 * The first line of the report. Even a program that holds was only read, and nobody compared it with the request.
 * lacks: what was asked for and is not on the board. compared: somebody went through the request with the whole board.
 */
export function programVerdict({ checks }, { lacks = [], compared = true } = {}) {
  const all = Object.entries(checks), bad = failedOf(all), open = openOf(all), unmade = open.length ? `${open.length} of ${all.length} checks could not be made (${names(open)})` : "";
  const gone = lacks.length ? `the board lacks ${lacks.length} ${lacks.length === 1 ? "point that was" : "points that were"} asked for (${lacks.map((what) => line(what, 90)).join("; ")})` : "";
  if (bad.length) return `NOT FINISHED: ${bad.length} of ${all.length} checks failed (${names(bad)}), and nobody has run the program${gone && ". Besides, " + gone}`;
  if (gone) return `NOT AS ASKED: ${gone}, and no program can make up for that. ${unmade ? `Besides, ${unmade}` : `All ${all.length} checks passed by reading the program`}, and nobody has run it`;
  if (unmade) return `NOT FULLY CHECKED: ${unmade}, and nobody has run the program. This is not a pass: make them yourself`;
  if (!compared) return `NOT COMPARED: all ${all.length} checks passed by reading the program, but the board was not compared with the request, or not all of it. Do that yourself. Nobody has run the program either`;
  return `finished, but nobody has run it: all ${all.length} checks passed by reading the program. Whether it does what was asked for, nobody has checked. Try it on the board before you close the case`;
}

/** A text after "stopped early" stays at the very end: makers-page.mjs fills it in there. */
export function programReport({ checks, uses }, { lacks = [], compared, pasted = false, stopped = "" } = {}) {
  const all = Object.entries(checks), part = (title, list) => (list.length ? `${title}\n${list.join("\n")}\n\n` : ""), said = (list) => list.map(([name, { why }]) => `${name}: ${why}`);
  return `${programVerdict({ checks }, { lacks, compared })}\n\n${part("FAILED", said(failedOf(all)))}${part("NOT CHECKED", said(openOf(all)))}${part("PASSED, by reading the program and the wires of the board", said(all.filter(([, { ok }]) => ok === true)))}`
    + part("WHAT EACH PIN IS USED FOR", uses.map((use) => "- " + use)) + part("MISSING ON THE BOARD, so no program can do it", lacks.map((what) => "- " + what)) + part("REMARKS", pasted ? [`- The board ${PASTED}`] : [])
    + `NOT TRIED BY ANYBODY\nWhether it does what was asked for. No light, button, sensor or motor was there, and no number in it was measured. The module first needs CircuitPython 9, from circuitpython.org. Then save this as ${FILE} on its CIRCUITPY drive, try everything once, and change the numbers at its top where needed.`
    + (stopped ? "\nstopped early: " + stopped : "");
}

/**
 * @param {object} job
 * @param {string} job.brief what the finished thing should do
 * @param {string} job.circuit the text of a circuit
 * @param {boolean} [job.pasted] that text did not come straight from a Circuit step
 * @param {string[]} [job.pictures] what came with the request, as data: URLs
 * @param {number} [job.rounds] repairs at most
 * @param {(messages: object[], model?: string, onText?: Function) => Promise<string>} job.chat
 * @returns {Promise<{ program: string, report: string }>} the best attempt
 */
export async function writeProgram({ brief, circuit: text, pasted = false, pictures = [], rounds = HARDWARE_ROUNDS, chat: send, patchling, progress = () => {}, live: tell, signal }) {
  const { circuit, wiring } = boardOf(text), live = liveReport(tell, "program", { signal }), before = line(circuit.request, 4000);
  const lacks = (Array.isArray(circuit.missing) ? circuit.missing : []).map((what) => line(what, 160)).filter(Boolean).slice(0, 40);
  const chat = async (messages, other) => {
    try { return await send(messages, other, other ? undefined : live.text); } catch (error) { throw error?.code === "empty-result" ? new NanoodleError(EMPTY, { code: error.code, cause: error }) : error; }
  };
  const test = (code) => { const { checks, uses } = checkProgram(code, wiring); return { checks: { circuit: boardCheck(circuit), ...checks }, uses }; };
  const request = brief + (before && !line(brief, 4000).includes(before) ? `\n\nWHAT THE BOARD WAS MADE FOR\n${before}` : "");
  const task = `REQUEST\n${request}\n\n${boardWords(circuit, wiring)}`, guide = rules(wiring);

  progress("writing the program…"); live.stage("write");
  const asked = task + (pictures.length ? `\n\n${pictures.length === 1 ? "One picture came" : pictures.length + " pictures came"} with the request. They show what the finished thing should be like, and may say how lights and buttons behave.` : "");
  const reply = await chat([
    { role: "system", content: `You write the program for a small circuit board. The board is finished and cannot be changed. Its controller is a ${line(wiring.what, 120)} that runs CircuitPython 9. Nobody can try your program before it is on the board, and a beginner puts it there, so it has to work as you wrote it.\n\n${guide}\n\nReply with the whole ${FILE} in one \`\`\`python block and nothing after it.` },
    { role: "user", content: pictures.length ? [{ type: "text", text: asked }, ...pictures.map((url) => ({ type: "image_url", image_url: { url } }))] : asked },
  ]);
  const first = programOf(reply);
  if (!first) throw new NanoodleError("the model answered without a program. Try again, or choose a stronger model", { code: "empty-result", text: reply });

  progress("reading it against the wires…"); live.stage("look");
  let best = { code: first, result: test(first) }, trouble = "", stopped = "";
  for (let round = 1; round <= rounds; round++) {
    const bad = failedOf(own(best.result));
    if (!bad.length) break;
    signal?.throwIfAborted();
    progress(`repair ${round} of ${rounds}…`); live.stage("repair", { round, rounds });
    const { buildEnvironment, generateDiff, smartapply } = await patchling(), answers = [];
    const ask = (model) => async ({ messages }) => { const said = await chat(messages, model); answers.push(said); return { choices: [{ message: { content: said } }] }; };
    let diff;
    try {
      diff = await generateDiff(buildEnvironment({ [FILE]: best.code }), `${FILE} is the CircuitPython program for the board below. It was read against the wires of the board, and some of it does not fit.

${task}

RULES FOR THE PROGRAM
${guide}

WHAT DOES NOT FIT
${bad.map(([name, { why }]) => `${name}: ${why}`).join("\n")}${trouble}

Mend each of these at its cause, with as small a change as will do, and keep everything else. The board is right and cannot be changed. Send small diffs of ${FILE}. If nothing needs to change, reply DONE.`, { model: "program", apiKey: "host", callLlm: ask(), signal, images: patchPictures([]) });
    } catch (error) {
      signal?.throwIfAborted();
      stopped = String(error?.message || error).slice(0, 240); // what is there so far is paid for and stays
      break;
    }
    if (!diff.trim()) { if (/\bDONE\b/.test(answers[0] || "")) break; trouble = "\nYour last reply held no diff."; continue; }
    const { html: edited, missed } = await applyParts(diff, best.code, smartapply, ask(GAME_REPAIR_MODEL), FILE);
    signal?.throwIfAborted();
    const left = missed.length ? "\nThese parts of your last diff match no lines of the file, or several places in it, and are not in it. Copy the lines from the file exactly, with enough of them around each change to fit one place only:\n" + missed.join("\n").slice(0, 6000) : "";
    if (!edited || edited === best.code) { trouble = left || "\nYour last diff changed nothing."; continue; }
    live.stage("again", { round, rounds });
    const result = test(edited);
    if (scoreOf(result) < scoreOf(best.result)) trouble = "\nYour last diff made it worse and was undone:\n" + failedOf(own(result)).map(([name, { why }]) => `${name}: ${why}`).join("\n").slice(0, 4000);
    else { best = { code: edited, result }; trouble = left; }
  }
  live.end();
  const { code, result } = best, holds = !failedOf(Object.entries(result.checks)).length;
  return { program: `# ${holds ? "Nobody has run this program yet. It was only read against the wires of its board" : "NOT FINISHED, see its report. Nobody has run this program"}.\n${code.trim()}\n`, report: programReport(result, { lacks, compared: circuit.compared === true, pasted, stopped }) };
}
