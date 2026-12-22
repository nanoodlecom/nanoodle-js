/**
 * Local media ops that the browser runs with canvas / Web Audio / MediaRecorder / MP4CAT.
 *
 * Strategy (mirrors nanoodle/ play.html + index.html):
 *   1. Pure-JS path first — same algorithms the app uses when it can avoid re-encode
 *      (MP4CAT remux for matching mp4s, PCM-WAV trim, PNG canvas-equivalent resize).
 *   2. ffmpeg/ffprobe on PATH when pure JS can't handle the format (mismatched combine,
 *      JPEG resize, video frame grab, soundtrack mux, non-WAV audio, …). Soft dependency
 *      — not an npm package.
 *
 * Eventually the pure path is meant to cover everything the browser does and replace the
 * ffmpeg "custom executor" path; until then ffmpeg remains the heavy fallback.
 *
 * Outputs are data: URLs so they plug into the existing MediaRef / network-inline pipeline.
 */
import { deflate } from "./zlib.mjs";
import { decodePngPixels } from "./png-decoder.mjs";
import { NanoodleError } from "./errors.mjs";
import { abortReason, throwIfAborted } from "./deadline.mjs";
import { MAX_FRAMES } from "./graph.mjs";
import { bytesToDataUrl, dataUrlBytes, downloadMedia, sniffMime, MEDIA_INLINE_MAX } from "./media.mjs";
import { MP4CAT } from "./mp4cat.mjs";

/** Refuse pure PNG decode above this edge (memory guard; canvas-class bound). */
const MAX_IMAGE_DIM = 8192;
/** Refuse pure WAV decode above this many interleaved samples (~17 min mono @ 48 kHz). */
const MAX_WAV_SAMPLES = 50_000_000;
const PROC_STDOUT_MAX = 32 * 1024 * 1024;

/* ---------- process helpers ------------------------------------------------ */

// The ffmpeg fallback needs Node builtins; they load lazily so this module
// imports cleanly in a browser, where only the pure-JS paths ever run.
let spawn, mkdtemp, readFile, writeFile, rm, tmpdir, join;
async function ensureNodeDeps() {
  if (spawn) return;
  const [cp, fsp, os, path] = await Promise.all([
    import("node:child_process"),
    import("node:fs/promises"),
    import("node:os"),
    import("node:path"),
  ]);
  spawn = cp.spawn;
  mkdtemp = fsp.mkdtemp; readFile = fsp.readFile; writeFile = fsp.writeFile; rm = fsp.rm;
  tmpdir = os.tmpdir; join = path.join;
}

export { throwIfAborted };

async function runProc(bin, args, { timeoutMs = 120000, signal } = {}) {
  await ensureNodeDeps();
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = Buffer.alloc(0), stderr = Buffer.alloc(0);
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(to);
      if (signal) signal.removeEventListener("abort", onAbort);
      fn();
    };
    const to = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() => reject(new NanoodleError(`${bin} timed out after ${timeoutMs}ms`, { code: "timeout" })));
    }, timeoutMs);
    const onAbort = () => {
      child.kill("SIGKILL");
      finish(() => reject(abortReason(signal)));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (d) => {
      if (stdout.length < PROC_STDOUT_MAX) {
        stdout = Buffer.concat([stdout, d.length + stdout.length > PROC_STDOUT_MAX
          ? d.subarray(0, PROC_STDOUT_MAX - stdout.length) : d]);
      }
    });
    child.stderr.on("data", (d) => {
      // keep a trailing window for error messages
      stderr = Buffer.concat([stderr, d]);
      if (stderr.length > 64 * 1024) stderr = stderr.subarray(stderr.length - 64 * 1024);
    });
    child.on("error", (e) => {
      if (e && e.code === "ENOENT") {
        finish(() => reject(missingToolError(bin)));
      } else finish(() => reject(e));
    });
    child.on("close", (code) => {
      if (code === 0) finish(() => resolve({ stdout, stderr: stderr.toString("utf8") }));
      else finish(() => reject(new NanoodleError(
        `${bin} failed (exit ${code}): ${(stderr.toString("utf8") || "").trim().slice(-400) || "no stderr"}`)));
    });
  });
}

function isMissingFfmpeg(err) {
  return err instanceof NanoodleError && err.code === "missing-tool";
}

function missingToolError(bin) {
  return new NanoodleError(`local media nodes need ffmpeg on PATH (not found: ${bin}). ` +
    "Install ffmpeg, or run this graph in the nanoodle browser app.", { code: "missing-tool" });
}

/** Steps with no built-in path, so that a missing program is certain to fail them. */
const ALWAYS_NEEDS = { vframes: ["ffmpeg", "ffprobe"], soundtrack: ["ffmpeg"], depthshift: ["ffmpeg"] };

/** Can missingToolFor find a problem for this type? render3d drives a browser instead of ffmpeg. */
export const needsTool = (type) => type === "render3d" || Object.hasOwn(ALWAYS_NEEDS, type);

/** The error a step of this type is certain to hit on this machine, or null. Node only: browser hosts bring their own media code. */
export async function missingToolFor(type) {
  if (!globalThis.process?.versions?.node) return null;
  if (type === "render3d") return (await import("./render3d.mjs")).missingChromium();
  if (!Object.hasOwn(ALWAYS_NEEDS, type)) return null;
  const { access, constants } = await import("node:fs/promises");
  const path = await import("node:path");
  const extensions = process.platform === "win32" ? (process.env.PATHEXT || ".EXE").split(";") : [""];
  const candidates = (bin) => (process.env.PATH || "").split(path.delimiter).filter(Boolean)
    .flatMap((dir) => extensions.map((ext) => path.join(dir, bin + ext)));
  for (const bin of ALWAYS_NEEDS[type]) {
    const found = await Promise.any(candidates(bin).map((file) => access(file, constants.X_OK))).then(() => true, () => false);
    if (!found) return missingToolError(bin);
  }
  return null;
}

async function withTemp(fn) {
  await ensureNodeDeps();
  const dir = await mkdtemp(join(tmpdir(), "nanoodle-media-"));
  try { return await fn(dir); }
  finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

/** data:/https URL (or raw string MediaRef url) → bytes. */
async function urlBytes(url, fetchFn, signal) {
  if (url == null) throw new NanoodleError("no media input");
  const u = typeof url === "object" && url.url != null ? url.url : String(url);
  if (/^data:/i.test(u)) return dataUrlBytes(u).bytes;
  if (/^https?:/i.test(u)) {
    const fetchImpl = fetchFn || globalThis.fetch;
    if (!fetchImpl) throw new NanoodleError("can't download media: no fetch available");
    return (await downloadMedia(u, { fetch: fetchImpl, signal })).bytes;
  }
  throw new NanoodleError("media must be a data: or http(s) URL");
}

async function writeInput(dir, name, url, fetchFn, signal) {
  await ensureNodeDeps();
  return writeInputBytes(dir, name, url, await urlBytes(url, fetchFn, signal));
}

async function writeInputBytes(dir, name, url, bytes) {
  // preserve a sensible extension so ffmpeg picks the demuxer
  let ext = ".bin";
  if (/^data:/i.test(String(typeof url === "object" ? url.url : url))) {
    const mime = sniffMime(bytes);
    ext = mime.includes("png") ? ".png"
      : mime.includes("jpeg") ? ".jpg"
      : mime.includes("webp") ? ".webp"
      : mime.includes("gif") ? ".gif"
      : mime.includes("wav") ? ".wav"
      : mime.includes("mpeg") || mime.includes("mp3") ? ".mp3"
      : mime.includes("mp4") ? ".mp4"
      : mime.includes("webm") ? ".webm"
      : ".bin";
  } else {
    const m = /\.([a-z0-9]{2,5})(?:\?|$)/i.exec(String(typeof url === "object" ? url.url : url));
    if (m) ext = "." + m[1].toLowerCase();
  }
  const path = join(dir, name + ext);
  await writeFile(path, bytes);
  return path;
}

async function dataUrlFromFile(path, mimeHint) {
  await ensureNodeDeps();
  const buf = await readFile(path);
  const u8 = new Uint8Array(buf);
  const mime = mimeHint || sniffMime(u8);
  return bytesToDataUrl(u8, mime);
}

function dataUrlFromBytes(bytes, mime) {
  return bytesToDataUrl(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), mime);
}

/* ---------- resizePlan (verbatim from index.html / play.html) -------------- */

/** @returns {{ cw, ch, dx, dy, dw, dh }|null} */
export function resizePlan(sw, sh, mode, tw, th) {
  if (!(tw > 0) && !(th > 0)) return null;
  if (mode === "fit") {
    let scale;
    if (tw > 0 && th > 0) scale = Math.min(tw / sw, th / sh);
    else if (tw > 0) scale = tw / sw;
    else scale = th / sh;
    if (scale > 1) scale = 1; // never upscale
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    return { cw: w, ch: h, dx: 0, dy: 0, dw: w, dh: h };
  }
  const bw = tw > 0 ? tw : Math.max(1, Math.round(th * sw / sh));
  const bh = th > 0 ? th : Math.max(1, Math.round(tw * sh / sw));
  if (mode === "exact") return { cw: bw, ch: bh, dx: 0, dy: 0, dw: bw, dh: bh };
  // fill & crop: cover, centered
  const scale = Math.max(bw / sw, bh / sh);
  const dw = sw * scale, dh = sh * scale;
  return { cw: bw, ch: bh, dx: (bw - dw) / 2, dy: (bh - dh) / 2, dw, dh };
}

/* ---------- pure PNG (canvas-equivalent resize for PNG sources) ------------ */

const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  return c;
});

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC32_TABLE[(c ^ buf[i]) & 0xff];
  return (~c) >>> 0;
}

function catBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Decode a PNG texture to straight-alpha 8-bit RGBA. */
async function decodePng(bytes, allowSpriteStrip = false) {
  return decodePngPixels(bytes, {maxDim:MAX_IMAGE_DIM, allowSpriteStrip});
}

async function encodePngRgba(w, h, rgba) {
  // Filter type 0 (None) per row — simple, correct.
  const stride = w * 4;
  const raw = new Uint8Array(h * (1 + stride));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + stride)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (1 + stride) + 1);
  }
  const compressed = await deflate(raw, { level: 9 });
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const sig = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return catBytes([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

/** Bilinear sample of source RGBA at floating pixel coords (canvas-like smoothing). */
function sampleBilinear(src, sw, sh, x, y) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4;
  const i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
  const out = new Uint8ClampedArray(4);
  for (let c = 0; c < 4; c++) {
    const v =
      src[i00 + c] * (1 - fx) * (1 - fy) +
      src[i10 + c] * fx * (1 - fy) +
      src[i01 + c] * (1 - fx) * fy +
      src[i11 + c] * fx * fy;
    out[c] = Math.round(v);
  }
  return out;
}

/**
 * Inpaint mask prep (play.html `maskToSource` / index.html canvas path):
 * composite the mask onto opaque black at the **source image's** exact pixel size
 * so maskDataUrl dimensions always match imageDataUrl. White (or opaque white-on-
 * transparent brush strokes) = repaint; black = keep.
 *
 * Pure PNG path first; ffmpeg soft-fallback for JPEG/WebP/etc.
 *
 * @param {string} maskUrl data: or http(s)
 * @param {string} sourceUrl data: or http(s) — dimensions only (pixels not sent as mask)
 * @returns {Promise<string>} data:image/png;base64,…
 */
export async function maskToSource(maskUrl, sourceUrl, { fetch: fetchFn, signal } = {}) {
  throwIfAborted(signal);
  if (!maskUrl) throw new NanoodleError("couldn't read the mask");
  if (!sourceUrl) throw new NanoodleError("couldn't read the source image");

  const srcBytes = await urlBytes(sourceUrl, fetchFn, signal);
  throwIfAborted(signal);
  const maskBytes = await urlBytes(maskUrl, fetchFn, signal);
  throwIfAborted(signal);

  const srcMime = sniffMime(srcBytes);
  const maskMime = sniffMime(maskBytes);
  if (srcMime === "image/png" && maskMime === "image/png") {
    try {
      return dataUrlFromBytes(await maskToSourcePngPure(maskBytes, srcBytes), "image/png");
    } catch (e) {
      if (e instanceof NanoodleError) {
        if (/couldn't read the (mask|source)/i.test(e.message || "")) throw e;
        if (/too large/i.test(e.message || "")) throw e;
        // exotic PNG → try ffmpeg
      } else {
        throw e;
      }
    }
  }

  return maskToSourceFfmpeg(maskUrl, sourceUrl, { fetch: fetchFn, signal });
}

/** Pure PNG composite matching canvas: black fill + drawImage(mask → source size). */
async function maskToSourcePngPure(maskBytes, srcBytes) {
  let src, mask;
  try { src = await decodePng(srcBytes); }
  catch { throw new NanoodleError("couldn't read the source image"); }
  try { mask = await decodePng(maskBytes); }
  catch { throw new NanoodleError("couldn't read the mask"); }

  const sw = src.w, sh = src.h;
  if (!(sw > 0) || !(sh > 0)) throw new NanoodleError("couldn't read the source image");
  if (sw > MAX_IMAGE_DIM || sh > MAX_IMAGE_DIM) {
    throw new NanoodleError(
      `image is too large to composite mask in-process (${sw}×${sh}; max ${MAX_IMAGE_DIM}px)`);
  }

  // Opaque black canvas (keep = black), same size as source.
  const out = new Uint8ClampedArray(sw * sh * 4);
  for (let i = 0; i < sw * sh; i++) {
    const o = i * 4;
    out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 255;
  }

  // drawImage(mask, 0, 0, sw, sh) with source-over (browser default).
  const mw = mask.w, mh = mask.h;
  const mrgba = mask.rgba;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const u = (x + 0.5) / sw * mw - 0.5;
      const v = (y + 0.5) / sh * mh - 0.5;
      const sx = Math.max(0, Math.min(mw - 1, u));
      const sy = Math.max(0, Math.min(mh - 1, v));
      const pix = sampleBilinear(mrgba, mw, mh, sx, sy);
      const a = pix[3] / 255;
      const o = (y * sw + x) * 4;
      // source-over onto opaque black dst
      out[o] = Math.round(pix[0] * a + out[o] * (1 - a));
      out[o + 1] = Math.round(pix[1] * a + out[o + 1] * (1 - a));
      out[o + 2] = Math.round(pix[2] * a + out[o + 2] * (1 - a));
      out[o + 3] = 255;
    }
  }
  return encodePngRgba(sw, sh, out);
}

async function maskToSourceFfmpeg(maskUrl, sourceUrl, { fetch: fetchFn, signal } = {}) {
  return withTemp(async (dir) => {
    throwIfAborted(signal);
    const srcPath = await writeInput(dir, "src", sourceUrl, fetchFn, signal);
    const maskPath = await writeInput(dir, "mask", maskUrl, fetchFn, signal);
    const probe = await runProc("ffprobe", [
      "-v", "error", "-select_streams", "v:0",
      "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", srcPath,
    ], { signal }).catch(() => {
      throw new NanoodleError("couldn't read the source image");
    });
    const dims = String(probe.stdout).trim().split("x").map(Number);
    const sw = dims[0], sh = dims[1];
    if (!(sw > 0) || !(sh > 0)) throw new NanoodleError("couldn't read the source image");
    const outPath = join(dir, "mask-out.png");
    // black base of source size + scaled mask overlaid (matches canvas path)
    try {
      await runProc("ffmpeg", [
        "-y",
        "-f", "lavfi", "-i", `color=c=black:s=${sw}x${sh}:d=1`,
        "-i", maskPath,
        "-filter_complex",
        `[1:v]scale=${sw}:${sh}:flags=bilinear,format=rgba[m];[0:v][m]overlay=0:0:format=auto`,
        "-frames:v", "1", outPath,
      ], { signal });
    } catch {
      throw new NanoodleError("couldn't read the mask");
    }
    return dataUrlFromFile(outPath, "image/png");
  });
}

/**
 * Pure resize matching canvas drawImage(img, dx, dy, dw, dh) onto cw×ch.
 * PNG only (JPEG needs ffmpeg). Output always PNG (preserves alpha like browser PNG path).
 */
async function resizeCropPngPure(bytes, mode, tw, th) {
  const { w: sw, h: sh, rgba } = await decodePng(bytes);
  const p = resizePlan(sw, sh, mode, tw, th);
  if (!p) throw new NanoodleError("set a width or height to resize to");
  // Canvas default: transparent black outside the draw rect.
  const out = new Uint8ClampedArray(p.cw * p.ch * 4);
  for (let y = 0; y < p.ch; y++) {
    for (let x = 0; x < p.cw; x++) {
      // Inverse of drawImage(img, dx, dy, dw, dh): dest pixel → continuous source coords.
      const u = (x + 0.5 - p.dx) / p.dw * sw - 0.5;
      const v = (y + 0.5 - p.dy) / p.dh * sh - 0.5;
      if (u < -0.5 || v < -0.5 || u > sw - 0.5 || v > sh - 0.5) continue;
      const sx = Math.max(0, Math.min(sw - 1, u));
      const sy = Math.max(0, Math.min(sh - 1, v));
      const pix = sampleBilinear(rgba, sw, sh, sx, sy);
      const o = (y * p.cw + x) * 4;
      out[o] = pix[0]; out[o + 1] = pix[1]; out[o + 2] = pix[2]; out[o + 3] = pix[3];
    }
  }
  return encodePngRgba(p.cw, p.ch, out);
}

/* ---------- pure WAV (encodeWavMono + PCM trim — from play.html) ----------- */

/** encodeWavMono from play.html — Float32 mono samples → PCM16 WAV bytes. */
export function encodeWavMono(samples, sampleRate) {
  const n = samples.length, dataLen = n * 2;
  const ab = new ArrayBuffer(44 + dataLen);
  const dv = new DataView(ab);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, "RIFF"); dv.setUint32(4, 36 + dataLen, true); ws(8, "WAVE");
  ws(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true); dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  ws(36, "data"); dv.setUint32(40, dataLen, true);
  let off = 44;
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    dv.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    off += 2;
  }
  return new Uint8Array(ab);
}

/** Parse PCM WAV → { sampleRate, channels, samples: Float32Array interleaved }. */
function parsePcmWav(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < 44) throw new NanoodleError("couldn't decode that audio for trimming (unsupported format?)");
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const ascii = (o, n) => String.fromCharCode(...u8.subarray(o, o + n));
  if (ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WAVE") {
    throw new NanoodleError("couldn't decode that audio for trimming (unsupported format?)");
  }
  let sampleRate = 0, channels = 0, bits = 0, dataOff = -1, dataLen = 0;
  let p = 12;
  while (p + 8 <= u8.length) {
    const id = ascii(p, 4);
    const size = dv.getUint32(p + 4, true);
    const body = p + 8;
    if (id === "fmt ") {
      const format = dv.getUint16(body, true);
      if (format !== 1 && format !== 3) {
        throw new NanoodleError("couldn't decode that audio for trimming (unsupported format?)");
      }
      channels = dv.getUint16(body + 2, true);
      sampleRate = dv.getUint32(body + 4, true);
      bits = dv.getUint16(body + 14, true);
      // store format in bits high for float32: mark via bits===32 && format===3
      if (format === 3) bits = -32; // float32 sentinel
    } else if (id === "data") {
      dataOff = body;
      // clamp claimed size to bytes actually present (truncated / lying headers)
      dataLen = Math.min(size, Math.max(0, u8.length - body));
      break;
    }
    p = body + size + (size & 1); // word-align
  }
  if (dataOff < 0 || !(sampleRate > 0) || !(channels > 0)) {
    throw new NanoodleError("couldn't decode that audio for trimming (unsupported format?)");
  }
  let samples;
  if (bits === 16) {
    const n = Math.floor(dataLen / 2);
    if (n > MAX_WAV_SAMPLES) {
      throw new NanoodleError("audio is too long to trim in-process — use a shorter clip");
    }
    samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = dv.getInt16(dataOff + i * 2, true) / 0x8000;
  } else if (bits === 8) {
    const n = dataLen;
    if (n > MAX_WAV_SAMPLES) {
      throw new NanoodleError("audio is too long to trim in-process — use a shorter clip");
    }
    samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = (u8[dataOff + i] - 128) / 128;
  } else if (bits === -32) {
    const n = Math.floor(dataLen / 4);
    if (n > MAX_WAV_SAMPLES) {
      throw new NanoodleError("audio is too long to trim in-process — use a shorter clip");
    }
    samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = dv.getFloat32(dataOff + i * 4, true);
  } else if (bits === 32) {
    const n = Math.floor(dataLen / 4);
    if (n > MAX_WAV_SAMPLES) {
      throw new NanoodleError("audio is too long to trim in-process — use a shorter clip");
    }
    samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = dv.getInt32(dataOff + i * 4, true) / 0x80000000;
  } else {
    throw new NanoodleError("couldn't decode that audio for trimming (unsupported format?)");
  }
  return { sampleRate, channels, samples };
}

function downmixMono(samples, channels) {
  if (channels === 1) return samples;
  const frames = Math.floor(samples.length / channels);
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) s += samples[i * channels + c];
    out[i] = s / channels;
  }
  return out;
}

/** Linear resample mono Float32 to target rate (OfflineAudioContext stand-in). */
function resampleMono(samples, fromRate, toRate) {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const n = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const f = x - i0;
    out[i] = samples[i0] * (1 - f) + samples[i1] * f;
  }
  return out;
}

/**
 * Pure PCM-WAV trim — same slice semantics as play.html trimAudioToWavUrl.
 * wholeIfBlank: extractaudio path (blank length → rest of clip).
 */
function trimPcmWavPure(bytes, start, len, rate, { wholeIfBlank = false } = {}) {
  const { sampleRate, channels, samples } = parsePcmWav(bytes);
  let mono = downmixMono(samples, channels);
  const dur = mono.length / sampleRate;
  const s0 = start || 0;
  if (s0 >= dur) {
    throw new NanoodleError(
      `the start point (${Math.round(s0 * 10) / 10}s) is past the end of this clip, which is only ${dur.toFixed(1)}s long — pick an earlier start`);
  }
  const s = Math.max(0, Math.min(s0, Math.max(0, dur - 0.05)));
  let take;
  if (wholeIfBlank && !(len > 0)) take = Math.max(0.05, dur - s);
  else {
    const L = Number.isFinite(Number(len)) && Number(len) > 0 ? Number(len) : 30;
    take = Math.max(0.05, Math.min(L, dur - s));
  }
  const i0 = Math.floor(s * sampleRate);
  const n = Math.max(1, Math.floor(take * sampleRate));
  const sliced = mono.subarray(i0, Math.min(mono.length, i0 + n));
  const targetRate = rate || 16000;
  const out = resampleMono(sliced, sampleRate, targetRate);
  return encodeWavMono(out, targetRate);
}

/* ---------- resize (pure PNG → ffmpeg) ------------------------------------- */

/**
 * Resize/crop an image URL. mode: fit | fill | exact.
 * Pure path: PNG via zlib (canvas-equivalent geometry). JPEG/WebP/… → ffmpeg.
 * Browser keeps PNG for PNG sources (alpha); others → JPEG q≈0.92 (ffmpeg -q:v 2).
 */
export async function resizeCropImage(url, mode, tw, th, { fetch: fetchFn, signal } = {}) {
  throwIfAborted(signal);
  const w = Math.max(0, parseInt(tw, 10) || 0);
  const h = Math.max(0, parseInt(th, 10) || 0);
  if (!w && !h) throw new NanoodleError("set a width or height to resize to");
  const m = mode || "fit";

  const bytes = await urlBytes(url, fetchFn, signal);
  throwIfAborted(signal);
  const mime = sniffMime(bytes);

  if (mime === "image/png") {
    try {
      const out = await resizeCropPngPure(bytes, m, w, h);
      const dataUrl = dataUrlFromBytes(out, "image/png");
      if (dataUrl.length > MEDIA_INLINE_MAX) {
        throw new NanoodleError("resized image is still over the ~4 MB inline limit — pick smaller dimensions");
      }
      return dataUrl;
    } catch (e) {
      // rethrow user-facing limits; only fall through for "couldn't read" / exotic PNG
      if (e instanceof NanoodleError) {
        if (/width or height|inline limit|too large to resize/i.test(e.message || "")) throw e;
        if (!/couldn't read that image/i.test(e.message || "")) throw e;
      } else {
        throw e; // unexpected (OOM etc.) — don't mask with ffmpeg
      }
      // exotic PNG → try ffmpeg
    }
  }

  return resizeCropImageFfmpeg(url, m, w, h, { fetch: fetchFn, signal });
}

/* ---------- fit an oversized image under the inline send budget ------------ */

/** Ladder of long-edge caps tried in order; "fit" never upscales, so a dense
    small image just re-encodes at its own size until a smaller rung shrinks it. */
const FIT_DIMS = [2048, 1448, 1024, 724, 512];
/** Headroom under MEDIA_INLINE_MAX for the JSON envelope around the data URL
    (model id, prompt, opts) so a just-fitting image doesn't tip the whole body over. */
export const INLINE_IMAGE_BUDGET = MEDIA_INLINE_MAX - 128 * 1024;

/**
 * Return `url` unchanged when it already fits the inline send budget; otherwise
 * downscale it (aspect preserved) until it does. NanoGPT has no upload endpoint —
 * media rides base64 inside a ~4.4 MB request body (verified live: 413
 * FUNCTION_PAYLOAD_TOO_LARGE at 4.5 MB) — so an image over the budget is a
 * guaranteed reject; a resized frame beats a dead node. http(s) URLs pass through
 * (they ride by reference). Callers announce the shrink via onShrink/progress.
 */
export async function fitImageInline(url, { budget = INLINE_IMAGE_BUDGET, fetch: fetchFn, signal, onShrink } = {}) {
  if (typeof url !== "string" || !url.startsWith("data:") || url.length <= budget) return url;
  for (const dim of FIT_DIMS) {
    throwIfAborted(signal);
    let out;
    try {
      out = await resizeCropImage(url, "fit", dim, dim, { fetch: fetchFn, signal });
    } catch (e) {
      // pure-PNG path refuses results still over MEDIA_INLINE_MAX at this rung → try smaller
      if (e instanceof NanoodleError && /inline limit/i.test(e.message || "")) continue;
      throw new NanoodleError(
        "image is too large to send inline (~4 MB max) and couldn't be resized down (" +
        (e && e.message ? e.message : e) + ") — use a smaller image");
    }
    if (out.length <= budget) {
      if (onShrink) onShrink(dim);
      return out;
    }
  }
  throw new NanoodleError("image is too large to send inline even after resizing (~4 MB max) — use a smaller image");
}

/**
 * Shrink an image to fit a decision model's limits (⚖️ Decide): long edge ≤ maxDim and the
 * data: URL ≤ budget characters. JPEG on white (a transparent PNG can't turn black), stepping
 * quality down, then size, until it fits — the twin of the browser's canvas decideFitImage.
 * Needs ffmpeg (decisions without images never touch this).
 */
export async function fitImageJpeg(url, maxDim, budget, { fetch: fetchFn, signal } = {}) {
  return withTemp(async (dir) => {
    throwIfAborted(signal);
    const inPath = await writeInput(dir, "in", url, fetchFn, signal);
    const probe = await runProc("ffprobe", [
      "-v", "error", "-select_streams", "v:0",
      "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", inPath,
    ], { signal });
    const dims = String(probe.stdout).trim().split("x").map(Number);
    const sw = dims[0], sh = dims[1];
    if (!(sw > 0) || !(sh > 0)) throw new NanoodleError("couldn’t read an image to judge");
    let s = Math.min(1, maxDim / Math.max(sw, sh));
    const qs = [3, 5, 8, 12]; // mjpeg -q:v (2 = best … 31 = worst) ≈ canvas quality 0.85 → 0.48
    for (let round = 0; round < 6; round++) {
      const w = Math.max(2, Math.round(sw * s / 2) * 2), h = Math.max(2, Math.round(sh * s / 2) * 2);
      for (const q of qs) {
        throwIfAborted(signal);
        const outPath = join(dir, `fit-${round}-${q}.jpg`);
        await runProc("ffmpeg", [
          "-y", "-i", inPath, "-filter_complex",
          `color=c=white:s=${w}x${h}[bg];[0:v]scale=${w}:${h},format=rgba[fg];[bg][fg]overlay=shortest=1,format=yuvj420p`,
          "-frames:v", "1", "-q:v", String(q), outPath,
        ], { signal });
        const out = await dataUrlFromFile(outPath, "image/jpeg");
        if (out.length <= budget) return out;
      }
      s *= 0.75;
    }
    throw new NanoodleError("couldn’t shrink an image small enough for the decision model");
  });
}

async function resizeCropImageFfmpeg(url, m, w, h, { fetch: fetchFn, signal } = {}) {
  return withTemp(async (dir) => {
    throwIfAborted(signal);
    const inPath = await writeInput(dir, "in", url, fetchFn, signal);
    const probe = await runProc("ffprobe", [
      "-v", "error", "-select_streams", "v:0",
      "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", inPath,
    ], { signal });
    const dims = String(probe.stdout).trim().split("x").map(Number);
    const sw = dims[0], sh = dims[1];
    if (!(sw > 0) || !(sh > 0)) throw new NanoodleError("couldn't read that image to resize");
    const p = resizePlan(sw, sh, m, w, h);
    if (!p) throw new NanoodleError("set a width or height to resize to");

    const srcUrl = typeof url === "object" && url.url != null ? url.url : String(url);
    const wantPng = /^data:image\/png/i.test(srcUrl) || /\.png$/i.test(inPath);
    const outPath = join(dir, wantPng ? "out.png" : "out.jpg");

    let vf;
    if (m === "fit" || m === "exact") {
      vf = `scale=${p.cw}:${p.ch}`;
    } else {
      vf = `scale=${p.cw}:${p.ch}:force_original_aspect_ratio=increase,crop=${p.cw}:${p.ch}`;
    }

    const args = ["-y", "-i", inPath, "-vf", vf];
    if (wantPng) args.push("-frames:v", "1", outPath);
    else args.push("-frames:v", "1", "-q:v", "2", outPath);
    await runProc("ffmpeg", args, { signal });

    const out = await dataUrlFromFile(outPath, wantPng ? "image/png" : "image/jpeg");
    if (out.length > MEDIA_INLINE_MAX) {
      throw new NanoodleError("resized image is still over the ~4 MB inline limit — pick smaller dimensions");
    }
    return out;
  });
}

/* ---------- audio trim / extract (pure WAV → ffmpeg) ----------------------- */

/**
 * Decode audio (or demux audio from video), slice [start, start+len], mono at `rate` Hz → data:audio/wav.
 * Pure path for PCM WAV (encodeWavMono + slice, same defaults as play.html).
 * len<=0 means "to end" for extract; for trim browser default length is 30 when blank.
 */
export async function trimAudioToWav(url, start, len, rate = 16000, { fetch: fetchFn, wholeIfBlank = false, signal } = {}) {
  throwIfAborted(signal);
  const bytes = await urlBytes(url, fetchFn, signal);
  throwIfAborted(signal);
  const mime = sniffMime(bytes);

  if (mime === "audio/wav") {
    try {
      const wav = trimPcmWavPure(bytes, start, len, rate, { wholeIfBlank });
      return dataUrlFromBytes(wav, "audio/wav");
    } catch (e) {
      // past-end / too-long are final; only "unsupported format" falls through to ffmpeg
      if (e instanceof NanoodleError) {
        if (/past the end|too long to trim/i.test(e.message || "")) throw e;
        if (!/unsupported format/i.test(e.message || "")) throw e;
      } else {
        throw e;
      }
      // non-PCM or exotic WAV → ffmpeg
    }
  }

  // The format check already loaded the input. Decode those same bytes if PCM trimming is unavailable.
  return trimAudioToWavFfmpeg(url, bytes, start, len, rate, { wholeIfBlank, signal });
}

async function trimAudioToWavFfmpeg(url, bytes, start, len, rate, { wholeIfBlank, signal }) {
  return withTemp(async (dir) => {
    throwIfAborted(signal);
    const inPath = await writeInputBytes(dir, "in", url, bytes);
    const outPath = join(dir, "out.wav");
    const s = Math.max(0, Number(start) || 0);

    let dur = null;
    try {
      const pr = await runProc("ffprobe", [
        "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", inPath,
      ], { signal });
      dur = parseFloat(String(pr.stdout).trim());
    } catch (e) {
      if (e instanceof NanoodleError && (e.code === "aborted" || e.code === "timeout" || /timed out|aborted/i.test(e.message || ""))) throw e;
      throwIfAborted(signal);
      /* some containers lack duration; ffmpeg -t still works */
    }

    if (dur != null && isFinite(dur) && s >= dur) {
      throw new NanoodleError(
        `the start point (${Math.round(s * 10) / 10}s) is past the end of this clip, which is only ${dur.toFixed(1)}s long — pick an earlier start`);
    }

    let take;
    if (wholeIfBlank && !(len > 0)) {
      take = dur != null && isFinite(dur) ? Math.max(0.05, dur - s) : null;
    } else {
      const L = Number.isFinite(Number(len)) && Number(len) > 0 ? Number(len) : 30;
      take = dur != null && isFinite(dur) ? Math.max(0.05, Math.min(L, dur - s)) : L;
    }

    const args = ["-y", "-ss", String(s), "-i", inPath];
    if (take != null) args.push("-t", String(take));
    args.push("-vn", "-ac", "1", "-ar", String(rate || 16000), "-f", "wav", outPath);
    try {
      await runProc("ffmpeg", args, { signal });
    } catch (e) {
      if (e instanceof NanoodleError && (e.code === "aborted" || e.code === "timeout")) throw e;
      const msg = e.message || "";
      if (/does not contain any stream|Output file does not contain|no audio/i.test(msg)
        || /Stream map|matches no streams/i.test(msg)) {
        throw new NanoodleError("this video is silent — generated videos usually have no audio track to extract");
      }
      if (/Invalid data|could not find codec/i.test(msg)) {
        throw new NanoodleError("couldn't decode that audio for trimming (unsupported format?)");
      }
      throw e;
    }
    return dataUrlFromFile(outPath, "audio/wav");
  });
}

export async function extractAudioToWav(url, start, len, rate = 16000, opts = {}) {
  return trimAudioToWav(url, start, len, rate, { ...opts, wholeIfBlank: true });
}

/* ---------- vframes (ffmpeg — needs a video decoder) ----------------------- */

function frameRangeValue(value, name) {
  if (value == null || value === "") return undefined;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) throw new NanoodleError(`${name} must be a non-negative time in seconds`);
  return seconds;
}

async function extractIndexedFrames(inPath, dir, { n, stride, gap, start, end, fromEnd, onProgress, signal }) {
  if (onProgress) onProgress("reading frame timestamps…");
  const { stdout } = await runProc("ffprobe", [
    "-v", "error", "-select_streams", "V:0", "-show_frames",
    "-show_entries", "stream=time_base:frame=best_effort_timestamp", "-of", "json", inPath,
  ], { signal });
  let probe;
  try { probe = JSON.parse(stdout); } catch { throw new NanoodleError("could not read the video frame timestamps"); }
  const [units, scale] = String(probe.streams?.[0]?.time_base || "").split("/").map(Number);
  const frames = probe.frames || [];
  const origin = frames[0]?.best_effort_timestamp;
  if (!(units > 0 && scale > 0) || !Number.isSafeInteger(origin)) {
    throw new NanoodleError("video has no readable frame timestamps");
  }
  const available = [];
  let previous = origin;
  for (const [index, frame] of frames.entries()) {
    const pts = frame.best_effort_timestamp;
    if (!Number.isSafeInteger(pts) || pts < previous) {
      throw new NanoodleError("video frame timestamps are missing or out of order");
    }
    previous = pts;
    const time = (pts - origin) * units / scale;
    if (time > end + 1e-9) break;
    if (time + 1e-9 >= start) available.push({ index, time });
  }
  if (fromEnd) available.reverse();
  if (available.length === 0) throw new NanoodleError("no video frames in the requested time range");

  const selected = [];
  let lastTime;
  for (const [offset, { index, time }] of available.entries()) {
    if (stride ? offset % stride !== 0 : lastTime !== undefined && Math.abs(time - lastTime) + 1e-9 < gap) continue;
    selected.push(index);
    lastTime = time;
    if (selected.length === n) break;
  }

  // Decode the first video stream in the same display order as ffprobe.
  // Select by frame number, so VFR gaps and seek rounding cannot change the result.
  const filter = selected.map(index => `eq(n,${index})`).join("+");
  if (onProgress) onProgress(`extracting ${selected.length} frames…`);
  await runProc("ffmpeg", [
    "-y", "-i", inPath, "-map", "0:V:0", "-vf", `select='${filter}'`,
    "-fps_mode", "passthrough", "-frames:v", String(selected.length), "-q:v", "2",
    "-start_number", "1", join(dir, "frame-%d.jpg"),
  ], { signal });
  const out = {};
  for (const [i] of selected.entries()) {
    throwIfAborted(signal);
    const fileNumber = fromEnd ? selected.length - i : i + 1;
    out[`frame${i + 1}`] = await dataUrlFromFile(join(dir, `frame-${fileNumber}.jpg`), "image/jpeg");
  }
  return out;
}

export async function extractVideoFrames(url, { count = 1, gap = 0.5, dir = "end", stride, startSec, endSec, fetch: fetchFn, onProgress, signal } = {}) {
  throwIfAborted(signal);
  const n = Math.max(1, Math.min(MAX_FRAMES, parseInt(count, 10) || 1));
  const stepSec = Number.isFinite(Number(gap)) ? Math.max(0, Number(gap)) : 0.5;
  const fromEnd = (dir || "end") === "end";
  const rangeStart = frameRangeValue(startSec, "startSec");
  const rangeEnd = frameRangeValue(endSec, "endSec");
  const strideN = stride != null && stride !== "" ? Number(stride) : undefined;
  if (strideN !== undefined && (!Number.isSafeInteger(strideN) || strideN < 1)) {
    throw new NanoodleError("stride must be a positive integer");
  }
  if (rangeEnd !== undefined && rangeEnd < (rangeStart ?? 0)) {
    throw new NanoodleError("endSec must be at or after startSec");
  }

  return withTemp(async (dir) => {
    const inPath = await writeInput(dir, "in", url, fetchFn, signal);
    throwIfAborted(signal);
    if (strideN !== undefined || rangeStart !== undefined || rangeEnd !== undefined) {
      return extractIndexedFrames(inPath, dir, {
        n, stride: strideN, gap: stepSec, start: rangeStart ?? 0, end: rangeEnd ?? Infinity,
        fromEnd, onProgress, signal,
      });
    }
    const pr = await runProc("ffprobe", [
      "-v", "error", "-select_streams", "V:0",
      "-show_entries", "stream=duration,avg_frame_rate", "-show_entries", "format=duration",
      "-of", "json", inPath,
    ], { signal });
    let probed = {};
    try { probed = JSON.parse(String(pr.stdout)); } catch { /* handled by the finite checks below */ }
    const v0 = (probed.streams && probed.streams[0]) || {};
    // Prefer the VIDEO stream's duration: the container's format duration includes the
    // audio track, which routinely outlasts the last video frame (-shortest muxes,
    // padded AAC) — seeking near THAT end decodes zero frames.
    const vdur = parseFloat(v0.duration);
    const fdur = parseFloat((probed.format || {}).duration);
    const dur = [vdur, fdur].filter((d) => isFinite(d) && d > 0).reduce((a, b) => Math.min(a, b), Infinity);
    if (!isFinite(dur)) throw new NanoodleError("video has no readable duration");
    // The last frame's PTS sits a full frame interval before the stream end, so the
    // back-off from the end must exceed one frame or ffmpeg outputs nothing (pts >= t
    // selection). 1.5 frames at the probed rate; 0.1s when the rate is unreadable.
    const rate = String(v0.avg_frame_rate || "").split("/").map(Number);
    const fps = rate.length === 2 && rate[0] > 0 && rate[1] > 0 ? rate[0] / rate[1] : 0;
    const EPS = fps > 0 ? 1.5 / fps : 0.1;

    const grab = async (t, framePath) => {
      // FFmpeg 8 needs an explicit JPEG format when a late seek has
      // no picture to negotiate one from. The timestamp fallback follows.
      await runProc("ffmpeg", [
        "-y", "-ss", String(t), "-i", inPath, "-map", "0:V:0",
        "-frames:v", "1", "-pix_fmt", "yuvj420p", "-q:v", "2", framePath,
      ], { signal });
    };
    // Keep the legacy gap-only sampling for existing graphs.
    const out = {};
    for (let i = 0; i < n; i++) {
      throwIfAborted(signal);
      if (onProgress) onProgress(`extracting frame ${i + 1}/${n}…`);
      const target = fromEnd ? dur - EPS - i * stepSec : i * stepSec;
      const t = Math.max(0, Math.min(Math.max(0, dur - EPS), target));
      const framePath = join(dir, `f${i + 1}.jpg`);
      try {
        await grab(t, framePath);
      } catch (e) {
        if (e?.code === "aborted" || e?.code === "timeout") throw e;
        // Reported durations can still overshoot the last decodable frame (VFR, sloppy
        // muxes) — step back once before giving up.
        if (t <= 0) throw e;
        await grab(Math.max(0, t - 0.5), framePath);
      }
      const bytes = await readFile(framePath).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!bytes?.length) {
        // A muxer can report only the container duration, including an audio
        // tail. FFmpeg may exit successfully without writing a picture.
        // Count back from the actual final frame. For a forward seek past
        // the end, repeat that picture to fill the remaining output ports.
        const tail = Object.values(await extractIndexedFrames(inPath, dir, {
          n: fromEnd && stepSec ? n - i : 1, gap: stepSec, start: 0, end: Infinity,
          fromEnd: true, onProgress, signal,
        }));
        for (let j = 0; j < n - i; j++) out[`frame${i + j + 1}`] = tail[Math.min(j, tail.length - 1)];
        break;
      }
      out["frame" + (i + 1)] = dataUrlFromBytes(bytes, "image/jpeg");
    }
    return out;
  });
}

/* ---------- combine videos (MP4CAT pure → ffmpeg) -------------------------- */

/**
 * Concatenate clips in order — same dispatcher shape as play.html concatVideos:
 * Copy matching MP4s only when keeping every frame. Trimming a seam means
 * decoding the next keyframe before dropping it, so use FFmpeg for that edit.
 */
export async function concatVideos(urls, dedup = true, { fetch: fetchFn, onProgress, signal } = {}) {
  if (!urls || urls.length < 2) throw new NanoodleError("wire at least two clips to combine");
  throwIfAborted(signal);

  // Load each clip once. A failed remux can hand the same bytes to FFmpeg.
  const clips = [];
  for (let i = 0; i < urls.length; i++) {
    throwIfAborted(signal);
    if (onProgress) onProgress(`loading clip ${i + 1}/${urls.length}…`);
    const url = urls[i];
    clips.push({ url, bytes: await urlBytes(url, fetchFn, signal) });
  }
  try {
    const bufs = clips.map(clip => clip.bytes);
    if (!dedup && bufs.every((b) => MP4CAT.isMp4(b)) && MP4CAT.mp4ParamsMatch(bufs)) {
      if (onProgress) onProgress("combining…");
      const out = MP4CAT.concatMp4(bufs, { dedup: false });
      return dataUrlFromBytes(out, "video/mp4");
    }
  } catch (e) {
    if (e instanceof NanoodleError || e?.code === "aborted" || e?.code === "timeout") throw e;
    // MP4CAT throws plain Error on parse issues → fall through to ffmpeg
  }

  return concatVideosFfmpeg(clips, dedup, { onProgress, signal });
}

// The concat demuxer can succeed with truncated audio when sample rates differ.
// Decode each input on its own clock, then join equal-sized pictures and PCM.
async function probeClip(path, signal) {
  const { stdout } = await runProc("ffprobe", [
    "-v", "error", "-show_entries",
    "stream=codec_type,width,height,duration,avg_frame_rate:stream_disposition=attached_pic:stream_side_data=rotation:format=duration",
    "-of", "json", path,
  ], { signal });
  const { streams = [], format } = JSON.parse(stdout);
  const v = streams.find(s => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!v?.width || !v.height) throw new NanoodleError("clip has no video track");
  const rotated = v.side_data_list?.some(s => Math.abs(s.rotation) % 180 === 90);
  const [width, height] = rotated ? [v.height, v.width] : [v.width, v.height];
  const duration = Number(v.duration) || Number(format?.duration);
  const [n, d] = String(v.avg_frame_rate).split("/").map(Number);
  const frame = n > 0 && d > 0 ? d / n : 1 / 30;
  return { width, height, duration, frame, audio: streams.some(s => s.codec_type === "audio") };
}

async function concatVideosFfmpeg(clips, dedup, { onProgress, signal }) {
  return withTemp(async (dir) => {
    const args = ["-y", "-filter_complex_threads", "1"];
    const info = [];
    for (const [i, clip] of clips.entries()) {
      throwIfAborted(signal);
      const path = await writeInputBytes(dir, `c${i}`, clip.url, clip.bytes);
      clip.bytes = null;
      info.push(await probeClip(path, signal));
      args.push("-threads", "2", "-i", path);
    }

    const w = info[0].width + (info[0].width % 2);
    const h = info[0].height + (info[0].height % 2);
    const audio = info.some(c => c.audio);
    const filters = [], parts = [];
    for (const [i, c] of info.entries()) {
      const skip = dedup && i > 0 && c.duration > c.frame;
      filters.push(`[${i}:V:0]${skip ? "trim=start_frame=1," : ""}setpts=PTS-STARTPTS,` +
        `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,` +
        `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v${i}]`);
      parts.push(`[v${i}]`);
      if (audio) {
        if (!Number.isFinite(c.duration) || c.duration <= 0) throw new NanoodleError("clip has no readable duration");
        const length = (c.duration - (skip ? c.frame : 0)).toFixed(6);
        // A silent clip must still occupy its place on the audio timeline.
        const src = c.audio
          ? `[${i}:a:0]${skip ? "atrim=start=" + c.frame.toFixed(6) + "," : ""}asetpts=PTS-STARTPTS,` +
            "aresample=48000,aformat=channel_layouts=stereo,apad"
          : "anullsrc=r=48000:cl=stereo";
        filters.push(`${src},atrim=duration=${length}[a${i}]`);
        parts.push(`[a${i}]`);
      }
    }
    filters.push(`${parts.join("")}concat=n=${info.length}:v=1:a=${audio ? 1 : 0}[v]${audio ? "[a]" : ""}`);
    args.push("-filter_complex", filters.join(";"), "-map", "[v]");
    // setpts may clear the nominal frame rate and leave the last frame with no duration.
    const frame = info[0].frame;
    if (frame >= 1 / 240 && frame <= 1 && info.every(c => c.frame === frame)) {
      args.push("-r", String(1 / frame));
    } else args.push("-fps_mode", "vfr");
    args.push("-c:v", "libx264", "-threads", "4", "-preset", "ultrafast", "-crf", "18");
    if (audio) args.push("-map", "[a]", "-c:a", "aac", "-b:a", "128k");

    const outPath = join(dir, "out.mp4");
    if (onProgress) onProgress("combining…");
    await runProc("ffmpeg", [...args, "-movflags", "+faststart", outPath], { signal });
    return dataUrlFromFile(outPath, "video/mp4");
  });
}


/* ---------- soundtrack mux (ffmpeg — no pure AAC encoder yet) -------------- */

// An old audio track may run past the last picture. Count only the video
// stream, ignoring attached covers. Streaming Matroska can omit duration,
// so take the last decoded time from a video-only null pass in that case.
async function pictureDuration(path, signal) {
  try {
    const { stdout } = await runProc("ffprobe", [
      "-v", "error", "-select_streams", "V:0", "-show_entries", "stream=duration",
      "-of", "default=noprint_wrappers=1:nokey=1", path,
    ], { signal });
    const duration = parseFloat(String(stdout));
    if (Number.isFinite(duration) && duration > 0) return duration;
  } catch (e) {
    throwIfAborted(signal);
    if (e.code === "timeout" || e.code === "aborted") throw e;
  }
  const { stdout } = await runProc("ffmpeg", [
    "-v", "error", "-i", path, "-map", "0:V:0", "-vsync", "0",
    "-f", "null", "-", "-progress", "pipe:1",
  ], { signal });
  const micros = Number([...String(stdout).matchAll(/^out_time_us=(\d+)/gm)].at(-1)?.[1]);
  if (!Number.isFinite(micros) || micros <= 0) throw new NanoodleError("video has no readable duration");
  return micros / 1e6;
}

/** Keep the complete picture. After the replacement track ends, loop or play silence. */
export async function muxSoundtrack(videoUrl, audioUrl, loop = false, { fetch: fetchFn, onProgress, signal } = {}) {
  return withTemp(async (dir) => {
    throwIfAborted(signal);
    if (onProgress) onProgress("adding soundtrack…");
    const vPath = await writeInput(dir, "v", videoUrl, fetchFn, signal);
    const aPath = await writeInput(dir, "a", audioUrl, fetchFn, signal);
    const outPath = join(dir, "out.mp4");
    const duration = String(await pictureDuration(vPath, signal));
    // A repeated MP3 can include encoder delay in its timestamps on every
    // pass. Count decoded samples instead so the AAC clock has no holes.
    const clock = "asettb=1/sr,asetpts=N" + (loop ? "" : ",apad=whole_dur=" + duration);
    const mux = codec => runProc("ffmpeg", [
      "-y", "-i", vPath, ...(loop ? ["-stream_loop", "-1"] : []), "-i", aPath,
      "-map", "0:V:0", "-map", "1:a:0", "-c:v", ...codec,
      "-af", clock, "-c:a", "aac", "-b:a", "128k", "-t", duration,
      "-movflags", "+faststart", outPath,
    ], { signal });
    try {
      await mux(["copy"]);
    } catch (e) {
      throwIfAborted(signal);
      if (isMissingFfmpeg(e) || e.code === "aborted" || e.code === "timeout") throw e;
      await mux(["libx264", "-preset", "ultrafast", "-crf", "18"]);
    }
    return dataUrlFromFile(outPath, "video/mp4");
  });
}

/* ---------- composite (Edge Styles S3) ------------------------------------ */

/**
 * Layout geometry for composite: given source sizes, a layout
 * (over = vertical stack, row = horizontal strip, grid = near-square
 * cells) and a gap, return the canvas size and each image's dest rect.
 * over/row scale every image to the shared cross-axis size; grid
 * contain-fits each image into the largest cell, centered.
 * Exported for tests.
 */
export function compositePlan(sizes, layout = "over", gap = 0) {
  const n = sizes.length;
  if (!n) return null;
  const g = Math.max(0, Math.round(gap) || 0);
  const placements = [];
  if (layout === "row") {
    const H = Math.max(...sizes.map((s) => s.h));
    let x = 0;
    for (const s of sizes) {
      const w = Math.max(1, Math.round((s.w * H) / s.h));
      placements.push({ x, y: 0, w, h: H });
      x += w + g;
    }
    return { width: x - g, height: H, placements };
  }
  if (layout === "grid") {
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const cw = Math.max(...sizes.map((s) => s.w));
    const ch = Math.max(...sizes.map((s) => s.h));
    sizes.forEach((s, i) => {
      const scale = Math.min(cw / s.w, ch / s.h);
      const w = Math.max(1, Math.round(s.w * scale));
      const h = Math.max(1, Math.round(s.h * scale));
      const cx = (i % cols) * (cw + g);
      const cy = Math.floor(i / cols) * (ch + g);
      placements.push({ x: cx + Math.round((cw - w) / 2), y: cy + Math.round((ch - h) / 2), w, h });
    });
    return { width: cols * cw + (cols - 1) * g, height: rows * ch + (rows - 1) * g, placements };
  }
  // over (default): vertical stack, every image scaled to the widest width
  const W = Math.max(...sizes.map((s) => s.w));
  let y = 0;
  for (const s of sizes) {
    const h = Math.max(1, Math.round((s.h * W) / s.w));
    placements.push({ x: 0, y, w: W, h });
    y += h + g;
  }
  return { width: W, height: y - g, placements };
}

function compositeBackground(background) {
  if (!background || background === "transparent") return null;
  if (background === "dark") return [24, 26, 32, 255];
  if (background === "light") return [242, 243, 245, 255];
  const m = /^#?([0-9a-f]{6})$/i.exec(String(background).trim());
  if (m) {
    const v = parseInt(m[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255, 255];
  }
  return null;
}

async function loadRgba(url, fetchFn, signal) {
  const bytes = await urlBytes(url, fetchFn, signal);
  if (sniffMime(bytes) === "image/png") {
    try {
      return await decodePng(bytes);
    } catch (err) {
      if (/too large/.test(err.message)) throw err;
      // Fall back to ffmpeg for formats the built-in PNG decoder cannot read.
    }
  }
  return withTemp(async (dir) => {
    const inPath = await writeInputBytes(dir, "in", url, bytes);
    const outPath = join(dir, "out.png");
    await runProc("ffmpeg", ["-y", "-loglevel", "error", "-i", inPath, "-frames:v", "1", outPath], { signal });
    return decodePng(await readFile(outPath));
  });
}

/**
 * Composite 2+ images into one PNG (data URL): contact sheets, view
 * boards, before/after stacks. Pure PNG path; non-PNG inputs decode via
 * ffmpeg like the other local nodes. Source-over alpha compositing.
 */
export async function compositeImages(urls, { layout = "over", gap = 0, background = "transparent" } = {}, { fetch: fetchFn, signal } = {}) {
  if (!urls || urls.length < 2) throw new NanoodleError("composite: wire at least two images");
  throwIfAborted(signal);
  const imgs = [];
  let pixels = 0;
  for (const u of urls) {
    throwIfAborted(signal);
    const image = await loadRgba(u, fetchFn, signal);
    imgs.push(image);
    // Scaling is never below 1 here. Reject an impossible canvas while
    // collecting inputs instead of retaining every decoded image first.
    pixels += image.w * image.h;
    if (pixels > MAX_IMAGE_DIM * MAX_IMAGE_DIM) {
      throw new NanoodleError("composite: result would exceed the max image dimension");
    }
  }
  const plan = compositePlan(imgs.map((i) => ({ w: i.w, h: i.h })), layout, gap);
  if (!plan || !Number.isSafeInteger(plan.width) || !Number.isSafeInteger(plan.height)
      || plan.width > MAX_IMAGE_DIM || plan.height > MAX_IMAGE_DIM) {
    throw new NanoodleError("composite: result would exceed the max image dimension");
  }
  const out = new Uint8ClampedArray(plan.width * plan.height * 4);
  const bg = compositeBackground(background);
  if (bg) {
    for (let i = 0; i < out.length; i += 4) {
      out[i] = bg[0]; out[i + 1] = bg[1]; out[i + 2] = bg[2]; out[i + 3] = bg[3];
    }
  }
  imgs.forEach((img, idx) => {
    throwIfAborted(signal);
    const p = plan.placements[idx];
    for (let y = 0; y < p.h; y++) {
      for (let x = 0; x < p.w; x++) {
        const u = (x + 0.5) / p.w * img.w - 0.5;
        const v = (y + 0.5) / p.h * img.h - 0.5;
        if (u < -0.5 || v < -0.5 || u > img.w - 0.5 || v > img.h - 0.5) continue;
        const sx = Math.max(0, Math.min(img.w - 1, u));
        const sy = Math.max(0, Math.min(img.h - 1, v));
        const pix = sampleBilinear(img.rgba, img.w, img.h, sx, sy);
        const o = ((p.y + y) * plan.width + (p.x + x)) * 4;
        const sa = pix[3] / 255;
        if (sa <= 0) continue;
        const da = out[o + 3] / 255;
        const oa = sa + da * (1 - sa);
        if (oa <= 0) continue;
        out[o] = (pix[0] * sa + out[o] * da * (1 - sa)) / oa;
        out[o + 1] = (pix[1] * sa + out[o + 1] * da * (1 - sa)) / oa;
        out[o + 2] = (pix[2] * sa + out[o + 2] * da * (1 - sa)) / oa;
        out[o + 3] = oa * 255;
      }
    }
  });
  const png = await encodePngRgba(plan.width, plan.height, out);
  return dataUrlFromBytes(png, "image/png");
}

/**
 * One depth-shifted frame (pure): every output pixel samples the source
 * offset by -(depthNorm × shift), where depthNorm is the depth map's
 * luma mapped to [-1, 1] — bright (near) content travels the full shift,
 * dark (far) content counter-travels, mid-gray stays. Bilinear sampling,
 * edges clamp. A specified pixel loop (not ffmpeg's `displace` filter,
 * whose measured gain is ~1.19× the map offset with a constant sampling
 * bias — calibrated 2026-11-21) so "shiftX px" means exactly shiftX px
 * and every surface porting this loop produces the same frames.
 */
export function depthShiftFrame(src, depth, shiftX, shiftY) {
  const w = src.w, h = src.h;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = Math.min(depth.w - 1, Math.floor(x * depth.w / w));
      const dy = Math.min(depth.h - 1, Math.floor(y * depth.h / h));
      const di = (dy * depth.w + dx) * 4;
      const lum = (depth.rgba[di] * 299 + depth.rgba[di + 1] * 587 + depth.rgba[di + 2] * 114) / 1000;
      const d = (lum / 255) * 2 - 1;
      const sx = Math.max(0, Math.min(w - 1, x - d * shiftX));
      const sy = Math.max(0, Math.min(h - 1, y - d * shiftY));
      const pix = sampleBilinear(src.rgba, w, h, sx, sy);
      const o = (y * w + x) * 4;
      out[o] = pix[0]; out[o + 1] = pix[1]; out[o + 2] = pix[2]; out[o + 3] = pix[3];
    }
  }
  return { w, h, rgba: out };
}

/**
 * Depth-Slice Parallax (Edge Styles S6): a seamless looping video where
 * the virtual camera sways on a sine ramp and each pixel travels by its
 * depth — near content sweeps ±shiftX/shiftY px while far content
 * counter-sweeps. Frames are PNG-encoded per frame and muxed with
 * ffmpeg (libx264), like the other local video nodes.
 */
export async function depthShiftVideo(imageUrl, depthUrl, opts = {}, { fetch: fetchFn, signal, onProgress } = {}) {
  const frames = Math.max(2, Math.min(240, Math.round(opts.frames || 24)));
  const fps = Math.max(1, Math.min(60, Math.round(opts.fps || 24)));
  const shiftX = Math.max(-512, Math.min(512, +opts.shiftX || 0));
  const shiftY = Math.max(-512, Math.min(512, +opts.shiftY || 0));
  if (!shiftX && !shiftY) throw new NanoodleError("depthshift needs a non-zero shiftX or shiftY");
  throwIfAborted(signal);
  const src = await loadRgba(imageUrl, fetchFn, signal);
  const depth = await loadRgba(depthUrl, fetchFn, signal);
  return withTemp(async (dir) => {
    for (let t = 0; t < frames; t++) {
      throwIfAborted(signal);
      // At two frames, sampling at 0 and π would return two stationary frames.
      const s = frames === 2 ? (t ? -1 : 1) : Math.sin((t / frames) * Math.PI * 2);
      const frame = depthShiftFrame(src, depth, shiftX * s, shiftY * s);
      await writeFile(join(dir, "f" + String(t).padStart(4, "0") + ".png"), await encodePngRgba(frame.w, frame.h, frame.rgba));
      if (onProgress) onProgress({ frame: t + 1, frames });
    }
    const outPath = join(dir, "out.mp4");
    await runProc("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(fps), "-i", join(dir, "f%04d.png"),
      "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", outPath], { signal });
    const bytes = await readFile(outPath);
    return dataUrlFromBytes(bytes, "video/mp4");
  });
}

export { MAX_FRAMES, MAX_IMAGE_DIM, MP4CAT };
// PNG codec internals — used by the nanoodle repo's dual-engine parity harness
// (pixel-level mask comparison + headless canvas shim). Not part of the stable API.
export { decodePng, encodePngRgba, crc32, pngChunk, catBytes };
