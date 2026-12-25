/**
 * Making a picture small enough to ride in a request, while keeping as much of it as possible.
 *
 * A browser does this with its own canvas, Node with sharp. Where neither can read the picture,
 * resizeCropImage does: PNG without another program, anything else with ffmpeg (Node only). Node never
 * gives an SVG to sharp: Chromium draws it, so that it looks the same in every executor.
 */
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { isFinal } from "./ffmpeg.mjs";
import { isNode } from "./http.mjs";
import { drawSvg, encodePngRgba, loadPixels, MAX_IMAGE_DIM, resizeCropImage, resizePlan } from "./image-ops.mjs";
import { bytesToDataUrl, isDataUrl, mediaBytes, MEDIA_INLINE_MAX, sniffMime } from "./media.mjs";
import { headerSize } from "./picture-size.mjs";

/** Room for one picture in a request, less some for the rest of the JSON around it (model, prompt, options). */
export const INLINE_IMAGE_BUDGET = MEDIA_INLINE_MAX - 128 * 1024;

/** Long sides to try after the picture's own size. Each step halves the pixels. */
const SIDES = [4096, 2896, 2048, 1448, 1024, 724, 512];
/** JPEG qualities to try at each size, out of 100. */
const QUALITIES = [92, 80];
const PNG = "image/png", JPEG = "image/jpeg", SVG = "image/svg+xml";
/** Is this a vector drawing, by its bytes or by the type it says it has? */
const isVector = (bytes, url) => sniffMime(bytes) === SVG || /^data:image\/svg/i.test(url);
/** The kinds that models read. */
const READ_BY_MODELS = [PNG, JPEG, "image/webp"];
/** A picture of another kind is drawn with at most this long a side, a vector drawing also with at least that. */
const DRAWN_MOST = 4096, DRAWN_LEAST = 1024;

/** The sizes to try, largest first: its own, unless that is more than any decoder here takes, then smaller ones. */
function sizesFor({ w, h }) {
  const own = Math.min(MAX_IMAGE_DIM, Math.max(w, h));
  return [own, ...SIDES.filter((side) => side < own)].map((side) => {
    const { cw, ch } = resizePlan(w, h, "fit", side, side);
    return { w: cw, h: ch };
  });
}

/* ---------- three ways to read and redraw a picture ----------
   Each gives { w, h, opaque, draw(size, quality) }: the upright size, whether no pixel is see-through
   (false for a vector drawing, because looking means drawing it), and the picture as a data: URL at a size,
   as JPEG when a quality is given and as PNG otherwise.
   draw gives null for a size it cannot make. */

const hasCanvas = () => typeof createImageBitmap === "function"
  && (typeof OffscreenCanvas === "function" || typeof document !== "undefined");

/** Is this an SVG for Chromium? A page draws it on its own canvas. */
const isForChromium = (bytes, url) => isNode() && !hasCanvas() && isVector(bytes, url);

const imageElement = (url) => new Promise((done, failed) => {
  const image = new Image();
  image.onload = () => done(image);
  image.onerror = () => failed(new NanoodleError("couldn't read that image", { code: "media-failed" }));
  image.src = url;
});

async function canvasPicture(bytes, url) {
  const mime = sniffMime(bytes), drawing = isVector(bytes, url);
  // Browsers make no bitmap from a vector drawing, only an image element.
  const bitmap = drawing ? await imageElement(bytesToDataUrl(bytes, SVG)) : await createImageBitmap(new Blob([bytes], { type: mime }));
  const natural = { w: bitmap.naturalWidth ?? bitmap.width, h: bitmap.naturalHeight ?? bitmap.height };
  const paint = ({ w, h }) => {
    const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement("canvas"), { width: w, height: h });
    const pen = canvas.getContext("2d");
    if (!pen) return null;
    // Over its limit a phone browser hands out a canvas that ignores every stroke, and the picture
    // would come out blank. See whether one dot stays.
    pen.fillRect(w - 1, h - 1, 1, 1);
    if (pen.getImageData(w - 1, h - 1, 1, 1).data[3] !== 255) return null;
    pen.clearRect(w - 1, h - 1, 1, 1);
    pen.imageSmoothingQuality = "high";
    pen.drawImage(bitmap, 0, 0, w, h);
    return { canvas, pen };
  };
  const seeThrough = () => {
    for (const size of sizesFor(natural)) {
      const painted = paint(size);
      if (!painted) continue;
      for (let y = 0; y < size.h; y += 256) {
        const { data } = painted.pen.getImageData(0, y, size.w, Math.min(256, size.h - y));
        for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
      }
      return false;
    }
    return true;
  };
  return {
    ...natural,
    opaque: mime === JPEG || (!drawing && !seeThrough()),
    async draw(size, quality) {
      const canvas = paint(size)?.canvas;
      if (!canvas) return null;
      const type = quality ? JPEG : PNG, q = quality && quality / 100;
      const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type, quality: q })
        : await new Promise((done) => canvas.toBlob(done, type, q));
      return blob && bytesToDataUrl(new Uint8Array(await blob.arrayBuffer()), type);
    },
  };
}

async function sharpPicture(bytes) {
  const { default: sharp } = await import("sharp");
  const open = () => sharp(bytes, { failOn: "error" });
  const { hasAlpha, autoOrient, ...stored } = await open().metadata();
  // Browsers show a WebP as it is stored, whatever turn the camera noted in it.
  const turns = sniffMime(bytes) !== "image/webp", { width: w, height: h } = turns ? autoOrient : stored;
  return {
    w, h,
    opaque: !hasAlpha || (await open().stats()).isOpaque,
    async draw(size, quality) {
      const image = (turns ? open().autoOrient() : open()).resize(size.w, size.h, { fit: "fill" });
      const made = await (quality ? image.jpeg({ quality }) : image.png({ compressionLevel: 9, adaptiveFiltering: true })).toBuffer();
      return bytesToDataUrl(made, quality ? JPEG : PNG);
    },
  };
}

/** This one picks the kind of file itself: PNG or JPEG for the kinds that models read, PNG for all others. So one try at each size. */
async function plainPicture(bytes, url, io) {
  const { w, h, rgba } = await loadPixels(url, io);
  const source = READ_BY_MODELS.includes(sniffMime(bytes)) ? url : bytesToDataUrl(await encodePngRgba(w, h, rgba), PNG);
  return { w, h, opaque: false, draw: (size) => resizeCropImage(source, "exact", size.w, size.h, io) };
}

/** The ways to read this picture here, best first. */
function waysToOpen(bytes, url) {
  const ways = hasCanvas() ? [canvasPicture] : isNode() && !isForChromium(bytes, url) ? [sharpPicture] : [];
  // In a browser only the PNG code works. The rest would ask for Node modules, which a page may not even try to load.
  if (isNode() || sniffMime(bytes) === PNG) ways.push(plainPicture);
  return ways;
}

/** The largest version within the budget: { url, from, to }, or null when even the smallest is over it. */
async function shrink(picture, budget, signal) {
  const from = { w: picture.w, h: picture.h };
  for (const to of sizesFor(from)) {
    for (const quality of picture.opaque ? QUALITIES : [null]) {
      throwIfAborted(signal);
      const url = await picture.draw(to, quality);
      if (url && url.length <= budget) return { url, from, to };
    }
  }
  return null;
}

/**
 * Return `url` unchanged when it already fits the inline send budget; otherwise a version that does.
 * NanoGPT has no upload endpoint: media rides base64 inside a request body of about 4.4 MB (verified
 * live: 413 FUNCTION_PAYLOAD_TOO_LARGE at 4.5 MB). A picture without see-through parts becomes a JPEG at
 * its own size, and loses pixels only when that is still too large. One with see-through parts stays a
 * PNG. http(s) URLs pass through, because they ride by reference.
 *
 * @param {{ budget?: number, fetch?: typeof fetch, signal?: AbortSignal,
 *   onShrink?: (sizes: { from: { w: number, h: number }, to: { w: number, h: number } }) => void }} [options]
 *   budget: most characters the data: URL may have. onShrink hears the size before and after, also when they are equal.
 */
export async function fitImageInline(url, { budget = INLINE_IMAGE_BUDGET, fetch, signal, onShrink } = {}) {
  if (!isDataUrl(url) || url.length <= budget) return url;
  const bytes = await mediaBytes(url);
  let failure = new NanoodleError("this browser cannot redraw pictures", { code: "media-failed" });
  for (const open of waysToOpen(bytes, url)) {
    let made;
    try {
      made = await shrink(await open(bytes, url, { fetch, signal }), budget, signal);
    } catch (e) {
      throwIfAborted(signal);
      failure = e;
      continue;
    }
    if (!made) throw new NanoodleError("image is too large to send inline even after resizing (~4 MB max) — use a smaller image", { code: "body-too-large" });
    onShrink?.({ from: made.from, to: made.to });
    return made.url;
  }
  throw new NanoodleError(
    `image is too large to send inline (~4 MB max) and couldn't be resized down (${failure?.message ?? failure}) — use a smaller image`,
    { code: typeof failure?.code === "string" && isFinal(failure) ? failure.code : "body-too-large", cause: failure });
}

/**
 * A picture given as data, as a model takes it: one that is no PNG, JPEG or WebP is drawn to a PNG, and
 * one over the model's limit is made smaller. Everything else, and every link, comes back unchanged.
 * @param {{ limit?: ((size: { w: number, h: number }) => { w: number, h: number })|null, fetch?: typeof fetch,
 *   signal?: AbortSignal, onShrink?: (sizes: { from: { w: number, h: number }, to: { w: number, h: number } }) => void }} [options]
 *   limit: see picture-size.mjs.
 */
export async function modelImage(url, { limit, fetch, signal, onShrink } = {}) {
  const [, kind] = /^data:(image\/[\w.+-]+)/i.exec(url ?? "") ?? [];
  if (!kind) return url;
  const readable = READ_BY_MODELS.includes(kind.toLowerCase().replace("/jpg", "/jpeg"));
  if (readable && !limit) return url;
  const bytes = await mediaBytes(url);
  const known = readable && headerSize(bytes);
  if (readable && (!known || limit(known).w === known.w)) return url;
  const sizes = ({ w, h }) => {
    const from = readable ? { w, h } : drawnSize({ w, h }, isVector(bytes, url));
    return { from, to: limit?.(from) ?? from };
  };
  const redrawn = async (open) => {
    const picture = await open(bytes, url, { fetch, signal }), { from, to } = sizes(picture);
    return { from, to, made: await picture.draw(to, readable && picture.opaque ? QUALITIES[0] : null) };
  };
  // Drawn once, at the size that goes out.
  const inChromium = async () => {
    let size;
    const made = await drawSvg(bytes, PNG, (w, h) => {
      size = sizes({ w, h });
      return resizePlan(w, h, "exact", size.to.w, size.to.h);
    }, signal);
    return { ...size, made };
  };
  let failure;
  for (const draw of isForChromium(bytes, url) ? [inChromium] : waysToOpen(bytes, url).map((open) => () => redrawn(open))) {
    try {
      const { from, to, made } = await draw();
      if (!made) continue;
      if (to.w !== from.w || to.h !== from.h) onShrink?.({ from, to });
      return made;
    } catch (e) {
      throwIfAborted(signal);
      failure = e;
    }
  }
  // The model may still take one that is only too large.
  if (readable) return url;
  throw new NanoodleError(`models read PNG, JPEG and WebP pictures, and this one (${kind}) could not be turned into a PNG`
    + `${failure ? ` (${failure.message ?? failure})` : ""} — save it as a PNG first`,
    { code: failure?.code === "missing-tool" ? "missing-tool" : "media-failed", cause: failure });
}

/** The size at which a picture of another kind is drawn. */
function drawnSize({ w, h }, vector) {
  const long = Math.max(w, h);
  const scale = Math.min(DRAWN_MOST, vector ? Math.max(DRAWN_LEAST, long) : long) / long;
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

/** Upright size of the picture behind a link or in a data: URL, or null when it cannot be read. */
export async function pictureSize(url, { fetch, signal } = {}) {
  try {
    const bytes = await mediaBytes(url, { fetch, signal, what: "the picture" });
    let size = headerSize(bytes);
    if (!size && isForChromium(bytes, url)) await drawSvg(bytes, PNG, (w, h) => { size = { w, h }; return resizePlan(w, h, "exact", 1, 1); }, signal);
    if (size) return size;
    for (const open of waysToOpen(bytes, url)) {
      try {
        const { w, h } = await open(bytes, bytesToDataUrl(bytes), { fetch, signal });
        return { w, h };
      } catch { throwIfAborted(signal); }
    }
  } catch { throwIfAborted(signal); }
  return null;
}

/** The length of the smallest data: URL that fitImageInline can make of a picture. One that it cannot redraw stays as long as it is. */
export async function smallestInline(url, { fetch, signal } = {}) {
  let bytes;
  try { bytes = await mediaBytes(url); } catch { return url.length; }
  for (const open of waysToOpen(bytes, url)) {
    try {
      const picture = await open(bytes, url, { fetch, signal });
      const made = await picture.draw(sizesFor(picture).at(-1), picture.opaque ? QUALITIES.at(-1) : null);
      if (made) return Math.min(made.length, url.length);
    } catch { throwIfAborted(signal); }
  }
  return url.length;
}
