/**
 * Paid requests that make one result together, sent one after another: the parts of a long text or a long recording. What
 * is paid for is kept until the step has its result, so after a stop, a lost connection or a failed part the next run sends
 * only the rest.
 */
import { orAborted, throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";

/** The most parts of one text or one recording. */
export const MOST_PARTS = 40;
/** How long the answer to a part that is on its way is waited for once its step has ended. */
const LAST_ANSWER_MS = 2 * 60 * 1000;
/** What a waiting step hears when the run that sent the part has stopped. The part is then its own to send. */
const LEFT = new NanoodleError("the run that sent this part has stopped", { code: "aborted" });

/**
 * Where paid parts are kept, by a name that says exactly what was asked for. This one has them in memory. For parts that
 * outlive the process see parts-folder.mjs.
 *
 * A take is what one run makes: { parts: [{ job?, answer? }] }, `job` as the provider named it and `answer` as JSON has it.
 */
export class PaidParts {
  #takes = new Map();
  /** Requests that are on their way. */
  sending = 0;
  /** Has a run ended with parts that a later one can use? */
  left = false;

  /**
   * The take of a run. One that an earlier run left unfinished comes first. Runs at the same time have one each, because
   * each pays for a sound of its own; `shared` gives them the same.
   */
  async open(name, shared) {
    const takes = this.#takes.get(name) ?? this.#takes.set(name, []).get(name);
    let take = takes.find(({ users }) => shared || !users);
    if (!take) takes.push(take = { name, parts: [], users: 0 });
    take.users++;
    return take;
  }

  /** Called whenever a part has a job, an answer, or neither any more. */
  keep() {}

  /** The run needs the take no longer. `finished`: its result is made, so the parts can go. */
  close(take, finished) {
    take.users--;
    if (finished) this.forget(take);
    else this.left ||= take.parts.some((part) => part?.job || part?.sending || part?.answer !== undefined);
  }

  forget(take) {
    const rest = (this.#takes.get(take.name) ?? []).filter((one) => one !== take);
    if (rest.length) this.#takes.set(take.name, rest);
    else this.#takes.delete(take.name);
  }
}

/** Has this job ended without a result? Any other failure leaves it to be asked for again. */
const isLost = (error, resumed) => ["job-failed", "empty-result"].includes(error?.code) || (resumed && [404, 410].includes(error?.status));

/** Send a part, or wait for the job that it became. Its answer is kept, also when it comes after the step has ended. */
async function sendPart({ store, take, i, send, signal, lingers }) {
  const part = take.parts[i], own = new AbortController(), resumed = part.job;
  let neverLeft = () => true, timer = null;
  const stop = () => {
    // A job can be asked for later. A request that has left may be paid for, and only this answer brings its result.
    if (part.job || !lingers || neverLeft()) own.abort(signal.reason);
    else timer = setTimeout(() => own.abort(signal.reason), LAST_ANSWER_MS);
  };
  signal?.addEventListener("abort", stop, { once: true });
  store.sending++;
  try {
    part.answer = await send(i, {
      signal: own.signal, resume: part.job,
      onSend: (left) => { neverLeft = left ?? (() => false); },
      onRunId: (job) => {
        part.job = typeof job === "object" ? job : { runId: job };
        store.keep(take, i);
        if (signal?.aborted) own.abort(signal.reason);
      },
    });
    delete part.job;
  } catch (e) {
    if (isLost(e, resumed)) delete part.job;
    throw own.signal.aborted ? LEFT : e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    store.sending--;
    delete part.sending;
    store.keep(take, i);
  }
  return part.answer;
}

/**
 * Send `count` parts and make their result.
 * @param {object} job
 * @param {PaidParts} [job.store] @param {string} job.name what the parts are for: the step, its model and settings, and the text or the sound
 * @param {boolean} [job.shared] may runs at the same time use the same parts?
 * @param {(i: number, io: object) => Promise} job.send sends part i with these hooks for the request, and gives its answer
 * @param {(answers: any[], replace: (i: number, answer: any) => void) => Promise} job.finish makes the result. `replace` keeps a better form of an answer
 * @param {(i: number) => void} [job.step] told before a part goes out
 * @param {(answer: any, i: number, replace: function) => Promise<boolean>} [job.isLast] is the rest of no use after this one?
 * @param {boolean} [job.lingers] false when a stop has to end every request at once
 */
export async function inParts({ store = new PaidParts(), name, shared = false, count, send, finish, step, isLast, signal, lingers = true }) {
  throwIfAborted(signal);
  const take = await store.open(name, shared), answers = [];
  const replace = (i, answer) => { take.parts[i].answer = answers[i] = answer; store.keep(take, i); };
  let finished = false;
  try {
    for (let i = 0; i < count;) {
      throwIfAborted(signal);
      const part = take.parts[i] ??= {};
      if (part.answer === undefined && !part.sending) {
        step?.(i);
        part.sending = sendPart({ store, take, i, send, signal, lingers });
      }
      try { answers[i] = part.answer ?? await (signal ? orAborted(part.sending, signal) : part.sending); }
      catch (e) {
        throwIfAborted(signal);
        if (e === LEFT) continue;
        throw count > 1 ? failedPart(e, i, count) : e;
      }
      if (await isLast?.(answers[i], i, replace)) break;
      i++;
    }
    const result = await finish(answers, replace);
    finished = true;
    return result;
  } finally {
    const closed = store.close(take, finished);
    if (!take.parts.some((part) => part?.sending)) await closed; // a late answer is kept without the step
  }
}

function failedPart(e, i, count) {
  const told = `${e?.message ?? e} Part ${i + 1} of ${count} failed. Run this step again: it sends only the parts that are missing.`;
  return new NanoodleError(told, { ...e, cause: e });
}

/** The io of a step with the hooks of one part. The part hears first, because the step's own hooks can throw once it has ended. */
export function withPart(io, part) {
  if (!part) return io;
  if (part.resume) io.onRunId?.(part.resume); // the job of an earlier run is now the one that this step waits for
  return {
    ...io, signal: part.signal, resume: part.resume,
    onSend: (neverLeft) => { part.onSend(neverLeft); return io.onSend?.(neverLeft); },
    onRunId: (job) => { part.onRunId(job); return io.onRunId?.(job); },
  };
}

/** A name for bytes or a text that costs little: the same ones get the same. */
export function mark(data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let a = 0x811c9dc5, b = 5381;
  for (let i = 0; i < bytes.length; i++) {
    a = Math.imul(a ^ bytes[i], 0x01000193);
    b = (Math.imul(b, 33) + bytes[i]) | 0;
  }
  return [bytes.length, a >>> 0, b >>> 0].map((value) => value.toString(36)).join("-");
}
