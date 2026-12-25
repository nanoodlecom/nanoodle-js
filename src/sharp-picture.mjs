/** Reading and redrawing a picture with sharp (Node only): PNG, JPEG, WebP, GIF, AVIF and SVG. */
import { bytesToDataUrl } from "./media.mjs";

/** What an SVG is measured at, in dots per inch, and the least and most that sharp draws at. */
const SVG_DENSITY = 72, LEAST_DENSITY = 1, MOST_DENSITY = 100000;

/** See "three ways to read and redraw a picture" in image-fit.mjs. */
export async function sharpPicture(bytes) {
  const { default: sharp } = await import("sharp");
  const open = (density = SVG_DENSITY, more) => sharp(bytes, { failOn: "error", density, ...more });
  // Only the size is read here, so it may be that of a drawing too large to draw.
  const { autoOrient: { width: w, height: h }, hasAlpha, format } = await open(SVG_DENSITY, { limitInputPixels: false }).metadata();
  return {
    w, h,
    opaque: !hasAlpha || (format !== "svg" && (await open().stats()).isOpaque),
    async draw(size, quality) {
      // A vector drawing is drawn at the size asked for, so it stays sharp and a huge one can be read.
      const density = format === "svg" ? Math.min(MOST_DENSITY, Math.max(LEAST_DENSITY, SVG_DENSITY * Math.max(size.w / w, size.h / h))) : undefined;
      const image = open(density).autoOrient().resize(size.w, size.h, { fit: "fill" });
      const made = await (quality ? image.jpeg({ quality }) : image.png({ compressionLevel: 9 })).toBuffer();
      return bytesToDataUrl(made, quality ? "image/jpeg" : "image/png");
    },
  };
}
