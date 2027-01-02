/**
 * Env-adaptive zlib: node:zlib in Node (dynamic import, cached), Compression/
 * DecompressionStream in the browser. Everything is async because browsers have
 * no synchronous form — callers (PNG codec, share links) are async paths anyway.
 */

let _zlib; // undefined = untried, null = unavailable (browser)
async function nodeZlib() {
  // Browsers report a policy violation even when a blocked import is caught.
  if (typeof process === "undefined" || !process?.versions?.node || process.browser) return null;
  if (_zlib === undefined) {
    try { _zlib = await import("node:zlib"); } catch { _zlib = null; }
  }
  return _zlib;
}

// The PNG decoder already has the bytes. Skip the asynchronous Blob read
// for each pose of an animation, where WebKit can stall during playback.
// Snapshot the input before returning and feed the codec in bounded chunks.
function byteStream(bytes) {
  const data = ArrayBuffer.isView(bytes)
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice()
    : new Uint8Array(bytes).slice();
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset < data.length) {
        const part = data.subarray(offset, offset + 65536);
        offset += part.length;
        controller.enqueue(part);
      }
      if (offset === data.length) controller.close();
    },
  });
}

async function pipeThrough(bytes, stream, maxOutputLength) {
  const out = byteStream(bytes).pipeThrough(stream);
  if (maxOutputLength === undefined) return new Uint8Array(await new Response(out).arrayBuffer());
  const reader = out.getReader();
  const data = new Uint8Array(maxOutputLength);
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return data.subarray(0, size);
      if (value.length > data.length-size) {
        await reader.cancel();
        throw new Error("Decompressed data exceeds the declared image size");
      }
      data.set(value, size);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

/** Large data goes to zlib's worker threads, so that other steps keep running. Small data is faster in place. */
async function nodeRun(z, method, bytes, options, size) {
  const out = size < 256 * 1024 ? z[method + "Sync"](bytes, options)
    : await new Promise((resolve, reject) => z[method](bytes, options, (e, data) => (e ? reject(e) : resolve(data))));
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

export async function inflate(bytes, maxOutputLength) {
  const z = await nodeZlib();
  if (z) return nodeRun(z, "inflate", bytes, { maxOutputLength }, maxOutputLength ?? bytes.length);
  return streamZlib.inflate(bytes, maxOutputLength);
}

export async function deflate(bytes, { level = 9 } = {}) {
  const z = await nodeZlib();
  if (z) return nodeRun(z, "deflate", bytes, { level }, bytes.length);
  return streamZlib.deflate(bytes); // level is a Node-only hint
}

/** The packed bytes of a file in a ZIP archive. */
export async function inflateRaw(bytes, maxOutputLength) {
  const z = await nodeZlib();
  if (z) return nodeRun(z, "inflateRaw", bytes, { maxOutputLength }, maxOutputLength ?? bytes.length);
  return streamZlib.inflateRaw(bytes, maxOutputLength);
}

export async function gunzip(bytes) {
  const z = await nodeZlib();
  if (z) return new Uint8Array(z.gunzipSync(bytes));
  return streamZlib.gunzip(bytes);
}

/** Offset of the deflate body inside a gzip member, or -1 when the header is not gzip. */
function gzipBodyStart(b) {
  if (b.length < 11 || b[0] !== 0x1f || b[1] !== 0x8b || b[2] !== 8) return -1;
  const flg = b[3];
  let i = 10;
  if (flg & 4) { if (i + 2 > b.length) return -1; i += 2 + (b[i] | (b[i + 1] << 8)); } // FEXTRA
  if (flg & 8) { while (i < b.length && b[i] !== 0) i++; i++; }                        // FNAME
  if (flg & 16) { while (i < b.length && b[i] !== 0) i++; i++; }                       // FCOMMENT
  if (flg & 2) i += 2;                                                                 // FHCRC
  return i < b.length ? i : -1;
}

async function streamInflateRawPartial(body) {
  const chunks = [];
  try {
    const reader = byteStream(body).pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    } catch { /* keep whatever decompressed before the stream errored */ }
  } catch { return null; }
  let len = 0;
  for (const c of chunks) len += c.length;
  if (!len) return null;
  const out = new Uint8Array(len);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/**
 * Best-effort gunzip for damaged members: inflates the raw deflate body and
 * ignores the CRC32/ISIZE trailer entirely, returning partial output on
 * truncation. null when nothing decompressible remains.
 */
export async function gunzipLax(bytes) {
  const start = gzipBodyStart(bytes);
  if (start < 0) return null;
  // The 8-byte trailer is junk to a raw-deflate decoder; dropping it up front
  // keeps strict stream implementations from erroring on trailing garbage.
  // (When the payload is truncated mid-body this trims real data — the
  // partial-output paths below still salvage everything before the cut.)
  const body = bytes.subarray(start, Math.max(start + 1, bytes.length - 8));
  const z = await nodeZlib();
  if (z) {
    try { return new Uint8Array(z.inflateRawSync(body, { finishFlush: z.constants.Z_SYNC_FLUSH })); }
    catch { return null; }
  }
  return streamInflateRawPartial(body);
}

// The browser implementations, exported so tests can exercise them in Node
// (which also ships Compression/DecompressionStream) without hiding node:zlib.
export const streamZlib = {
  inflate: (b, limit) => pipeThrough(b, new DecompressionStream("deflate"), limit),
  inflateRaw: (b, limit) => pipeThrough(b, new DecompressionStream("deflate-raw"), limit),
  deflate: (b) => pipeThrough(b, new CompressionStream("deflate")),
  gunzip: (b) => pipeThrough(b, new DecompressionStream("gzip")),
  gunzipLax: (b) => {
    const start = gzipBodyStart(b);
    return start < 0 ? Promise.resolve(null) : streamInflateRawPartial(b.subarray(start, Math.max(start + 1, b.length - 8)));
  },
};

const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  return c;
});

export function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC32_TABLE[(c ^ buf[i]) & 0xff];
  return (~c) >>> 0;
}

export function catBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
