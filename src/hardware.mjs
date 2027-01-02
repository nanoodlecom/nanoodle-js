/**
 * Circuit and Case: a chat model writes a small circuit board, or the printable parts around one, as code. The
 * circuit kit runs and checks the code, the model gets the report, and repairs its code with a Patchling diff.
 *
 * The checks say that a board can be made, not that it is the one that was asked for. So the model first lists what
 * the request asks for, and when the checks hold it goes through that list with the result in front of it.
 *
 * The kit is a program of its own, or a function of the page (circuit-host.mjs). Nothing that a model wrote runs in this
 * process, and its answers are only data. The host supplies `chat` and `kit(job)`. What the kit does is in its README.
 */
import { attachments, patchPictures } from "./asset-references.mjs";
import { withReport } from "./circuit-files.mjs";
import { PASTED, readCircuit, refuseFailedBoard } from "./circuit-text.mjs";
import { NanoodleError } from "./errors.mjs";
import { applyParts, EMPTY, GAME_REPAIR_MODEL, inFence } from "./game.mjs";
import { safeJson } from "./json-depth.mjs";
import { liveReport } from "./live.mjs";
import { HARDWARE_LOOKS, HARDWARE_ROUNDS } from "./model-rules.mjs";

/** What a plan may bring: points on the list, and searches for parts. The kit takes no more searches. A list that is longer than asked for still holds. */
const POINTS = 20, MOST_POINTS = 40, POINT_LENGTH = 160, SEARCHES = 8, SEARCH_LENGTH = 60;

const KINDS = {
  circuit: {
    file: "circuit.tsx", fence: "tsx", what: "circuit", main: "board", look: "schematic", shows: { schematic: "the schematic", board: "the board from above" },
    writes: /\bexport\s+default\b|<board\b/,
    plan: `You prepare the work of an engineer who designs a small circuit board. Do not design it. The program for it and the printed case around it are made later, by others, who get the same request. Leave out what only the program or the case can do or show.`,
    points: `Take what the bare board can show: parts with their number and values, what is switched together and what by itself, what is wired to what, how it gets its power, and how a person puts it together. The board is one flat piece. Where things lie on it counts, such as "6 lights in a ring" or "the display at the upper edge, free of other parts". How the finished object looks, and where something sits on it, such as on its top, on its side or near its bottom, is for the case: leave that out. Other examples: "4 motors, each with its own plug", "runs from a 9 V battery", "goes together without soldering".`,
    build: `You are an electronics engineer. You design small boards that a factory can assemble and that a beginner can finish at home. Plan first: what the thing has to do, which parts do it, which pin of the controller does what, what each part may take, and where lights, buttons, sensors and plugs have to sit for the finished object. Choose common parts. Then write the code.`,
    wired: "They show what to build: a sketch, a schematic or a photo. Build a circuit that is drawn there as it is drawn, with its parts, values and connections. Where it is open or cannot be read, take the usual solution and say so in a comment.",
    judge: "There is no program and no case yet: for what only a program can do, judge whether the parts and wires that it needs are there. The board is one flat piece that goes into the case: for a point about where something sits on the finished object, judge whether the part is on the board. Count the parts in the list of parts. The netlist says what is switched together and what is wired to what, the picture of the board and the code say where things sit. What plugs in needs no soldering, and a module whose pins come loose does.",
    none: "There are no files for the factory", before: "before you order it", made: "no board was built or tested",
  },
  case: {
    file: "case.js", fence: "js", what: "case", main: "model", look: "image", shows: { image: "the case: whole, from the side, cut in half and taken apart" },
    writes: /\bmodule\.exports\b/,
    plan: `You prepare the work of a designer who makes the printed case around a finished circuit board. Do not design it. The board is made already, so leave out what only the board or its program can do.`,
    points: `Take what the case can show: its shape and character, its parts and colours, and how it goes together. Add a point for each thing on the board that has to do with the outside: where its light has to shine, what a finger has to reach, where sound or air has to get in, which plug goes in. Examples from other things: "looks like an old radio", "the lights D1 to D4 shine through the round window", "button SW2 can be pressed from outside", "sound gets out at the front", "goes together without glue".`,
    build: `You are a product designer. You design printed cases that hold a circuit board, go together without glue, and look like the thing that was asked for. Plan first: where the board sits, how the parts hold it and each other, what has to stay open for plugs, buttons, light and sound. Then write the code.`,
    wired: "They show how it should look. Take the shape and the character from them, and the measures from the board.",
    judge: "Look at the pictures as a demanding designer. Compare the places of the things on the board with the openings in the code: does each light shine where it has to, can a finger press each button from outside, do sound and air get to the microphone, does the plug go in? A button under a closed lid cannot be pressed.",
    none: "There are no files for the printer", before: "before you print it", made: "nothing was printed",
  },
};
export const HARDWARE_STEPS = Object.keys(KINDS);

/** The code inside a reply: the longest fenced block that looks like it, or bare code. */
export function hardwareCodeOf(reply, kind) {
  const { writes } = KINDS[kind], text = String(reply);
  const blocks = [...text.matchAll(/```[a-z]*[ \t]*\r?\n([\s\S]*?)(?:\r?\n```|$)/gi)].map((m) => m[1]).filter((b) => writes.test(b)).sort((a, b) => b.length - a.length);
  return blocks[0] ?? (!/```/.test(text) && writes.test(text) && /[{<]/.test(text) ? text : null);
}

/** What a case has to say about the board inside it is no fault of the case. */
const own = ({ checks }) => Object.entries(checks).filter(([name]) => name !== "circuit");
const failedOf = (list) => list.filter(([, { ok }]) => ok === false), openOf = (list) => list.filter(([, { ok }]) => ok !== true && ok !== false);
/** A failed check weighs more than one that holds. One that could not be made counts for nothing. */
const scoreOf = (result) => { const list = own(result); return list.filter(([, { ok }]) => ok === true).length - 2 * failedOf(list).length; };
/** Checks that failed before and that nobody can make now: the change took away what they were judged by, such as the rating of a chip.
 * A part of the kit's own table that has run out hides nothing: no change helps there, and the kit says so. */
const hiddenBy = (result, before) => { const open = new Map(openOf(own(result)).filter(([name, { why }]) => !(name === "parts" && /^too few in stock\b/.test(why)))); return failedOf(own(before)).filter(([name]) => open.has(name)).map(([name]) => [name, { why: "failed before, and now it cannot be checked: " + open.get(name).why }]); };
const names = (list) => list.map(([name]) => name.replaceAll("_", " ")).join(", ");

const line = (value, most = 300) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, most) : "");
const lines = (list, most, length) => [...new Set((Array.isArray(list) ? list : []).map((value) => line(value, length)).filter(Boolean))].slice(0, most);
/** The JSON object in a reply, whatever stands around it, or null. */
function jsonIn(reply) {
  const text = String(reply);
  try { const value = safeJson(text.slice(Math.max(0, text.indexOf("{")), text.lastIndexOf("}") + 1)); return value && !Array.isArray(value) ? value : null; } catch { return null; }
}

/** A model words it in its own way, such as "Missing." or "partly there". What is there in part is less than was asked for. */
function stateOf(said) {
  const text = line(said).toLowerCase();
  if (/\b(?:missing|absent|not (?:there|present)|part(?:ly|ial|ially)|incomplete)\b/.test(text)) return "missing";
  return /^(?:there|present)\W*$/.test(text) ? "there" : "cannot tell";
}
const UNSAID = "the comparison did not say";
/**
 * What the comparison says of each point of the list: there, missing or cannot tell. What it leaves out cannot be told
 * either, and nobody looked at it. With no list, the answer brings its own.
 */
export function pointsOf(reply, asked) {
  const list = (Array.isArray(jsonIn(reply)?.points) ? jsonIn(reply).points : []).filter((p) => p && typeof p === "object");
  const say = (what, p) => ({ what, state: stateOf(p?.state), why: p ? line(p.why) : UNSAID });
  if (!asked.length) return list.filter((p) => line(p.point)).slice(0, MOST_POINTS).map((p) => say(line(p.point, POINT_LENGTH), p));
  const numbers = list.map(({ n }) => Number(/\d+/.exec(n ?? "")?.[0] ?? NaN)), first = numbers.includes(0) && !numbers.includes(asked.length) ? 0 : 1; // some count from 0
  return asked.map((what, i) => {
    const own = list.filter((_, at) => numbers[at] === i + first);
    return say(what, own.find((p) => stateOf(p.state) === "missing") ?? own[0] ?? (list[i]?.n == null ? list[i] : undefined));
  });
}
const withState = (points, state) => (points ?? []).filter((p) => p.state === state);
const missingOf = (points) => withState(points, "missing");
/** An answer that says nothing about any point was no comparison. */
const isCompared = (points) => !!points?.some((p) => p.state !== "cannot tell" && !p.measured);
const unsaidIn = (points) => points.filter((p) => p.why === UNSAID).length;
const unclearIn = (points) => withState(points, "cannot tell");
const named = (points) => points.map(({ what, why }) => `- ${what}${why ? ": " + why : ""}`).join("\n");

const PLUGS = /header|socket|connector|\bpins?\b/i;
/** Parts that only serve others. A repair may do with fewer of them, unless the list names them. All others were asked for. */
const SERVING = [
  [/resistor/i, /resistor|ohm|Ω|\bR\d/i], [/capacitor/i, /capacitor|\d ?[µμunp]F\b|\bC\d/i], [/inductor|ferrite/i, /inductor|coil|ferrite|\bL\d/i], [/diode/i, /diode/i],
  [/transistor|mosfet/i, /transistor|mosfet|\bQ\d/i], [PLUGS, /header|socket|connector|plug|\bpins?\b|usb|cable|terminal|battery|motor|servo|speaker/i], [/test ?point|jumper|hole|fiducial/i, /test ?point|jumper|hole/i],
  [/regulator|converter|crystal|oscillator|fuse/i, /regulator|converter|crystal|oscillator|fuse/i],
];
/** The kinds of parts of which there are fewer than before, while the list still asks for them. word: only for a serving kind, what the points say that ask for it. */
function takenAway(before, after, asked) {
  if (!before.counts || !after.counts || !asked.length) return [];
  return Object.entries(before.counts).map(([kind, count]) => ({ kind, before: count, now: after.counts[kind] ?? 0, word: SERVING.find(([kinds]) => kinds.test(kind))?.[1] }))
    .filter((f) => f.now < f.before && (!f.word || asked.some((what) => f.word.test(what))));
}
const fewerOf = (list, mark = "; ") => list.map((f) => `${f.kind}: ${f.before} before, ${f.now} now`).join(mark);
/** Lights, buttons and chips that a repair did without. That nothing is missing now is only the word of the model that took them away. */
const goneFrom = (less) => less.filter((f) => !f.word);

/** What a wall and a little room beside the board take away from the outside of an object, both sides together. */
const WALLS = 10;
/** How large the finished object is, in mm, as a plan or the text of a circuit says it. → { w, d, h, round } or null */
export function sizeOf(said) {
  const [w, d, h] = ["w", "d", "h"].map((key) => Math.round(Number(said?.[key])));
  return [w, d, h].every((v) => v >= 15 && v <= 1000) ? { w, d, h, round: said.round === true } : null;
}
const across = ({ w, d, round }) => (round ? `${Math.min(w, d)} mm across and round` : `${w} x ${d} mm`);
const roomIn = (size) => ({ ...size, w: size.w - WALLS, d: size.d - WALLS });
/** How far a board reaches: its two sides, or for a round place the circle around its middle. */
function reachOf({ width, height, outline }, round) {
  if (!round || !Array.isArray(outline) || !outline.length) return round ? [Math.hypot(width, height)] : [width, height].sort((a, b) => a - b);
  const middle = [0, 1].map((i) => { const all = outline.map((p) => p[i]); return (Math.min(...all) + Math.max(...all)) / 2; });
  return [2 * Math.max(...outline.map((p) => Math.hypot(p[0] - middle[0], p[1] - middle[1])))];
}
const fitsIn = (board, size) => { const room = roomIn(size), most = size.round ? [Math.min(room.w, room.d)] : [room.w, room.d].sort((a, b) => a - b); return reachOf(board, size.round).every((v, i) => v <= most[i] + 2); };
/**
 * Whether the result has the size that the object needs. This is measured and not asked: a model that made a wide drum for a slim
 * pillar calls it a pillar. A board has to fit flat. A case may be somewhat larger or smaller than planned, but not of another shape.
 */
export function measured(kind, size, result) {
  const point = (what, ok, why) => [{ what, state: ok ? "there" : "missing", why, measured: true }];
  if (!size) return [];
  if (kind === "circuit") {
    const board = readCircuit(result.outputs.circuit)?.board;
    return board ? point(`the board lies flat in the finished object, so it is at most ${across(roomIn(size))}`, fitsIn(board, size), `measured: ${Math.round(board.width)} x ${Math.round(board.height)} mm`) : [];
  }
  const is = result.size;
  if (!Array.isArray(is) || is.length !== 3 || !is.every((v) => v > 0)) return [];
  const slim = ([w, d, h]) => h / Math.max(w, d), plan = [size.w, size.d, size.h], sides = (v) => [...v.slice(0, 2)].sort((a, b) => a - b).concat(v[2]), ratio = (a, b) => Math.max(a / b, b / a);
  const ok = sides(is).every((v, i) => ratio(v, sides(plan)[i]) <= 1.5) && ratio(slim(is), slim(plan)) <= 1.4;
  return point(`the object is about ${plan.join(" x ")} mm large (wide, deep, high)`, ok, `measured: ${is.map(Math.round).join(" x ")} mm`);
}

/** The parts in the table of the kit's contract. The plan needs to know them, and nothing else of the contract. */
const atHand = (contract) => [...contract.matchAll(/^\|\s*([^|\n]+?)\s*\|\s*C\d+\s*\|/gm)].map(([, what]) => what);

/**
 * Where the things sit that the outside of an object has to do with: lights, buttons, microphones, modules, plugs. The contract of
 * a case has them among all parts, with their measures. It does not say which lights belong together, and the plan and the
 * comparison do without it. Anybody may have edited the text of the circuit.
 */
function placesOf({ board, parts, nets }) {
  const records = (list) => (Array.isArray(list) ? list : []).filter((v) => v && typeof v === "object");
  const what = new Map(records(parts).map((p) => [p.ref, [p.what, p.value].map((v) => line(v, 80)).filter(Boolean).join(" ")])), groups = new Map();
  const wires = records(nets).filter((n) => line(n.name) && Array.isArray(n.pins)).map((n) => ({ name: line(n.name, 40), refs: n.pins.map((pin) => String(pin).split(".")[0]) }));
  const on = (ref) => wires.filter(({ refs }) => refs.includes(ref));
  /** A wire that somebody named, such as RING. Supplies say nothing here, nor names made from a pin, such as D1_anode. */
  const says = ({ name }) => !/^(?:GND|V[A-Z]*(?:\d\w*)?)$/i.test(name) && !what.has(name.split("_")[0]);
  /** What a light hangs on, itself or behind its resistor. */
  const groupOf = (ref) => [...on(ref), ...on(ref).filter((wire) => what.has(wire.name.split("_")[0])).flatMap(({ refs }) => refs.filter((r) => /resistor/i.test(what.get(r))).flatMap(on))].find(says)?.name;
  const taken = new Set(records(parts).flatMap((p) => p.plugsInto)), round = (v) => Math.round(v * 10) / 10;
  for (const { ref, x, y } of records(board.components)) {
    const is = what.get(ref);
    if (!is || ![x, y].every(Number.isFinite) || taken.has(ref) || SERVING.some(([kinds]) => kinds !== PLUGS && kinds.test(is))) continue; // a socket with a module in it takes no cable
    const group = /\bLED\b|light|lamp/i.test(is) && groupOf(ref), key = is + (group ? `, switched together as ${group}` : "");
    groups.set(key, [...groups.get(key) ?? [], `${ref} at ${round(x)}, ${round(y)}`]);
  }
  return [...groups].map(([key, at]) => `- ${key}: ${at.join("; ")}`).join("\n").slice(0, 4000);
}

/** The first line of the report: whether it is finished. An open check is never a pass, and no more is a point that nobody could judge. A board that holds but lacks what was asked for is not finished either. */
export function hardwareVerdict({ checks }, kind, { points = null, inside = {}, less = [] } = {}) {
  const k = KINDS[kind], all = Object.entries(checks), bad = failedOf(all), open = openOf(all), missing = [...missingOf(points).map(({ what }) => what), ...(inside.missing ?? []).map((what) => "on the board: " + what)];
  const lacks = missing.length ? `${missing.length} ${missing.length === 1 ? "point that was" : "points that were"} asked for ${missing.length === 1 ? "is" : "are"} missing (${missing.map((what) => line(what, 90)).join("; ")})` : "";
  if (bad.length) return `NOT FINISHED: ${bad.length} of ${all.length} checks failed (${names(bad)}). ${k.none}${lacks && ". Besides, " + lacks}`;
  const unchecked = open.length || !all.length ? `${open.length} of ${all.length} checks could not be made (${names(open)})` : "", passed = `all ${all.length} checks passed in simulation`;
  if (lacks) return `NOT AS ASKED: ${lacks}. ${unchecked ? "Besides, " + unchecked : passed[0].toUpperCase() + passed.slice(1) + ", but they do not look for that"}`;
  const unsaid = points ? unsaidIn(points) : 0, gone = goneFrom(less);
  const [doubt, todo] = !isCompared(points) ? ["the result was not compared with the request", "Do that"]
    : gone.length ? [`a repair took parts away (${fewerOf(gone)}), and only the model that did it says that nothing is missing`, "Count them"]
      : unsaid ? [`the comparison with the request left out ${unsaid} of ${points.length} points`, "Go through them"]
        : inside.compared === false ? ["the board inside was not compared with the request, or not all of it", "Do that"] : [];
  const unclear = unclearIn(points), unseen = unclear.length ? `${unclear.length} of ${points.length} points that were asked for could not be judged (${unclear.map(({ what }) => line(what, 90)).join("; ")})` : "";
  if (unchecked) return `NOT FULLY CHECKED: ${unchecked}. This is not a pass: make them yourself ${k.before}${doubt || unseen ? ". Besides, " + (doubt || unseen) : ""}`;
  if (doubt) return `NOT COMPARED: ${passed}, but ${doubt}. ${todo} yourself ${k.before}`;
  if (unseen) return `NOT FULLY CHECKED: ${passed}, but ${unseen}. Look at them yourself ${k.before}`;
  return `finished: ${passed}, ${k.made}`;
}

/** What was asked for and how the result compares with it, then the report of the kit. A text after "stopped early" stays at the very end: makers-page.mjs fills it in there. */
export function hardwareReport({ result, points, less, asked, remarks, inside, untested, stopped }, kind) {
  const part = (title, text) => (text ? `${title}\n${text}\n\n` : "");
  const list = points ? part("MISSING. It was asked for and is not in this result", named(missingOf(points))) + part("CANNOT TELL. It was asked for, so look at it yourself", named(unclearIn(points))) + part("THERE, as the model sees it", named(withState(points, "there")))
    : part("ASKED FOR, AND NOT COMPARED WITH THIS RESULT. Go through it yourself", asked.map((what) => "- " + what).join("\n"));
  return `${hardwareVerdict(result, kind, { points, inside, less })}\n\n${list}${part("MISSING ON THE BOARD INSIDE", (inside.missing ?? []).map((what) => "- " + what).join("\n"))}${part("REMARKS", remarks.map((text) => "- " + text).join("\n"))}${result.report.trim()}`
    + (untested ? `\n\nThis code was written last and could not be checked, so it is not in this result:\n${untested.trim()}\n` : "") + (stopped ? "\nstopped early: " + stopped : "");
}

/**
 * @param {object} job
 * @param {"circuit"|"case"} job.kind
 * @param {string} job.brief what to make. With a circuit to change, the change
 * @param {string} [job.circuit] the text of a circuit: for `circuit` the one to change, for `case` the one to go around
 * @param {string[]} [job.pictures] what it should be like, as data: URLs
 * @param {boolean} [job.pasted] the circuit came as a text that somebody put there, and not from a Circuit step of this run
 * @param {string} [job.mesh] the 3D model of the board, for the picture of the finished thing
 * @param {boolean} [job.sees] the model can look at pictures
 * @param {number} [job.rounds] repairs at most
 * @param {(job: object) => Promise<object>} job.kit asks the circuit kit
 * @param {(messages: object[], model?: string, onText?: Function) => Promise<string>} job.chat
 * @returns {Promise<{ outputs: object, report: string }>} the best attempt
 */
export async function design({ kind, brief, circuit, pasted = false, pictures = [], mesh, sees = true, rounds = HARDWARE_ROUNDS, chat: send, kit, patchling, progress = () => {}, live: tell, signal }) {
  const live = liveReport(tell, kind, { signal }), k = KINDS[kind], wired = circuit ? readCircuit(circuit) : null;
  if (circuit && !wired) throw new NanoodleError(`the text on the circuit port is not a circuit. Wire the circuit output of a Circuit step there`, { code: "invalid-input" });
  if (kind === "case" && wired) refuseFailedBoard(wired, "A case around it would not fit the next one");
  const chat = async (messages, other, onText = live.text) => {
    try { return await send(messages, other, other ? undefined : onText); } catch (error) { throw error?.code === "empty-result" ? new NanoodleError(EMPTY, { code: error.code, cause: error }) : error; }
  };
  /** A question whose answer is a list and no code. An empty answer is paid for like any other, and never asked for again. */
  const question = async (system, text, urls) => {
    try {
      return await chat([{ role: "system", content: system }, { role: "user", content: urls.length ? [{ type: "text", text }, ...urls.map((url) => ({ type: "image_url", image_url: { url } }))] : text }], undefined, ({ text, reasoning }) => live.text({ text: "", reasoning: reasoning + text }));
    } catch (error) { if (error?.code !== "empty-result") throw error; return ""; }
  };
  // Free, and the first thing of all: without the kit nothing is paid for.
  const { text: contract } = await kit({ do: "contract", step: kind, ...(kind === "case" && { circuit }) });
  const test = async (code) => {
    const job = { do: kind, code, ...(kind === "case" && { circuit, ...(mesh && { mesh }) }) };
    for (let again = false; ; again = true) {
      try {
        const result = await kit(job);
        live.picture(k.what, result.outputs[k.look]);
        return result;
      } catch (error) {
        signal?.throwIfAborted();
        // The answer of the model is paid for and the kit is free, so the kit gets a second chance.
        if (again) return { checks: {}, report: "", outputs: {}, gone: String(error?.message || error).slice(0, 240) };
      }
    }
  };
  let code = kind === "circuit" ? wired?.code : undefined, written = "", said = "", untested = "";
  const changing = !!code, before = line(wired?.request, 4000), places = kind === "case" ? placesOf(wired) : "";
  const inside = kind === "case" ? { missing: lines(wired.missing, MOST_POINTS, POINT_LENGTH), compared: wired.compared === true } : {}; // what the text does not say, nobody did
  const request = (changing ? `${before && `The circuit is there already. It was made for this request:\n${before}\n\n`}Keep it as it is, except for this change:\n${brief}` : brief)
    + (kind === "case" && before && !line(brief, 4000).includes(before) ? `\n\nWHAT THE FINISHED THING DOES, as it was said for its circuit\n${before}` : "") + (places && `\n\nWHERE THINGS SIT ON THE BOARD, in mm from its middle. x is right, y is away from you. The board is ${Math.round(wired.board.width)} x ${Math.round(wired.board.height)} mm and lies flat\n${places}`);
  const shown = (words) => (pictures.length ? `\n\nPICTURES\n${pictures.length === 1 ? "One picture comes" : pictures.length + " pictures come"} with the request.${words}` : "");

  progress("listing what is asked for…"); live.stage("plan");
  const remarks = kind === "case" && pasted ? [`The board inside ${PASTED}`] : [], hand = kind === "circuit" ? atHand(contract) : [];
  const plan = jsonIn(await question(`${k.plan} Reply with one JSON object and nothing else:
{"asked": ["..."], "size": {"w": 75, "d": 75, "h": 110, "round": true}${kind === "circuit" ? `, "search": ["..."]` : ""}}

asked: up to ${POINTS} short points that the request and its pictures ask for, each of them something that a person can tick off on the finished ${k.what}, with the counts and values that are asked for or drawn. ${k.points} Add nothing that nobody asked for. In English.

size: how wide, deep and high the finished object is on the outside, in mm, as it stands on the table and with all that sticks out at its top. round: seen from above it is round. Take it from the request and its pictures, or from things of its kind, and keep their proportions. ${kind === "circuit" ? "A case is printed around the board, and the board lies flat in it, so leave room for the parts: a module in its sockets takes 18 x 21 mm. null when only a board is asked for, or when the board does not sit inside the object." : "The board lies flat in it. null when nothing says what it should be like."}${kind === "circuit" ? `

search: up to ${SEARCHES} phrases for the search of a parts shop, in English, each of at most ${SEARCH_LENGTH} characters, such as "pdm microphone". Only for parts that this thing needs, that the factory puts on the board, and that are not at hand. Ready-made modules that a person plugs in are not in this shop. An empty list when nothing is missing.` : ""}`,
  "REQUEST\n" + request + (hand.length ? "\n\nAT HAND, besides resistors and ceramic capacitors\n" + hand.map((what) => "- " + what).join("\n") : "") + shown(""), pictures));
  const planned = sizeOf(wired?.object), size = planned && (kind === "circuit" || fitsIn(wired.board, planned)) ? planned : sizeOf(plan?.size); // a case takes over the size that its board was made for
  let asked = lines(plan?.asked, MOST_POINTS, POINT_LENGTH), found = "";
  if (!asked.length) remarks.push("The model gave no list of what is asked for before it began, so nothing held it to one while it worked.");
  const search = kind === "circuit" ? lines(plan?.search, SEARCHES, SEARCH_LENGTH) : [];
  if (search.length) {
    progress("looking for parts…");
    let note;
    try { const answer = await kit({ do: "parts", queries: search }); found = typeof answer.text === "string" ? answer.text.trim().slice(0, 16000) : ""; note = answer.note; } catch (error) { signal?.throwIfAborted(); note = error?.message; }
    if (!found) remarks.push(`Nobody could look up these parts: ${search.join(", ")}. ${line(note)}`.trim());
  }
  const large = !size ? "" : kind === "case" ? `\n\nHOW LARGE\nThe finished object is about ${size.w} x ${size.d} x ${size.h} mm (wide, deep, high), with all that sticks out at its top${size.round ? ", and round seen from above" : ""}. It is measured when it is done. The board lies flat in it, at the height that suits the lights and plugs.`
    : `\n\nHOW LARGE\nThe finished object is about ${size.w} x ${size.d} x ${size.h} mm (wide, deep, high)${size.round ? " and round seen from above" : ""}. A case is printed around the board, and the board lies flat in it, parts up. So the board is at most ${across(roomIn(size))}, and it is measured when it is done.${size.round ? " Give it a round outline." : ""} Lights for the top of the object sit in the middle of the board, lights for its sides in a ring near the edge, and what is touched or plugged in at the edge.`;
  const wanted = () => large + (asked.length ? `\n\nASKED FOR. Somebody goes through this list when it is done\n${asked.map((what, i) => `${i + 1}. ${what}`).join("\n")}` : "")
    + (found ? `\n\nFOUND IN THE PARTS SHOP, beyond the table above\n${found}` : search.length ? `\n\nThe parts shop could not be asked for: ${search.join(", ")}. Never make up a part number. Use what is in the table, and where that will not do, say in a comment which part is missing.` : "");
  const keep = `Nothing ${asked.length ? "on the list" : "that is asked for"} may be taken away or made less to make a check pass. Move parts, make the ${kind === "circuit" ? "board" : "case"} larger${size ? ", as far as HOW LARGE allows," : ""} or choose another part instead.`;

  if (!code) {
    progress(`designing the ${k.what}…`); live.stage("write");
    const text = "REQUEST\n" + request + wanted() + shown(" " + k.wired);
    const reply = await chat([
      { role: "system", content: `${k.build}\n\n${contract}\n\nReply with the complete ${k.file} in one \`\`\`${k.fence} block and nothing after it.` },
      { role: "user", content: pictures.length ? [{ type: "text", text }, ...pictures.map((url) => ({ type: "image_url", image_url: { url } }))] : text },
    ]);
    code = hardwareCodeOf(reply, kind);
    if (!code) throw new NanoodleError(`the model answered without code for a ${k.what}. Try again, or choose a stronger model`, { code: "empty-result", text: reply });
    written = code;
  }

  let looks = 0, stopped = "";
  const refused = []; // { fewer, lost }: what a repair had taken away, and what the comparison missed then
  /** The pictures of a request: those that came with it, and the result as it is now. */
  const views = (result, withRequest) => {
    const { urls, present } = attachments(sees);
    const words = [withRequest && pictures.length && `The request came with ${pictures.map(present).join(", ")}. ${k.wired}`,
      ...Object.entries(k.shows).map(([port, what]) => { const at = present(result.outputs[port]); return at && `${at[0].toUpperCase() + at.slice(1)} is ${what}, as it is now.`; })].filter(Boolean).join("\n");
    return { urls, words };
  };
  /** Go through the list once. gone: what the last change took away. → the points, or null when nobody answered */
  const compare = async ({ code, result }, gone = []) => {
    looks++;
    progress("comparing it with the request…"); live.stage("compare");
    const { urls, words } = views(result, true), { parts, netlist } = result.outputs;
    const system = `You compare a finished design with what was asked for, on behalf of the person who pays for it. You did not make it. ${asked.length ? "Go through the list." : `Make a list first: up to ${POINTS} points that the request and its pictures ask for, each of them something that a person can tick off. ${k.points}`} Reply with one JSON object and nothing else:
{"points": [{${asked.length ? `"n": 1` : `"point": "..."`}, "state": "there", "why": "..."}]}

One entry for each point. state is one of these:
- there: you see it in the pictures, the lists or the code.
- missing: it is not there, or there is less of it or something else than was asked for. 3 lights are not 6. A note that leaves it to the person is not it either.
- cannot tell: nothing that you have shows it.
why: one short sentence, with what you counted or where you saw it.

Comments and names in the code say what was meant, not what is there. ${k.judge}`;
    const text = `REQUEST\n${request}${asked.length ? `\n\nTHE LIST\n${asked.map((what, i) => `${i + 1}. ${what}`).join("\n")}` : ""}\n\nREPORT OF THE ENGINE THAT CHECKED IT\n${result.report.trim()}`
      + (result.counts ? `\n\nNUMBER OF PARTS\n${Object.entries(result.counts).map(([what, count]) => `${count} ${what}`).join(", ")}` : "") + (gone.length ? `\n\nTAKEN AWAY BY THE LAST CHANGE\n${fewerOf(gone, "\n")}\nEvery point that needs what is gone now is missing.` : "") + (parts ? `\n\nPARTS\n${parts.trim()}` : "") + (netlist ? `\n\n${netlist.trim()}` : "") + `\n\nCODE, ${k.file}\n${code.trim()}${words && "\n\nPICTURES\n" + words}`;
    let reply;
    try { reply = await question(system, text, urls); } catch (error) { signal?.throwIfAborted(); stopped = String(error?.message || error).slice(0, 240); return null; } // the design is paid for and stays
    const points = pointsOf(reply, asked);
    if (!asked.length) asked = points.map(({ what }) => what); // from now on it holds
    return points.length ? [...points, ...measured(kind, size, result)] : null;
  };
  const holds = (result) => !result.gone && !!result.outputs[k.main] && !failedOf(own(result)).length;

  progress("checking it…"); live.stage("look");
  let best = { code, result: await test(code), points: null, less: [] }, wish = changing ? brief : "", trouble = "";
  stopped = best.result.gone ?? "";
  if (!wish && holds(best.result)) best.points = await compare(best);
  for (let round = 1; round <= rounds && !stopped; round++) {
    signal?.throwIfAborted();
    const list = own(best.result), failing = failedOf(list).length > 0, open = openOf(list).length > 0, missing = missingOf(best.points);
    if (!wish && !failing && (!missing.length || looks >= HARDWARE_LOOKS)) break; // done, or nobody could say any more whether a repair helped
    progress(wish ? "making the change…" : `repair ${round} of ${rounds}…`); live.stage(wish && round === 1 ? "change" : "repair", { round, rounds });
    const engine = await patchling(), { buildEnvironment, generateDiff } = engine;
    const answers = [], ask = (model) => async ({ messages }) => { const text = await chat(messages, model); answers.push(text); if (!model) said = text; return { choices: [{ message: { content: text } }] }; };
    let diff;
    try {
      // As in Build 3D, a repair of a failed check does without the pictures of the request. What they ask for stands in the list.
      const { urls, words } = views(best.result, wish || missing.length);
      const lacks = missing.length ? `This was asked for and is missing:\n${named(missing)}\n` : "";
      const task = `${k.file} makes a ${k.what} for the request below. An engine ran it, and this is its report.

REQUEST
${request}

${contract}${wanted()}

REPORT
${best.result.report}${trouble}
${wish ? `\nREQUESTED CHANGE\n${wish}\n\nMake the requested change completely and keep everything else as it is. Fix every failed check.`
    : failing ? `\n${lacks}Fix every failed check at its cause, with as small a change as will do. Keep what holds. ${keep}`
      : `\nNo check failed, but somebody compared the result with the request. ${lacks}\nPut in what is missing, completely, and keep everything else. Every check has to hold again afterwards. ${keep}${open ? " Add a number that the report asks for only if you know it from the datasheet. Never make one up: then the check stays open, and a person makes it." : ""}`}
${words}
Send small diffs of ${k.file}. If nothing needs to change, reply DONE.`;
      const files = buildEnvironment({ [k.file]: best.code });
      diff = await generateDiff(files, task, { model: "hardware", apiKey: "host", callLlm: ask(), signal, images: patchPictures(urls) });
    } catch (error) {
      signal?.throwIfAborted();
      if (wish) throw error;
      stopped = String(error?.message || error).slice(0, 240); // what is there so far is paid for and stays
      break;
    }
    if (!diff.trim()) { if (/\bDONE\b/.test(answers[0] || "") && !wish) break; trouble = "\nYour last reply held no diff."; continue; }
    const { html: edited, missed } = await applyParts(inFence(diff, answers[0]), best.code, engine, ask(GAME_REPAIR_MODEL), k.file);
    signal?.throwIfAborted();
    const left = missed.length ? "\nThese parts of your last diff match no lines of the file, or several places in it, and are not in it. Copy the lines from the file exactly, with enough of them around each change to fit one place only:\n" + missed.join("\n").slice(0, 6000) : "";
    if (!edited || edited === best.code) { trouble = left || "\nYour last diff changed nothing."; continue; }
    progress("checking it again…"); live.stage(wish && round === 1 ? "look" : "again", { round, rounds });
    written = edited;
    const next = { code: edited, result: await test(edited), points: null, less: [] }, { result } = next;
    stopped = result.gone ?? "";
    if (stopped) { untested = edited; break; }
    const hidden = hiddenBy(result, best.result), worse = hidden.length || scoreOf(result) < scoreOf(best.result);
    let undone = worse && !(wish && result.outputs[k.main]) ? "made it worse and was undone:\n" + [...failedOf(own(result)), ...hidden].map(([name, { why }]) => `${name}: ${why}`).join("\n") : "";
    const gone = takenAway(best.result, result, asked), fewer = wish ? [] : gone; // a change may ask for fewer, a repair may not
    if (!undone) {
      // Fewer lights are the easy way to make a board hold. Only the comparison can say that nothing is missing all the same, and one comparison is kept for the end.
      // What it has turned down once is not compared, and paid for, again: a repair that takes away as much or more, of each of those kinds.
      const known = refused.find((r) => r.fewer.every((was) => fewer.some((f) => f.kind === was.kind && f.now <= was.now)));
      if (fewer.length ? !known && looks < HARDWARE_LOOKS - 1 : holds(result) && looks < HARDWARE_LOOKS) next.points = await compare(next, gone);
      const lost = known?.lost ?? missingOf(next.points);
      // A plug that went counts only for the points that speak of plugs. What else is missing may have been missing before.
      const allowed = next.points && fewer.every((f) => next.points.every((p) => p.state === "there" || (f.word && !f.word.test(p.what))));
      if (fewer.length && !allowed) {
        if (next.points) refused.push({ fewer, lost });
        undone = `took away parts that are asked for, and was undone. ${fewerOf(fewer)}.${lost.length ? " Missing then:\n" + named(lost) : ""}\n${keep}`;
      } else if (lost.length > missingOf(best.points).length && best.points) undone = "left out more of what is asked for than there was missing before, and was undone. Missing then:\n" + named(lost);
    }
    if (undone) trouble = "\nYour last diff " + undone.slice(0, 4000);
    else {
      const less = new Map([...fewer, ...best.less].map((f) => [f.kind, { ...f, now: result.counts?.[f.kind] ?? 0 }])); // since the first attempt
      next.less = [...less.values()].filter((f) => f.now < f.before);
      best = next; trouble = left; wish = "";
    }
  }
  live.end();
  // What the model wrote is paid for, so it goes along with the error.
  const text = wish || stopped ? written || said : best.code, lost = (message) => new NanoodleError(message, { code: stopped ? "media-failed" : "empty-result", ...(text && { text }) });
  if (wish) throw lost("the change could not be made: " + (stopped || trouble.trim() || "the model sent no edit"));
  if (!best.result.outputs[k.main]) throw lost(`the ${k.what} cannot be shown: ` + (stopped || failedOf(own(best.result)).map(([name, { why }]) => `${name}: ${why}`).join("; ").slice(0, 600) || "the circuit kit gave no result"));
  if (best.less.length) remarks.push(`A repair did with fewer parts, and the model says that nothing on the list needs them: ${fewerOf(best.less)}.`);
  const outputs = { ...best.result.outputs }, made = kind === "circuit" ? readCircuit(outputs.circuit) : null;
  // A Case, or a later change, has to know what the thing is for and what it lacks.
  if (made) outputs.circuit = JSON.stringify({ ...made, request: changing ? line(`${before} Then changed: ${brief}`, 4000) : line(brief, 4000), missing: missingOf(best.points).map(({ what }) => what), compared: isCompared(best.points) && !unclearIn(best.points).length && !goneFrom(best.less).length, ...(size && { object: size }) });
  const report = (why) => hardwareReport({ ...best, asked, remarks, inside, untested, stopped: why }, kind);
  // The kit packed the files before the result was compared. Whoever gets only the archive has to read the same as the person here.
  if (outputs.files) outputs.files = await withReport(outputs.files, report(stopped && "the report of the step says why"));
  return { outputs, report: report(stopped) };
}
