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

/** Decode a data: URL into { bytes, mime }. */
export function dataUrlBytes(url) {
  const comma = url.indexOf(",");
  if (!isDataUrl(url) || comma < 0) throw new NanoodleError("not a data: URL", { code: "invalid-input" });
  const head = url.slice(5, comma);
  const mime = (head.split(";")[0] || "application/octet-stream") || "application/octet-stream";
  const body = url.slice(comma + 1);
  if (/;base64$/i.test(head) || /;base64;/i.test(head + ";")) return { bytes: base64ToBytes(body), mime };
  try {
    return { bytes: new TextEncoder().encode(decodeURIComponent(body)), mime };
  } catch (e) {
    throw new NanoodleError("a data: URL has a broken percent escape", { code: "invalid-input", cause: e });
  }
}
