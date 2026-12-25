/**
 * Links to results: which are fetched with the key, and which are handed on as they are.
 *
 * The provider answers with four kinds. A content path on its own host needs the key, so nobody
 * else can open it: it is fetched here and either leads to a file host, whose link is handed on, or
 * answers with the file. A content path with a signature that is still valid opens without the key
 * and is handed on. Any other API address is refused, because its answer would be fetched with the
 * caller's key and end up in an output. Every other link is public and is not touched.
 */
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { discard, download, isPassingStatus, MAX_HOPS, redirectTarget, retryGet } from "./http.mjs";
import { bytesToDataUrl, isNoFile, mediaTypeOf, redactUrl } from "./media.mjs";

/** The exact paths that answer with a file. A prefix is not enough. */
const CONTENT_PATHS = new Set([
  "/api/generate-video/content",
  "/api/images/content",
  "/v1/audio/content",
  "/v1/media/content",
]);

/** Drop the API key, bearer tokens, and query strings from text that may be shown. */
function scrubSecrets(text, apiKey) {
  let s = String(text || "").slice(0, 500);
  if (apiKey && String(apiKey).length >= 4) s = s.split(String(apiKey)).join("[redacted]");
  s = s.replace(/bearer\s+\S+/gi, "Bearer [redacted]");
  s = s.replace(/[?#][^\s)"']*/g, "");
  s = s.replace(/(?:X-Amz-[A-Za-z-]*|Signature|sig|token|api_key|apikey)\s*[:=]\s*\S+/gi, (m) => m.split(/[:=]/)[0] + "=[redacted]");
  return s.replace(/\s+/g, " ").trim().slice(0, 160);
}

/** Which file a content link names, from its id alone: the rest of the query may be a signature. */
function fileId(url) {
  if (!CONTENT_PATHS.has(url.pathname)) return null;
  const id = url.searchParams.get("id");
  return id && /^[\w.-]{1,128}$/.test(id) ? id : null;
}

/** A result's link as an address anybody can place: a relative one belongs to the provider. */
export function absoluteLink(link, baseUrl) {
  return parseLink(String(link).trim(), baseUrl)?.href ?? String(link);
}

/** Does the link's own signature open the file, until `expires` (in seconds)? Picture links always need the key. */
function isSigned(url) {
  return /\/content\/?$/.test(url.pathname) && !/\/images\//.test(url.pathname)
    && !!url.searchParams.get("sig") && Number(url.searchParams.get("expires")) * 1000 > Date.now();
}

/** True for a content path, false for a public or signed link. Throws for the rest of the provider's API. */
function needsKey(url, origin) {
  if (url.origin !== origin || !/^\/(?:api|v1)(?:\/|$)/.test(url.pathname) || isSigned(url)) return false;
  if (CONTENT_PATHS.has(url.pathname)) return true;
  throw new NanoodleError(`${redactUrl(url)} is not a provider content file, so it was not fetched`, { code: "download" });
}

/** The link as a browser on the provider's site reads it, or null when it is no web link at all. */
function parseLink(link, baseUrl) {
  if (!/^https?:/i.test(link) && !(link.startsWith("/") && !link.startsWith("//"))) return null;
  try { return new URL(link, baseUrl + "/"); } catch { return null; }
}

/**
 * Turn a provider link into one anybody can open, or into a data: URL with the file. data:, blob:
 * and public links come back unchanged; a path outside the API becomes an absolute URL.
 *
 * The file may be JSON only with `json`: otherwise that is what a server says when it has none.
 *
 * The file's size does not matter here: only a request body has a limit, and the client checks it.
 * Errors have code "download", name the address without its query, and the job when `runId` is
 * given, so a result that was paid for can still be found. The whole link, which may be signed, is
 * only in their `url`.
 */
export async function resolveProviderMediaUrl(url, { baseUrl, fetch: fetchFn = globalThis.fetch, authHeaders, apiKey, signal, runId, json, idleMs } = {}) {
  if (typeof url !== "string") return url;
  const link = url.trim();
  if (!link || /^(?:data|blob):/i.test(link)) return link;
  const base = String(baseUrl || "https://nano-gpt.com").replace(/\/+$/, "");
  const start = parseLink(link, base);
  if (!start) return link;
  const { origin } = new URL(base);

  const read = (current) => download(async (get) => {
    let response;
    try {
      response = await fetchFn(current.href, { method: "GET", headers: { ...authHeaders }, redirect: "manual", signal: get.signal, ...get.options });
      if (response.ok && !redirectTarget(response, current.href)) {
        // The body is part of the attempt: a connection can drop halfway.
        return { response, bytes: await get.read(response) };
      }
    } catch (e) {
      throwIfAborted(signal);
      if (e instanceof NanoodleError || e?.name === "AbortError") throw e;
      const detail = scrubSecrets(e?.message, apiKey);
      throw new NanoodleError(`couldn't fetch ${redactUrl(current)}${detail ? ` (${detail})` : ""}`, { code: "network", cause: e });
    }
    if (isPassingStatus(response.status)) throw await refused(response, current);
    return { response };
  }, { fetch: fetchFn, signal, what: redactUrl(current), idleMs });
  const refused = async (response, current) => {
    const said = scrubSecrets(await response.text().catch(() => ""), apiKey);
    return new NanoodleError(`couldn't fetch ${redactUrl(current)} (HTTP ${response.status})${said ? ": " + said : ""}`,
      { code: "download", status: response.status });
  };

  try {
    if (!needsKey(start, origin)) return /^https?:/i.test(link) ? link : start.href;
    let current = start;
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      const { response, bytes } = await retryGet(() => read(current), signal);
      if (bytes) {
        const type = mediaTypeOf(response);
        if (isNoFile(bytes, type, json)) {
          throw new NanoodleError(`${redactUrl(current)} answered with ${bytes.length ? type : "nothing"} instead of a file`, { code: "download" });
        }
        return bytesToDataUrl(bytes, type || undefined);
      }
      const next = redirectTarget(response, current.href);
      if (!next) throw await refused(response, current);
      await discard(response);
      if (!/^https?:$/.test(next.protocol) || next.username || next.password) {
        throw new NanoodleError(`${redactUrl(current)} redirects to no usable location`, { code: "download" });
      }
      // The file host's link keeps its signature, which the next reader needs. It is not opened here.
      if (!needsKey(next, origin)) return next.href;
      current = next;
    }
    throw new NanoodleError(`${redactUrl(start)} keeps redirecting and did not lead to a file`, { code: "download" });
  } catch (e) {
    if (!(e instanceof NanoodleError) || signal?.aborted) throw e;
    const file = runId == null ? fileId(start) : null;
    const where = runId != null ? ` — the finished result is NanoGPT job ${runId}` : file ? ` — NanoGPT file id ${file}` : "";
    throw new NanoodleError(e.message + where,
      { code: "download", url: start.href, ...(e.status ? { status: e.status } : {}), cause: e });
  }
}
