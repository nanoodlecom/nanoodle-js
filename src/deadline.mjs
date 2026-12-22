import { NanoodleError } from "./errors.mjs";

const MAX_TIMEOUT_MS = 2_147_483_647;

export function normalizeTimeoutMs(value, label) {
  const ms = typeof value === "string" ? Number(value) : value ?? 0;
  // A nonzero decimal string can round down to zero during conversion.
  const underflow = ms === 0 && typeof value === "string" && /[1-9]/.test(value.split(/[eE]/, 1)[0]);
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_TIMEOUT_MS || underflow) {
    throw new NanoodleError(`${label} expects milliseconds between 0 and ${MAX_TIMEOUT_MS}`, { code: "invalid-timeout" });
  }
  return ms === 0 ? null : ms;
}

// Keep the absolute deadline alongside the real signal. The timer wakes idle
// work, while I/O and completion checks also catch an overdue timer when
// synchronous code or a chain of microtasks keeps the event loop busy.
const checks = new WeakMap();

export function startDeadline(controller, timeoutMs, message, parentSignal, code = "timeout") {
  const until = timeoutMs == null ? Infinity : performance.now() + timeoutMs;
  const expire = () => controller.abort(new NanoodleError(typeof message === "function" ? message() : message, { code }));
  const signal = controller.signal;
  checks.set(signal, () => {
    enforceDeadline(parentSignal);
    if (!signal.aborted && performance.now() >= until) expire();
  });
  return timeoutMs == null ? null : setTimeout(expire, Math.ceil(timeoutMs));
}

export function enforceDeadline(signal) {
  checks.get(signal)?.();
}

/** Why the signal aborted, to throw from interrupted work. A caller's own Error is passed on as it is. */
export function abortReason(signal) {
  const { reason } = signal;
  if (reason instanceof Error) return reason;
  return new NanoodleError(reason != null && reason !== "" ? String(reason) : "run aborted", { code: "aborted" });
}

/**
 * The same, as a run reports it: always with a word for a code. An error that already carries one
 * (the run's own timeout, a host's own limit) is kept. A DOMException's numeric code is not one, so
 * a plain abort() becomes "aborted" and AbortSignal.timeout() "timeout", with the reason as cause.
 */
export function reportedAbort(signal) {
  const reason = abortReason(signal);
  if (typeof reason.code === "string") return reason;
  return new NanoodleError(reason.message || "run aborted",
    { code: reason.name === "TimeoutError" ? "timeout" : "aborted", cause: reason });
}

export function throwIfAborted(signal) {
  enforceDeadline(signal);
  if (signal?.aborted) throw abortReason(signal);
}

/** The promise, or the abort when that comes first. For work that may ignore its signal. */
export function orAborted(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * For long loops over pixels: await the returned function every row or picture. It lets timers and
 * other steps run when the loop has held the thread for a frame's time, and throws once the signal
 * has aborted.
 */
export function breather(signal) {
  let since = performance.now();
  return async () => {
    if (performance.now() - since >= 16) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      since = performance.now();
    }
    throwIfAborted(signal);
  };
}
