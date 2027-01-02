/**
 * How large a picture is, and how large it may be for a model. Read from the first bytes of a file, so
 * nothing is decoded and nothing else is needed.
 */
import { catItem, modelId } from "./catalog.mjs";
import { rowOptions } from "./image-options.mjs";
import { sniffMime } from "./media.mjs";
import { PICTURE_SIDES, ruleFor } from "./model-rules.mjs";
import { imageSettings } from "./model-settings.mjs";
import { pngOrientation, takeJpegOrientation } from "./sprite-orientation.mjs";

/** Upright size of a PNG, JPEG, WebP or GIF: { w, h }. null for anything else, or a damaged start. */
export function headerSize(bytes) {
  const read = HEADERS[sniffMime(bytes)];
  if (!read) return null;
  try {
    const { w, h, tag = 1 } = read(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), bytes) ?? {};
    if (!(w > 0 && h > 0)) return null;
    return tag >= 5 ? { w: h, h: w } : { w, h };
  } catch { return null; } // it ends too early
}

const HEADERS = {
  "image/png": (view, bytes) => ({ w: view.getUint32(16), h: view.getUint32(20), tag: pngOrientation(bytes) }),
  "image/gif": (view) => ({ w: view.getUint16(6, true), h: view.getUint16(8, true) }),
  "image/jpeg": (view, bytes) => {
    // Segments before the picture data: FF, marker, big-endian size that counts itself.
    for (let p = 2; view.getUint8(p) === 0xff; ) {
      const marker = view.getUint8(p + 1);
      if (marker === 0xff) { p++; continue; } // padding
      // C0 to CF start a frame, except C4, C8 and CC.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { h: view.getUint16(p + 5), w: view.getUint16(p + 7), tag: takeJpegOrientation(bytes).tag };
      }
      if (marker === 0xda || marker === 0xd9) return null;
      p += 2 + view.getUint16(p + 2);
    }
    return null;
  },
  "image/webp": (view) => {
    const kind = view.getUint32(12);
    if (kind === 0x56503820) return { w: view.getUint16(26, true) & 0x3fff, h: view.getUint16(28, true) & 0x3fff }; // "VP8 "
    if (kind === 0x5650384c) { // "VP8L"
      const sides = view.getUint32(21, true);
      return { w: (sides & 0x3fff) + 1, h: ((sides >>> 14) & 0x3fff) + 1 };
    }
    if (kind !== 0x56503858) return null; // "VP8X"
    return { w: (view.getUint32(23, true) >>> 8) + 1, h: (view.getUint32(26, true) >>> 8) + 1 };
  },
};

/* ---------- the largest picture that a model takes ---------- */

/** The catalog list that has a step's model, "video" for the others. */
const LISTS = { llm: "chat", vision: "chat", game: "chat", draw2d: "chat", build3d: "chat", trainnet: "chat", animated: "chat", circuit: "chat", case: "chat", program: "chat", facerig: "chat", image: "image", edit: "image", inpaint: "image", model3d: "model3d" };

/** How many times longer the sides of an upscaler's result are. 1 when its size is no factor. */
export function upscaleFactor(item, { size, modelOpts }) {
  if (size !== "scale") return 1;
  const { fixed_upscale_factor: fixed, upscale_factor: chosen } = item?.supported_parameters || {};
  return Number(modelOpts?.upscale_factor) || fixed || (chosen ?? rowOptions(item).upscale_factor)?.default || 1;
}

/**
 * What the catalog says about the largest picture for a step: a function from a size { w, h } to the
 * size that fits, never a larger one, which keeps the shape. null when it says nothing.
 */
export function pictureLimit(catalog, type, fields) {
  const id = modelId({ fields }), list = LISTS[type] ?? "video", row = catItem(catalog, list, id) ?? { id };
  // An upscaler that lists only "scale" gets that, whatever is saved.
  return sizeLimit(row, list === "image" ? { ...fields, size: imageSettings({ type, fields }, row).send.size } : fields);
}

/** The same for one row of the catalog. */
export function sizeLimit(item, fields) {
  const params = item.supported_parameters || {}, own = params.input_image_constraints?.provider || {}, price = item.pricing || {};
  const [long, short] = ruleFor(PICTURE_SIDES, item.id) ?? [Infinity, Infinity];
  const width = own.max_width || price.max_input_width || Infinity, height = own.max_height || price.max_input_height || Infinity;
  // What an upscaler makes has a limit too, so its factor counts twice: once for each side.
  const pixels = Math.min(own.max_total_pixels || Infinity, (params.max_output_pixels || price.max_output_megapixels * 1e6 || Infinity) / upscaleFactor(item, fields) ** 2);
  if (Math.min(long, short, width, height, pixels) === Infinity) return null;
  return ({ w, h }) => {
    const side = Math.max(w, h);
    // Rounding the other side must not bring the pixels back over the limit.
    const byPixels = w * h > pixels ? Math.sqrt(pixels * 0.998 / (w * h)) : 1;
    const most = Math.floor(side * Math.min(1, long / side, short / Math.min(w, h), width / w, height / h, byPixels) + 1e-9);
    if (most >= side) return { w, h };
    const scaled = (length) => Math.max(1, Math.round(length * most / side));
    return { w: scaled(w), h: scaled(h) };
  };
}
