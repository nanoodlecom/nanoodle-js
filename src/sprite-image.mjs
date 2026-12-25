import { decodeBitmap, decodeIcon } from "./sprite-bitmap.mjs";
import { MAX_IMAGE_DIM } from "./image-ops.mjs";
import { sniffMime } from "./media.mjs";
import { decodePngPixels } from "./png-decoder.mjs";
import { pngOrientation, orientImage } from "./sprite-orientation.mjs";

function checkDimensions(width, height) {
  if (height > MAX_IMAGE_DIM || width > (height <= 128 ? 16384 : MAX_IMAGE_DIM))
    throw new Error("dimensions exceed the sprite image limit");
}

// Node loads the maintained decoder only for formats that need it. Its native
// binaries are installed with the npm package. The editor uses native bitmaps.
async function decodeRaster(bytes, format) {
  const { default: sharp } = await import("sharp");
  try {
    const limitInputPixels = format === "JPEG" ? 16_777_216 : MAX_IMAGE_DIM ** 2;
    const image = sharp(bytes, { pages: 1, failOn: "error", limitInputPixels });
    const meta = await image.metadata();
    checkDimensions(meta.width, meta.height);
    // libavif interpolates 4:2:0 chroma the way the editor does. Metadata is
    // bounded above before the WebAssembly decoder allocates its pixel buffer.
    if (format === "AVIF") {
      const { decodeAvif } = await import("./sprite-avif.mjs");
      return await decodeAvif(bytes, checkDimensions);
    }
    // JPEG respects EXIF orientation. The editor displays WebP in stored orientation.
    if (format === "JPEG") image.autoOrient();
    const { info, data } = await image.toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
  } catch (error) {
    throw new Error("Invalid " + format + " sprite image: " + error.message, { cause: error });
  }
}

// All sprite inputs (textures, palettes and the renderer's strip) use the same
// straight-alpha pixel layout, independent of their on-disk encoding.
export async function decodeSpriteBytes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes[0] === 66 && bytes[1] === 77) return decodeBitmap(bytes);
  if (bytes[0] === 0 && bytes[1] === 0 && (bytes[2] === 1 || bytes[2] === 2) && bytes[3] === 0)
    return decodeIcon(bytes, decodeSpriteBytes);
  if (bytes[0] === 137 && bytes[1] === 80) {
    const { w, h, rgba } = await decodePngPixels(bytes, {
      maxDim: MAX_IMAGE_DIM,
      allowSpriteStrip: true,
      firstAnimationFrame: true,
    });
    return orientImage({ width: w, height: h, data: rgba }, pngOrientation(bytes));
  }
  if (bytes[0] === 255 && bytes[1] === 216) return decodeRaster(bytes, "JPEG");
  if (bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70) return decodeRaster(bytes, "GIF");
  if (sniffMime(bytes) === "image/avif") return decodeRaster(bytes, "AVIF");
  if (bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 &&
      bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) return decodeRaster(bytes, "WebP");
  throw new Error("Unsupported sprite image encoding. Expected PNG, JPEG, GIF, WebP, AVIF, BMP, ICO or CUR.");
}
