/**
 * Pictures: the PNG codec, resizing, masks and composites. Shrinking one to fit a request is in image-fit.
 *
 * PNG is read, drawn and written here, with the same geometry as a browser canvas. WebP and AVIF are read by
 * the decoders of the sprite steps, SVG is drawn in Chromium, and other formats go through ffmpeg. Camera
 * orientation counts everywhere, as it does in a browser.
 */
import { inBrowserPage } from "./browser-host.mjs";
import { breather, throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { ffmpeg, ffprobe, headless, isFinal, readOutput, withTemp, writeInput } from "./ffmpeg.mjs";
import { bytesToDataUrl, dataUrlBytes, mediaBytes, sniffMime } from "./media.mjs";
import { decodePngPixels } from "./png-decoder.mjs";
import { orientImage, pngOrientation, takeJpegOrientation } from "./sprite-orientation.mjs";
import { jsNumber, wholeNumber } from "./values.mjs";
import { deflate } from "./zlib.mjs";

/** Longest side of a picture that is read or made here. */
export const MAX_IMAGE_DIM = 8192;

const PNG = "image/png", JPEG = "image/jpeg", SVG = "image/svg+xml";
const unreadable = (message, cause) => new NanoodleError(message, { code: "media-failed", ...(cause ? { cause } : {}) });
const oversized = (message) => Object.assign(unreadable(message), { tooLarge: true });

/* ---------- PNG codec ---------- */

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

export function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Decode a PNG to straight-alpha 8-bit RGBA: { w, h, rgba }. */
export async function decodePng(bytes, allowSpriteStrip = false, breathe) {
  return decodePngPixels(bytes, { maxDim: MAX_IMAGE_DIM, allowSpriteStrip, breathe });
}

/**
 * The rows of a PNG, each with the filter that leaves the least to compress, as the standard advises. Without filters
 * a photo is half as large again.
 */
async function filteredRows(h, stride, rgba, breathe) {
  const raw = new Uint8Array(h * (1 + stride)), none = new Uint8Array(stride);
  const tries = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
  for (let y = 0; y < h; y++) {
    if (y % 64 === 0) await breathe();
    const row = rgba.subarray(y * stride, (y + 1) * stride), up = y ? rgba.subarray((y - 1) * stride, y * stride) : none;
    const sums = [0, 0, 0, 0, 0], [as, left, above, mean, paeth] = tries;
    for (let i = 0; i < stride; i++) {
      const v = row[i], a = i > 3 ? row[i - 4] : 0, b = up[i], c = i > 3 ? up[i - 4] : 0;
      const toA = Math.abs(b - c), toB = Math.abs(a - c), toC = Math.abs(a + b - 2 * c);
      // How far a byte is from 0 either way, 255 being -1.
      let d = as[i] = v; sums[0] += d < 128 ? d : 256 - d;
      d = left[i] = v - a; sums[1] += (d &= 255) < 128 ? d : 256 - d;
      d = above[i] = v - b; sums[2] += (d &= 255) < 128 ? d : 256 - d;
      d = mean[i] = v - ((a + b) >> 1); sums[3] += (d &= 255) < 128 ? d : 256 - d;
      d = paeth[i] = v - (toA <= toB && toA <= toC ? a : toB <= toC ? b : c); sums[4] += (d &= 255) < 128 ? d : 256 - d;
    }
    const best = sums.indexOf(Math.min(...sums)), at = y * (1 + stride);
    raw[at] = best;
    raw.set(tries[best], at + 1);
  }
  return raw;
}

export async function encodePngRgba(w, h, rgba, breathe = breather()) {
  const raw = await filteredRows(h, w * 4, rgba, breathe);
  const compressed = await deflate(raw, { level: 9 });
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return catBytes([
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

/* ---------- reading any picture ---------- */

/** The ffmpeg filters that turn a stored picture upright, by orientation tag. */
const UPRIGHT = [[], [], ["hflip"], ["hflip", "vflip"], ["vflip"], ["transpose=0"], ["transpose=1"], ["transpose=3"], ["transpose=2"]];

/**
 * The ffmpeg filters that lay a picture on black, before it is scaled. Its opacity is kept beside it.
 * With 8 bits a colour, ffmpeg 8 makes 254 of a white 255.
 */
const ON_BLACK = ["format=gbrap16le", "premultiply=inplace=1"];
/** The pixel formats of ffmpeg that can have see-through parts. */
export const WITH_ALPHA = /^(?:rgba|bgra|argb|abgr|gbrap|yuva|ya\d|ayuv|vuya|pal8)/;

/** Upright pixels of a PNG: { w, h, rgba }. */
async function pngPixels(bytes, breathe) {
  const { w, h, rgba } = await decodePng(bytes, false, breathe);
  const { width, height, data } = orientImage({ width: w, height: h, data: rgba }, pngOrientation(bytes));
  return { w: width, h: height, rgba: data };
}

// A browser can decode all its supported image formats, including SVG, without
// filesystem access. A data URL on an image element keeps scripts in SVG inert.
async function browserPicture(bytes, signal) {
  const image = new Image();
  image.src = bytesToDataUrl(bytes, sniffMime(bytes));
  await image.decode();
  throwIfAborted(signal);
  return image;
}

function painted(image, { cw, ch, dx = 0, dy = 0, dw = cw, dh = ch }, white = false) {
  assertOutputSize(cw, ch);
  const canvas = Object.assign(document.createElement("canvas"), { width: cw, height: ch });
  const pen = canvas.getContext("2d");
  if (white) {
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, cw, ch);
  }
  pen.imageSmoothingQuality = "high";
  pen.drawImage(image, dx, dy, dw, dh);
  return pen;
}

async function browserResize(bytes, type, plan, signal) {
  const image = await browserPicture(bytes, signal);
  const size = plan(image.naturalWidth, image.naturalHeight);
  const pen = painted(image, size);
  const transparent = () => seeThrough({ rgba: pen.getImageData(0, 0, size.cw, size.ch).data });
  return pen.canvas.toDataURL(type || (transparent() ? PNG : JPEG), 0.92);
}

/** See page-drawing.mjs. */
export async function drawSvg(bytes, type, plan, signal) {
  if (inBrowserPage()) return browserResize(bytes, type, plan, signal);
  const page = await headless(() => import("./page-drawing.mjs"));
  return page.drawSvg(bytes, type, plan, { signal });
}

/**
 * Upright pixels of a PNG, SVG, WebP or AVIF, or null for a picture that is left to ffmpeg. ffmpeg cannot draw
 * an SVG or read an animated WebP, and it hands over the opacity of an AVIF apart from its colours.
 * An SVG gets the size a browser gives it, or `size`.
 */
async function ownPixels(bytes, { signal, size, breathe = breather(signal) } = {}) {
  const type = sniffMime(bytes);
  if (type === PNG) {
    try { return await pngPixels(bytes, breathe); }
    catch (e) {
      if (e.tooLarge || isFinal(e)) throw e;
      if (!inBrowserPage()) return null; // ffmpeg reads some damaged ones
    }
  }
  if (inBrowserPage()) {
    const image = await browserPicture(bytes, signal);
    const { w, h } = type === SVG && size ? size : { w: image.naturalWidth, h: image.naturalHeight };
    const pen = painted(image, { cw: w, ch: h });
    return { w, h, rgba: pen.getImageData(0, 0, w, h).data };
  }
  if (type === SVG) {
    const png = await drawSvg(bytes, PNG, (width, height) => {
      const { w, h } = size ?? { w: width, h: height };
      if (Math.max(w, h) > MAX_IMAGE_DIM) throw oversized(`the picture is too large (${w}×${h}, at most ${MAX_IMAGE_DIM} pixels a side)`);
      return { cw: w, ch: h, dx: 0, dy: 0, dw: w, dh: h };
    }, signal);
    return decodePng(dataUrlBytes(png).bytes, false, breathe);
  }
  return type === "image/webp" || type === "image/avif" ? decoded(bytes) : null;
}

/** The pixels of the sprite steps' decoders, or null: ffmpeg reads larger pictures. */
async function decoded(bytes) {
  try {
    const { decodeSpriteBytes } = await headless(() => import("./sprite-image.mjs"));
    const { width, height, data } = await decodeSpriteBytes(bytes);
    return { w: width, h: height, rgba: data };
  } catch { return null; }
}

/** Write a picture for ffmpeg. Returns its path, its upright size, the filters that turn it upright, and whether it may have see-through parts. */
async function writePicture(dir, name, stored, url, signal) {
  const upright = sniffMime(stored) === PNG && pngOrientation(stored) === 1;
  const own = !upright && await ownPixels(stored, { signal });
  if (own) return { file: await writeInput(dir, name, await encodePngRgba(own.w, own.h, own.rgba)), turn: [], w: own.w, h: own.h, alpha: seeThrough(own) };
  const type = sniffMime(stored), { tag, bytes } = type === JPEG ? takeJpegOrientation(stored) : { tag: 1, bytes: stored };
  const file = await writeInput(dir, name, bytes, url);
  const { streams } = await ffprobe(["-select_streams", "v:0", "-show_entries", "stream=width,height,pix_fmt"], file, { signal });
  const { width, height, pix_fmt } = streams?.[0] ?? {};
  if (!(width > 0 && height > 0)) throw unreadable("couldn't read that image");
  // A BMP with the short header has a fourth byte that means nothing. ffmpeg takes it for opacity, browsers do not.
  if (type === "image/bmp" && bytes[14] === 40) return { file, turn: ["format=rgb24"], alpha: false, w: width, h: height };
  return { file, turn: UPRIGHT[tag], alpha: !pix_fmt || WITH_ALPHA.test(pix_fmt), ...(tag >= 5 ? { w: height, h: width } : { w: width, h: height }) };
}

/** Upright pixels of any picture, and the type of its file: { w, h, rgba, type }. */
export async function loadPixels(url, { fetch, signal } = {}, breathe = breather(signal)) {
  const bytes = await mediaBytes(url, { fetch, signal, noPage: true }), type = sniffMime(bytes);
  // A JPEG keeps half as many colors as pixels. Browsers blend them, and ffmpeg repeats them unless it is told to be exact.
  const own = await ownPixels(bytes, { signal, breathe }) ?? (type === JPEG ? await decoded(bytes) : null);
  const pixels = own ?? await withTemp(async (dir) => {
    const { file, turn } = await writePicture(dir, "image", bytes, String(url?.url ?? url), signal);
    const out = file + ".out.png";
    await ffmpeg(["-i", file, ...(turn.length ? ["-vf", turn.join(",")] : []), "-sws_flags", "accurate_rnd+full_chroma_int", "-frames:v", "1", out], { signal });
    return decodePng(await readOutput(out), false, breathe);
  });
  return { ...pixels, type };
}

/**
 * What loadPixels gave as a data: URL, once something opaque was drawn over all of it. A PNG or SVG becomes a PNG, which
 * needs no other program. Anything else becomes a JPEG: a photo is several times larger as a PNG, too large for a request.
 */
export async function drawnPicture({ w, h, rgba, type }, signal) {
  if (type === PNG || type === SVG) return bytesToDataUrl(await encodePngRgba(w, h, rgba), PNG);
  if (inBrowserPage()) {
    const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
    canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
    return canvas.toDataURL(JPEG, 0.92);
  }
  return withTemp(async (dir) => {
    const file = await writeInput(dir, "pixels", rgba), out = file + ".out.jpg";
    await ffmpeg(["-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${w}x${h}`, "-i", file,
      "-frames:v", "1", "-pix_fmt", "yuvj420p", "-q:v", "2", out], { signal });
    return bytesToDataUrl(await readOutput(out), JPEG);
  });
}

/* ---------- drawing ---------- */

/** The picture with every block of nx × ny pixels averaged into one. Blocks at the right and bottom edge may be smaller. */
async function averaged(img, nx, ny, breathe) {
  if (nx === 1 && ny === 1) return img;
  const w = Math.ceil(img.w / nx), h = Math.ceil(img.h / ny), { rgba: src } = img, rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    await breathe();
    const top = y * ny, bottom = Math.min(img.h, top + ny);
    for (let x = 0; x < w; x++) {
      const left = x * nx, right = Math.min(img.w, left + nx);
      let red = 0, green = 0, blue = 0, alpha = 0;
      for (let row = top; row < bottom; row++) {
        for (let i = (row * img.w + left) * 4, end = i + (right - left) * 4; i < end; i += 4) {
          const a = src[i + 3];
          red += src[i] * a; green += src[i + 1] * a; blue += src[i + 2] * a; alpha += a;
        }
      }
      if (!alpha) continue;
      const o = (y * w + x) * 4;
      rgba[o] = Math.round(red / alpha); rgba[o + 1] = Math.round(green / alpha); rgba[o + 2] = Math.round(blue / alpha);
      rgba[o + 3] = Math.round(alpha / ((right - left) * (bottom - top)));
    }
  }
  return { w, h, rgba };
}

/**
 * canvas.drawImage(img, x, y, w, h) with smoothing. A side that shrinks to half or less is first made smaller by
 * averaging; then img is sampled at pixel centres, blending the four nearest pixels. Colours count by their
 * opacity. `over` lays it on top of what is there; without it the canvas must be empty there.
 */
async function drawImage(canvas, source, { x, y, w, h }, { over = false, breathe }) {
  const nx = Math.max(1, Math.floor(source.w / w)), ny = Math.max(1, Math.floor(source.h / h));
  const img = await averaged(source, nx, ny, breathe);
  const { data: out } = canvas, { rgba: src } = img;
  // Destination pixels whose centre falls inside the drawn picture, with their source columns.
  const columns = [];
  for (let px = Math.max(0, Math.floor(x)); px < Math.min(canvas.w, Math.ceil(x + w)); px++) {
    const u = (px + 0.5 - x) / w * source.w / nx - 0.5;
    if (u < -0.5 || u > source.w / nx - 0.5) continue;
    const at = Math.max(0, Math.min(img.w - 1, u)), left = Math.floor(at);
    columns.push(px * 4, left * 4, Math.min(img.w - 1, left + 1) * 4, at - left);
  }
  for (let py = Math.max(0, Math.floor(y)); py < Math.min(canvas.h, Math.ceil(y + h)); py++) {
    await breathe();
    const v = (py + 0.5 - y) / h * source.h / ny - 0.5;
    if (v < -0.5 || v > source.h / ny - 0.5) continue;
    const at = Math.max(0, Math.min(img.h - 1, v)), top = Math.floor(at), fy = at - top;
    const row0 = top * img.w * 4, row1 = Math.min(img.h - 1, top + 1) * img.w * 4, line = py * canvas.w * 4;
    for (let c = 0; c < columns.length; c += 4) {
      const o = line + columns[c], x0 = columns[c + 1], x1 = columns[c + 2], fx = columns[c + 3];
      const a = row0 + x0, b = row0 + x1, d = row1 + x0, e = row1 + x1;
      const wa = (1 - fx) * (1 - fy) * src[a + 3], wb = fx * (1 - fy) * src[b + 3];
      const wd = (1 - fx) * fy * src[d + 3], we = fx * fy * src[e + 3], opacity = wa + wb + wd + we;
      if (!opacity) continue;
      const red = Math.round((src[a] * wa + src[b] * wb + src[d] * wd + src[e] * we) / opacity);
      const green = Math.round((src[a + 1] * wa + src[b + 1] * wb + src[d + 1] * wd + src[e + 1] * we) / opacity);
      const blue = Math.round((src[a + 2] * wa + src[b + 2] * wb + src[d + 2] * wd + src[e + 2] * we) / opacity);
      const alpha = Math.round(opacity);
      if (!over) {
        out[o] = red; out[o + 1] = green; out[o + 2] = blue; out[o + 3] = alpha;
        continue;
      }
      const sa = alpha / 255;
      if (sa <= 0) continue;
      const da = out[o + 3] / 255 * (1 - sa), oa = sa + da;
      out[o] = (red * sa + out[o] * da) / oa;
      out[o + 1] = (green * sa + out[o + 1] * da) / oa;
      out[o + 2] = (blue * sa + out[o + 2] * da) / oa;
      out[o + 3] = oa * 255;
    }
  }
}

/** An empty canvas, optionally filled with one [r, g, b, a] colour. */
function newCanvas(w, h, fill) {
  const data = new Uint8ClampedArray(w * h * 4);
  if (fill) {
    const [r, g, b, a] = fill;
    data[0] = r; data[1] = g; data[2] = b; data[3] = a;
    for (let done = 4; done < data.length; done *= 2) data.copyWithin(done, 0, done);
  }
  return { w, h, data };
}

const canvasPng = async ({ w, h, data }) => bytesToDataUrl(await encodePngRgba(w, h, data), PNG);

/* ---------- resize ---------- */

const focus = (v) => Math.max(0, Math.min(100, jsNumber(v) ?? 50)) / 100;

/**
 * Geometry of a resize (verbatim from index.html / play.html).
 * @returns {{ cw, ch, dx, dy, dw, dh }|null}
 */
export function resizePlan(sw, sh, mode, tw, th, focusX, focusY) {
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
  // Fill and crop. A position is a percentage of the available travel on that axis.
  const scale = Math.max(bw / sw, bh / sh);
  const dw = sw * scale, dh = sh * scale;
  return { cw: bw, ch: bh, dx: (bw - dw) * focus(focusX), dy: (bh - dh) * focus(focusY), dw, dh };
}

/** The size a resize asks for, checked: { width, height }, where 0 means "not set". */
export function resizeTarget(width, height) {
  const target = { width: Math.max(0, wholeNumber(width, 0)), height: Math.max(0, wholeNumber(height, 0)) };
  if (!target.width && !target.height) throw new NanoodleError("set a width or height to resize to", { code: "invalid-setting" });
  assertOutputSize(target.width, target.height);
  return target;
}

function assertOutputSize(w, h) {
  if (w > MAX_IMAGE_DIM || h > MAX_IMAGE_DIM) {
    throw new NanoodleError(`the resized image would be ${w || "?"}×${h || "?"} — at most ${MAX_IMAGE_DIM} pixels a side`, { code: "invalid-setting" });
  }
}

/**
 * Resize/crop an image URL. mode: fit | fill | exact. A PNG stays a PNG and needs no other program.
 * Anything else comes back as a JPEG, or as a PNG when some of the result is see-through. The size is only
 * limited in pixels: whether the result fits into a request is up to the step that sends it.
 */
export async function resizeCropImage(url, mode, width, height, { fetch, signal, focusX, focusY } = {}) {
  throwIfAborted(signal);
  const target = resizeTarget(width, height);
  const bytes = await mediaBytes(url, { fetch, signal, noPage: true });
  const planFor = (w, h) => {
    const plan = resizePlan(w, h, mode || "fit", target.width, target.height, focusX, focusY);
    assertOutputSize(plan.cw, plan.ch);
    return plan;
  };
  const type = sniffMime(bytes);
  if (type === PNG) {
    const breathe = breather(signal);
    const img = await pngPixels(bytes, breathe);
    const p = planFor(img.w, img.h);
    const canvas = newCanvas(p.cw, p.ch);
    await drawImage(canvas, img, { x: p.dx, y: p.dy, w: p.dw, h: p.dh }, { breathe });
    return canvasPng(canvas);
  }
  if (inBrowserPage()) return browserResize(bytes, null, planFor, signal);
  if (type === SVG) return drawSvg(bytes, null, planFor, signal);
  return withTemp(async (dir) => {
    const { file, turn, alpha, w, h } = await writePicture(dir, "image", bytes, String(url?.url ?? url), signal);
    const { cw, ch, dw, dh } = planFor(w, h);
    const scale = dw === cw && dh === ch ? [`scale=${cw}:${ch}`]
      : [`scale=${cw}:${ch}:force_original_aspect_ratio=increase`, `crop=${cw}:${ch}:(iw-ow)*${focus(focusX)}:(ih-oh)*${focus(focusY)}:exact=1`];
    const draw = async (ending, filters, ...more) => {
      const out = file + ending;
      await ffmpeg(["-i", file, "-vf", [...turn, ...filters].join(","), "-frames:v", "1", ...more, out], { signal });
      return readOutput(out);
    };
    if (alpha) {
      const png = await draw(".out.png", [...ON_BLACK, ...scale, "format=gbrap16le", "unpremultiply=inplace=1"], "-pix_fmt", "rgba");
      if (seeThrough(await decodePng(png, false, breather(signal)))) return bytesToDataUrl(png, PNG);
    }
    return bytesToDataUrl(await draw(".out.jpg", scale, "-q:v", "2"), JPEG);
  });
}

export function seeThrough({ rgba }) {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return true;
  return false;
}

/* ---------- fitting a picture into a request (more in image-fit.mjs) ---------- */

/**
 * Shrink an image to fit a decision model's limits (⚖️ Decide): long edge ≤ maxDim and the
 * data: URL ≤ budget characters. JPEG on white (a transparent PNG can't turn black), stepping
 * quality down, then size, until it fits — the twin of the browser's canvas decideFitImage.
 * In a browser, paint on canvas. On the command line this needs ffmpeg.
 */
export async function fitImageJpeg(url, maxDim, budget, { fetch, signal } = {}) {
  const bytes = await mediaBytes(url, { fetch, signal, noPage: true });
  if (inBrowserPage()) {
    const image = await browserPicture(bytes, signal);
    const { naturalWidth: w, naturalHeight: h } = image;
    let scale = Math.min(1, maxDim / Math.max(w, h));
    for (let round = 0; round < 6; round++, scale *= 0.75) {
      throwIfAborted(signal);
      const size = { cw: Math.max(1, Math.round(w * scale)), ch: Math.max(1, Math.round(h * scale)) };
      const pen = painted(image, size, true);
      for (const quality of [0.85, 0.72, 0.60, 0.48]) {
        const result = pen.canvas.toDataURL(JPEG, quality);
        if (result.length <= budget) return result;
      }
    }
    throw new NanoodleError("couldn’t shrink an image small enough for the decision model", { code: "body-too-large" });
  }
  return withTemp(async (dir) => {
    const { file, turn, w: sw, h: sh } = await writePicture(dir, "image", bytes, String(url?.url ?? url), signal);
    let s = Math.min(1, maxDim / Math.max(sw, sh));
    const qs = [3, 5, 8, 12]; // mjpeg -q:v (2 = best … 31 = worst) ≈ canvas quality 0.85 → 0.48
    for (let round = 0; round < 6; round++) {
      const w = Math.max(2, Math.round(sw * s / 2) * 2), h = Math.max(2, Math.round(sh * s / 2) * 2);
      for (const q of qs) {
        const out = `${file}.${round}-${q}.jpg`;
        await ffmpeg([
          "-i", file, "-filter_complex",
          `color=c=white:s=${w}x${h}[bg];[0:v]${[...turn, ...ON_BLACK, `scale=${w}:${h}`].join(",")},format=rgba[fg];[bg][fg]overlay=shortest=1:format=rgb:alpha=premultiplied,format=yuvj420p`,
          "-frames:v", "1", "-q:v", String(q), out,
        ], { signal });
        const result = bytesToDataUrl(await readOutput(out), JPEG);
        if (result.length <= budget) return result;
      }
      s *= 0.75;
    }
    throw new NanoodleError("couldn’t shrink an image small enough for the decision model", { code: "body-too-large" });
  });
}

/* ---------- inpaint mask ---------- */

/**
 * Is this mask a cutout? It has see-through parts, and colors or one flat tone: its shape is the mask. Brush strokes are white
 * already, and a drawn mask has dark and light parts in shades of grey. Very faint pixels do not tell their color.
 */
async function isCutout({ w, h, data }, breathe) {
  let clear = false, white = true, seen = 0, hued = 0, dark = 255, light = 0;
  for (let y = 0; y < h; y++) {
    await breathe();
    for (let i = y * w * 4, end = i + w * 4; i < end; i += 4) {
      const a = data[i + 3];
      if (a < 250) clear = true;
      if (!a) continue;
      // A canvas keeps a color multiplied by its opacity, in whole numbers, so a faint one comes back changed.
      const shown = (c) => Math.round(Math.round(data[i + c] * a / 255) * 255 / a), red = shown(0), green = shown(1), blue = shown(2);
      const low = Math.min(red, green, blue), high = Math.max(red, green, blue);
      if (low < 250) white = false;
      if (a < 32) continue;
      seen++;
      if (high - low > 24) hued++;
      dark = Math.min(dark, high);
      light = Math.max(light, low);
    }
  }
  return clear && !white && (hued > seen / 100 || light - dark < 96);
}

/** The mask that goes out for a canvas: on black, and a cutout in white. */
async function onBlack(canvas, breathe) {
  const { data } = canvas, cutout = await isCutout(canvas, breathe);
  for (let i = 0; i < data.length; i += 4) {
    for (let c = i; c < i + 3; c++) data[c] = (cutout ? 255 : data[c]) * data[i + 3] / 255;
    data[i + 3] = 255;
  }
  return canvasPng(canvas);
}

/**
 * Inpaint mask prep (play.html `maskToSource` / index.html canvas path):
 * composite the mask onto opaque black at the **source image's** exact pixel size
 * so maskDataUrl dimensions always match imageDataUrl. White (or opaque white-on-
 * transparent brush strokes) = repaint; black = keep. A cutout becomes white, whatever its colors. Two PNGs need no other program.
 *
 * @param {string} maskUrl data: or http(s)
 * @param {string} sourceUrl data: or http(s) — dimensions only (pixels not sent as mask)
 * @returns {Promise<string>} data:image/png;base64,…
 */
export async function maskToSource(maskUrl, sourceUrl, { fetch, signal } = {}) {
  throwIfAborted(signal);
  if (!maskUrl) throw new NanoodleError("couldn't read the mask", { code: "missing-input" });
  if (!sourceUrl) throw new NanoodleError("couldn't read the source image", { code: "missing-input" });
  const source = await mediaBytes(sourceUrl, { fetch, signal, noPage: true });
  const mask = await mediaBytes(maskUrl, { fetch, signal, noPage: true });
  /** Name the picture that failed, unless something else ended the work. */
  const reading = async (what, work) => {
    try { return await work(); }
    catch (e) {
      if (isFinal(e) || e.tooLarge) throw e;
      throw unreadable(`couldn't read ${what}`, e);
    }
  };

  const breathe = breather(signal);
  const size = await reading("the source image", async () => await ownPixels(source, { signal, breathe }) ??
    withTemp((dir) => writePicture(dir, "source", source, String(sourceUrl), signal)));
  const { w, h } = size;
  if (w * h > MAX_IMAGE_DIM * MAX_IMAGE_DIM) throw oversized(`the source image is too large (${w}×${h})`);
  const img = await reading("the mask", () => ownPixels(mask, { signal, breathe, size }));
  if (img) {
    const canvas = newCanvas(w, h);
    await drawImage(canvas, img, { x: 0, y: 0, w, h }, { breathe });
    return onBlack(canvas, breathe);
  }
  return withTemp((dir) => reading("the mask", async () => {
    const { file, turn, alpha } = await writePicture(dir, "mask", mask, String(maskUrl), signal), out = file + ".out.png";
    const kept = alpha ? ["format=gbrap16le", "unpremultiply=inplace=1", "format=rgba"] : ["format=rgb24"];
    await ffmpeg(["-i", file, "-vf", [...turn, ...ON_BLACK, `scale=${w}:${h}:flags=bilinear`, ...kept].join(","), "-frames:v", "1", "-pix_fmt", alpha ? "rgba" : "rgb24", "-pred", "none", out], { signal });
    const png = await readOutput(out);
    if (!alpha) return bytesToDataUrl(png, PNG);
    const { rgba } = await decodePng(png, false, breathe);
    return onBlack({ w, h, data: rgba }, breathe);
  }));
}

/* ---------- composite (Edge Styles S3) ---------- */

/**
 * Layout geometry for composite: given source sizes, a layout
 * (layer = every image on the first, over = vertical stack, row =
 * horizontal strip, grid = near-square cells) and a gap, return the
 * canvas size and each image's dest rect. over/row scale every image to
 * the shared cross-axis size; grid contain-fits each image into the
 * largest cell, centered. `place` is for layer: scale in percent of the
 * largest size that fits, x and y in percent of the room that is left.
 */
export function compositePlan(sizes, layout = "over", gap = 0, place = {}) {
  const n = sizes.length;
  if (!n) return null;
  const g = Math.max(0, Math.round(gap) || 0);
  const placements = [];
  if (layout === "layer") {
    // The order of the sums is that of the website: 45 pixels at 70 % are 31.499…, not 31.5.
    const [{ w: W, h: H }, ...rest] = sizes;
    placements.push({ x: 0, y: 0, w: W, h: H });
    for (const [i, s] of rest.entries()) {
      const slot = s.slot ?? i + 2;
      const read = key => jsNumber(place[key + slot]) ?? jsNumber(place[key]) ?? 50;
      const size = Math.min(1000, Math.max(1, read("scale"))) / 100, across = read("x") / 100, down = read("y") / 100;
      const fit = Math.min(W / s.w, H / s.h) * size;
      const w = Math.max(1, Math.round(s.w * fit)), h = Math.max(1, Math.round(s.h * fit));
      placements.push({ x: Math.round((W - w) * across), y: Math.round((H - h) * down), w, h });
    }
    return { width: W, height: H, placements };
  }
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

/**
 * Composite 2+ images into one PNG (data URL): contact sheets, view
 * boards, before/after stacks. Source-over alpha compositing.
 */
export async function compositeImages(urls, { layout = "over", gap = 0, background = "transparent", slots, ...place } = {}, { fetch, signal } = {}) {
  if (!urls || urls.length < 2) throw new NanoodleError("Connect at least two pictures.", { code: "missing-input" });
  throwIfAborted(signal);
  const tooLarge = () => unreadable("composite: result would exceed the max image dimension");
  const breathe = breather(signal);
  if (layout === "layer") {
    // Sort only the overlays. Keep port/list order for ties and decode one picture at a time.
    const [base, ...overlays] = urls.map((url, i) => {
      const slot = slots?.[i] ?? i + 1;
      return { url, slot, rank: jsNumber(place["z" + slot]) ?? slot - 1 };
    });
    overlays.sort((a, b) => a.rank - b.rank);
    let canvas;
    for (const { url, slot } of [base, ...overlays]) {
      const image = await loadPixels(url, { fetch, signal }, breathe);
      const [first, laid] = compositePlan([canvas ?? image, { w: image.w, h: image.h, slot }], layout, 0, place).placements;
      const at = canvas ? laid : first;
      canvas ??= newCanvas(image.w, image.h, compositeBackground(background));
      await drawImage(canvas, image, at, { over: true, breathe });
    }
    return canvasPng(canvas);
  }
  const images = [];
  let pixels = 0;
  for (const url of urls) {
    const image = await loadPixels(url, { fetch, signal }, breathe);
    images.push(image);
    // Scaling is never below 1 here. Reject an impossible canvas while
    // collecting inputs instead of retaining every decoded image first.
    pixels += image.w * image.h;
    if (pixels > MAX_IMAGE_DIM * MAX_IMAGE_DIM) throw tooLarge();
  }
  const { width, height, placements } = compositePlan(images, layout, gap);
  if (!(width <= MAX_IMAGE_DIM && height <= MAX_IMAGE_DIM)) throw tooLarge();
  const canvas = newCanvas(width, height, compositeBackground(background));
  for (const [i, image] of images.entries()) await drawImage(canvas, image, placements[i], { over: true, breathe });
  return canvasPng(canvas);
}
