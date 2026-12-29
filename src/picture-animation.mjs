/** Timing from the original file. A provider may only accept a still PNG.
 * Step over the compressed pixels without decoding them or reading comments. */
const tag = (bytes, at, n) => String.fromCharCode(...bytes.subarray(at, at + n));

function gif(bytes, view) {
  const durations = [];
  const palette = (flags) => flags & 128 ? 6 << (flags & 7) : 0;
  let at = 13 + palette(bytes[10]), frames = 0, plays = 1, delay = 0, ticks = 0;
  while (at < bytes.length) {
    const kind = bytes[at++];
    if (kind === 0x3b) return frames > 1 ? { format: "GIF", frames, plays, durations, seconds: ticks / 100 } : null;
    if (kind === 0x2c) { // image descriptor, optional local palette, LZW code size
      at += 10 + palette(bytes[at + 8]);
      frames++;
      ticks += delay;
      if (frames <= 256) durations.push(delay / 100);
      delay = 0;
    } else if (kind === 0x21) {
      const type = bytes[at++];
      if (at >= bytes.length || at + bytes[at] >= bytes.length) return null;
      if (type === 0xf9 && bytes[at] === 4) delay = view.getUint16(at + 2, true);
      if (type === 0xff && at + 16 < bytes.length && bytes[at] === 11 && ["NETSCAPE2.0", "ANIMEXTS1.0"].includes(tag(bytes, at + 1, 11)) &&
          bytes[at + 12] === 3 && bytes[at + 13] === 1) {
        const repeats = view.getUint16(at + 14, true);
        plays = repeats ? repeats + 1 : 0;
      }
    } else return null;
    // Both an image and an extension end with a zero-sized sub-block.
    while (bytes[at]) at += bytes[at] + 1;
    at++;
  }
  return null;
}

function webp(bytes, view) {
  const durations = [];
  const end = view.getUint32(4, true) + 8;
  if (end > bytes.length) return null;
  let at = 12, frames = 0, plays, ms = 0;
  while (at + 8 <= end) {
    const kind = tag(bytes, at, 4), size = view.getUint32(at + 4, true);
    at += 8;
    if (at + size > end) return null;
    if (kind === "ANIM" && size === 6) plays = view.getUint16(at + 4, true);
    if (kind === "ANMF") {
      if (size < 16 || plays === undefined) return null;
      frames++;
      const delay = view.getUint16(at + 12, true) + bytes[at + 14] * 65536;
      ms += delay;
      if (frames <= 256) durations.push(delay / 1000);
    }
    at += size + (size & 1);
  }
  return at === end && frames > 1 ? { format: "WebP", frames, plays, durations, seconds: ms / 1000 } : null;
}

export function pictureAnimation(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (["GIF89a", "GIF87a"].includes(tag(bytes, 0, 6))) return gif(bytes, view);
  if (tag(bytes, 0, 4) === "RIFF" && tag(bytes, 8, 4) === "WEBP") return webp(bytes, view);
  return null;
}
