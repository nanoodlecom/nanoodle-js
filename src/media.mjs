import { NanoodleError } from "./errors.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { discard, download, isNode, MAX_HOPS, redirectTarget, retryGet } from "./http.mjs";
import { isLocalLink } from "./local-link.mjs";

/** NanoGPT's edge rejects request bodies over ~4.5 MB; media rides inline as base64 (no upload endpoint). */
export const MEDIA_INLINE_MAX = 4.4 * 1024 * 1024;
/** A clip to transcribe goes out as a file, which has its own limit. */
export const TRANSCRIBE_MAX_BYTES = 3.5 * 1024 * 1024;

/* ---------- base64 (browser + Node; no hard Buffer dependency) ------------ */

/** @param {Uint8Array|ArrayBuffer|number[]} bytes */
export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (typeof Buffer !== "undefined") return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64");
  // chunked to avoid call-stack / arg limits on large media
  const CH = 0x8000;
  let bin = "";
  for (let i = 0; i < u8.length; i += CH) {
    bin += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  }
  return btoa(bin);
}

/** @param {string} b64 @returns {Uint8Array} */
export function base64ToBytes(b64) {
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(b64, "base64");
    // Large buffers own their memory, so they need no second copy. Small ones share a pool.
    return buf.buffer.byteLength === buf.length ? new Uint8Array(buf.buffer) : new Uint8Array(buf);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** What follows a BOM, the XML declaration, comments and a document type. One pass: one pattern for it all can take forever. */
function afterProlog(text) {
  let at = text.startsWith("\xef\xbb\xbf") ? 3 : 0;
  const skipBlank = () => { while (/\s/.test(text[at] ?? "")) at++; };
  skipBlank();
  if (/^<\?xml/i.test(text.slice(at, at + 5))) {
    const end = text.indexOf(">", at);
    if (end < 0) return "";
    at = end + 1;
    skipBlank();
  }
  for (;;) {
    let close;
    if (text.startsWith("<!--", at)) close = "-->";
    else if (/^<!doctype/i.test(text.slice(at, at + 9))) close = /^[^>[]*\[/.test(text.slice(at)) ? "]>" : ">"; // [ opens declarations
    else return text.slice(at);
    const end = text.indexOf(close, at + 4);
    if (end < 0) return "";
    at = end + close.length;
    skipBlank();
  }
}

/** Does this start of a file, one character per byte, begin an SVG? It is read as text only: nothing parses or runs it. */
const startsSvg = (head) => /^<svg(?:\s|\/?>)/i.test(afterProlog(head));
const SVG_HEAD = 6144;

/** The type of a picture that came as bare base64, by its first bytes. A PNG when they show nothing. */
export function b64ImageMime(b64) {
  if (b64.startsWith("/9j/")) return "image/jpeg";
  if (b64.startsWith("iVBOR")) return "image/png";
  if (b64.startsWith("R0lG")) return "image/gif";
  if (b64.startsWith("UklG")) return "image/webp";
  try {
    const type = sniffMime(base64ToBytes(b64.slice(0, SVG_HEAD / 3 * 4)));
    if (type.startsWith("image/")) return type;
  } catch { /* no base64 */ }
  return "image/png";
}

const EXT_MIME = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".avif": "image/avif", ".bmp": "image/bmp", ".svg": "image/svg+xml",
  ".apng": "image/apng", ".ico": "image/vnd.microsoft.icon", ".cur": "image/x-win-bitmap",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".opus": "audio/ogg",
  ".aac": "audio/aac", ".flac": "audio/flac", ".m4a": "audio/mp4", ".aiff": "audio/aiff", ".aif": "audio/aiff",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mkv": "video/x-matroska",
  ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".ply": "model/ply",
  ".fbx": "model/fbx", ".obj": "model/obj", ".stl": "model/stl", ".usdz": "model/vnd.usdz+zip", ".3mf": "model/3mf",
  ".txt": "text/plain", ".json": "application/json",
};

const MIME_EXT = {
  "image/svg+xml": "svg", "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp",
  "image/avif": "avif", "image/bmp": "bmp", "image/apng": "apng",
  "image/vnd.microsoft.icon": "ico", "image/x-icon": "ico", "image/x-win-bitmap": "cur",
  "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/ogg": "ogg", "audio/opus": "ogg", "audio/aac": "aac", "audio/webm": "webm",
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/vnd.wave": "wav",
  "audio/flac": "flac", "audio/x-flac": "flac", "audio/mp4": "m4a", "audio/m4a": "m4a", "audio/x-m4a": "m4a",
  "audio/aiff": "aiff", "audio/x-aiff": "aiff",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/x-matroska": "mkv",
  "model/gltf-binary": "glb", "model/gltf+json": "gltf", "model/ply": "ply", "application/ply": "ply", "application/x-ply": "ply",
  "model/fbx": "fbx", "model/obj": "obj", "model/stl": "stl", "model/vnd.usdz+zip": "usdz", "model/3mf": "3mf",
  "text/plain": "txt", "application/json": "json",
};

const MEDIA_TYPE = /^(?:image|audio|video|model)\//;

/**
 * A URL safe to put in an error or log line: origin + path only.
 * Presigned query strings (and any other search/fragment) are dropped, so a
 * signature or a key that rode along in the query cannot leak via an error.
 */
export function redactUrl(url) {
  const s = String(url || "");
  try {
    const u = new URL(s);
    return u.origin + u.pathname;
  } catch {
    const cut = s.search(/[?#]/);
    return (cut >= 0 ? s.slice(0, cut) : s).slice(0, 120);
  }
}

/** Best-effort file extension for a MIME type (used by the CLI --out saver). */
export function extForMime(mime) {
  return MIME_EXT[String(mime || "").split(";")[0].trim().toLowerCase()] || "bin";
}

/** Extension → MIME (for mediaFromFile and friends). */
export function mimeFromExt(ext) {
  return EXT_MIME[String(ext || "").toLowerCase()] || null;
}

// ftyp lists a major brand, a minor version, then compatible brands. AVIF
// assets can use mif1 as the major brand and advertise avif only in the list.
function isAvifImage(bytes) {
  if (bytes.length < 16 || bytes[4] !== 102 || bytes[5] !== 116 || bytes[6] !== 121 || bytes[7] !== 112)
    return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = view.getUint32(0), start = 8;
  if (end === 1) {
    if (bytes.length < 24 || view.getUint32(8) !== 0) return false;
    end = view.getUint32(12);
    start = 16;
  }
  end = Math.min(end || bytes.length, bytes.length);
  for (let i = start; i + 4 <= end; i += 4) {
    if (i === start + 4) continue;
    if (bytes[i] === 97 && bytes[i + 1] === 118 && bytes[i + 2] === 105 &&
        (bytes[i + 3] === 102 || bytes[i + 3] === 115)) return true;
  }
  return false;
}

/** Sniff a MIME type from magic bytes of common media containers. */
export function sniffMime(bytes) {
  const b = bytes;
  const ascii = (off, s) => {
    for (let i = 0; i < s.length; i++) if (b[off + i] !== s.charCodeAt(i)) return false;
    return true;
  };
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, "PNG")) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (ascii(0, "GIF8")) return "image/gif";
  if (ascii(0, "RIFF") && b.length >= 12 && ascii(8, "WEBP")) return "image/webp";
  if (ascii(0, "RIFF") && b.length >= 12 && ascii(8, "WAVE")) return "audio/wav";
  if (ascii(0, "ID3") || (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  if (ascii(0, "OggS")) return "audio/ogg";
  if (ascii(0, "fLaC")) return "audio/flac";
  if (b.length >= 12 && ascii(4, "ftyp")) {
    return isAvifImage(b) ? "image/avif" : ascii(8, "M4A ") ? "audio/mp4" : ascii(8, "qt  ") ? "video/quicktime" : "video/mp4";
  }
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video/webm";
  if (ascii(0, "BM") && [6, 7, 8, 9].every((at) => b[at] === 0)) return "image/bmp"; // four reserved bytes
  if (ascii(0, "FORM") && (ascii(8, "AIFF") || ascii(8, "AIFC"))) return "audio/aiff";
  if (b.length >= 4 && ascii(0, "glTF")) return "model/gltf-binary";
  if (ascii(0, "Kaydara FBX Binary")) return "model/fbx";
  if (/^ply\r?\nformat (?:ascii|binary_little_endian|binary_big_endian) 1\.0\r?\n/.test(new TextDecoder().decode(b.subarray(0, 64)))) return "model/ply";
  if (startsSvg(String.fromCharCode(...b.subarray(0, SVG_HEAD)))) return "image/svg+xml";
  return "application/octet-stream";
}

/** Encode bytes as a data: URL, sniffing the MIME when not given. */
export function bytesToDataUrl(bytes, mime) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return "data:" + (mime || sniffMime(u8)) + ";base64," + bytesToBase64(u8);
}

/** A data: URL, in any letter case. */
export function isDataUrl(value) {
  return typeof value === "string" && /^data:/i.test(value);
}

const CLIP_TYPE_RE = /^(?:audio|video)\/./;

/**
 * The media type of a data: URL that holds sound or a clip. A type that says neither (none at all,
 * or application/octet-stream) gives way to what the first bytes are. "" when those are unknown too.
 */
export function clipType(url) {
  const comma = url.indexOf(",");
  const named = url.slice(5).split(/[;,]/, 1)[0].trim().toLowerCase();
  if (CLIP_TYPE_RE.test(named)) return named;
  const type = sniffMime(base64ToBytes(url.slice(comma + 1, comma + 89)));
  return CLIP_TYPE_RE.test(type) ? type : "";
}

/** The word an input_audio part has for a sound's format, "" when it is unknown. */
export function soundFormat(url) {
  const format = (clipType(url).split("/")[1] || "").replace(/^x-/, "");
  if (format === "mpeg") return "mp3";
  return format === "wave" || format === "vnd.wave" ? "wav" : format;
}

/** Refuse a clip (what: "audio" or "video") that no chat request can carry. */
export function checkInlineClip(url, what) {
  if (!isDataUrl(url) || !url.includes(",")) {
    throw new NanoodleError(`${what} input must be a data: URL or a link to a clip`, { code: "invalid-input" });
  }
  if (url.length > MEDIA_INLINE_MAX) {
    throw new NanoodleError(`${what} clip is too large to inline (~4 MB send limit) — use a shorter clip`, { code: "body-too-large" });
  }
  if (!clipType(url)) {
    throw new NanoodleError(`cannot tell what kind of ${what} clip this is — use a file with a known type, such as ${what === "audio" ? "MP3 or WAV" : "MP4 or WebM"}`, { code: "invalid-input" });
  }
}

/** The media type an answer declares, "" when it names none or only says "binary". */
export function mediaTypeOf(response) {
  const type = (response?.headers?.get?.("content-type") || "").split(";")[0].trim().toLowerCase();
  return type === "application/octet-stream" || type === "binary/octet-stream" ? "" : type;
}

/** application/json and its relatives, but not model/gltf+json, which is a file. */
export function isJsonType(type) {
  return /^(?:application|text)\/(?:[\w.+-]+\+)?json$/.test(type);
}

/** What a server sends when it has no file to give: a web page or a message. */
export function isPageType(type) {
  return type === "text/html" || type === "application/xhtml+xml" || isJsonType(type);
}

/**
 * The type that a file is named after. Hosts commonly call a 3D file binary, text or something of
 * their own. Then its first bytes tell what it is, and after them the ending of its link.
 */
function fileType(stated, bytes, url) {
  const type = (stated || "").toLowerCase();
  if (!type || type === "text/plain" || /^(?:application|binary)\/octet-stream$/.test(type)) {
    const seen = sniffMime(bytes);
    if (seen !== "application/octet-stream") return seen;
  } else if (MIME_EXT[type] || isPageType(type)) return stated;
  const named = isDataUrl(url) ? null : mimeFromExt(/\.\w+$/.exec(redactUrl(url))?.[0]);
  return MEDIA_TYPE.test(named) ? named : stated || "application/octet-stream";
}

/** The bytes of a percent-encoded text. As in a browser, a percent sign that starts no escape stands for itself: width="50%". */
function percentBytes(text) {
  const bytes = new TextEncoder().encode(text);
  if (!text.includes("%")) return bytes;
  let size = 0;
  for (let i = 0; i < bytes.length; i++) {
    const code = bytes[i] === 0x25 ? String.fromCharCode(bytes[i + 1], bytes[i + 2]) : "";
    if (/^[\da-f]{2}$/i.test(code)) { bytes[size++] = parseInt(code, 16); i += 2; }
    else bytes[size++] = bytes[i];
  }
  return bytes.subarray(0, size);
}

/** Did a server answer with no file: with nothing, or with a page? `json`: the file may be JSON. */
export function isNoFile(bytes, type, json = false) {
  return !bytes.length || (isPageType(type) && !(json && isJsonType(type)));
}

/** Decode a data: URL into { bytes, mime }. */
export function dataUrlBytes(url) {
  const comma = url.indexOf(",");
  if (!isDataUrl(url) || comma < 0) throw new NanoodleError("not a data: URL", { code: "invalid-input" });
  const head = url.slice(5, comma);
  const mime = (head.split(";")[0] || "application/octet-stream") || "application/octet-stream";
  const body = url.slice(comma + 1);
  if (/;base64$/i.test(head) || /;base64;/i.test(head + ";")) return { bytes: base64ToBytes(body), mime };
  return { bytes: percentBytes(body), mime };
}

const USUAL_TYPE = { image: "image/png", video: "video/mp4", audio: "audio/mpeg", model: "model/gltf-binary" };

/**
 * The file behind a link, as a data: URL of that kind (image, video, audio or model), or null when it
 * cannot be read or is something else.
 */
export async function readFileOfKind(link, kind, { fetch, signal } = {}) {
  let file;
  try { file = await downloadMedia(link, { ...(fetch ? { fetch } : {}), signal, what: `the ${kind}`, noPage: true }); }
  catch {
    throwIfAborted(signal);
    return null;
  }
  const fits = (type) => type.startsWith(kind + "/") || (kind === "audio" && type.startsWith("video/")); // a recording may be both
  const declared = mediaTypeOf(file.response), found = sniffMime(file.bytes);
  const type = [declared, found].find(fits) ?? (declared ? null : USUAL_TYPE[kind]);
  return type && bytesToDataUrl(file.bytes, type);
}

/** Does this data: URL hold an SVG? Only its start is decoded. A link says no: nobody knows yet what it leads to. */
export function isSvgUrl(value) {
  if (!isDataUrl(value)) return false;
  const start = value.indexOf(",") + 1, base64 = /;base64[;,]/i.test(value.slice(0, start));
  try { return sniffMime(dataUrlBytes(base64 ? value.slice(0, start + SVG_HEAD / 3 * 4) : value).bytes) === "image/svg+xml"; }
  catch { return false; }
}

/**
 * GET a file whose link would have done, had it told more or had the provider been able to open it. Then a public
 * link must not lead into the user's own network, so its redirects are followed here. A browser does not say where
 * one leads.
 */
async function getOutside(fetchFn, url, init) {
  if (!isNode() || isLocalLink(url)) return fetchFn(url, init);
  for (let from = url, hop = 1; ; hop++) {
    const response = await fetchFn(from, { ...init, redirect: "manual" });
    const target = redirectTarget(response, from);
    if (!target) return response;
    await discard(response);
    if (isLocalLink(target.href)) throw new NanoodleError(`${redactUrl(url)} leads to an address on your own computer or network, which was not opened`, { code: "download" });
    if (hop === MAX_HOPS) throw new NanoodleError(`${redactUrl(url)} redirected the request ${MAX_HOPS} times`, { code: "download" });
    from = target.href;
  }
}

/**
 * Internal hosted-media GET, without credentials. A busy host, a lost connection or a cut-off body
 * is tried again from scratch. Errors have code "download" and stay redacted even when fetch puts a
 * signed URL in its exception. More than `maxBytes` is refused as soon as it is known. After `enough`
 * bytes the rest is left. `stayOut`: see getOutside.
 */
export async function downloadMedia(url, { fetch: fetchFn = globalThis.fetch, signal, what = "media", maxBytes, enough, idleMs, noPage = false, json = false, stayOut = false } = {}) {
  if (typeof fetchFn !== "function") throw new NanoodleError("can't download media: no fetch available", { code: "download" });
  try {
    return await retryGet(() => download(async (get) => {
      const init = { signal: get.signal, ...get.options };
      const r = await (stayOut ? getOutside(fetchFn, url, init) : fetchFn(url, init));
      if (!r.ok) {
        throw new NanoodleError(`couldn't download ${what} (${r.status}): ${redactUrl(url)}`, { code: "download", status: r.status });
      }
      if (maxBytes && Number(r.headers?.get?.("content-length")) > maxBytes) {
        await discard(r);
        throw tooLarge(what, maxBytes);
      }
      const bytes = await get.read(r, (total) => {
        if (total > maxBytes) throw tooLarge(what, maxBytes);
        return total >= enough;
      });
      // For a file that goes into a request: a page is what a server sends when it has no file to give.
      if (noPage && isNoFile(bytes, mediaTypeOf(r), json)) {
        throw new NanoodleError(`couldn't download ${what}: ${redactUrl(url)} answered with ${bytes.length ? "a page or message" : "nothing"} instead of a file`, { code: "download" });
      }
      return { bytes, response: r };
    }, { fetch: fetchFn, signal, what: `${what} from ${redactUrl(url)}`, idleMs }), signal);
  } catch (e) {
    throwIfAborted(signal);
    if (e?.code === "download") throw Object.assign(e, { url: String(url) });
    if (e instanceof NanoodleError || e?.name === "AbortError" || e?.code === "aborted") throw e;
    throw new NanoodleError(`couldn't download ${what}: ${redactUrl(url)}`, { code: "download", url: String(url) });
  }
}

const tooLarge = (what, maxBytes) =>
  new NanoodleError(`${what} exceeds ${Math.round(maxBytes / 1024 / 1024)} MiB`, { code: "media-failed", tooLarge: true });

/** The bytes behind a media value: a data: URL, a web link (fetched without credentials) or a MediaRef. */
export async function mediaBytes(value, { fetch, signal, what = "media", maxBytes, stayOut } = {}) {
  const url = value?.url ?? value;
  if (url == null || url === "") throw new NanoodleError("no media input", { code: "missing-input" });
  if (isDataUrl(url)) {
    if (maxBytes && url.length > maxBytes * 3 + 256) throw tooLarge(what, maxBytes);
    const { bytes } = dataUrlBytes(url);
    if (maxBytes && bytes.length > maxBytes) throw tooLarge(what, maxBytes);
    return bytes;
  }
  if (typeof url !== "string" || !/^https?:/i.test(url)) {
    throw new NanoodleError(`${what} must be a data: or http(s) URL`, { code: "invalid-input" });
  }
  return (await downloadMedia(url, { ...(fetch ? { fetch } : {}), signal, what, maxBytes, stayOut })).bytes;
}

/**
 * A media output value: a data: or https URL plus lazy byte access.
 * String-coerces to the URL so it drops into templates / JSON naturally.
 *
 * `.save(path)` is Node-only (dynamic `node:fs`); browsers should use `.bytes()` + download.
 */
export class MediaRef {
  /**
   * @param {string} url data: or http(s) URL
   * @param {{ mime?: string, fetch?: typeof fetch }} [opts]
   */
  constructor(url, opts = {}) {
    this.url = url;
    this._mime = opts.mime || null;
    this._fetch = opts.fetch || globalThis.fetch;
    if (!this._mime && isDataUrl(url)) {
      const head = url.slice(5, url.indexOf(","));
      this._mime = head.split(";")[0] || null;
    }
  }

  get mime() { return this._mime; }

  toString() { return this.url; }
  toJSON() { return this.url; }

  /** Read the raw media bytes, optionally cancelling the download with a signal. */
  async bytes({ signal } = {}) {
    signal?.throwIfAborted();
    let bytes;
    if (isDataUrl(this.url)) bytes = dataUrlBytes(this.url).bytes;
    else {
      const downloaded = await downloadMedia(this.url, { fetch: this._fetch, signal });
      bytes = downloaded.bytes;
      if (!this._mime) {
        const r = downloaded.response;
        const ct = r.headers && r.headers.get && r.headers.get("content-type");
        if (ct) this._mime = ct.split(";")[0].trim();
      }
    }
    this._mime = fileType(this._mime, bytes, this.url);
    return bytes;
  }

  /** Write bytes (Node only); append a media extension if absent, and return the saved path. */
  async save(path) {
    const { writeFile } = await import("node:fs/promises");
    const { extname } = await import("node:path");
    const bytes = await this.bytes();
    if (typeof path === "string" && !extname(path)) path += "." + extForMime(this.mime);
    await writeFile(path, bytes);
    return path;
  }
}

/**
 * Read a local file as a media input value: `{ data, mime }` (Node only).
 * MIME comes from the extension, else magic-byte sniffing.
 */
export async function mediaFromFile(path, mime) {
  const { readFile } = await import("node:fs/promises");
  const { extname } = await import("node:path");
  const data = await readFile(path);
  const u8 = new Uint8Array(data);
  // A name such as photo.txt says nothing about a picture. The caller wants media, so look inside.
  const named = mimeFromExt(extname(path));
  return { data: u8, mime: mime || (MEDIA_TYPE.test(named) ? named : sniffMime(u8)) };
}

const TOO_LARGE = {
  model: (length) => `this 3D file is too large to send (${(length * 0.75 / 1048576).toFixed(1)} MB, and about 3 MB fits) — use a smaller file, or give the 3D input a public link to it`,
  video: () => "this video is too large to send (~4 MB limit of one request) — use a shorter or smaller clip, or a public link to it",
  audio: () => "this audio is too large to send (~4 MB limit of one request) — shorten it with a Trim audio step, or use a public link to it",
  image: () => "these pictures are too large to send (~4 MB limit of one request) — use fewer or smaller pictures",
  file: () => "this file is too large to send (~4 MB limit of one request) — use a smaller one",
  text: () => "request body is too large (~4 MB max) — shorten the text",
};

/**
 * The error for a request over the limit, named after what fills most of it.
 * @param {{ model?: number, video?: number, audio?: number, image?: number, file?: number, text?: number }} sizes characters.
 *   A 3D file always gives the name, because the pictures beside it are made to fit.
 */
export function requestTooLarge(sizes, cause) {
  const kind = sizes.model > 0 ? "model" : Object.keys(TOO_LARGE).reduce((most, k) => ((sizes[k] ?? 0) > (sizes[most] ?? 0) ? k : most), "text");
  return new NanoodleError(TOO_LARGE[kind](sizes[kind]), { code: "body-too-large", ...(cause ? { cause } : {}) });
}

const kindOf = (dataUrl) => /^data:(model|video|audio|image)\//i.exec(dataUrl)?.[1].toLowerCase() ?? "file";

/** How many characters of each kind of file a JSON body holds, for requestTooLarge. */
export function inlineSizes(body) {
  const sizes = {};
  const add = (kind, length) => { sizes[kind] = (sizes[kind] ?? 0) + length; };
  for (const [part, model] of body.matchAll(/("model_url":)?"data:[^"]*/g)) add(model ? "model" : kindOf(part.slice(1)), part.length);
  for (const [part] of body.matchAll(/"input_audio":\{"data":"[^"]*/g)) add("audio", part.length);
  return sizes;
}

/**
 * Refuse a data: URL that exceeds NanoGPT's inline body cap.
 * Used at network send sites and when coercing inputs for graphs that call NanoGPT.
 * Local-only graphs (resize/combine/vframes/…) skip this — they never POST media.
 */
export function assertInlineMediaSize(url, what = "media") {
  if (isDataUrl(url) && url.length > MEDIA_INLINE_MAX) {
    const { message, code } = requestTooLarge({ [kindOf(url)]: url.length });
    throw new NanoodleError(`${what}: ${message}`, { code });
  }
}

/**
 * Coerce a user-supplied media input into a URL string (data: or http(s)).
 * Accepts: data:/https URL strings, MediaRef, Uint8Array/Buffer, { data, mime }.
 *
 * @param {*} value
 * @param {string} what label for errors
 * @param {{ enforceInlineMax?: boolean }} [opts] when true (default), refuse data: URLs
 *   over MEDIA_INLINE_MAX. Pass false for local-only workflows that never hit NanoGPT.
 */
export function coerceMediaInput(value, what, opts = {}) {
  const enforceInlineMax = opts.enforceInlineMax !== false;
  let url;
  if (value instanceof MediaRef) url = value.url;
  else if (typeof value === "string") {
    if (/^data:/i.test(value) || /^https?:/i.test(value)) url = value;
    else {
      throw new NanoodleError(
        what + ": expected a data: URL, an http(s) URL, bytes, or mediaFromFile(path) — got a plain string. " +
        "For a local file use mediaFromFile(\"" + value.slice(0, 60) + "\").", { code: "invalid-input" });
    }
  } else if (value instanceof Uint8Array) url = bytesToDataUrl(value);
  else if (typeof Buffer !== "undefined" && Buffer.isBuffer && Buffer.isBuffer(value)) {
    url = bytesToDataUrl(new Uint8Array(value));
  } else if (value && typeof value === "object" && value.data != null) {
    const data = typeof value.data === "string"
      ? base64ToBytes(value.data)
      : new Uint8Array(value.data);
    url = bytesToDataUrl(data, value.mime);
  } else {
    throw new NanoodleError(what + ": unsupported media value (" + typeof value + ")", { code: "invalid-input" });
  }
  if (enforceInlineMax) assertInlineMediaSize(url, what);
  return url;
}
