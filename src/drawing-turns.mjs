/**
 * Without a graphics chip Chromium draws on the processor, and one drawing keeps every core busy for up to a minute. Several
 * at once only share the cores, until all of them are over their time limit. So they take turns, those of all runs in this
 * process, in the order in which they were asked for.
 */
import { orAborted, throwIfAborted } from "./deadline.mjs";

let last = Promise.resolve();

/** Do `work` when the drawings before it have ended. Once `signal` aborts, the wait is over and the next one moves up. */
export async function inTurn(signal, work) {
  const before = last;
  let end;
  const ended = new Promise((resolve) => { end = resolve; });
  last = before.then(() => ended);
  try {
    throwIfAborted(signal);
    await (signal ? orAborted(before, signal) : before);
    return await work();
  } finally {
    end();
  }
}
