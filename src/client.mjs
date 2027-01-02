import { resolveProviderMediaUrl } from "./content-url.mjs";
import { costFromHeaders, costWithHeaders } from "./cost.mjs";
import { abortReason, normalizeTimeoutMs, orAborted, throwIfAborted } from "./deadline.mjs";
import { isChatStream, readChatStream } from "./chat-stream.mjs";
import { NanoodleError } from "./errors.mjs";
import {
  answerError, discard, fetchAtHome, isNode, isPassingStatus, networkError, patientOptions, sleep,
  submitRefused, SUBMIT_TIMEOUT_MS, Trip, withinLimit,
} from "./http.mjs";
import { imageModelOpts } from "./image-options.mjs";
import { limitsMatter, soundType, transcribeInParts } from "./long-recording.mjs";
import { askedPause, failureReason, jobStage, parseStatusAssets, statusOf } from "./job-status.mjs";
import { model3dResult } from "./model3d-result.mjs";
import {
  b64ImageMime, bytesToDataUrl, dataUrlBytes, downloadMedia, inlineSizes, isDataUrl, isJsonType, isPageType, mediaTypeOf,
  MEDIA_INLINE_MAX, requestTooLarge,
} from "./media.mjs";
import { AUDIO_PROMPT_MODEL_RE, AUDIO_STYLE_MODEL_RE, FIXED_SAMPLING_MODELS, ruleFor } from "./model-rules.mjs";
import { stringifyInOrder } from "./ordered-json.mjs";
import { nameMask, ownMask } from "./own-mask.mjs";
import { inParts, withPart } from "./paid-parts.mjs";
import { firstLink, replyText } from "./reply.mjs";
import { QWEN_ASR, transcriptJob, transcriptLanguage, transcriptText } from "./transcript.mjs";
import { isUnset } from "./unset.mjs";
import { jsNumber } from "./values.mjs";
import { VERSION } from "./version.mjs";
import { assertPaymentOption, parseNanoInvoice, looksLikeResult } from "./x402.mjs";

// Long-standing import path of these helpers.
export { costFromHeaders, costFromJson, costWithHeaders } from "./cost.mjs";
export { httpError, networkError, neverSent, sleep } from "./http.mjs";
export { assetOutputs, model3dStatusUrl, parseStatusAssets } from "./job-status.mjs";
export { AUDIO_PROMPT_MODEL_RE, AUDIO_STYLE_MODEL_RE } from "./model-rules.mjs";
export { resolveProviderMediaUrl } from "./content-url.mjs";

const AUDIO_MIME = { mp3: "audio/mpeg", opus: "audio/ogg", aac: "audio/aac", flac: "audio/flac", wav: "audio/wav", pcm: "audio/wav" };

/** Error statuses with which the provider refuses a request before doing any work for it. */
const REFUSED_BEFORE_WORK = new Set([401, 402, 403, 404]);

const TRANSCRIPTIONS = "/api/v1/audio/transcriptions";
/** The largest recording that is downloaded to be cut into parts: an hour and a half of WAV as a CD has it. */
const RECORDING_MAX_BYTES = 2 ** 30;

/** Status checks in a row that may fail, or name a stage nobody knows, before a job is given up. */
const MAX_POLL_FAILURES = 60;

/** How long to wait, in ms, by job kind and for a submit. 0 and Infinity are no limit. */
function waitLimits(given) {
  // video: no default deadline — NanoGPT jobs keep running server-side and long renders
  // routinely exceed 10 min. Pass timeouts.video (ms) to cap a headless/CI run. Audio keeps
  // a 5-min default (shorter jobs; still overridable). 3D stops at 25 min (the editor's
  // MODEL3D_DEADLINE_MS), a transcription at the 30 min that NanoGPT asks to allow; the job may
  // still be running after that.
  const limits = { video: Infinity, audio: 300000, model3d: 25 * 60 * 1000, transcribe: 30 * 60 * 1000, submit: SUBMIT_TIMEOUT_MS };
  for (const [name, value] of Object.entries(given || {})) {
    if (value === undefined) continue;
    limits[name] = value === Infinity ? value : normalizeTimeoutMs(value, `timeouts.${name}`) ?? Infinity;
  }
  return limits;
}

/** The provider answered, and billed, but there is nothing usable in it. */
const emptyResult = (message) => new NanoodleError(message, { code: "empty-result" });

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** The JSON object in the text of an error answer, or null. */
function recordIn(text) {
  try { const value = JSON.parse(text); return isRecord(value) ? value : null; } catch { return null; }
}

/**
 * The io of one request that can bill, with its Trip. At most one cost is reported for it. When the
 * final answer names no price, or never ends, the last one seen on the way counts: from a redirect,
 * or from the headers of an answer whose body did not arrive.
 */
function submitCall(io) {
  let price = null, forget = null, told = false;
  const drop = () => { forget?.(); forget = null; };
  const onPrice = (stated) => {
    drop();
    price = stated;
    if (!told) forget = io.onPrice?.(stated) ?? null;
    return drop;
  };
  const onCost = (cost) => {
    drop();
    if (told) return;
    told = true;
    io.onCost?.(cost.usd == null && price?.usd != null ? { usd: price.usd, balance: cost.balance ?? price.balance } : cost);
  };
  return { ...io, trip: new Trip(onPrice), onPrice, onCost, priced: () => price?.usd != null, settle: () => { if (price?.usd != null) onCost(price); } };
}

/** Does this text take more bytes than a request body may have? Counting is only needed near the limit. */
function overInlineMax(text) {
  if (text.length > MEDIA_INLINE_MAX) return true;
  return text.length * 3 > MEDIA_INLINE_MAX && new TextEncoder().encode(text).length > MEDIA_INLINE_MAX;
}

/** The upload of a transcription. The file MUST be the field "file". */
function soundForm(params, bytes, type) {
  const form = new FormData(); // no explicit Content-Type: fetch sets the multipart boundary
  form.append("file", new Blob([bytes], { type: type || "audio/mpeg" }), "audio." + (type.split("/")[1] || "mp3").split(";")[0]);
  for (const [name, value] of Object.entries(params)) {
    if (Array.isArray(value)) for (const item of value) form.append(name + "[]", item);
    else form.append(name, value);
  }
  return form;
}

function notePaymentResponse(payment, response) {
  const requestId = response.headers?.get?.("x-request-id");
  payment.httpStatus = response.status;
  payment.requestId = typeof requestId === "string" && /^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(requestId) ? requestId : null;
}

function paymentError(payment, message, code = "x402") {
  const { paymentId, statusUrl, completeUrl, stage, httpStatus, requestId } = payment;
  const uncertain = payment.status === "callback-failed" ? " The wallet callback failed and may already have sent a transfer." : "";
  return new NanoodleError(
    `${message}${uncertain} Payment ${paymentId}. Check ${statusUrl || "the payment status"} before paying again.`,
    { code, paymentId, statusUrl, completeUrl, stage, status: httpStatus, requestId },
  );
}

function paidResponseError(response, payment) {
  // The recovery reference is available from headers even if the body hangs.
  response.body?.cancel?.().catch(() => {});
  const { stage, httpStatus, requestId } = payment;
  return paymentError(payment, `NanoGPT x402 ${stage} failed (HTTP ${httpStatus}${requestId ? `, request ${requestId}` : ""}).`);
}

/** How base64 begins. Text that begins otherwise holds no picture. */
const BASE64_START = /^\s*[\w+/-]\s*[\w+/-]/;

/**
 * NanoGPT transport. Each call takes `io` hooks: onSend(neverLeft) just before a request that can
 * bill leaves (it may return a function, called if the request turns out to have cost nothing;
 * neverLeft() tells at any time whether it is certain that nothing has left yet), onCost
 * with what the answer said it cost, onPrice with a price in the headers while the rest is still
 * under way (it may return a function, called right before the onCost that counts), onRunId and
 * onPoll for jobs, and an abort `signal`.
 * `baseUrl` and `fetch` are injectable (that's how the offline test harness runs);
 * pollIntervals / timeouts are knobs in ms: per media kind, and `timeouts.submit` for how long a
 * request that can bill may take to answer (0: no limit, for all of them). `maxPollFailures` is
 * how many status checks in a row may fail before a job is given up.
 */
export class NanoClient {
  constructor({ apiKey, baseUrl = "https://nano-gpt.com", fetch = globalThis.fetch, pollIntervals = {}, timeouts = {}, maxPollFailures = MAX_POLL_FAILURES, payment } = {}) {
    // non-enumerable: console.log/util.inspect/JSON.stringify of a client (or a Workflow holding
    // one) must never print the key
    Object.defineProperty(this, "apiKey", { value: typeof apiKey === "string" ? apiKey.trim() : apiKey, writable: true, enumerable: false, configurable: true });
    assertPaymentOption(payment); // a callback or nothing — never a seed/private key
    this.payment = payment || null;
    this.baseUrl = String(baseUrl).trim().replace(/\/+$/, "");
    this.fetch = fetch;
    this.pollIntervals = { video: 5000, audio: 3000, transcribe: 3000, x402: 3000, ...pollIntervals };
    this.timeouts = waitLimits(timeouts);
    this.submitTimeoutMs = this.timeouts.submit === Infinity ? null : this.timeouts.submit;
    this.maxPollFailures = maxPollFailures;
  }

  /** Refuse a key that no request can carry. fetch would fail on it and quote it. */
  _assertKey() {
    if (this.apiKey && !/^[\x20-\x7e]*$/.test(String(this.apiKey).trim())) {
      throw new NanoodleError("the API key holds a line break or a character that no key has — check your NanoGPT key / NANOGPT_API_KEY", { code: "auth" });
    }
  }

  /** Refuse an address that is not http(s). It is not quoted: it may hold a login. */
  _assertBaseUrl() {
    let url = null;
    try { url = new URL(this.baseUrl); } catch { /* reported below */ }
    if (!url || !/^https?:$/.test(url.protocol) || !/^https?:\/\//i.test(this.baseUrl)) {
      throw new NanoodleError("the base URL is not an http(s) address — check baseUrl / NANOGPT_BASE_URL", { code: "invalid-setting" });
    }
    if (url.username || url.password) {
      throw new NanoodleError("the base URL holds a user name or password, which cannot be sent — check baseUrl / NANOGPT_BASE_URL", { code: "invalid-setting" });
    }
  }

  _auth() {
    this._assertKey();
    if (this.apiKey) return { Authorization: "Bearer " + this.apiKey, "x-api-key": this.apiKey };
    if (this.payment) return { "x-x402": "true" }; // keyless: opt into accountless 402 invoices
    return {};
  }

  /** What every request to the provider carries. A browser sets its own user agent. */
  _headers() {
    return { ...this._auth(), ...(isNode() ? { "User-Agent": "nanoodle-js/" + VERSION } : {}) };
  }

  /**
   * fetch that settles HTTP 402 via the x402 flow when running keyless with a
   * `payment` callback: parse the Nano invoice → callback sends XNO (its own
   * wallet/signer — the library never touches funds) → poll the complete URL
   * until the deposit is seen → return the replayed result, or re-send the
   * original request stamped with the settled payment id. Each API call pays
   * at most once; a second 402 after settling is an error, never a second send.
   * `call.unsent` takes back onSend's count: nothing was billed. An answer of 402 costs nothing
   * until the wallet is asked. After that every ending without a price is an unknown cost.
   */
  async _paidFetch(url, init, call) {
    const { signal, limit, trackPayment, trip } = call;
    throwIfAborted(signal);
    const takeBack = call.onSend?.(() => trip.neverLeft());
    let counted = true;
    call.unsent = () => { if (counted) takeBack?.(); counted = false; };
    let r;
    try {
      r = await fetchAtHome(this.fetch, url, init, { trip });
    } catch (e) {
      if (trip.neverLeft(e?.cause)) call.unsent();
      throw e;
    }
    if (r.status !== 402 || !this.payment || this.apiKey || trip.handled) return r;
    const free = !trip.redirected;
    if (free) call.unsent();
    let body = null;
    try { body = await r.json(); } catch { /* fall through to the generic funds error */ }
    const invoice = body && parseNanoInvoice(body, this.baseUrl);
    if (typeof invoice?.paymentId !== "string" || !invoice.paymentId || !invoice.completeUrl) {
      throw new NanoodleError(
        "payment required, but the 402 response offered no usable Nano option" +
        (body ? " — " + JSON.stringify(body).slice(0, 200) : ""), { code: "x402", status: 402 });
    }
    throwIfAborted(signal);
    if (invoice.expiresAt && invoice.expiresAt <= Date.now()) {
      throw new NanoodleError("payment window expired before payment (" + invoice.paymentId + ", to " + invoice.payTo + ") — request a fresh invoice",
        { code: "x402-expired", paymentId: invoice.paymentId, statusUrl: invoice.statusUrl, completeUrl: invoice.completeUrl, stage: "payment" });
    }
    const payment = {
      paymentId: invoice.paymentId, statusUrl: invoice.statusUrl, completeUrl: invoice.completeUrl,
      stage: "payment", status: "callback-pending", redeemed: false, httpStatus: null, requestId: null,
    };
    throwIfAborted(signal);
    if (free) call.onSend?.();
    // From here on every ending has to name the payment, and paying takes as long as it takes.
    limit.release();
    try {
      // Register before calling user code, which can synchronously cancel the run.
      let finish;
      const drained = new Promise(resolve => { finish = resolve; });
      try {
        trackPayment?.(payment, drained);
        await this.payment(invoice);
        payment.status = "callback-returned";
      } catch (cause) {
        payment.status = "callback-failed";
        const error = paymentError(payment, "Cannot confirm the x402 transfer.");
        Object.defineProperty(error, "cause", { value: cause, configurable: true });
        throw error;
      } finally {
        finish();
      }

      throwIfAborted(signal);
      const result = await orAborted(this._paidResult(url, init, invoice, payment, call), signal);
      limit.resume();
      return result;
    } catch (e) {
      if (e?.paymentId === payment.paymentId) throw e;
      if (signal?.aborted) {
        const reason = abortReason(signal);
        throw paymentError(payment, reason.message, reason.code || "aborted");
      }
      throw paymentError(payment, `NanoGPT x402 ${payment.stage} could not be verified.`);
    }
  }

  /** After the wallet has paid: the answer that the payment bought. */
  async _paidResult(url, init, invoice, payment, call) {
    const { signal, limit, trip } = call;
    payment.stage = "completion";
    const result = await this._settle402(invoice, payment, call, init.dispatcher);
    if (result) {
      payment.redeemed = true;
      throwIfAborted(signal);
      return result;
    }

    throwIfAborted(signal);
    payment.stage = "replay";
    payment.httpStatus = null;
    payment.requestId = null;
    limit.restart();
    const replay = await fetchAtHome(this.fetch, url, { ...init, headers: { ...init.headers, "x-x402-payment-id": invoice.paymentId } }, { trip });
    notePaymentResponse(payment, replay);
    if (!replay.ok) {
      call.onPrice(costFromHeaders(replay));
      throw paidResponseError(replay, payment);
    }
    payment.redeemed = true;
    throwIfAborted(signal);
    return replay;
  }

  async _settle402(invoice, payment, { signal, limit, onPrice }, dispatcher) {
    // The complete endpoint doubles as the poll: 402 = not seen on-chain yet. Asking again never pays
    // again, so whatever may pass is asked again until the invoice ends.
    const { fetch } = this; // unbound: a browser's fetch refuses to be called as a method
    const deadline = invoice.expiresAt || Date.now() + 15 * 60 * 1000;
    while (true) {
      throwIfAborted(signal);
      limit.restart(); // this call can carry the whole result, so it may take as long as a submit
      let cr;
      try {
        cr = await fetch(invoice.completeUrl, {
          method: "POST", headers: { "Content-Type": "application/json", "x-x402": "true" }, body: "{}", signal,
          ...(dispatcher ? { dispatcher } : {}),
        });
      } catch (e) {
        throwIfAborted(signal);
        if (Date.now() >= deadline) throw e;
        await sleep(this.pollIntervals.x402, signal);
        continue;
      }
      notePaymentResponse(payment, cr);
      if (cr.ok) {
        const ct = ((cr.headers && cr.headers.get && cr.headers.get("content-type")) || "");
        const mime = ct.split(";")[0].trim().toLowerCase();
        // A binary 2xx IS the replayed result: TTS (/api/v1/audio/speech) replays raw audio bytes,
        // typed audio/* or a generic application/octet-stream. It's the only paid call that answers
        // binary — images, video, chat and decisions all answer JSON — so image/* and video/* are
        // not accepted here. The payment is now completed and can't be reused, so dropping this
        // body and re-POSTing only gets a 402.
        if (mime.startsWith("audio/") || mime === "application/octet-stream") {
          return cr;
        }
        // Any other non-JSON 2xx (a text/plain settlement ack, a text/html error page) is neither
        // the result nor a settle receipt we can act on. The complete call may already have
        // consumed the payment, so re-POSTing could get a second 402 and paying again would
        // double-charge: fail with the payment id instead. No second payment, no re-POST.
        if (mime && !mime.includes("json")) {
          const snippet = String(await cr.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 160);
          throw paymentError(payment, "The complete call answered HTTP " + cr.status +
            " with " + mime + " instead of a result" + (snippet ? " (" + snippet + ")." : "."));
        }
        let cj = null;
        if (mime.includes("json")) { try { cj = await cr.json(); } catch { /* fail closed below */ } }
        if (!cj || typeof cj !== "object") {
          throw paymentError(payment, "Completion returned no readable JSON receipt.");
        }
        if (looksLikeResult(cj)) {
          // wrap so call sites keep their Response contract (ok/json/text/headers)
          return { ok: true, status: 200, headers: cr.headers, json: async () => cj, text: async () => JSON.stringify(cj) };
        }
        return null;
      }
      if (cr.status !== 402) {
        if (!isPassingStatus(cr.status) || Date.now() >= deadline) {
          onPrice(costFromHeaders(cr));
          throw paidResponseError(cr, payment);
        }
        await discard(cr);
        await sleep(this.pollIntervals.x402, signal);
        continue;
      }
      await cr.text().catch(() => {}); // drain the "not verified yet" body
      if (Date.now() >= deadline) {
        throw paymentError(payment, "Payment window expired before the Nano deposit was detected.", "x402-expired");
      }
      await sleep(this.pollIntervals.x402, signal);
    }
  }

  /**
   * One POST that can bill, sent once and never repeated. read(response) takes a good answer,
   * with the io to report its cost to, within the same time limit. `startsJob`: the answer names a job.
   */
  async _submit(path, { headers, body }, io, read, { startsJob = false } = {}) {
    const call = submitCall(io);
    const patience = await patientOptions(this.fetch, call.trip);
    const seconds = this.submitTimeoutMs / 1000;
    return withinLimit(async (limit) => {
      Object.assign(call, { signal: limit.signal, limit });
      const r = await this._paidFetch(this.baseUrl + path,
        { method: "POST", headers: { ...headers, ...this._headers() }, body, signal: limit.signal, ...patience }, call);
      if (r.ok) return await read(r, call);
      throw await this._refusal(r, call, startsJob);
    }, {
      signal: io.signal, ms: this.submitTimeoutMs,
      message: () => (call.trip.neverLeft() ? `could not connect to ${this.baseUrl} within ${seconds}s — nothing was sent`
        : `no complete answer from ${this.baseUrl} within ${seconds}s — the request may have been billed`),
    }).catch((e) => {
      if (call.trip.neverLeft()) call.unsent?.();
      call.settle();
      throw e;
    });
  }

  /** An error answer to a submit, as an error. Its price is counted, wherever it stands. */
  async _refusal(r, call, startsJob) {
    const stated = costFromHeaders(r);
    if (stated.usd != null) call.onPrice(stated);
    const said = await r.text().catch(() => "");
    const body = recordIn(said);
    const cost = costWithHeaders(body, r);
    // After a redirect the status speaks for the new address, not for the one that took the request.
    const free = REFUSED_BEFORE_WORK.has(r.status) && !call.trip.redirected;
    if (cost.usd != null || call.priced()) call.onCost(cost);
    else if (free) call.unsent?.();
    const error = await answerError(r, this.apiKey, said);
    if (cost.usd > 0) error.costUsd = cost.usd;
    if (call.trip.redirected) error.redirected = true;
    const runId = startsJob ? body?.runId ?? body?.run_id ?? body?.id : null;
    if (typeof runId === "string" && runId) {
      error.runId = runId;
      call.onRunId?.(runId);
    }
    return error;
  }

  async _postJson(path, body, io, read, { stringify = JSON.stringify, startsJob } = {}) {
    const payload = stringify(body);
    if (overInlineMax(payload)) {
      throw requestTooLarge(inlineSizes(payload));
    }
    return this._submit(path, { headers: { "Content-Type": "application/json" }, body: payload }, io, read, { startsJob });
  }

  /**
   * The JSON object in a billed answer. Its price counts even when the body cannot be used. When it has none
   * and `pricedLater(body)`, nothing is reported yet: the request stays one without a price until then.
   */
  async _billedJson(r, { onCost, onPrice, signal }, { usageCost = false, pricedLater } = {}) {
    let body;
    // A price in the headers is known now, also when the caller stops waiting for the body.
    const stated = costFromHeaders(r);
    const counted = stated.usd != null ? onPrice?.(stated) : undefined;
    try {
      body = await r.json();
    } catch (e) {
      if (signal?.aborted) throw e;
      if (e instanceof TypeError) throw networkError(e, this.baseUrl); // the body broke off
      throw new NanoodleError(`the answer is not readable JSON (${e?.message ?? e})`, { code: "empty-result", cause: e });
    } finally {
      const usage = usageCost && typeof body?.usage?.cost === "number" ? body.usage.cost : null;
      counted?.();
      const cost = costWithHeaders(usage != null ? { ...body, cost: usage } : body, r);
      if (cost.usd != null || !(isRecord(body) && pricedLater?.(body))) onCost?.(cost);
    }
    return isRecord(body) ? body : {};
  }

  /** The same for an answer that arrives in pieces. onText hears { text, reasoning } so far. */
  async _billedStream(r, call, onText) {
    const { onCost, onPrice, signal } = call, stated = costFromHeaders(r);
    const counted = stated.usd != null ? onPrice?.(stated) : undefined;
    const { json, error } = await readChatStream(r, onText);
    counted?.();
    onCost?.(costWithHeaders(json, r));
    if (error && !signal?.aborted && !(error instanceof NanoodleError)) throw networkError(error, this.baseUrl); // the body broke off
    if (error) throw error;
    return json;
  }

  /** One status check, a POST when it has a body. Throws unless the answer is a JSON object. */
  async _status(path, signal, { body, answered } = {}) {
    const r = await fetchAtHome(this.fetch, this.baseUrl + path, body
      ? { method: "POST", headers: { "Content-Type": "application/json", ...this._headers() }, body: JSON.stringify(body), signal }
      : { headers: this._headers(), signal });
    answered?.(r);
    if (!r.ok) throw await answerError(r, this.apiKey);
    const s = await r.json();
    if (!isRecord(s)) throw new NanoodleError("the status is not a JSON object");
    return s;
  }

  /**
   * Check a job until it has finished and return its last status. The job is paid for, so a check
   * that fails for a passing reason, or is sent to another host, is only repeated later. `pace(response)`
   * is the ms until the next check, where the answers say how long to wait.
   */
  async _pollJob({ path, body, runId, label, every, pace, cap, signal, report, readStatus = statusOf, maxFailures = this.maxPollFailures }) {
    const t0 = Date.now();
    const elapsed = () => Date.now() - t0;
    const left = () => cap - elapsed();
    const mayRun = `job ${runId} may still be running on NanoGPT's side`;
    let failed = 0, unknown = 0, wait = every;
    while (true) {
      await sleep(Math.min(wait, Math.max(0, left())), signal);
      if (left() <= 0) break;
      let s;
      wait = every;
      const answered = pace && ((r) => { wait = pace(r); });
      try {
        s = await withinLimit((limit) => this._status(path, limit.signal, { body, answered }),
          { signal, ms: Number.isFinite(cap) ? left() : null, message: "poll deadline reached" });
      } catch (e) {
        if (signal?.aborted) throw abortReason(signal);
        if (left() <= 0) break;
        if (typeof e?.status === "number" && !isPassingStatus(e.status)) throw e;
        if (++failed < maxFailures) continue;
        throw new NanoodleError(`${label}: ${failed} status checks in a row failed (${e?.message ?? e}) — ${mayRun}`, { code: "poll-timeout", cause: e });
      }
      failed = 0;
      const status = readStatus(s), stage = jobStage(status);
      report?.(status, elapsed(), s);
      if (stage === "done") return s;
      if (stage === "failed") throw new NanoodleError(`${label} failed: ${failureReason(s) || status}`, { code: "job-failed" });
      unknown = stage === "unknown" ? unknown + 1 : 0;
      if (unknown === maxFailures) {
        throw new NanoodleError(`${label}: ${unknown} status checks in a row gave no known status (last: "${status}") — ${mayRun}`, { code: "poll-timeout" });
      }
    }
    throw new NanoodleError(`${label} timed out (${Math.round(cap / 1000)}s) — ${mayRun}`, { code: "timeout" });
  }

  /** Run what follows an accepted submit, so that whatever goes wrong names the job. */
  async _withJob(runId, signal, work) {
    try {
      return await work();
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new NanoodleError(e?.message ? e.message : String(e), {
        ...(e?.code ? { code: e.code } : {}), ...(e?.status ? { status: e.status } : {}), runId, cause: e,
      });
    }
  }

  /**
   * POST /api/v1/chat/completions. Returns the assistant text, and nothing else: it goes into the next step.
   * opts.onThinking(text) hears what the model thought, when the reply says. With io.onText the answer is
   * streamed, and onText hears it grow.
   */
  async chat(messages, model, opts = {}, io = {}) {
    const body = { model, messages };
    const adjustable = !FIXED_SAMPLING_MODELS.has(model);
    if (adjustable) body.temperature = jsNumber(opts.temperature) ?? 0.8;
    if (opts.response_format) body.response_format = opts.response_format;
    if (adjustable && opts.reasoning_effort) body.reasoning_effort = opts.reasoning_effort;
    // max_tokens is the one token budget forwarded, and only when a runner
    // explicitly opts in via opts (the graph's maxTokens field, D1 ruling).
    // The legacy spellings (max_completion_tokens, max_output_tokens,
    // maxTokens) are never read here, so they can never leak into the body.
    if (opts.max_tokens != null) body.max_tokens = opts.max_tokens;
    if (io.onText) Object.assign(body, { stream: true, stream_options: { include_usage: true } });
    const j = await this._postJson("/api/v1/chat/completions", body, io, (r, call) => (io.onText && isChatStream(r) ? this._billedStream(r, call, io.onText) : this._billedJson(r, call)));
    const msg = j.choices?.[0]?.message || {};
    // empty-string content is a billed-but-empty reply, not a protocol failure
    const out = replyText(msg.content);
    if (out == null) throw emptyResult("no text in response");
    const thinking = replyText(msg.reasoning);
    if (thinking) opts.onThinking?.(thinking);
    return out;
  }

  /**
   * POST /api/v1/decisions (⚖️ Decide). Returns the JSON ({ answers, usage:{ input_tokens, output_tokens, cost } }).
   * Decision models bill input tokens only; the real price rides usage.cost. The labels go out in
   * their author's order, because decision models lean on it.
   */
  async decide(body, io = {}) {
    return this._postJson("/api/v1/decisions", body, io, (r, call) => this._billedJson(r, call, { usageCost: true }), { stringify: stringifyInOrder });
  }

  /** POST /v1/images/generations (NOTE: not /api/v1). Returns data: / https URL(s).
   * With multi + items, returns { urls, layers } instead: layers is the per-item
   * `layer` metadata aligned by index with urls (layer-decomposition models return
   * { z_index, name, description, bounding_box } per item), or null when no item
   * carries any. Items with neither b64_json nor url drop out of both arrays. */
  async image({ prompt, model, size, imageDataUrl, maskDataUrl, extra, n = 1, multi = false, items = false }, io = {}) {
    // A blank or zero size (isUnset: " ", "0") is no size: the default goes out, as the estimate prices it.
    let body = { model, size: isUnset(size) ? "1024x1024" : size, n, response_format: "b64_json" };
    if (prompt) body.prompt = prompt; // omit when blank — upscalers run with no instruction
    if (imageDataUrl) body.imageDataUrl = imageDataUrl; // string OR array (edit multi-reference)
    if (maskDataUrl) body.maskDataUrl = maskDataUrl; // white = repaint, or black where own-mask.mjs says so
    Object.assign(body, imageModelOpts(extra));
    if (maskDataUrl && ownMask(model)) body = nameMask(body);
    const j = await this._postJson("/v1/images/generations", body, io, (r, call) => this._billedJson(r, call));
    // One unusable item does not lose the others, which are billed all the same.
    const pairs = (Array.isArray(j.data) ? j.data : []).filter(isRecord)
      .map((d) => {
        const inline = typeof d.b64_json === "string" && BASE64_START.test(d.b64_json) && d.b64_json;
        const url = inline ? "data:" + b64ImageMime(inline) + ";base64," + inline : d.url;
        return firstLink(url) ? { url, layer: d.layer != null ? d.layer : null } : null;
      })
      .filter(Boolean);
    const urls = pairs.map((p) => p.url);
    if (!urls.length) throw emptyResult("no image in response");
    if (!multi) return urls[0];
    if (items) {
      const layers = pairs.map((p) => p.layer);
      return { urls, layers: layers.some((l) => l != null) ? layers : null };
    }
    return urls;
  }

  /** POST /api/generate-video then poll GET /api/video/status?requestId= until COMPLETED. */
  // io.onRunId(runId) fires the moment a FRESH submit returns its job id — a caller
  // keeping a resume registry (play's PENDING_VIDEO) records it before any await.
  // io.resume (a runId) skips the submit — and its charge — and goes straight to
  // polling: how a timed-out job is picked back up without paying twice. A 3D step that
  // only picks a job up says so in opts (ctx.resume), so no host can send it by mistake.
  async video(model, prompt, opts = {}, imageDataUrl, io = {}) {
    const { onPoll, onRunId, resume = opts.resume, signal } = io;
    const is3d = opts.mediaKind === "model3d";
    const body = { model };
    // 3D omits an empty prompt (image-only models). Video still sends a blank prompt.
    if (!(is3d && !String(prompt || "").trim())) body.prompt = prompt;
    if (opts.duration) body.duration = opts.duration;
    if (opts.aspect_ratio) body.aspect_ratio = opts.aspect_ratio;
    if (opts.resolution) body.resolution = opts.resolution;
    // catalog-declared wire names (model-settings.mjs with an opt-in catalog): Sora-style seconds/orientation
    if (opts.seconds) body.seconds = opts.seconds;
    if (opts.orientation) body.orientation = opts.orientation;
    if (opts.resolution_ratio) body.resolution_ratio = opts.resolution_ratio;
    if (opts.fps) body.fps = opts.fps;
    if (opts.frames_per_second) body.frames_per_second = opts.frames_per_second;
    if (imageDataUrl) body.imageDataUrl = imageDataUrl;
    if (opts.last_image) body.last_image = opts.last_image;
    if (opts.videoUrl) body.videoUrl = opts.videoUrl;
    if (opts.videoDataUrl) body.videoDataUrl = opts.videoDataUrl;
    if (opts.audioUrl) body.audioUrl = opts.audioUrl;
    if (opts.audioDataUrl) body.audioDataUrl = opts.audioDataUrl;
    if (opts.lora) Object.assign(body, opts.lora); // LoRA params (lora_url_1.. for LTX video)
    if (opts.extra) Object.assign(body, opts.extra); // fields.modelOpts — per-model knobs incl. seed
    // What a wire brings wins over a copy saved in modelOpts, a link and a file being two names for one thing.
    for (const names of [["imageDataUrl"], ["last_image"], ["videoUrl", "videoDataUrl"], ["audioUrl", "audioDataUrl"]]) {
      const given = names.map((name) => ({ ...opts, imageDataUrl })[name]);
      if (given.some(Boolean)) names.forEach((name, i) => { if (given[i]) body[name] = given[i]; else delete body[name]; });
    }
    // node-owned dims win over stale modelOpts copies (twin of the app runtime)
    if (opts.duration) body.duration = opts.duration;
    if (opts.aspect_ratio) body.aspect_ratio = opts.aspect_ratio;
    if (opts.resolution) body.resolution = opts.resolution;
    if (opts.seconds) body.seconds = opts.seconds;
    if (opts.orientation) body.orientation = opts.orientation;
    if (opts.resolution_ratio) body.resolution_ratio = opts.resolution_ratio;
    if (opts.fps) body.fps = opts.fps;
    if (opts.frames_per_second) body.frames_per_second = opts.frames_per_second;
    if (opts.refImages && opts.refImages.length) body[opts.refKey || "reference_images"] = opts.refImages; // wired refs win last
    if (opts.keyframes && opts.keyframes.length) body.keyframes = opts.keyframes; // wired keyframes win last (over any stored modelOpts copy)
    let runId = resume || null;
    if (!runId) {
      runId = await this._postJson("/api/generate-video", body, io, async (r, call) => {
        const j = await this._billedJson(r, call);
        if (!j.runId && !j.id) throw emptyResult("no runId returned");
        const id = String(j.runId || j.id);
        // Told here, where it still happens when the caller stopped waiting: the job is paid for.
        if (onRunId) onRunId(id);
        return id;
      }, { startsJob: true });
    }

    return this._withJob(runId, signal, async () => {
      const s = await this._pollJob({
        path: "/api/video/status?requestId=" + encodeURIComponent(runId), runId, signal,
        label: is3d ? "3D" : "video",
        every: is3d ? (this.pollIntervals.model3d || this.pollIntervals.video) : this.pollIntervals.video,
        cap: is3d ? this.timeouts.model3d : this.timeouts.video, // Infinity = wait forever (the video default)
        report: onPoll && ((status, elapsedMs) => onPoll({ status, elapsedMs, runId })),
      });
      const out = s.data?.output || s.output || {};
      if (is3d) {
        const result = model3dResult(s, model, opts.returns);
        if (!result) throw emptyResult("completed but no model url, other file or report");
        return opts.wantAssets ? result : result.url || result.assets[0]?.url || result.text;
      }
      const url = firstLink(out.video?.url, out.url, Array.isArray(out.video) ? out.video[0]?.url : null);
      if (!url) throw emptyResult("completed but no video url");
      // S1: callers that ask (opts.wantAssets) get the payload's labeled companion assets alongside
      // the primary URL; everyone else keeps the standing string contract.
      return opts.wantAssets ? { url, assets: parseStatusAssets(s) } : url;
    });
  }

  /**
   * POST /api/v1/audio/speech (music + tts + remix). Returns an audio URL (https or data:).
   * io.onRunId(job) fires when an async job enters the poll branch (job = the submit
   * response — runId + refund metadata the status poll needs); io.resume (that same job
   * object) skips the submit + charge and resumes polling a prior run's job.
   * io.wantAssets gives { url, files } instead: `files` lists the sounds of a job that makes several, as { stem, url }.
   */
  async audio(model, input, extra = {}, io = {}) {
    const { onPoll, onRunId, resume, signal, wantAssets } = io;
    if (resume) return this._pollAudio(model, resume, { onPoll, signal, wantAssets });
    const body = Object.assign({ model, input }, extra);
    if (AUDIO_PROMPT_MODEL_RE.test(String(model || "").trim())) {
      if (body.prompt == null || String(body.prompt).trim() === "") body.prompt = input;
      delete body.input;
    } else if (AUDIO_STYLE_MODEL_RE.test(String(model || "").trim())) {
      if (body.style == null || String(body.style).trim() === "") body.style = input;
      delete body.input;
      delete body.prompt;
    }
    const { url, job } = await this._postJson("/api/v1/audio/speech", body, io, async (r, call) => {
      const answer = await this._readAudio(r, extra, call);
      if (answer.job && onRunId) onRunId(answer.job); // also when the caller stopped waiting, as for video
      return answer;
    }, { startsJob: true });
    if (job) return this._pollAudio(model, job, { onPoll, signal, wantAssets });
    return wantAssets ? { url, files: [] } : url;
  }

  /** A speech answer: { url } of the audio, which may be the answer itself, or the { job } that makes it. */
  async _readAudio(r, extra, io) {
    let mime = mediaTypeOf(r);
    if (isJsonType(mime)) {
      const j = await this._billedJson(r, io);
      const url = firstLink(j.url, j.audioUrl, j.data?.url, j.data?.audioUrl);
      if (url) return { url };
      if (!j.runId && !j.id) throw emptyResult("no audio url in response");
      return { job: j };
    }
    if (io.onCost) io.onCost(costFromHeaders(r));
    const bytes = new Uint8Array(await r.arrayBuffer().catch((e) => {
      if (io.signal?.aborted || !(e instanceof TypeError)) throw e;
      throw networkError(e, this.baseUrl); // the body broke off
    }));
    if (!bytes.length || isPageType(mime)) throw emptyResult(`no audio in response (${bytes.length ? mime : "empty"})`);
    // Unnamed bytes have the format that was asked for.
    if (!mime) mime = ruleFor(AUDIO_MIME, extra?.upload_audio_format || extra?.output_format || extra?.response_format || "mp3") || "audio/mpeg";
    return { url: bytesToDataUrl(bytes, mime) };
  }

  async _pollAudio(model, j, { onPoll, signal, wantAssets } = {}) {
    const runId = String(j.runId || j.id);
    const qs = new URLSearchParams({ runId, model });
    if (j.cost != null) qs.set("cost", String(j.cost)); // lets the server auto-refund on failure
    if (j.paymentSource) qs.set("paymentSource", String(j.paymentSource));
    if (j.isApiRequest != null) qs.set("isApiRequest", String(j.isApiRequest));
    return this._withJob(runId, signal, async () => {
      const s = await this._pollJob({
        path: "/api/tts/status?" + qs, runId, signal, label: "audio",
        every: this.pollIntervals.audio, cap: this.timeouts.audio,
        report: onPoll && ((status, elapsedMs, { queuePosition }) => onPoll({ status: status.toLowerCase(), elapsedMs, runId, queuePosition })),
      });
      const url = firstLink(s.audioUrl, s.url, s.data?.audioUrl, s.data?.url);
      const files = wantAssets && Array.isArray(s.audioOutputs) ? s.audioOutputs : [];
      if (!url && !files.length) throw emptyResult("completed but no audio url");
      return wantAssets ? { url, files } : url;
    });
  }

  /** Speech to text. Returns the text alone; `transcription` returns everything the provider said. */
  async transcribe(model, audioUrl, language, io = {}) {
    return transcriptText(await this.transcription(model, audioUrl, language ? { language } : {}, io)).text;
  }

  /**
   * POST /api/v1/audio/transcriptions. Returns the provider's answer, which transcript.mjs reads. `fields` go
   * out beside the model: language, response_format, timestamp_granularities, diarize.
   *
   * NanoGPT opens an https link itself, so a long recording goes out as one. With `link` false, and for any
   * other source, the file is uploaded. The provider refuses a link that it cannot open (400), and then
   * the file is uploaded once if it can be read from here.
   *
   * A file that the model does not take as it is goes in parts (long-recording.mjs), and the result is a list of
   * { start, reply }. `row` gives the model's catalog row, and `run` is inParts with a place that keeps what is paid for.
   *
   * Some models answer with a job. As in audio(), io.onRunId(job) fires when there is one, and io.resume
   * (that same object) skips the submit and its charge.
   */
  async transcription(model, source, fields = {}, { link = true, row, run = inParts, onProgress, ...io } = {}) {
    if (io.resume) return this._pollTranscription(io.resume, io);
    // Direct library calls have no node preflight. Keep this upload to the fixed fields
    // that fit beside the WAV, even when a caller supplies raw transcription options.
    if (model === QWEN_ASR) {
      link = false;
      if (Object.keys(fields).some((key) => key !== "language" && key !== "response_format")
          || (fields.response_format != null && fields.response_format !== "json")) {
        throw new NanoodleError("Qwen Audio 4 ASR returns JSON without timestamps or speakers.", { code: "invalid-setting" });
      }
      fields = { language: transcriptLanguage(model, fields.language), ...(fields.response_format ? { response_format: "json" } : {}) };
    }
    const body = { model, ...fields };
    // An answer that names a job has the transcript later.
    const whole = async (sent, own) => { const { answer, job } = await sent; return job ? this._pollTranscription(job, own) : answer; };
    const ask = (bytes, type, own) => whole(this._sendSound((read) => this._submit(TRANSCRIPTIONS, { body: soundForm(body, bytes, type) }, own, read, { startsJob: true }), fields, own), own);
    const upload = async ({ bytes, type, url }) => {
      const listed = limitsMatter(model, bytes.length) ? await row?.() : model === QWEN_ASR ? await row?.({ cached: true }) : null;
      const parts = await transcribeInParts({ bytes, type, url }, {
        model, fields, row: listed, run, signal: io.signal, progress: onProgress,
        ask: (part, hooks) => (hooks.resume ? this._pollTranscription(hooks.resume, withPart(io, hooks)) : ask(part.bytes, part.type, withPart(io, hooks))),
      });
      return parts ?? ask(bytes, model === QWEN_ASR ? "audio/wav" : type, io);
    };
    if (!link || !/^https:/i.test(source)) return upload(await this._soundFile(source, io));
    let sent;
    try { sent = await this._sendSound((read) => this._postJson(TRANSCRIPTIONS, { ...body, file_url: source }, io, read, { startsJob: true }), fields, io); }
    catch (e) {
      if (e?.status !== 400 || !submitRefused(e)) throw e;
      const file = await this._soundFile(source, io).catch(() => null);
      throwIfAborted(io.signal);
      if (!file) throw e; // the refusal of the link says more than a file that cannot be read
      return upload(file);
    }
    return whole(sent, io);
  }

  /** One request for a transcript, posted by `post(read)`: { answer, job }, `job` null when the answer is the transcript. */
  async _sendSound(post, fields, io) {
    let job = null, priced = false;
    const answer = await post(async (r, call) => {
      const onCost = (cost) => { priced = cost.usd != null; call.onCost(cost); };
      const said = await this._billedJson(r, { ...call, onCost }, { pricedLater: (body) => !!transcriptJob(body) });
      job = transcriptJob(said, fields);
      if (job && priced !== (job.cost != null)) job.priced = priced; // a price in a header is not in the job
      if (job) io.onRunId?.(job); // also when the caller stopped waiting, as for video
      return said;
    });
    return { answer, job };
  }

  /** The sound to upload: { bytes, type, url }. */
  async _soundFile(source, { signal } = {}) {
    if (isDataUrl(source)) {
      const { bytes, mime } = dataUrlBytes(source);
      return { bytes, type: soundType(bytes, mime), url: source };
    }
    const { bytes, response } = await downloadMedia(source, { fetch: this.fetch, signal, what: "the audio to transcribe", noPage: true, maxBytes: RECORDING_MAX_BYTES });
    return { bytes, type: soundType(bytes, response.headers?.get?.("content-type")?.split(";")[0]), url: source };
  }

  /**
   * Wait for a transcription job. The provider asks for up to 30 minutes and says how long to wait
   * between checks. When the submit already said what it cost, nothing is counted here. `priced` in the job
   * tells that where its own `cost` does not.
   */
  async _pollTranscription(accepted, { onPoll, onCost, signal } = {}) {
    let { priced, ...job } = typeof accepted === "object" ? accepted : { runId: accepted };
    priced ??= job.cost != null;
    const runId = String(job.runId), every = this.pollIntervals.transcribe;
    return this._withJob(runId, signal, async () => {
      let headers;
      const count = (s) => {
        if (priced || !onCost) return;
        priced = true;
        const own = costWithHeaders(s, { headers });
        onCost(own.usd == null && isRecord(s.data) ? { ...own, usd: costWithHeaders(s.data).usd } : own);
      };
      return this._pollJob({
        path: "/api/transcribe/status", body: job, runId, signal, label: "transcription", every, cap: this.timeouts.transcribe,
        // Asking again is free, and the transcript is paid for: only the time limit ends it.
        maxFailures: Infinity,
        pace: (r) => {
          headers = r.headers;
          return askedPause(r, every);
        },
        // The status can stand in two places, and one that is finished counts.
        readStatus: (s) => {
          const own = statusOf({ status: s.status });
          return jobStage(own) === "done" ? own : statusOf(s);
        },
        report: (status, elapsedMs, s) => {
          if (["done", "failed"].includes(jobStage(status))) count(s);
          onPoll?.({ status: status.toLowerCase(), elapsedMs, runId });
        },
      });
    });
  }

  /**
   * Download hosted media (CDN — no auth headers) and inline it as a data: URL.
   * Used when a chat audio part needs base64 bytes but the upstream node produced an https URL.
   * `page`: a web page is what is wanted, and no sign of a missing file.
   */
  async fetchMediaDataUrl(url, { signal, page = false } = {}) {
    const { bytes, response: r } = await downloadMedia(url, { fetch: this.fetch, signal, what: "media to inline", noPage: true, page });
    return bytesToDataUrl(bytes, mediaTypeOf(r) || undefined); // sniffs magic bytes when the CDN's content-type is generic
  }

  /**
   * Make a provider media URL usable outside this client (see content-url.mjs). `runId` names the
   * paid job in an error, and `json` says that the file may be JSON.
   */
  async resolveContentUrl(url, { signal, runId, json } = {}) {
    const { Authorization, "User-Agent": agent } = this._headers();
    return resolveProviderMediaUrl(url, {
      baseUrl: this.baseUrl, fetch: this.fetch, apiKey: this.apiKey, signal, runId, json,
      // The one header a file host needs to know the caller by.
      authHeaders: { ...(Authorization ? { Authorization } : {}), ...(agent ? { "User-Agent": agent } : {}) },
    });
  }

  /** Optional helper: POST /api/check-balance → { usd_balance }. */
  async checkBalance(signal) {
    return this._postJson("/api/check-balance", {}, { signal }, (r) => r.json());
  }
}

