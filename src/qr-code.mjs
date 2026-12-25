/**
 * QR code: what it holds, and the black and white look, alone and on a picture. The other looks, and a code with a
 * texture, a color or a picture of its own, are drawn in a browser (page-drawing.mjs). The website's module writes the code
 * itself for both.
 */
import { breather, throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { headless } from "./ffmpeg.mjs";
import { isNode } from "./http.mjs";
import { drawnPicture, encodePngRgba, loadPixels } from "./image-ops.mjs";
import { bytesToDataUrl } from "./media.mjs";
import { textureMix } from "./texture-recipe.mjs";

const NO_TEXT = "Type a link or some text for the QR code.";
const TOO_LONG = "That’s too long for a QR code. Use a shorter link.";
const TOO_SMALL = "The picture is too small for this QR code. Use a larger picture or a shorter link.";
/** The bytes that a code of each size holds with level M, from version 3, 37 squares a side with its border, to version 20. */
const HOLDS = [42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450, 504, 560, 624, 666];
const SIZE = 1024;

// contents() of the website's module. The pre-run check needs it where that module cannot be loaded.
const ENDINGS = new Set(("com org net edu gov info biz io ai app dev co me tv gg xyz shop store site online cafe page link bio art studio agency cloud tech club "
  + "uk us ca au nz ie de fr es pt it nl be ch at dk se no fi pl cz gr eu jp kr cn in br mx ar cl za").split(" "));
const BARE_LINK = /^((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,}))(?::\d+)?([/?#]\S*)?$/i;

const byteLength = (text) => new TextEncoder().encode(text).length;

/** What the code will hold: the text without outer spaces, and with https:// in front of a bare domain. Throws when no code can hold it. */
export function qrContents(text) {
  const words = String(text ?? "").trim(), fits = (s) => byteLength(s) <= HOLDS.at(-1);
  if (!words) throw new NanoodleError(NO_TEXT, { code: "missing-input" });
  const tooLong = () => new NanoodleError(TOO_LONG, { code: "invalid-input" });
  if (!fits(words)) throw tooLong();
  const [, host, ending, rest] = BARE_LINK.exec(words) ?? [];
  const bare = host && !/[a-z]\.[A-Z][a-z]/.test(host) // "end.Start" is a missing space
    && (ENDINGS.has(ending.toLowerCase()) || /^www\./i.test(words) || (rest && host === host.toLowerCase()));
  const holds = bare ? "https://" + words : words;
  if (!fits(holds)) throw tooLong();
  return holds;
}

/** The settings that change a side of the look: the code, or what is behind it. */
export const SIDE_FIELDS = ["codeTexture", "codeColor", "backTexture", "backColor"];

/** Does this code have more of its own than a look? Its pictures count too: `has` says whether a port brings one. */
export const ownSides = (fields, has) => has("material") || has("background") || SIDE_FIELDS.some((field) => fields[field]);

/** Refuse a texture that was not made by the Texture maker, or not saved whole. A picture on `port` takes its place. */
export function checkSides(fields, has) {
  for (const [field, port] of [["codeTexture", "material"], ["backTexture", "background"]]) {
    const own = fields[field];
    if (own && typeof own === "object" && !has(port) && !textureMix(own)) {
      throw new NanoodleError(`${field} does not hold a whole Texture maker recipe. Make the texture again, or choose one by its name.`, { code: "invalid-setting" });
    }
  }
}

/** The error of a look that lacks its browser, with the way out that needs none. */
export function orPlain(error) {
  if (!isNode()) return error; // plain is not drawn in a page either
  return new NanoodleError(`${error.message.replace(/[^.]$/, "$&.")} Or set look to plain: that QR code needs no other program, unless it lies on an SVG.`, { code: error.code });
}

/** About the share of a soft edge that lies before `t`, which is counted in widths of its blur. */
const soft = (t) => 1 / (1 + Math.exp(-1.7 * t));

/** The pixels of a square and of the whole tile, n squares a side, on a picture whose shorter side is `short`. */
function tileSize(short, n) {
  const cell = Math.max(6, Math.round(short * 0.3 / n)), side = cell * n;
  if (side > short * 0.6) throw new NanoodleError(TOO_SMALL, { code: "media-failed" });
  return { cell, side };
}

/** Refuse a picture that is sure to be too small for the code of this text. It holds for every look. */
export function checkQrPicture(text, { short }) {
  if (!short) return;
  const bytes = byteLength(qrContents(text));
  tileSize(short, 37 + 4 * HOLDS.findIndex((most) => bytes <= most));
}

/** Where a tile of n squares a side lies on a picture of w × h: { cell, left, top, side }. */
export function tilePlace(w, h, n, place) {
  const short = Math.min(w, h), { cell, side } = tileSize(short, n), gap = Math.round(short * 0.045);
  if (place === "center") return { cell, side, left: (w - side) >> 1, top: (h - side) >> 1 };
  return {
    cell, side,
    left: /^(top|bottom) left$/.test(place) ? gap : w - side - gap,
    top: /^top (left|right)$/.test(place) ? gap : h - side - gap,
  };
}

/** Lay the code on a picture: a white tile with round corners and a soft shadow. The picture becomes opaque, on black. */
async function setOn({ w, h, rgba }, squares, n, place, breathe) {
  const { cell, side, left, top } = tilePlace(w, h, n, place);
  const blur = cell * 1.25, radius = cell * 1.5, far = 6 * cell; // further away the shadow changes nothing
  const shade = (from) => (at) => soft((at + 0.5 - from) / blur) - soft((at + 0.5 - from - side) / blur);
  const across = shade(left), down = shade(top + cell * 0.6);
  const intoCorner = (at) => Math.max(0, radius - at - 0.5, at + 0.5 - (side - radius)); // how far past the middle of a corner's circle
  for (let y = 0; y < h; y++) {
    await breathe();
    const beside = y < top - far || y >= top + side + far;
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4, alpha = rgba[p + 3] / 255, near = !beside && x >= left - far && x < left + side + far;
      const u = x - left, v = y - top, onTile = near && u >= 0 && v >= 0 && u < side && v < side;
      const tile = onTile ? Math.min(1, Math.max(0, radius + 0.5 - Math.hypot(intoCorner(u), intoCorner(v)))) : 0;
      const ink = onTile && squares[Math.floor(v / cell) * n + Math.floor(u / cell)] ? 0 : 255;
      const under = near ? (1 - 0.45 * across(x) * down(y)) * (1 - tile) : 1;
      for (let c = 0; c < 3; c++) rgba[p + c] = Math.round(rgba[p + c] * alpha * under + ink * tile);
      rgba[p + 3] = 255;
    }
  }
}

/** The black and white look: a PNG of 1024 × 1024 pixels, or the picture it is set on, as large and as `drawnPicture` writes it. */
export async function plainQr(text, picture, place, { fetch, signal } = {}) {
  const { qr, squaresFor } = await headless(() => import("./page-assets/qr/qr.mjs"));
  throwIfAborted(signal);
  const squares = squaresFor(qr(qrContents(text))), n = Math.sqrt(squares.length), breathe = breather(signal);
  if (picture) {
    const pixels = await loadPixels(picture, { fetch, signal }, breathe);
    await setOn(pixels, squares, n, place, breathe);
    return drawnPicture(pixels, signal);
  }
  const cell = Math.floor(SIZE / n), edge = (SIZE - n * cell) >> 1, rgba = new Uint8Array(SIZE * SIZE * 4).fill(255);
  squares.forEach((dark, i) => {
    const from = edge + (i % n) * cell, row = edge + Math.floor(i / n) * cell;
    if (dark) for (let y = row; y < row + cell; y++) for (let x = from; x < from + cell; x++) rgba.fill(0, (y * SIZE + x) * 4, (y * SIZE + x) * 4 + 3);
  });
  return bytesToDataUrl(await encodePngRgba(SIZE, SIZE, rgba), "image/png");
}
