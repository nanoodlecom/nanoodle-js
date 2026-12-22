/**
 * How requests travel: redirects, time limits, retries, and what a failure means. What is asked
 * and how answers are read is in client.mjs, content-url.mjs and endpoint.mjs.
 *
 * Two rules protect money and keys. A POST that can bill is sent once and never repeated here.
 * A request that carries the API key never leaves the origin it was meant for.
 */
import { abortReason, startDeadline, throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";

// Connection failures where the request never left this machine, and failures
// on a connection that was already open, where a POST may have arrived.
const NOT_DELIVERED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
const MAYBE_DELIVERED = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CLOSED", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
const TLS_CODE = /CERT|SELF_SIGNED|UNABLE_TO_(?:GET|VERIFY)/;
// fetch refuses to build such a request, and its message can quote the whole header, key included.
const BAD_HEADER = "INVALID_HEADER";
// fetch refuses some port numbers outright, in browsers and in Node, and gives that no code.
const BLOCKED_PORT = "BLOCKED_PORT";
const BAD_HEADER_RE = /invalid header value|\bByteString\b|ISO-8859-1/i;

function envValue(name) {
  try { return typeof process !== "undefined" && process.env ? process.env[name] : undefined; } catch { return undefined; }
}

export const isNode = () => !!globalThis.process?.versions?.node;

/** Did this fetch failure happen before the request left the machine? Then nothing can have billed. */
export function neverSent(e) {
  const code = typeof e?.cause?.code === "string" ? e.cause.code : "";
  return code === BAD_HEADER || e?.cause?.message === "bad port" || NOT_DELIVERED.has(code) || TLS_CODE.test(code);
}

/**
 * Node's fetch reports every connection failure as TypeError("fetch failed") and
 * keeps the reason on `cause`. Say which host, what went wrong and, where the code
 * tells, whether the request could have arrived. Code "network"; `causeCode` keeps
 * the system code.
 */
export function networkError(e, url) {
  if (e && !e.cause && BAD_HEADER_RE.test(e.message)) {
    // The original is not kept as the cause either: printing an error prints its causes.
    e = Object.assign(new TypeError("invalid header value"), { cause: { code: BAD_HEADER } });
  }
  const cause = e && e.cause;
  const code = (cause && typeof cause.code === "string" && cause.code) || (cause?.message === "bad port" ? BLOCKED_PORT : "");
  let origin = String(url);
  try { origin = new URL(url).origin; } catch { /* keep the raw string */ }
  let message;
  if (neverSent(e)) {
    const why = code === "ENOTFOUND" || code === "EAI_AGAIN" ? `the host name did not resolve (${code})`
      : code === BAD_HEADER ? "a header (the key, for one) holds a line break or another character that cannot be sent"
      : code === BLOCKED_PORT ? "fetch does not allow this port. Use another one"
      : code === "ECONNREFUSED" ? "the connection was refused (ECONNREFUSED)"
      : code === "UND_ERR_CONNECT_TIMEOUT" ? "the connection timed out (UND_ERR_CONNECT_TIMEOUT)"
      : TLS_CODE.test(code) ? `the TLS certificate was not accepted (${code}) — behind a proxy that inspects TLS, set NODE_EXTRA_CA_CERTS to its certificate`
      : `the network is unreachable (${code})`;
    message = `could not reach ${origin} — ${why}`;
  } else {
    const why = (cause && cause.message) || (e && e.message) || "fetch failed";
    message = `network error talking to ${origin} — ${why}${code ? ` (${code})` : ""}`;
    if (MAYBE_DELIVERED.has(code)) message += "; the request may have reached it";
  }
  if (!MAYBE_DELIVERED.has(code) && (envValue("HTTPS_PROXY") || envValue("https_proxy")) && !envValue("NODE_USE_ENV_PROXY")) {
    message += ". HTTPS_PROXY is set, but Node's fetch uses it only when NODE_USE_ENV_PROXY=1";
  }
  return new NanoodleError(message, { code: "network", ...(code ? { causeCode: code } : {}), cause: e });
}

/** Map an HTTP failure to an actionable error (mirrors the app's httpRunError). Never leaks the key. */
export function httpError(status, bodyText, headers) {
  if (status === 403 && (headers?.get?.("x-vercel-mitigated") === "challenge" ||
      (/^\s*<(?:!doctype\s+html\b|html\b)/i.test(bodyText) &&
       /<title>\s*Vercel Security Checkpoint\s*<\/title>/i.test(bodyText)))) {
    return new NanoodleError("NanoGPT's automated traffic protection challenged this request (HTTP 403).", { code: "blocked", status });
  }
  if (status === 401 || status === 403) {
    return new NanoodleError(`API key rejected (HTTP ${status}) — check your NanoGPT key / NANOGPT_API_KEY`, { code: "auth", status });
  }
  // Words count only in a refusal: a 502 from a "load balancer" says nothing about credit.
  if (status === 402 || (status >= 400 && status < 500 && /insufficient|balance|funds|not enough|payment required/i.test(String(bodyText || "")))) {
    return new NanoodleError("out of balance — this run needs more credit. Top up at nano-gpt.com, then run again.", { code: "funds", status });
  }
  return new NanoodleError(status + ": " + String(bodyText).slice(0, 160), { code: "http", status });
}

/** An error answer as an error, reading at most what is there. `key` is taken out of what it says. */
export async function answerError(response, key) {
  const said = await response.text().catch(() => "");
  return httpError(response.status, withoutKey(said, key), response.headers);
}

/** Text without the API key. A very short key is left, because it could be part of any word. */
export function withoutKey(text, key) {
  return key && String(key).length >= 4 ? String(text).split(String(key)).join("[redacted]") : String(text);
}

/** fetch, with a connection failure (not an abort) explained by networkError. */
export async function fetchExplained(fetchFn, url, init) {
  try {
    return await fetchFn(url, init);
  } catch (e) {
    if (init?.signal?.aborted || !(e instanceof TypeError)) throw e;
    throw networkError(e, url);
  }
}

/* ---- redirects ---- */

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
/** Requests one call may take when its server keeps redirecting it. */
export const MAX_HOPS = 5;

/** Where a redirect leads as a URL, null when the answer is not one. An unusable Location is an error. */
export function redirectTarget(response, from) {
  if (response.type === "opaqueredirect") {
    throw new NanoodleError(`${new URL(from).origin} redirected the request, and a browser does not say where`, { code: "redirect" });
  }
  const location = response.headers?.get?.("location");
  if (!location || !REDIRECT_STATUS.has(response.status)) return null;
  try { return new URL(location, from); }
  catch { throw new NanoodleError(`${new URL(from).origin} redirected to no usable location`, { code: "redirect" }); }
}

/** Let go of an answer nobody reads, so its connection can be used again. */
export async function discard(response) {
  try { await response.body?.cancel?.(); } catch { /* already consumed, or the peer hung up */ }
}

/**
 * fetch for requests that carry a credential or can bill. Redirects within the origin are followed
 * here, as fetch would. One to another host is an error, code "redirect": fetch would take the
 * x-api-key header along. `keepMethod` also refuses a redirect that would turn a POST into a GET.
 * `onHandled` is told about one: the server took the POST, and what follows only fetches its answer.
 */
export async function fetchAtHome(fetchFn, url, init = {}, { keepMethod = false, onHandled } = {}) {
  let request = { ...init, redirect: "manual" };
  let from = url;
  for (let hop = 1; ; hop++) {
    const response = await fetchExplained(fetchFn, from, request);
    const target = redirectTarget(response, from);
    if (!target) return response;
    await discard(response);
    const becomesGet = (request.method || "GET") !== "GET" && response.status !== 307 && response.status !== 308;
    if (target.origin !== new URL(from).origin) {
      const { protocol, hostname } = new URL(from);
      const where = protocol === "http:" && target.protocol === "https:" && target.hostname === hostname
        ? `redirected to ${target.origin}, which was not followed — use the https address in the first place`
        : `redirected to another host (${target.origin}), so the request was not followed`;
      throw new NanoodleError(where, { code: "redirect" });
    }
    if (becomesGet && keepMethod) {
      throw new NanoodleError(`HTTP ${response.status} redirect to ${target.origin}${target.pathname} was not followed, because it would drop the request body`, { code: "redirect" });
    }
    if (hop === MAX_HOPS) throw new NanoodleError(`${target.origin} redirected the request ${MAX_HOPS} times`, { code: "redirect" });
    if (becomesGet) {
      onHandled?.();
      const { body, method, headers, ...rest } = request;
      request = { ...rest, headers: Object.fromEntries(Object.entries(headers || {}).filter(([name]) => !/^content-/i.test(name))) };
    }
    from = target.href;
  }
}

/* ---- time limits ---- */

/** How long a POST that can bill may take to answer. Long, because giving up loses a paid answer. */
export const SUBMIT_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Run work(limit) under `signal` and a limit of `ms` (null: none) whose error says `message`, code
 * "timeout". Also ends when an injected fetch ignores its signal.
 * `limit.signal` is what the work passes on. `limit.restart()` starts the time again for the next
 * request. `limit.release()` stops it and leaves ending to the work itself, which then has
 * something to finish or to say (a payment under way), until `limit.resume()`.
 */
export async function withinLimit(work, { signal, ms, message }) {
  throwIfAborted(signal);
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort(abortReason(signal));
  let timer = null, ending = true, end;
  const limit = {
    signal: controller.signal,
    restart() {
      clearTimeout(timer);
      timer = startDeadline(controller, ms, message, signal);
      // The default is there to end a stuck run, not to keep a program alive that nothing else does.
      if (ms === SUBMIT_TIMEOUT_MS) timer.unref?.();
    },
    release() {
      clearTimeout(timer);
      timer = startDeadline(controller, null, message, signal);
      ending = false;
    },
    resume() { ending = true; },
  };
  const ended = new Promise((_, reject) => { end = () => { if (ending) reject(controller.signal.reason); }; });
  controller.signal.addEventListener("abort", end, { once: true });
  signal?.addEventListener("abort", onOuterAbort, { once: true });
  limit.restart();
  try {
    return await Promise.race([Promise.resolve(limit).then(work), ended]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onOuterAbort);
  }
}

/** The dispatcher Node's own fetch uses now, including one the program or NODE_USE_ENV_PROXY installed. */
function globalDispatcher() {
  // undici 8 moved its slot. A bundled fetch only understands the one of its own version.
  const slots = parseInt(process.versions.undici, 10) >= 8 ? [2, 1] : [1];
  return slots.map((n) => globalThis[Symbol.for("undici.globalDispatcher." + n)]).find((d) => typeof d?.dispatch === "function");
}

// Same connections, but without undici's own five minutes for the headers and between body parts.
const PATIENT = {
  dispatch: (options, handler) => globalDispatcher().dispatch({ ...options, headersTimeout: 0, bodyTimeout: 0 }, handler),
};

/**
 * Extra fetch options for a request limited by withinLimit alone. Node's fetch gives up after five
 * minutes; an injected fetch and other runtimes keep their own rules.
 */
export async function patientOptions(fetchFn) {
  if (fetchFn !== globalThis.fetch || !isNode() || !process.versions.undici) return {};
  // The dispatcher appears with the first fetch.
  if (!globalDispatcher()) await fetchFn("data:,").catch(() => {});
  return globalDispatcher() ? { dispatcher: PATIENT } : {};
}

/* ---- retries, for requests that can safely be repeated ---- */

/** Statuses after which the same question may be answered a moment later. */
export function isPassingStatus(status) {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

const TRIES = 3;
const RETRY_DELAY_MS = 200;

function isPassing(e) {
  if (typeof e?.status === "number") return isPassingStatus(e.status);
  if (e instanceof NanoodleError) return e.code === "network";
  return e?.name !== "AbortError" && e?.code !== "aborted";
}

/** Try a GET up to three times: a busy answer, a lost connection or a cut-off body may pass. */
export async function retryGet(attempt, signal) {
  for (let n = 1; ; n++) {
    throwIfAborted(signal);
    try {
      return await attempt();
    } catch (e) {
      throwIfAborted(signal);
      if (n === TRIES || !isPassing(e)) throw e;
    }
    await sleep(RETRY_DELAY_MS * n * n, signal);
  }
}

/** Abortable sleep. */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortReason(signal));
    const t = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() { clearTimeout(t); reject(abortReason(signal)); }
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}
