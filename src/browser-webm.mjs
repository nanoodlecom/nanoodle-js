// Short, opaque WebM clips with one VP8 or VP9 video track. Read just the
// packet boundaries and timestamps. WebCodecs owns all video decoding.
// https://www.webmproject.org/docs/container/
function unsupported() { throw new Error("Unsupported WebM for frame selection"); }

export function webmTrack(bytes) {
  if (bytes.length > 64 * 1024 * 1024) unsupported();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const root = { start:0, end:bytes.length };
  let budget = 50000;

  // EBML IDs retain their marker bit. Sizes and track numbers omit it.
  function vint(pos, end, id = false) {
    const length = Math.clz32(bytes[pos]) - 23;
    if (length > (id ? 4 : 8) || pos + length > end) unsupported();
    const mask = 0x80 >> (length - 1);
    let value = id ? bytes[pos] : bytes[pos] - mask;
    let unknown = !id && value === mask - 1;
    for (let i = 1; i < length; i++) {
      value = value * 256 + bytes[pos+i];
      unknown = unknown && bytes[pos+i] === 255;
    }
    if (!unknown && !Number.isSafeInteger(value)) unsupported();
    return [unknown ? -1 : value, pos + length];
  }
  function* children(parent) {
    if (!parent) unsupported();
    for (let pos = parent.start; pos < parent.end;) {
      if (--budget < 0) unsupported();
      const [id, size] = vint(pos, parent.end, true);
      const [length, start] = vint(size, parent.end);
      // A streaming Segment can use an unknown size. Other structures must
      // fit completely inside their enclosing element.
      const end = length < 0 && id === 0x18538067 ? parent.end : start + length;
      if (end < start || end > parent.end) unsupported();
      yield { id, start, end };
      pos = end;
    }
  }
  function uint(field) {
    if (!field) unsupported();
    const { start, end } = field;
    if (end - start > 8) unsupported();
    let value = 0;
    for (let i = start; i < end; i++) value = value * 256 + bytes[i];
    if (!Number.isSafeInteger(value)) unsupported();
    return value;
  }
  function text(field) {
    if (!field) unsupported();
    const { start, end } = field;
    if (end - start > 16) unsupported();
    return String.fromCharCode(...bytes.subarray(start, end));
  }

  let segment, webm = false;
  for (const node of children(root)) {
    if (node.id === 0x1a45dfa3) {
      for (const field of children(node)) if (field.id === 0x4282) webm = text(field) === "webm";
    } else if (node.id === 0x18538067) {
      if (segment) unsupported();
      segment = node;
    }
  }
  if (!webm || !segment) unsupported();

  let scale = 1_000_000, duration, video, width, height, codec, defaultNs, sound = false;
  const clusters = [];
  for (const node of children(segment)) {
    if (node.id === 0x1549a966) { // Info
      for (const field of children(node)) {
        if (field.id === 0x2ad7b1) scale = uint(field);
        if (field.id === 0x4489) {
          const size = field.end - field.start;
          if (size !== 4 && size !== 8) unsupported();
          duration = size === 4 ? view.getFloat32(field.start) : view.getFloat64(field.start);
        }
      }
    }
    if (node.id === 0x1654ae6b) { // Tracks
      for (const entry of children(node)) {
        if (entry.id !== 0xae) continue;
        const fields = new Map([...children(entry)].map(field => [field.id, field]));
        const type = uint(fields.get(0x83));
        if (type === 2) sound = true;
        if (type !== 1) continue;
        if (video || fields.has(0x6d80) || fields.has(0x23314f)) unsupported();
        video = uint(fields.get(0xd7));
        const name = text(fields.get(0x86));
        codec = name === "V_VP8" ? "vp8" : name === "V_VP9" ? "vp09.00.10.08" : null;
        if (fields.has(0x23e383)) defaultNs = uint(fields.get(0x23e383));
        const picture = new Map([...children(fields.get(0xe0))].map(field => [field.id, field]));
        width = uint(picture.get(0xb0));
        height = uint(picture.get(0xba));
        // Leave alpha, cropping, projection and non-square pixels to the player.
        if ([0x53c0, 0x54aa, 0x54bb, 0x54cc, 0x54dd, 0x7670].some(id => picture.has(id)) ||
            (picture.has(0x54b0) && uint(picture.get(0x54b0)) !== width) ||
            (picture.has(0x54ba) && uint(picture.get(0x54ba)) !== height)) unsupported();
      }
    }
    if (node.id === 0x1f43b675) clusters.push(node);
  }
  if (!scale || !video || !codec || !width || !height || width * height > 1920 * 1080) unsupported();

  // Accept a single visible, unlaced picture in each video SimpleBlock.
  // WebM timestamps are relative to the cluster, in units of scale ns.
  const samples = [];
  for (const cluster of clusters) {
    let base;
    for (const block of children(cluster)) {
      if (block.id === 0xe7) base = uint(block);
      if (block.id === 0xa0) unsupported(); // BlockGroup may have extra data
      if (block.id !== 0xa3) continue;
      const [track, pos] = vint(block.start, block.end);
      if (track !== video) continue;
      if (base == null || pos + 3 >= block.end || samples.length >= 3600) unsupported();
      const flags = bytes[pos + 2], sync = !!(flags & 0x80);
      const timestamp = Math.round((base + view.getInt16(pos)) * scale / 1000);
      if ((flags & 0x7e) || timestamp < 0 || timestamp >= 60_000_000 ||
          (samples.length ? timestamp <= samples.at(-1).timestamp : !sync)) unsupported();
      samples.push({ timestamp, offset:pos+3, size:block.end-pos-3, sync });
    }
  }
  const last = samples.at(-1);
  if (!last) unsupported();
  const end = duration == null ? last.timestamp + Math.round(defaultNs / 1000) : Math.round(duration * scale / 1000);
  if (!(end > last.timestamp && end <= 60_000_000)) unsupported();
  // Use the same presentation timeline as the MP4 frame picker. These
  // blocks are already in display order and their times are microseconds.
  for (const [i, sample] of samples.entries()) {
    sample.dur = (samples[i+1]?.timestamp ?? end) - sample.timestamp;
  }
  return { width, height, sound, samples, timescale:1_000_000, editStart:0, editEnd:end,
    webmConfig:{ codec, codedWidth:width, codedHeight:height } };
}
