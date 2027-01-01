/**
 * Circuit and Case: a chat model writes a small circuit board, or the printable parts around one, as code. The
 * circuit kit runs and checks the code, the model gets the report, and repairs its code with a Patchling diff.
 *
 * The kit is a program of its own (circuit-kit.mjs). Nothing that a model wrote runs in this process, and the kit's
 * answers are only data. The host supplies `chat` and `kit(job)`. What the kit does is in its README.
 */
import { attachments, patchPictures } from "./asset-references.mjs";
import { readCircuit } from "./circuit-text.mjs";
import { NanoodleError } from "./errors.mjs";
import { applyParts, EMPTY, GAME_REPAIR_MODEL } from "./game.mjs";
import { liveReport } from "./live.mjs";
import { HARDWARE_ROUNDS } from "./model-rules.mjs";

export const HARDWARE_ROUNDS_MAX = 8;

const KINDS = {
  circuit: {
    file: "circuit.tsx", fence: "tsx", what: "circuit", main: "board", look: "schematic", shows: { schematic: "the schematic", board: "the board from above" },
    writes: /\bexport\s+default\b|<board\b/,
    build: `You are an electronics engineer. You design small boards that a factory can assemble and that a beginner can finish at home. Plan first: what the thing has to do, which parts do it, which pin of the controller does what, and what each part may take. Choose common parts. Then write the code.`,
    wired: "They show what to build: a sketch, a schematic or a photo. Build a circuit that is drawn there as it is drawn, with its parts, values and connections. Where it is open or cannot be read, take the usual solution and say so in a comment.",
    review: "Every check holds. No check says whether this is the right circuit, so compare it with the request and its pictures now: does it do all that was asked, and has it the parts, values and connections that are drawn there?",
    none: "There are no files for the factory", before: "before you order it", made: "no board was built or tested",
  },
  case: {
    file: "case.js", fence: "js", what: "case", main: "model", look: "image", shows: { image: "the case: whole, from the side, cut in half and taken apart" },
    writes: /\bmodule\.exports\b/,
    build: `You are a product designer. You design printed cases that hold a circuit board, go together without glue, and look like the thing that was asked for. Plan first: where the board sits, how the parts hold it and each other, what has to stay open for plugs, buttons, light and sound. Then write the code.`,
    wired: "They show how it should look. Take the shape and the character from them, and the measures from the board.",
    review: "Every check holds. No check says whether it looks right, so look at the picture as a demanding designer now: is it what was asked for, are its proportions good, and can a person use every plug, button, light and sensor?",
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
/** Checks that failed before and that nobody can make now: the change took away what they were judged by, such as the rating of a chip. */
const hiddenBy = (result, before) => { const open = new Map(openOf(own(result))); return failedOf(own(before)).filter(([name]) => open.has(name)).map(([name]) => [name, { why: "failed before, and now it cannot be checked: " + open.get(name).why }]); };
const names = (list) => list.map(([name]) => name.replaceAll("_", " ")).join(", ");

/** The first line of the report: whether it is finished. A check that could not be made is never a pass. */
export function hardwareVerdict({ checks }, kind) {
  const k = KINDS[kind], all = Object.entries(checks), bad = failedOf(all), open = openOf(all);
  if (bad.length) return `NOT FINISHED: ${bad.length} of ${all.length} checks failed (${names(bad)}). ${k.none}`;
  if (open.length || !all.length) return `NOT FULLY CHECKED: ${open.length} of ${all.length} checks could not be made (${names(open)}). This is not a pass: make them yourself ${k.before}`;
  return `finished: all ${all.length} checks passed in simulation, ${k.made}`;
}

/**
 * @param {object} job
 * @param {"circuit"|"case"} job.kind
 * @param {string} job.brief what to make. With a circuit to change, the change
 * @param {string} [job.circuit] the text of a circuit: for `circuit` the one to change, for `case` the one to go around
 * @param {string[]} [job.pictures] what it should be like, as data: URLs
 * @param {string} [job.mesh] the 3D model of the board, for the picture of the finished thing
 * @param {boolean} [job.sees] the model can look at pictures
 * @param {number} [job.rounds] repairs at most
 * @param {(job: object) => Promise<object>} job.kit asks the circuit kit
 * @param {(messages: object[], model?: string, onText?: Function) => Promise<string>} job.chat
 * @returns {Promise<{ code: string, result: object, stopped?: string, untested: string }>} the best attempt. untested: a later one that the kit could not check any more
 */
export async function design({ kind, brief, circuit, pictures = [], mesh, sees = true, rounds = HARDWARE_ROUNDS, chat: send, kit, patchling, progress = () => {}, live: tell, signal }) {
  const live = liveReport(tell, kind, { signal }), k = KINDS[kind], wired = circuit ? readCircuit(circuit) : null;
  if (circuit && !wired) throw new NanoodleError(`the text on the circuit port is not a circuit. Wire the circuit output of a Circuit step there`, { code: "invalid-input" });
  const chat = async (messages, other) => {
    try { return await send(messages, other, other ? undefined : live.text); } catch (error) { throw error?.code === "empty-result" ? new NanoodleError(EMPTY, { code: error.code, cause: error }) : error; }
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
  const changing = !!code;
  if (!code) {
    progress(`designing the ${k.what}…`); live.stage("write");
    const text = "REQUEST\n" + brief + (pictures.length ? `\n\nPICTURES\n${pictures.length === 1 ? "One picture comes" : pictures.length + " pictures come"} with the request. ${k.wired}` : "");
    const reply = await chat([
      { role: "system", content: `${k.build}\n\n${contract}\n\nReply with the complete ${k.file} in one \`\`\`${k.fence} block and nothing after it.` },
      { role: "user", content: pictures.length ? [{ type: "text", text }, ...pictures.map((url) => ({ type: "image_url", image_url: { url } }))] : text },
    ]);
    code = hardwareCodeOf(reply, kind);
    if (!code) throw new NanoodleError(`the model answered without code for a ${k.what}. Try again, or choose a stronger model`, { code: "empty-result", text: reply });
    written = code;
  }
  progress("checking it…"); live.stage("look");
  let best = { code, result: await test(code) }, wish = changing ? brief : "", reviewed = changing, trouble = "", stopped = best.result.gone;
  for (let round = 1; round <= rounds && !stopped; round++) {
    signal?.throwIfAborted();
    const list = own(best.result), failing = failedOf(list).length > 0, open = openOf(list).length > 0;
    if (!wish && !failing && reviewed) break;
    if (!wish && !failing) reviewed = true;
    progress(wish ? "making the change…" : failing ? `repair ${round} of ${rounds}…` : "comparing it with the request…"); live.stage(wish && round === 1 ? "change" : "repair", { round, rounds });
    const { buildEnvironment, generateDiff, smartapply } = await patchling();
    const answers = [], ask = (model) => async ({ messages }) => { const text = await chat(messages, model); answers.push(text); if (!model) said = text; return { choices: [{ message: { content: text } }] }; };
    let diff;
    try {
      const { urls, present } = attachments(sees);
      // As in Build 3D, a repair of a failed check does without the pictures of the request. They come again for the comparison.
      const seen = [pictures.length && (wish || !failing) && `The request came with ${pictures.map(present).join(", ")}. ${k.wired}`,
        ...Object.entries(k.shows).map(([port, words]) => { const at = present(best.result.outputs[port]); return at && `${at[0].toUpperCase() + at.slice(1)} is ${words}, as it is now.`; })].filter(Boolean).join("\n");
      const task = `${k.file} makes a ${k.what} for the request below. An engine ran it, and this is its report.

REQUEST
${changing ? "Keep it as it is, except for the requested change." : brief}

${contract}

REPORT
${best.result.report}${trouble}
${wish ? `\nREQUESTED CHANGE\n${wish}\n\nMake the requested change completely and keep everything else as it is. Fix every failed check.`
    : failing ? "\nFix every failed check at its cause, with as small a change as will do. Keep what holds."
      : `\n${open ? "Nothing failed, but some checks could not be made. Add a number that the report asks for only if you know it from the datasheet. Never make one up: then the check stays open, and a person makes it. Besides that, no check says whether this is what was asked for, so compare it with the request and its pictures now." : k.review} Change only what is wrong.`}
${seen}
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
    const { html: next, missed } = await applyParts(diff, best.code, smartapply, ask(GAME_REPAIR_MODEL), k.file);
    signal?.throwIfAborted();
    const left = missed.length ? "\nThese parts of your last diff match no lines of the file, or several places in it, and are not in it. Copy the lines from the file exactly, with enough of them around each change to fit one place only:\n" + missed.join("\n").slice(0, 6000) : "";
    if (!next || next === best.code) { trouble = left || "\nYour last diff changed nothing."; continue; }
    progress("checking it again…"); live.stage(wish && round === 1 ? "look" : "again", { round, rounds });
    written = next;
    const result = await test(next), hidden = hiddenBy(result, best.result);
    stopped = result.gone;
    if (stopped) untested = next;
    else if ((!hidden.length && scoreOf(result) >= scoreOf(best.result)) || (wish && result.outputs[k.main])) { best = { code: next, result }; trouble = left; wish = ""; }
    else trouble = "\nYour last diff made it worse and was undone:\n" + [...failedOf(own(result)), ...hidden].map(([name, { why }]) => `${name}: ${why}`).join("\n").slice(0, 4000);
  }
  live.end();
  // What the model wrote is paid for, so it goes along with the error.
  const text = wish || stopped ? written || said : best.code, lost = (message) => new NanoodleError(message, { code: stopped ? "media-failed" : "empty-result", ...(text && { text }) });
  if (wish) throw lost("the change could not be made: " + (stopped || trouble.trim() || "the model sent no edit"));
  if (!best.result.outputs[k.main]) throw lost(`the ${k.what} cannot be shown: ` + (stopped || failedOf(own(best.result)).map(([name, { why }]) => `${name}: ${why}`).join("; ").slice(0, 600) || "the circuit kit gave no result"));
  return { ...best, stopped, untested };
}
