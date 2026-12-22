// Camera orientation is tag 0x0112 in TIFF IFD0 (a single SHORT). An invalid
// optional metadata block leaves the decoded image in its stored orientation.
// Returns where the value is stored and what it says, or null.
function orientationTag(view, start, end) {
  if (end - start < 8) return null;
  const order = view.getUint16(start);
  if (order !== 0x4949 && order !== 0x4d4d) return null;
  const little = order === 0x4949;
  if (view.getUint16(start + 2, little) !== 42) return null;
  const ifd = view.getUint32(start + 4, little);
  if (ifd < 8 || start + ifd + 2 > end) return null;
  const count = view.getUint16(start + ifd, little);
  if (start + ifd + 2 + count * 12 > end) return null;
  for (let i = 0, p = start + ifd + 2; i < count; i++, p += 12) {
    if (view.getUint16(p, little) !== 0x0112) continue;
    if (view.getUint16(p + 2, little) !== 3 || view.getUint32(p + 4, little) !== 1) return null;
    const value = view.getUint16(p + 8, little);
    return value >= 1 && value <= 8 ? { value, at: p + 8, little } : null;
  }
  return null;
}

export function pngOrientation(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let p = 8; p + 12 <= bytes.length; ) {
    const size = view.getUint32(p);
    if (p + size + 12 > bytes.length) break;
    const tag = view.getUint32(p + 4);
    if (tag === 0x65584966) return orientationTag(view, p + 8, p + 8 + size)?.value ?? 1; // eXIf
    if (tag === 0x49454e44) break;
    p += size + 12;
  }
  return 1;
}

/**
 * Split a JPEG's orientation from its picture: { tag, bytes }, where the bytes say "as stored". A
 * program that reads them then neither turns the picture itself nor copies the tag to its output,
 * which ffmpeg versions do differently.
 */
export function takeJpegOrientation(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Segments before the picture data: FF, marker, big-endian size that counts itself.
  for (let p = 2; p + 4 <= bytes.length && bytes[p] === 0xff && bytes[p + 1] !== 0xda; ) {
    if (bytes[p + 1] === 0xff) { p++; continue; } // padding
    const end = Math.min(bytes.length, p + 2 + view.getUint16(p + 2));
    const isExif = bytes[p + 1] === 0xe1 && p + 10 <= end && view.getUint32(p + 4) === 0x45786966 && view.getUint16(p + 8) === 0;
    const found = isExif ? orientationTag(view, p + 10, end) : null;
    if (found) {
      const plain = bytes.slice();
      new DataView(plain.buffer).setUint16(found.at, 1, found.little);
      return { tag: found.value, bytes: plain };
    }
    if (end <= p + 2) break;
    p = end;
  }
  return { tag: 1, bytes };
}

export function orientImage(image, tag) {
  if (tag === 1) return image;
  const { width: w, height: h, data } = image;
  const transpose = tag >= 5;
  const width = transpose ? h : w,
    height = transpose ? w : h;
  const output = new Uint8ClampedArray(data.length);
  const to = new Uint32Array(output.buffer);
  const from = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
  // Destination position of source (0,0) and the increments for source x/y.
  // Multiplying the row count by dy places each source row in its destination.
  const steps = [
    null,
    null,
    [w - 1, -1, w],
    [w * h - 1, -1, -w],
    [(h - 1) * w, 1, -w],
    [0, h, 1],
    [h - 1, h, -1],
    [w * h - 1, -h, -1],
    [(w - 1) * h, -h, 1],
  ];
  const [origin, dx, dy] = steps[tag];
  let pos = 0;
  for (let y = 0; y < h; y++) {
    let dst = origin + y * dy;
    for (let x = 0; x < w; x++, dst += dx) to[dst] = from[pos++];
  }
  return { width, height, data: output };
}
