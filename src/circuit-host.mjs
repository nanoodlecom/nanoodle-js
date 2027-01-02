/**
 * Asks the circuit kit for the Circuit and Case steps, wherever it runs: a function that the host gives, as a page does, or
 * else the program that NANOODLE_CIRCUIT_KIT points to (circuit-kit.mjs). Code that a model wrote ran on the way to an
 * answer, so an answer is only read as data, and only what a step can use of it goes on.
 *
 * @typedef {(job: { do: string }, how: { signal: AbortSignal, step: string, pause: () => () => void }) => Promise<object>} CircuitKit its jobs and answers are in the kit's README. pause stops the clock while a job only waits for its turn, and returns what lets it go on
 */
import { abortReason, orAborted, startDeadline } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { NODE_TYPES } from "./graph.mjs";

/** The version of the jobs and answers that this library speaks. */
const API = 1;
/** One check of a circuit takes up to 60 s for the code, 100 s for all routers together, and the waiting for the parts search. */
const TIME_LIMIT_MS = 300_000;
/** A function of the host may first have to load its engine, and has a limit of its own. */
const HOST_LIMIT_MS = 2 * TIME_LIMIT_MS;
const START = { image: "data:image/png;base64,", model3d: "data:model/gltf-binary;base64,", document: "data:application/zip;base64,", text: "" };

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
/** An answer to `circuit` or `case` with the outputs of that step and nothing else. → null when it is of another shape */
function design(type, { checks, report, outputs, ...more }) {
  if (!isRecord(checks) || typeof report !== "string" || !isRecord(outputs)) return null;
  const list = Object.values(checks);
  if (!list.every((check) => isRecord(check) && [true, false, null].includes(check.ok))) return null;
  // Keep the preview, but never offer a factory or print archive for a known fault.
  const failed = list.some((check) => check.ok === false);
  const known = NODE_TYPES[type].outputs.filter(({ name }) => name !== "report" && !(failed && name === "files") && outputs[name] != null);
  return known.every(({ name, type: kind }) => typeof outputs[name] === "string" && outputs[name].startsWith(START[kind]))
    ? { ...more, checks, report, outputs: Object.fromEntries(known.map(({ name }) => [name, outputs[name]])) } : null;
}

/**
 * Ask the kit for one thing. → its answer
 * @param {object} job see the README of the kit
 * @param {{ kit?: CircuitKit | null, signal?: AbortSignal, step?: string, timeLimitMs?: number }} [how] kit: the host's own. step: a name for messages
 */
export async function askKit(job, { kit, signal, step = "Circuit", timeLimitMs = kit ? HOST_LIMIT_MS : TIME_LIMIT_MS } = {}) {
  const over = new AbortController();
  const stop = () => over.abort(abortReason(signal));
  if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
  let answer, timer, left = timeLimitMs, since = 0, waits = 0;
  const go = () => { since = performance.now(); timer = startDeadline(over, left, `${step}: the circuit kit took longer than ${timeLimitMs / 60_000} minutes`, signal, "media-failed"); };
  const pause = () => {
    if (!waits++) { clearTimeout(timer); left = Math.max(0, left - (performance.now() - since)); startDeadline(over, null, "", signal); }
    let once = false;
    return () => { if (once) return; once = true; if (!--waits && !over.signal.aborted && !answered) go(); };
  };
  let answered = false;
  go();
  try {
    const how = { signal: over.signal, step, pause };
    // The program has ended when its promise does. A function of the host may not know that it has to stop.
    answer = kit ? await orAborted(Promise.resolve().then(() => kit(job, how)), over.signal) : await (await program(step))(job, how);
  } catch (error) {
    if (over.signal.aborted) throw abortReason(over.signal); // stopped, or too late
    if (error instanceof NanoodleError) throw error;
    throw new NanoodleError(`${step}: the circuit kit failed: ${String(error?.message || error).slice(0, 2000)}`, { code: "media-failed", cause: error });
  } finally {
    answered = true; clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
  if (!isRecord(answer)) throw new NanoodleError(`${step}: the circuit kit gave no answer`, { code: "media-failed" });
  if (answer.api !== API) throw new NanoodleError(`${step}: this circuit kit speaks version ${answer.api}, and version ${API} is needed. Update nanoodle or the kit.`, { code: "missing-tool" });
  if (answer.error) throw new NanoodleError(`${step}: ${answer.error.message}`, { code: ["missing-tool", "invalid-input"].includes(answer.error.code) ? answer.error.code : "media-failed" });
  const known = ["circuit", "case"].includes(job.do) ? design(job.do, answer) : job.do === "contract" && typeof answer.text !== "string" ? null : answer;
  if (!known) throw new NanoodleError(`${step}: the circuit kit gave an answer of another shape`, { code: "media-failed" });
  return known;
}

/** The kit as a program of this computer. */
async function program(step) {
  if (!globalThis.process?.versions?.node) throw new NanoodleError(`${step} needs the circuit kit. A page gives it as the function circuitKit`, { code: "missing-tool" });
  return (await import("./circuit-kit.mjs")).kitProgram(step);
}

/** The error a run would end in without the kit, or null when it is there and ready for this type of step. */
export async function missingKit(type, how) {
  try { await askKit({ do: "hello", step: type }, how); return null; } catch (error) {
    if (how?.signal?.aborted) throw error;
    return error.code === "missing-tool" ? error : new NanoodleError(error.message, { code: "missing-tool" });
  }
}
