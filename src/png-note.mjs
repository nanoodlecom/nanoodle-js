/** Text kept inside a PNG file, in an iTXt chunk. Programs that do not know it leave it alone or drop it. */
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const isPng = (bytes) => SIGNATURE.every((b, i) => bytes[i] === b);

let table;
function crc(bytes) {
  table ??= Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
  let c = 0xffffffff;
  for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function* chunks(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 12 <= bytes.length;) {
    const size = view.getUint32(at), end = at + 12 + size;
    if (end > bytes.length) return;
    yield { type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)), data: bytes.subarray(at + 8, at + 8 + size), at, end };
    at = end;
  }
}

/** The PNG with the note in it, in place of an older one under the same key. */
export function writeNote(bytes, key, text) {
  if (!isPng(bytes)) throw new Error("Not a PNG file.");
  const enc = new TextEncoder(), body = enc.encode(key + "\0\0\0\0\0" + text), chunk = new Uint8Array(12 + body.length), view = new DataView(chunk.buffer);
  view.setUint32(0, body.length); chunk.set(enc.encode("iTXt"), 4); chunk.set(body, 8);
  view.setUint32(8 + body.length, crc(chunk.subarray(4, 8 + body.length)));
  const kept = [bytes.subarray(0, 8)];
  for (const c of chunks(bytes)) {
    if (c.type === "IEND") kept.push(chunk);
    if (!(c.type === "iTXt" && noteOf(c.data, key) !== null)) kept.push(bytes.subarray(c.at, c.end));
  }
  const out = new Uint8Array(kept.reduce((n, k) => n + k.length, 0));
  let at = 0;
  for (const k of kept) { out.set(k, at); at += k.length; }
  return out;
}

function noteOf(data, key) {
  const head = new TextEncoder().encode(key + "\0\0\0\0\0");
  return head.every((b, i) => data[i] === b) ? new TextDecoder().decode(data.subarray(head.length)) : null;
}

/** The text under this key, or null. */
export function readNote(bytes, key) {
  if (!isPng(bytes)) return null;
  for (const c of chunks(bytes)) if (c.type === "iTXt") { const text = noteOf(c.data, key); if (text !== null) return text; }
  return null;
}

/** What a game can use from a PNG. The drawing program and the files it
 * carries need never leave with a picture, even when no thumbnail is made.
 * Keep image data (including animation) byte for byte. */
export function pngReference(bytes) {
  if (!isPng(bytes)) return null;
  let start = 0, length = 0, layout, frames, plays, seconds = 0;
  const parts = [], durations = [];
  for (const { type, data, at, end } of chunks(bytes)) {
    if (type === "acTL" && data.length === 8) {
      const view = new DataView(data.buffer, data.byteOffset, data.length);
      frames = view.getUint32(0);
      plays = view.getUint32(4);
    }
    if (type === "fcTL" && data.length === 26) {
      const view = new DataView(data.buffer, data.byteOffset, data.length);
      const delay = view.getUint16(20) / (view.getUint16(22) || 100);
      seconds += delay;
      if (durations.length < 256) durations.push(+delay.toFixed(6));
    }
    if (type === "iTXt" && data.length < 16384) layout ??= noteOf(data, "nanoodle.sheet");
    if (type === "iTXt" || type === "zTXt" || type === "tEXt") {
      parts.push(bytes.subarray(start, at));
      length += at - start;
      start = end;
    }
  }
  if (parts.length) {
    parts.push(bytes.subarray(start));
    bytes = new Uint8Array(length + bytes.length - start);
    let pos = 0;
    for (const part of parts) { bytes.set(part, pos); pos += part.length; }
  }
  return { bytes, layout, frames, plays, seconds, durations };
}
