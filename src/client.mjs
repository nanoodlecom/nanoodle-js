import { imageModelOpts } from "./image-options.mjs";
import { isUnset } from "./unset.mjs";
import { NanoodleError } from "./errors.mjs";
import { abortReason, throwIfAborted } from "./deadline.mjs";
import { b64ImageMime, bytesToDataUrl, dataUrlBytes, downloadMedia, sniffMime, MEDIA_INLINE_MAX } from "./media.mjs";
import { assertPaymentOption, parseNanoInvoice, looksLikeResult } from "./x402.mjs";

const AUDIO_MIME = { mp3: "audio/mpeg", opus: "audio/ogg", aac: "audio/aac", flac: "audio/flac", wav: "audio/wav", pcm: "audio/wav" };
// Native music endpoints use prompt for musical direction; lyrics remain separate.
export const AUDIO_PROMPT_MODEL_RE = /(?:^|\/)(?:prompt-to-song|generate-bgm)$|(?:^|\/)mureka-ai\/[^/]+\/generate-song$|^minimax\/music-3$/i;
// Yue2 catalogs take `style` + `lyrics` (+ `audio` for music-to-music), not OpenAI-style `input`.
export const AUDIO_STYLE_MODEL_RE = /yue2-3b\/(?:text|music)-to-music$/i;

/** Map an HTTP failure to an actionable error (mirrors the app's httpRunError). Never leaks the key. */
// Connection failures where the request never left this machine, and failures
// on a connection that was already open, where a POST may have arrived.
const NOT_DELIVERED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
const MAYBE_DELIVERED = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CLOSED", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
const TLS_CODE = /CERT|SELF_SIGNED|UNABLE_TO_(?:GET|VERIFY)/;

function envValue(name) {
  try { return typeof process !== "undefined" && process.env ? process.env[name] : undefined; } catch { return undefined; }
}

/** Did this fetch failure happen before the request left the machine? Then nothing can have billed. */
export function neverSent(e) {
  const code = typeof e?.cause?.code === "string" ? e.cause.code : "";
  return NOT_DELIVERED.has(code) || TLS_CODE.test(code);
}

/**
 * Node's fetch reports every connection failure as TypeError("fetch failed") and
 * keeps the reason on `cause`. Say which host, what went wrong and, where the code
 * tells, whether the request could have arrived. Code "network"; `causeCode` keeps
 * the system code.
 */
export function networkError(e, url) {
  const cause = e && e.cause;
  const code = (cause && typeof cause.code === "string" && cause.code) || "";
  let origin = String(url);
  try { origin = new URL(url).origin; } catch { /* keep the raw string */ }
  let message;
  if (neverSent(e)) {
    const why = code === "ENOTFOUND" || code === "EAI_AGAIN" ? `the host name did not resolve (${code})`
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

export function httpError(status, bodyText, headers) {
  if (status === 403 && (headers?.get?.("x-vercel-mitigated") === "challenge" ||
      (/^\s*<(?:!doctype\s+html\b|html\b)/i.test(bodyText) &&
       /<title>\s*Vercel Security Checkpoint\s*<\/title>/i.test(bodyText)))) {
    return new NanoodleError("NanoGPT's automated traffic protection challenged this request (HTTP 403).", { code: "blocked", status });
  }
  if (status === 401 || status === 403) {
    return new NanoodleError(`API key rejected (HTTP ${status}) — check your NanoGPT key / NANOGPT_API_KEY`, { code: "auth", status });
  }
  if (status === 402 || /insufficient|balance|funds|not enough|payment required/i.test(String(bodyText || ""))) {
    return new NanoodleError("out of balance — this run needs more credit. Top up at nano-gpt.com, then run again.", { code: "funds", status });
  }
  return new NanoodleError(status + ": " + String(bodyText).slice(0, 160), { code: "http", status });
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

/**
 * A reported cost as money, or null when it is not one. A run can only spend,
 * so a negative, NaN or infinite figure is unknown rather than a refund: added
 * to the run total it would lower what a paid server charges while the total
 * still looked exact. Blank strings and non-numbers (true, [0.1]) are not
 * figures either, although Number() turns them into one, and neither is text
 * that is not a plain decimal number ("0x10", "12abc"), of which Number() or
 * parseFloat() would read a figure the provider never wrote. The pattern has
 * one way to match each digit (the point is not optional between two digit
 * runs), so a long string that fails is rejected in linear time.
 */
const DECIMAL_RE = /^\s*\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*$/i;
function reportedUsd(v) {
  if (typeof v !== "number" && !(typeof v === "string" && DECIMAL_RE.test(v))) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Cost extraction (mirrors the app's costFromJson). USD priority:
 * j.cost (>0) → x_nanogpt_pricing.(costUsd|cost|amount) → metadata.cost → j.cost even when 0.
 * Present-but-zero = known-free (kept); absent = unknown. A figure that is not
 * a cost (see reportedUsd) counts as absent, so the next source is read.
 */
export function costFromJson(j) {
  if (!j) return { usd: null, balance: null };
  const p = j.x_nanogpt_pricing;
  const pUsd = p ? reportedUsd(p.costUsd) ?? reportedUsd(p.cost) ?? reportedUsd(p.amount) : null;
  const mUsd = j.metadata ? reportedUsd(j.metadata.cost) : null;
  const jUsd = typeof j.cost === "number" ? reportedUsd(j.cost) : null;
  const usd = jUsd != null && jUsd > 0 ? jUsd
    : pUsd != null ? pUsd
    : mUsd != null ? mUsd
    : jUsd;
  const balance = typeof j.remainingBalance === "number" ? j.remainingBalance
    : p && typeof p.remainingBalance === "number" ? p.remainingBalance
    : null;
  return { usd, balance };
}

/**
 * Header-borne cost/balance (binary audio path): x-cost / x-nano-cost, x-remaining-balance.
 * An x-cost that is not a cost counts as absent, so x-nano-cost is read, as in costFromJson.
 */
export function costFromHeaders(r) {
  const g = (k) => (r && r.headers && r.headers.get ? r.headers.get(k) : null);
  const b = parseFloat(g("x-remaining-balance") || "");
  return { usd: reportedUsd(g("x-cost")) ?? reportedUsd(g("x-nano-cost")), balance: isNaN(b) ? null : b };
}

/** JSON cost wins for usd; the x-remaining-balance header wins for balance. */
export function costWithHeaders(j, r) {
  const fromJson = costFromJson(j);
  const fromHeaders = costFromHeaders(r);
  return {
    usd: fromJson.usd != null ? fromJson.usd : fromHeaders.usd,
    balance: fromHeaders.balance != null ? fromHeaders.balance : fromJson.balance,
  };
}

/** Account for a successful HTTP response even if its body cannot be decoded or used. */
async function readBilledJson(response, onCost, useUsageCost = false) {
  let body;
  try {
    body = await response.json();
    return body;
  } finally {
    if (onCost) {
      const usage = useUsageCost && typeof body?.usage?.cost === "number" ? body.usage.cost : null;
      onCost(costWithHeaders(usage != null ? { ...body, cost: usage } : body, response));
    }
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

/**
 * NanoGPT transport. Each call takes `io` hooks: onSend() just before a request that can bill
 * leaves (it may return a function, called if the request turns out never to have left), onCost
 * with what the answer said it cost, onRunId and onPoll for jobs, and an abort `signal`.
 * `baseUrl` and `fetch` are injectable (that's how the offline test harness runs);
 * pollIntervals / timeouts are per-media-kind knobs (ms).
 */
/**
 * Model URL from a 3D status poll. A completed payload is 3D only when
 * output.kind is "3d" or output.format is "glb" — a bare video url is not a model.
 * Idol's model_url is only a point-cloud preview: its real Gaussian splat is
 * model_mesh.url. Other models retain model_url, model.url, video.url, videoUrls[0].
 */
export function model3dStatusUrl(s, model) {
  const out = (s && s.data && s.data.output) || (s && s.output) || {};
  const kind = String(out.kind || "").toLowerCase();
  const format = String(out.format || "").toLowerCase();
  if (kind !== "3d" && format !== "glb") return "";
  if (model === "speridlabs/idol") return (out.model_mesh && out.model_mesh.url) || "";
  const list = Array.isArray(out.videoUrls) ? out.videoUrls : [];
  const first = list.length ? list[0] : null;
  const fromList = typeof first === "string" ? first : (first && first.url) || "";
  return out.model_url || (out.model && out.model.url) || (out.video && out.video.url) || fromList || "";
}

/**
 * Labeled companion assets from a completed job's status payload (Edge Styles
 * S1). Providers return more than the primary output: MoGe-3 ships a depth map,
 * normals, a validity mask and a point cloud next to its GLB; LTX AlphaGen
 * ships an alpha matte and a ProRes cutout next to its video. They arrive as
 * `output.model3d_assets[]` / `output.processing_assets[]` — arrays of
 * {label, url, filename?, contentType?}. Until now every executor reduced the
 * payload to the primary URL and dropped the rest. Returns a normalized
 * [{label, url, kind}] list (kind: model3d | image | video | audio | file),
 * or [] when the payload carries no assets array.
 */
export function parseStatusAssets(s) {
  const out = (s && s.data && s.data.output) || (s && s.output) || {};
  const raw = [];
  if (Array.isArray(out.model3d_assets)) raw.push(...out.model3d_assets);
  if (Array.isArray(out.processing_assets)) raw.push(...out.processing_assets);
  const assets = [];
  for (const a of raw) {
    if (!a || typeof a.url !== "string" || !a.url) continue;
    assets.push({ label: String(a.label || a.filename || ""), url: a.url, kind: assetKindOf(a) });
  }
  return assets;
}

function assetKindOf(a) {
  const ct = String(a.contentType || "").toLowerCase();
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("video/")) return "video";
  if (ct.startsWith("audio/")) return "audio";
  if (ct.includes("gltf") || ct.includes("model/")) return "model3d";
  const path = String(a.url || "").split(/[?#]/)[0].toLowerCase();
  if (/\.(glb|gltf|fbx|obj|stl|ply|usdz|3mf)$/.test(path)) return "model3d";
  if (/\.(png|jpe?g|webp|gif|avif)$/.test(path)) return "image";
  if (/\.(mp4|mov|webm|mkv)$/.test(path)) return "video";
  if (/\.(mp3|wav|ogg|flac|m4a)$/.test(path)) return "audio";
  return "file";
}

/**
 * Role outputs for a node's companion assets (Edge Styles S1). The `assets`
 * port always carries the full normalized list as JSON, so nothing is ever
 * dropped; canonical roles additionally surface as typed ports a graph can
 * wire directly. First match wins per role; the primary URL never reappears
 * as an extra model port. Returns {} when there are no assets.
 * mediaKind "model3d": depth / normals / mask (image), points (model3d),
 *   model2..N for further 3D assets beyond the primary.
 * mediaKind "video": matte / cutout (video).
 */
export function assetOutputs(assets, primaryUrl, mediaKind) {
  if (!assets || !assets.length) return {};
  const out = { assets: JSON.stringify(assets) };
  const taken = new Set();
  const claim = (role, test) => {
    const hit = assets.find((a) => !taken.has(a) && test(a));
    if (hit) { taken.add(hit); out[role] = hit.url; }
  };
  const labelHas = (a, word) => a.label.toLowerCase().includes(word);
  if (mediaKind === "model3d") {
    claim("depth", (a) => a.kind === "image" && labelHas(a, "depth"));
    claim("normals", (a) => a.kind === "image" && labelHas(a, "normal"));
    claim("mask", (a) => a.kind === "image" && labelHas(a, "mask"));
    claim("points", (a) => a.kind === "model3d" && (labelHas(a, "point") || /\.ply$/i.test(a.url.split(/[?#]/)[0])));
    let n = 2;
    for (const a of assets) {
      if (a.kind !== "model3d" || taken.has(a) || a.url === primaryUrl) continue;
      taken.add(a);
      out["model" + n++] = a.url;
    }
  } else if (mediaKind === "video") {
    claim("matte", (a) => a.kind === "video" && labelHas(a, "matte"));
    claim("cutout", (a) => a.kind === "video" && a.url !== primaryUrl && (labelHas(a, "cutout") || labelHas(a, "alpha")));
  }
  return out;
}

export class NanoClient {
  constructor({ apiKey, baseUrl = "https://nano-gpt.com", fetch = globalThis.fetch, pollIntervals = {}, timeouts = {}, payment } = {}) {
    // non-enumerable: console.log/util.inspect/JSON.stringify of a client (or a Workflow holding
    // one) must never print the key
    Object.defineProperty(this, "apiKey", { value: apiKey, writable: true, enumerable: false, configurable: true });
    assertPaymentOption(payment); // a callback or nothing — never a seed/private key
    this.payment = payment || null;
    this.baseUrl = String(baseUrl).replace(/\/+$/, "");
    this.fetch = fetch;
    this.pollIntervals = { video: 5000, audio: 3000, x402: 3000, ...pollIntervals };
    // video: no default deadline — NanoGPT jobs keep running server-side and long renders
    // routinely exceed 10 min. Pass timeouts.video (ms) to cap a headless/CI run. Audio keeps
    // a 5-min default (shorter jobs; still overridable). 3D stops at 25 min (the editor's
    // MODEL3D_DEADLINE_MS); the job may still be running after that.
    this.timeouts = { video: Infinity, audio: 300000, model3d: 25 * 60 * 1000, ...timeouts };
  }

  _auth() {
    if (this.apiKey) return { Authorization: "Bearer " + this.apiKey, "x-api-key": this.apiKey };
    if (this.payment) return { "x-x402": "true" }; // keyless: opt into accountless 402 invoices
    return {};
  }

  /**
   * fetch that settles HTTP 402 via the x402 flow when running keyless with a
   * `payment` callback: parse the Nano invoice → callback sends XNO (its own
   * wallet/signer — the library never touches funds) → poll the complete URL
   * until the deposit is seen → return the replayed result, or re-send the
   * original request stamped with the settled payment id. Each API call pays
   * at most once; a second 402 after settling is an error, never a second send.
   */
  async _paidFetch(url, init, { signal, trackPayment, onSend } = {}) {
    throwIfAborted(signal);
    const unsent = onSend?.();
    let r;
    try {
      r = await this._fetchOrExplain(url, init);
    } catch (e) {
      if (neverSent(e?.cause)) unsent?.();
      throw e;
    }
    if (r.status !== 402 || !this.payment || this.apiKey) return r;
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
      payment.stage = "completion";
      const result = await this._settle402(invoice, payment, signal);
      if (result) {
        payment.redeemed = true;
        throwIfAborted(signal);
        return result;
      }

      throwIfAborted(signal);
      payment.stage = "replay";
      payment.httpStatus = null;
      payment.requestId = null;
      const replay = await this.fetch(url, { ...init, headers: { ...init.headers, "x-x402-payment-id": invoice.paymentId } });
      notePaymentResponse(payment, replay);
      if (!replay.ok) throw paidResponseError(replay, payment);
      payment.redeemed = true;
      throwIfAborted(signal);
      return replay;
    } catch (e) {
      if (e?.paymentId === payment.paymentId) throw e;
      if (signal?.aborted) {
        const reason = abortReason(signal);
        throw paymentError(payment, reason.message, reason.code || "aborted");
      }
      throw paymentError(payment, `NanoGPT x402 ${payment.stage} could not be verified.`);
    }
  }

  async _settle402(invoice, payment, signal) {
    // The complete endpoint doubles as the poll: 402 = not seen on-chain yet.
    const deadline = invoice.expiresAt || Date.now() + 15 * 60 * 1000;
    while (true) {
      throwIfAborted(signal);
      const cr = await this.fetch(invoice.completeUrl, {
        method: "POST", headers: { "Content-Type": "application/json", "x-x402": "true" }, body: "{}", signal,
      });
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
      if (cr.status !== 402) throw paidResponseError(cr, payment);
      await cr.text().catch(() => {}); // drain the "not verified yet" body
      if (Date.now() >= deadline) {
        throw paymentError(payment, "Payment window expired before the Nano deposit was detected.", "x402-expired");
      }
      await sleep(this.pollIntervals.x402, signal);
    }
  }

  async _postJson(path, body, io) {
    const payload = JSON.stringify(body);
    if (payload.length > MEDIA_INLINE_MAX) {
      throw new NanoodleError("request body is too large (~4 MB max) — nanoodle sends media inline as base64; use smaller/shorter media");
    }
    return this._paidFetch(this.baseUrl + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this._auth() },
      body: payload,
      signal: io.signal,
    }, io);
  }

  async _pollJson(path, signal, remainingMs) {
    const ac = new AbortController();
    const onAbort = () => ac.abort(abortReason(signal));
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    const timer = Number.isFinite(remainingMs) ? setTimeout(() => ac.abort(
      new NanoodleError("poll deadline reached", { code: "poll-timeout" })), Math.max(0, remainingMs)) : null;
    let rejectAbort;
    const aborted = new Promise((_, reject) => {
      rejectAbort = () => reject(ac.signal.reason);
      ac.signal.addEventListener("abort", rejectAbort, { once: true });
      if (ac.signal.aborted) rejectAbort();
    });
    const work = Promise.resolve().then(async () => {
      throwIfAborted(signal);
      if (ac.signal.aborted) throw ac.signal.reason;
      const r = await this._get(path, ac.signal);
      if (!r.ok) throw httpError(r.status, await r.text(), r.headers);
      return r.json();
    });
    try { return await Promise.race([work, aborted]); }
    finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      ac.signal.removeEventListener("abort", rejectAbort);
    }
  }

  /** this.fetch, with a connection failure (not an abort) explained by networkError. */
  async _fetchOrExplain(url, init) {
    try {
      return await this.fetch(url, init);
    } catch (e) {
      if ((init && init.signal && init.signal.aborted) || !(e instanceof TypeError)) throw e;
      throw networkError(e, url);
    }
  }

  async _get(path, signal) {
    return this._fetchOrExplain(this.baseUrl + path, { headers: this._auth(), signal });
  }

  /** POST /api/v1/chat/completions (non-streaming). Returns the assistant text. */
  async chat(messages, model, opts = {}, io = {}) {
    const { onCost } = io;
    const body = { model, messages };
    // Carbon has no sampling-temperature control; omit it rather than restoring a default.
    if (model !== "google/gemini-4-carbon") body.temperature = opts.temperature != null && opts.temperature !== "" ? +opts.temperature : 0.8;
    if (opts.response_format) body.response_format = opts.response_format;
    // Carbon's selected NanoGPT provider rejects explicit thinking controls (HTTP 400).
    // Let the provider use its default rather than forwarding reasoning_effort.
    if (model !== "google/gemini-4-carbon" && opts.reasoning_effort) body.reasoning_effort = opts.reasoning_effort;
    // max_tokens is the one token budget forwarded, and only when a runner
    // explicitly opts in via opts (the graph's maxTokens field, D1 ruling).
    // The legacy spellings (max_completion_tokens, max_output_tokens,
    // maxTokens) are never read here, so they can never leak into the body.
    if (opts.max_tokens != null) body.max_tokens = opts.max_tokens;
    const r = await this._postJson("/api/v1/chat/completions", body, io);
    if (!r.ok) throw httpError(r.status, await r.text(), r.headers);
    const j = await readBilledJson(r, onCost);
    const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
    const txt = msg.content;
    // empty-string content is a billed-but-empty reply, not a protocol failure — return it
    // (showThinking can still surface msg.reasoning), matching the editor/play built-in parsers
    if (txt == null) throw new NanoodleError("no text in response");
    let out = typeof txt === "string" ? txt : txt.map((p) => p.text || "").join("");
    if (opts.showThinking && msg.reasoning) {
      out = "```thinking\n" + msg.reasoning + "\n```\n\n" + out;
    }
    return out;
  }

  /**
   * POST /api/v1/decisions (⚖️ Decide). Returns the JSON ({ answers, usage:{ input_tokens, output_tokens, cost } }).
   * Decision models bill input tokens only; the real price rides usage.cost.
   */
  async decide(body, io = {}) {
    const { onCost } = io;
    const r = await this._postJson("/api/v1/decisions", body, io);
    if (!r.ok) throw httpError(r.status, await r.text(), r.headers);
    return readBilledJson(r, onCost, true);
  }

  /** POST /v1/images/generations (NOTE: not /api/v1). Returns data: / https URL(s).
   * With multi + items, returns { urls, layers } instead: layers is the per-item
   * `layer` metadata aligned by index with urls (layer-decomposition models return
   * { z_index, name, description, bounding_box } per item), or null when no item
   * carries any. Items with neither b64_json nor url drop out of both arrays. */
  async image({ prompt, model, size, imageDataUrl, maskDataUrl, extra, n = 1, multi = false, items = false }, io = {}) {
    const { onCost } = io;
    // A blank or zero size (isUnset: " ", "0") is no size: the default goes out, as the estimate prices it.
    const body = { model, size: isUnset(size) ? "1024x1024" : size, n, response_format: "b64_json" };
    if (prompt) body.prompt = prompt; // omit when blank — upscalers run with no instruction
    if (imageDataUrl) body.imageDataUrl = imageDataUrl; // string OR array (edit multi-reference)
    if (maskDataUrl) body.maskDataUrl = maskDataUrl; // white = repaint
    Object.assign(body, imageModelOpts(extra));
    const r = await this._postJson("/v1/images/generations", body, io);
    if (!r.ok) throw httpError(r.status, await r.text(), r.headers);
    const j = await readBilledJson(r, onCost);
    const pairs = (j.data || [])
      .map((d) => {
        const url = d.b64_json ? "data:" + b64ImageMime(d.b64_json) + ";base64," + d.b64_json : d.url;
        return url ? { url, layer: d.layer != null ? d.layer : null } : null;
      })
      .filter(Boolean);
    const urls = pairs.map((p) => p.url);
    if (!urls.length) throw new NanoodleError("no image in response");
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
  // polling: how a timed-out job is picked back up without paying twice.
  async video(model, prompt, opts = {}, imageDataUrl, io = {}) {
    const { onCost, onPoll, onRunId, resume, signal } = io;
    const is3d = opts.mediaKind === "model3d";
    const body = { model };
    // 3D omits an empty prompt (image-only models). Video still sends a blank prompt.
    if (!(is3d && !String(prompt || "").trim())) body.prompt = prompt;
    if (opts.duration) body.duration = opts.duration;
    if (opts.aspect_ratio) body.aspect_ratio = opts.aspect_ratio;
    if (opts.resolution) body.resolution = opts.resolution;
    // catalog-declared wire names (videoDims with an opt-in catalog): Sora-style seconds/orientation
    if (opts.seconds) body.seconds = opts.seconds;
    if (opts.orientation) body.orientation = opts.orientation;
    if (opts.resolution_ratio) body.resolution_ratio = opts.resolution_ratio;
    if (imageDataUrl) body.imageDataUrl = imageDataUrl;
    if (opts.last_image) body.last_image = opts.last_image;
    if (opts.videoUrl) body.videoUrl = opts.videoUrl;
    if (opts.videoDataUrl) body.videoDataUrl = opts.videoDataUrl;
    if (opts.audioUrl) body.audioUrl = opts.audioUrl;
    if (opts.audioDataUrl) body.audioDataUrl = opts.audioDataUrl;
    if (opts.lora) Object.assign(body, opts.lora); // LoRA params (lora_url_1.. for LTX video)
    if (opts.extra) Object.assign(body, opts.extra); // fields.modelOpts — per-model knobs incl. seed
    // node-owned dims win over stale modelOpts copies (twin of the app runtime)
    if (opts.duration) body.duration = opts.duration;
    if (opts.aspect_ratio) body.aspect_ratio = opts.aspect_ratio;
    if (opts.resolution) body.resolution = opts.resolution;
    if (opts.seconds) body.seconds = opts.seconds;
    if (opts.orientation) body.orientation = opts.orientation;
    if (opts.resolution_ratio) body.resolution_ratio = opts.resolution_ratio;
    if (opts.refImages && opts.refImages.length) body[opts.refKey || "reference_images"] = opts.refImages; // wired refs win last
    if (opts.keyframes && opts.keyframes.length) body.keyframes = opts.keyframes; // wired keyframes win last (over any stored modelOpts copy)
    let runId = resume || null;
    if (!runId) {
      const r = await this._postJson("/api/generate-video", body, io);
      if (!r.ok) throw httpError(r.status, await r.text(), r.headers);
      const j = await readBilledJson(r, onCost);
      runId = j.runId || j.id;
      if (!runId) throw new NanoodleError("no runId returned");
      if (onRunId) onRunId(runId);
    }

    try {
      const t0 = Date.now();
      const videoCap = is3d ? this.timeouts.model3d : this.timeouts.video;
      const pollEvery = is3d ? (this.pollIntervals.model3d || this.pollIntervals.video) : this.pollIntervals.video;
      // Infinity/non-finite = wait forever (default). Finite ms = headless/CI cap.
      while (!Number.isFinite(videoCap) || Date.now() - t0 < videoCap) {
        await sleep(Number.isFinite(videoCap) ? Math.min(pollEvery, Math.max(0, videoCap - (Date.now() - t0))) : pollEvery, signal);
        if (Number.isFinite(videoCap) && Date.now() - t0 >= videoCap) break;
        let s;
        try {
          s = await this._pollJson("/api/video/status?requestId=" + encodeURIComponent(runId), signal, videoCap - (Date.now() - t0));
        } catch (e) {
          if (signal && signal.aborted) throw abortReason(signal);
          if (e.code === "poll-timeout") break;
          if (e.status >= 400 && e.status < 500 && ![408, 429].includes(e.status)) throw e;
          continue; // transient poll failure — keep polling until complete or optional cap
        }
        const st = String((s.data && s.data.status) || s.status || "").toUpperCase();
        if (onPoll) onPoll({ status: st, elapsedMs: Date.now() - t0, runId });
        if (st === "COMPLETED" || st === "SUCCEEDED") {
          // S1: callers that ask (opts.wantAssets) get the payload's labeled
          // companion assets alongside the primary URL; everyone else keeps
          // the standing string contract.
          if (is3d) {
            const url = model3dStatusUrl(s, model);
            if (!url) throw new NanoodleError("completed but no model url");
            return opts.wantAssets ? { url, assets: parseStatusAssets(s) } : url;
          }
          const out = (s.data && s.data.output) || s.output || {};
          const url = (out.video && out.video.url) || out.url || (Array.isArray(out.video) ? out.video[0] && out.video[0].url : null);
          if (!url) throw new NanoodleError("completed but no video url");
          return opts.wantAssets ? { url, assets: parseStatusAssets(s) } : url;
        }
        if (["FAILED", "ERROR", "CANCELED", "CANCELLED", "CONTENT_POLICY_VIOLATION"].includes(st)) {
          const why = (s.data && s.data.error) || st;
          throw new NanoodleError((is3d ? "3D failed: " : "video failed: ") + why, { code: "job-failed" });
        }
      }
      const label = is3d ? "3D" : "video";
      throw new NanoodleError(`${label} timed out (${Math.round(videoCap / 1000)}s) — the job may still be running on NanoGPT's side`, { code: "timeout" });
    } catch (e) {
      if (signal && signal.aborted) throw e;
      throw new NanoodleError(e && e.message ? e.message : String(e), {
        ...(e && e.code ? { code: e.code } : {}),
        ...(e && e.status ? { status: e.status } : {}), runId, cause: e,
      });
    }
  }

  /**
   * POST /api/v1/audio/speech (music + tts + remix). Returns an audio URL (https or data:).
   * io.onRunId(job) fires when an async job enters the poll branch (job = the submit
   * response — runId + refund metadata the status poll needs); io.resume (that same job
   * object) skips the submit + charge and resumes polling a prior run's job.
   */
  async audio(model, input, extra = {}, io = {}) {
    const { onCost, onPoll, onRunId, resume, signal } = io;
    if (resume) {
      const url = await this._pollAudio(model, resume, { onPoll, signal });
      if (!url) throw new NanoodleError("no audio url in response");
      return url;
    }
    const body = Object.assign({ model, input }, extra);
    if (AUDIO_PROMPT_MODEL_RE.test(String(model || "").trim())) {
      if (body.prompt == null || String(body.prompt).trim() === "") body.prompt = input;
      delete body.input;
    } else if (AUDIO_STYLE_MODEL_RE.test(String(model || "").trim())) {
      if (body.style == null || String(body.style).trim() === "") body.style = input;
      delete body.input;
      delete body.prompt;
    }
    const r = await this._postJson("/api/v1/audio/speech", body, io);
    if (!r.ok) throw httpError(r.status, await r.text(), r.headers);
    const ct = (r.headers && r.headers.get && r.headers.get("content-type")) || "";
    if (ct.includes("application/json")) {
      const j = await readBilledJson(r, onCost);
      let url = j.url || j.audioUrl || (j.data && j.data.url) || (j.data && j.data.audioUrl);
      if (!url && (j.runId || j.id)) {
        if (onRunId) onRunId(j);
        url = await this._pollAudio(model, j, { onPoll, signal });
      }
      if (!url) throw new NanoodleError("no audio url in response");
      return url;
    }
    // binary body → the audio bytes; MIME from content-type, pinned from the requested format when generic
    if (onCost) onCost(costFromHeaders(r));
    const bytes = new Uint8Array(await r.arrayBuffer());
    let mime = ct.split(";")[0].trim().toLowerCase();
    if (!mime || mime === "application/octet-stream" || mime === "binary/octet-stream") {
      mime = AUDIO_MIME[(extra && (extra.output_format || extra.response_format)) || "mp3"] || "audio/mpeg";
    }
    return bytesToDataUrl(bytes, mime);
  }

  async _pollAudio(model, j, { onPoll, signal } = {}) {
    const runId = j.runId || j.id;
    const qs = new URLSearchParams({ runId: String(runId), model });
    if (j.cost != null) qs.set("cost", String(j.cost)); // lets the server auto-refund on failure
    if (j.paymentSource) qs.set("paymentSource", String(j.paymentSource));
    if (j.isApiRequest != null) qs.set("isApiRequest", String(j.isApiRequest));
    const t0 = Date.now();
    while (Date.now() - t0 < this.timeouts.audio) {
      await sleep(Math.min(this.pollIntervals.audio, Math.max(0, this.timeouts.audio - (Date.now() - t0))), signal);
      if (Date.now() - t0 >= this.timeouts.audio) break;
      let s;
      try {
        s = await this._pollJson("/api/tts/status?" + qs, signal, this.timeouts.audio - (Date.now() - t0));
      } catch (e) {
        if (signal && signal.aborted) throw abortReason(signal);
        if (e.code === "poll-timeout") break;
        if (e.status >= 400 && e.status < 500 && ![408, 429].includes(e.status)) throw e;
        continue;
      }
      const st = String(s.status || "").toLowerCase();
      if (onPoll) onPoll({ status: st, elapsedMs: Date.now() - t0, runId, queuePosition: s.queuePosition });
      if (st === "completed" || st === "succeeded") {
        const url = s.audioUrl || s.url || (s.data && s.data.audioUrl) || (s.data && s.data.url);
        if (!url) throw new NanoodleError("completed but no audio url");
        return url;
      }
      if (["error", "failed", "canceled", "cancelled", "content_policy_violation"].includes(st)) {
        throw new NanoodleError("audio failed: " + (s.error || s.message || st), { code: "job-failed" });
      }
    }
    throw new NanoodleError(`audio timed out (${Math.round(this.timeouts.audio / 1000)}s) — the job may still be running on NanoGPT's side`, { code: "timeout" });
  }

  /** POST /api/v1/audio/transcriptions (multipart; the audio form field MUST be "file"). */
  async transcribe(model, audioUrl, language, io = {}) {
    const { onCost, signal } = io;
    let bytes, mime;
    if (/^data:/i.test(audioUrl)) {
      ({ bytes, mime } = dataUrlBytes(audioUrl));
    } else {
      const downloaded = await downloadMedia(audioUrl, { fetch: this.fetch, signal, what: "the audio to transcribe" });
      const r = downloaded.response;
      bytes = downloaded.bytes;
      mime = ((r.headers && r.headers.get && r.headers.get("content-type")) || "audio/mpeg").split(";")[0];
    }
    if (bytes.length > 3.5 * 1024 * 1024) {
      throw new NanoodleError("this clip is too big to transcribe directly (~3.5 MB max) — nanoodle sends audio inline; use a shorter clip");
    }
    const ext = ((mime || "audio/mp3").split("/")[1] || "mp3").split(";")[0];
    const fd = new FormData();
    fd.append("file", new Blob([bytes], { type: mime || "audio/mpeg" }), "audio." + ext);
    fd.append("model", model);
    if (language) fd.append("language", language);
    // no explicit Content-Type — fetch sets the multipart boundary
    const r = await this._paidFetch(this.baseUrl + "/api/v1/audio/transcriptions", { method: "POST", headers: this._auth(), body: fd, signal }, io);
    if (!r.ok) throw httpError(r.status, await r.text(), r.headers);
    const j = await readBilledJson(r, onCost);
    const txt = j.transcription != null ? j.transcription
      : j.text != null ? j.text
      : j.data && (j.data.transcription != null ? j.data.transcription : j.data.text);
    if (txt == null) throw new NanoodleError("no transcription in response");
    return txt;
  }

  /**
   * Download hosted media (CDN — no auth headers) and inline it as a data: URL.
   * Used when a chat audio part needs base64 bytes but the upstream node produced an https URL.
   */
  async fetchMediaDataUrl(url, { signal } = {}) {
    const { bytes, response: r } = await downloadMedia(url, { fetch: this.fetch, signal, what: "media to inline" });
    const ct = (((r.headers && r.headers.get && r.headers.get("content-type")) || "").split(";")[0] || "").trim().toLowerCase();
    const mime = ct && ct !== "application/octet-stream" && ct !== "binary/octet-stream" ? ct : undefined;
    return bytesToDataUrl(bytes, mime); // sniffs magic bytes when the CDN's content-type is generic
  }

  /**
   * Resolve a provider media URL before it is handed to another node or returned
   * as a node output. Relative content paths (Grok Imagine's
   * `/api/generate-video/content?...`) and the exact same-origin content paths
   * in CONTENT_API_PATHS are joined onto `baseUrl` and fetched with the API key,
   * redirects manual so the key is never forwarded to the file host. Any other
   * same-origin `/api` or `/v1` URL, including a user-supplied upload URL, is
   * refused and not fetched — a 200 from those paths must not be inlined with
   * the caller's credentials. A redirect Location becomes the
   * absolute file URL (presigned queries stay on that URL — the next provider
   * needs them — and are never put in errors). A direct 200 is inlined as a
   * data URL only when it fits MEDIA_INLINE_MAX; an over-cap clip must come
   * back as a redirect URL rather than failing the inline budget.
   */
  async resolveContentUrl(url, { signal } = {}) {
    return resolveProviderMediaUrl(url, {
      baseUrl: this.baseUrl,
      fetch: this.fetch,
      authHeaders: this._auth(),
      apiKey: this.apiKey,
      signal,
    });
  }

  /** Optional helper: POST /api/check-balance → { usd_balance }. */
  async checkBalance(signal) {
    const r = await this._postJson("/api/check-balance", {}, { signal });
    if (!r.ok) throw httpError(r.status, await r.text(), r.headers);
    return r.json();
  }
}

/**
 * Exact content paths that return provider media. Credentials are sent only here.
 * A prefix (`/api/…`, `/v1/…`) is not enough: `/api/v1/models`, an upload URL, or
 * `/api/generate-video/content/extra` would otherwise be fetched with the key and
 * a 200 body inlined into the graph output.
 */
const CONTENT_API_PATHS = new Set([
  "/api/generate-video/content",
  "/api/images/content",
  "/v1/audio/content",
]);

function isContentApiPath(pathname) {
  return CONTENT_API_PATHS.has(pathname);
}

/** Same-origin API surface. These are not fetched unless the path is allowlisted. */
function isSameOriginApiPath(pathname) {
  return pathname === "/api" || pathname.startsWith("/api/")
    || pathname === "/v1" || pathname.startsWith("/v1/");
}

function refuseNonContentApi(pathname) {
  if (!isSameOriginApiPath(pathname) || isContentApiPath(pathname)) return;
  throw new NanoodleError("that URL is not a provider content file, so it was not fetched");
}

function apiBase(baseUrl) {
  const base = String(baseUrl || "https://nano-gpt.com").replace(/\/+$/, "");
  const origin = new URL(base + "/").origin;
  return { base, origin };
}

/** Estimated data-URL length for `byteLength` raw bytes. Matches the inline cap's string check. */
function dataUrlWouldExceed(byteLength, mime) {
  const header = ("data:" + (mime || "application/octet-stream") + ";base64,").length;
  return header + Math.ceil(Math.max(0, byteLength) / 3) * 4 > MEDIA_INLINE_MAX;
}

/** Drop the API key, bearer tokens, and query strings from text that may be shown. */
function scrubSecrets(text, apiKey) {
  let s = String(text || "");
  if (apiKey && String(apiKey).length >= 4) s = s.split(String(apiKey)).join("[redacted]");
  s = s.replace(/bearer\s+\S+/gi, "Bearer [redacted]");
  s = s.replace(/[?#][^\s)"']*/g, "");
  s = s.replace(/(?:X-Amz-[A-Za-z-]*|Signature|sig|token|api_key|apikey)\s*[:=]\s*\S+/gi, (m) => m.split(/[:=]/)[0] + "=[redacted]");
  return s.replace(/\s+/g, " ").trim().slice(0, 160);
}

function authHeadersFor(url, origin, authHeaders) {
  try {
    if (new URL(url).origin !== origin) return {};
  } catch {
    return {};
  }
  return authHeaders ? { ...authHeaders } : {};
}

async function drainBody(r) {
  try {
    if (r && r.body && typeof r.body.cancel === "function") await r.body.cancel();
    else if (r && typeof r.arrayBuffer === "function") await r.arrayBuffer();
  } catch { /* already consumed, or the peer hung up */ }
}

function responseMime(r) {
  const ct = ((r && r.headers && r.headers.get && r.headers.get("content-type")) || "").split(";")[0].trim().toLowerCase();
  if (!ct || ct === "application/octet-stream" || ct === "binary/octet-stream") return "";
  return ct;
}

/**
 * Resolve one provider media URL.
 * - data:, blob:, and ordinary http(s) URLs pass through (no fetch, no key).
 * - A path-absolute URL is joined onto the NanoGPT base. Non-API paths become
 *   that absolute URL and are not fetched (the next node can GET them).
 * - `/api` and `/v1` URLs (relative, or already on the API origin) are fetched
 *   with the key and `redirect: "manual"`. An off-origin or non-API Location is
 *   the fetchable file URL and is returned without downloading it — so a clip
 *   over the ~4.4 MB inline cap still chains. A 200 body is inlined only when
 *   the data URL fits MEDIA_INLINE_MAX.
 * Errors never include the API key or a presigned query string.
 */
export async function resolveProviderMediaUrl(url, { baseUrl, fetch: fetchImpl, authHeaders, apiKey, signal } = {}) {
  if (typeof url !== "string") return url;
  const s = url.trim();
  if (!s || /^(data:|blob:)/i.test(s)) return s;
  const { base, origin } = apiBase(baseUrl);
  let start;
  try {
    if (/^https?:/i.test(s)) {
      const abs = new URL(s);
      if (abs.origin !== origin) return s;
      refuseNonContentApi(abs.pathname);
      if (!isContentApiPath(abs.pathname)) return s;
      start = abs;
    } else if (s.startsWith("/") && !s.startsWith("//")) {
      start = new URL(s, base + "/");
      refuseNonContentApi(start.pathname);
      if (!isContentApiPath(start.pathname)) return start.href;
    } else {
      return s;
    }
  } catch (e) {
    // A refused /api or /v1 URL must not be swallowed as "leave it unchanged".
    if (e && e.name === "NanoodleError") throw e;
    return s;
  }

  const doFetch = fetchImpl || globalThis.fetch;
  if (!doFetch) throw new NanoodleError("couldn't fetch provider media: no fetch available");
  let current = start.href;
  for (let hop = 0; hop < 5; hop++) {
    throwIfAborted(signal);
    let r;
    try {
      r = await doFetch(current, {
        method: "GET",
        headers: authHeadersFor(current, origin, authHeaders),
        redirect: "manual",
        signal,
      });
    } catch (e) {
      if (e && (e.name === "AbortError" || e.code === "aborted")) throw e;
      if (signal && signal.aborted) throw e;
      const detail = scrubSecrets(e && e.message, apiKey);
      throw new NanoodleError("couldn't fetch provider media" + (detail ? " (" + detail + ")" : ""));
    }
    const status = r.status;
    const loc = r.headers && r.headers.get && r.headers.get("location");
    if (loc && (status === 0 || (status >= 300 && status < 400))) {
      await drainBody(r);
      let next;
      try { next = new URL(loc, current); }
      catch { throw new NanoodleError("provider media redirect had no usable location"); }
      // File host or a non-API path: hand back the absolute URL. Do not fetch it
      // (that would pull a multi-megabyte clip and might attach the key).
      // A same-origin /api or /v1 hop that is not itself a content file is refused
      // outright — its body must never be inlined with the caller's credentials.
      if (next.origin === origin) refuseNonContentApi(next.pathname);
      if (next.origin !== origin || !isContentApiPath(next.pathname)) return next.href;
      current = next.href;
      continue;
    }
    if (status >= 300 && status < 400) {
      await drainBody(r);
      throw new NanoodleError("provider media redirect had no location");
    }
    if (!r.ok) {
      const raw = String(await r.text().catch(() => "")).slice(0, 500);
      const snippet = scrubSecrets(raw, apiKey);
      throw new NanoodleError("couldn't fetch provider media (HTTP " + status + ")" + (snippet ? ": " + snippet : ""));
    }
    const mimeHeader = responseMime(r);
    const declared = Number(r.headers && r.headers.get && r.headers.get("content-length"));
    if (Number.isFinite(declared) && declared >= 0 && dataUrlWouldExceed(declared, mimeHeader)) {
      await drainBody(r);
      throw new NanoodleError("provider media is too large to send inline (~4 MB max) and did not redirect to a fetchable file");
    }
    const bytes = new Uint8Array(await r.arrayBuffer());
    const mime = mimeHeader || sniffMime(bytes);
    if (dataUrlWouldExceed(bytes.length, mime)) {
      throw new NanoodleError("provider media is too large to send inline (~4 MB max) and did not redirect to a fetchable file");
    }
    return bytesToDataUrl(bytes, mime);
  }
  throw new NanoodleError("provider media redirect did not resolve to a fetchable file");
}
