/** Reading and redrawing a picture with sharp (Node only): PNG, JPEG, WebP, GIF, AVIF and SVG. */
import { bytesToDataUrl } from "./media.mjs";

/** What an SVG is measured at, in dots per inch, and the most that sharp draws at. */
const SVG_DENSITY = 72, MOST_DENSITY = 100000;

/** See "three ways to read and redraw a picture" in image-fit.mjs. */
export async function sharpPicture(bytes) {
  const { default: sharp } = await import("sharp");
  const open = (density = SVG_DENSITY) => sharp(bytes, { failOn: "error", density });
  const { autoOrient: { width: w, height: h }, hasAlpha, format } = await open().metadata();
  return {
    w, h,
    opaque: !hasAlpha || (await open().stats()).isOpaque,
    async draw(size, quality) {
      // A vector drawing is drawn at the size asked for, so it stays sharp.
      const density = format === "svg" ? Math.min(MOST_DENSITY, SVG_DENSITY * Math.max(1, size.w / w, size.h / h)) : undefined;
      const image = open(density).autoOrient().resize(size.w, size.h, { fit: "fill" });
      const made = await (quality ? image.jpeg({ quality }) : image.png({ compressionLevel: 9 })).toBuffer();
      return bytesToDataUrl(made, quality ? "image/jpeg" : "image/png");
    },
  };
}
