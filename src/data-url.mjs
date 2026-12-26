/** Files as text: base64 and data: URLs. Runs in Node and in a page, and needs neither. */
import { NanoodleError } from "./errors.mjs";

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

/** A data: URL, in any letter case. */
export function isDataUrl(value) {
  return typeof value === "string" && /^data:/i.test(value);
}

/** Is this text a file in an address, and not words such as "Data: 7, roughly"? */
export const holdsFile = (text) => /^data:[^\s,;]*(?:;[^,]*)?,/i.test(text);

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

/** Decode a data: URL into { bytes, mime }. */
export function dataUrlBytes(url) {
  const comma = url.indexOf(",");
  if (!isDataUrl(url) || comma < 0) throw new NanoodleError("not a data: URL", { code: "invalid-input" });
  const head = url.slice(5, comma);
  const mime = (head.split(";")[0] || "application/octet-stream") || "application/octet-stream";
  const body = url.slice(comma + 1);
  if (/;base64$/i.test(head) || /;base64;/i.test(head + ";")) {
    const bytes = base64ToBytes(body);
    if (!bytes.length && body.trim()) throw new NanoodleError("this file is damaged: its base64 text cannot be read", { code: "invalid-input" });
    return { bytes, mime };
  }
  return { bytes: percentBytes(body), mime };
}
