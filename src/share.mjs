import { gunzip, gunzipLax } from "./zlib.mjs";
import { base64ToBytes } from "./media.mjs";
import { NanoodleError } from "./errors.mjs";

/**
 * Decode-only codec for nanoodle share links — the editor stays the single
 * encoder of record; these functions only ever read.
 *
 * Wire formats (mirrors index.html's loadFromHash / buildShareUrl, locked by
 * the golden fixtures in tests/fixtures/share/ — regenerate them from a real
 * editor with tests/harness/gen-share-fixtures.mjs when the encoder changes):
 *   #g=<b64url(gzip(graph JSON))>          workflow link (editor 🔗 Share)
 *   #j=<b64url(graph JSON)>                uncompressed fallback (no CompressionStream)
 *   #a=<b64url(gzip(app payload))>         app link (play.html); payload = { v, graph, files?, name?, lang?, ... }
 *   #a=u<b64url(app payload)>              uncompressed app fallback ('u' tag inside the value)
 *   #ga=…                                  editor↔play handoff — internal transport, deliberately NOT supported
 */

const URL_RE = /^https?:\/\//i;
const FRAG_RE = /^#?(ga|[gja])=/;

/** True when a string is addressable as a share link: an http(s) URL, or a bare #g=/#j=/#a= fragment. */
export function isShareRef(s) {
  return typeof s === "string" && (URL_RE.test(s) || FRAG_RE.test(s));
}

function b64urlToBytes(s, what) {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) {
    throw new NanoodleError(`share link: ${what} payload is not base64url data — is the URL complete?`);
  }
  try { return base64ToBytes(s.replace(/-/g, "+").replace(/_/g, "/")); }
  catch { throw new NanoodleError(`share link: ${what} payload is not base64url data — is the URL complete?`); }
}

const utf8 = new TextDecoder();

function parseJson(text, what) {
  try { return JSON.parse(text); }
  catch { throw new NanoodleError(`share link: ${what} payload decoded but is not valid JSON — the link may be truncated`); }
}

async function gunzipText(buf, what) {
  try { return utf8.decode(await gunzip(buf)); }
  catch { throw new NanoodleError(`share link: ${what} payload is not valid gzip data — the link may be truncated`); }
}

/* ---- best-effort salvage for damaged links ----------------------------------
   Links get mangled in transit all the time — chat apps, line wraps, and manual
   copy/paste flip or drop a character, which breaks the gzip CRC (and often a
   few JSON characters) while leaving most of the payload intact. Executors only
   need `nodes` and `links`, so when strict decoding fails we lax-decompress
   (trailer ignored, partial output kept) and pull those two arrays out of the
   damaged text. Cosmetic editor state (view, nid/lid) is sacrificed; damage
   inside the graph itself still fails with the original error. Results carry
   `recovered: true` so callers can warn. */

/** Index of the bracket closing text[i] (a "[" or "{"), string-aware; -1 when unbalanced,
 *  -2 when the scan budget ran out first. Every character scanned is taken from budget.left. */
function matchBracket(text, i, budget) {
  const open = text[i];
  if (open !== "[" && open !== "{") return -1;
  let depth = 0, inStr = false;
  for (let j = i; j < text.length; j++) {
    if (--budget.left < 0) return -2;
    const c = text[j];
    if (inStr) {
      if (c === "\\") j++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") { depth--; if (!depth) return j; }
  }
  return -1;
}

// Each occurrence of the key is tried in turn, and a damaged one can scan to
// the end of the text. A link that repeats the key thousands of times would
// then cost the square of its length (a 600-character link stalled a server
// for seconds), so all attempts together may scan only this many times the
// text. An honest damaged link needs one or two scans.
const SALVAGE_SCANS = 4;

/** Parse the value of `"key": …` out of possibly-damaged JSON text; null when no occurrence parses. */
function extractJsonValue(text, key) {
  const needle = `"${key}"`;
  const budget = { left: SALVAGE_SCANS * text.length + 1024 };
  for (let from = 0; ;) {
    const at = text.indexOf(needle, from);
    if (at === -1) return null;
    from = at + 1;
    let j = at + needle.length;
    while (j < text.length && /\s/.test(text[j])) j++;
    if (text[j] !== ":") continue;
    j++;
    while (j < text.length && /\s/.test(text[j])) j++;
    const end = matchBracket(text, j, budget);
    if (end === -2) return null;
    if (end === -1) continue;
    try { return JSON.parse(text.slice(j, end + 1)); } catch { /* damaged here — try the next occurrence */ }
  }
}

function salvageGraph(text) {
  if (!text) return null;
  const nodes = extractJsonValue(text, "nodes");
  if (!Array.isArray(nodes) || !nodes.length || !nodes.every((n) => n && typeof n === "object" && typeof n.type === "string")) return null;
  const links = extractJsonValue(text, "links");
  return { v: 1, nodes, links: Array.isArray(links) ? links : [] };
}

const laxText = (bytes) => (bytes && bytes.length ? utf8.decode(bytes) : null);

/**
 * Decode a share fragment ("#g=…", "g=…", "#a=…", …) to its graph.
 * Async since v0.4: gzip decoding goes through DecompressionStream in the
 * browser, which has no synchronous form.
 * @param {string} fragment
 * @param {{ salvage?: boolean }} [opts]  salvage:false decodes strictly: a payload
 *   that is not valid gzip and JSON is refused instead of salvaged. A server that
 *   reads links from strangers should pass it; damaged links are a feature for
 *   people pasting their own links, not for anonymous input.
 * @returns {Promise<{ graph: object, kind: "g"|"j"|"a", app: { name?, lang?, hasFiles: boolean }|null, recovered?: true }>}
 *   `recovered: true` marks a damaged link whose graph was salvaged best-effort
 *   (nodes + links only — cosmetic editor state is dropped); warn the user and
 *   suggest re-copying the link.
 */
export async function decodeShareFragment(fragment, opts = {}) {
  // Only true, or leaving the option out, salvages: a "false" or 0 read from
  // a server's configuration must not quietly turn salvage back on.
  const salvage = opts.salvage === undefined || opts.salvage === true;
  let f = String(fragment);
  if (f.startsWith("#")) f = f.slice(1);
  if (f.startsWith("ga=")) {
    throw new NanoodleError(
      "share link: #ga= is the editor↔app-builder handoff — an internal, unstable format. " +
      "Open the link in a browser and use 🔗 Share to mint a #g= workflow link instead.");
  }
  if (f.startsWith("g=")) {
    const buf = b64urlToBytes(f.slice(2), "#g=");
    let text = null, strictErr;
    try { text = await gunzipText(buf, "#g="); } catch (e) { strictErr = e; }
    if (text !== null) {
      try { return { graph: parseJson(text, "#g="), kind: "g", app: null }; }
      catch (e) { strictErr = e; }
    } else if (salvage) {
      text = laxText(await gunzipLax(buf));
    }
    if (!salvage) throw strictErr;
    const graph = salvageGraph(text);
    if (!graph) throw strictErr;
    return { graph, kind: "g", app: null, recovered: true };
  }
  if (f.startsWith("j=")) {
    const text = utf8.decode(b64urlToBytes(f.slice(2), "#j="));
    try { return { graph: parseJson(text, "#j="), kind: "j", app: null }; }
    catch (e) {
      if (!salvage) throw e;
      const graph = salvageGraph(text);
      if (!graph) throw e;
      return { graph, kind: "j", app: null, recovered: true };
    }
  }
  if (f.startsWith("a=")) {
    const tag = f.slice(2);
    let json = null, strictErr;
    if (tag[0] === "u") {
      json = utf8.decode(b64urlToBytes(tag.slice(1), "#a=u"));
    } else {
      const buf = b64urlToBytes(tag, "#a=");
      try { json = await gunzipText(buf, "#a="); }
      catch (e) { strictErr = e; if (salvage) json = laxText(await gunzipLax(buf)); }
    }
    if (!strictErr) {
      let payload;
      try { payload = parseJson(json, "#a="); } catch (e) { strictErr = e; payload = null; }
      if (payload) {
        if (typeof payload !== "object" || !payload.graph) {
          throw new NanoodleError("share link: #a= app payload has no graph in it");
        }
        // files/samples/lang are play.html presentation — executors run graphs, not apps.
        return {
          graph: payload.graph,
          kind: "a",
          app: {
            ...(typeof payload.name === "string" && payload.name ? { name: payload.name } : {}),
            ...(typeof payload.lang === "string" && payload.lang ? { lang: payload.lang } : {}),
            hasFiles: !!payload.files && Object.keys(payload.files).length > 0,
          },
        };
      }
    }
    // A payload that parsed to null/false has no graph; there is no parse error to report.
    const noGraph = () => strictErr || new NanoodleError("share link: #a= app payload has no graph in it");
    if (!salvage) throw noGraph();
    // salvage: the app payload nests its graph — prefer the intact "graph" object, else its nodes/links
    const nested = json != null ? extractJsonValue(json, "graph") : null;
    const graph = nested && typeof nested === "object" && Array.isArray(nested.nodes) ? nested : salvageGraph(json);
    if (!graph) throw noGraph();
    return { graph, kind: "a", app: { hasFiles: false }, recovered: true };
  }
  throw new NanoodleError(`share link: no #g=/#j=/#a= fragment found in "${fragment}"`);
}

function fragmentOf(url) {
  const i = url.indexOf("#");
  return i === -1 ? null : url.slice(i);
}

/**
 * The share fragment `decodeShareUrl` reads from `input` without any network
 * request, or null when it would resolve `input` as a short link instead.
 * This is the one fragment rule; a caller that must never fetch should test
 * with it (or pass followShortLinks:false) rather than with its own pattern.
 * A bare #g=/#j=/#a= fragment counts, and so does an http(s) URL whose FIRST
 * "#" starts one: "…/x##g=…" and "…/x#y#g=…" are short links, not share links.
 * @param {string} input
 * @returns {string|null}
 */
export function shareFragmentOf(input) {
  if (input == null) return null;
  const s = String(input).trim();
  if (!URL_RE.test(s)) return FRAG_RE.test(s) ? s : null;
  const frag = fragmentOf(s);
  return frag && FRAG_RE.test(frag) ? frag : null;
}

/**
 * Decode any nanoodle share reference — a full URL, a bare fragment, or a
 * shortener link (da.gd/TinyURL/…) whose redirect target carries the fragment.
 *
 * Direct fragment links decode with ZERO network calls. Only fragment-less
 * http(s) URLs trigger fetches, and those are redirect-header reads with no
 * credentials attached (the codec never sees an API key by construction).
 *
 * A server decoding links from strangers should pass followShortLinks:false.
 * Resolving a short link makes the caller's process request whatever URL the
 * link names, and then follow its redirects, so the link is refused (code
 * "short-link") before any request. salvage:false is passed on to
 * decodeShareFragment.
 *
 * @param {string} input
 * @param {{ fetch?: typeof fetch, maxHops?: number, followShortLinks?: boolean, salvage?: boolean }} [opts]
 * @returns {Promise<{ graph: object, kind: "g"|"j"|"a", app: object|null, url: string, recovered?: true }>}
 */
export async function decodeShareUrl(input, opts = {}) {
  const s = String(input).trim();
  const decodeOpts = { salvage: opts.salvage };
  if (!URL_RE.test(s)) return { ...(await decodeShareFragment(s, decodeOpts)), url: s };

  let url = s;
  const frag = shareFragmentOf(url);
  if (frag) return { ...(await decodeShareFragment(frag, decodeOpts)), url };

  // Only true, or leaving the option out, follows short links (as for salvage).
  if (opts.followShortLinks !== undefined && opts.followShortLinks !== true) {
    throw new NanoodleError(
      "share link: this link has no #g=, #j= or #a= fragment right after its first \"#\", and short links " +
      "are not followed here; pass the full share link instead", { code: "short-link" });
  }

  // No fragment on the URL itself → treat it as a short link and follow
  // redirects by hand: fragments ride in the Location header, which automatic
  // redirect handling would consume before we could read it.
  const f = opts.fetch ?? globalThis.fetch;
  const maxHops = opts.maxHops ?? 5;
  for (let hop = 0; hop < maxHops; hop++) {
    let res;
    try { res = await f(url, { method: "GET", redirect: "manual" }); }
    catch (e) { throw new NanoodleError(`share link: could not resolve ${url}: ${e.message}`); }
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!loc) {
      throw new NanoodleError(
        `share link: ${url} answered ${res.status} with no #g=/#j=/#a= fragment and no redirect — ` +
        "open it in a browser and share the long nanoodle.com URL instead");
    }
    url = new URL(loc, url).href;
    const hopFrag = shareFragmentOf(url);
    if (hopFrag) return { ...(await decodeShareFragment(hopFrag, decodeOpts)), url };
  }
  throw new NanoodleError(`share link: gave up after ${maxHops} redirects without finding a share fragment`);
}
