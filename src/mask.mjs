/** Mask: a picture of what is solid or bright in another one, in black and white only. */
import { breather, throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { encodePngRgba, loadPixels } from "./image-ops.mjs";
import { bytesToDataUrl } from "./media.mjs";

const failed = (message) => new NanoodleError(message, { code: "media-failed" });
const noSeeThrough = () => failed("This picture has no see-through parts. Connect a cutout, or go by brightness instead.");
const byBrightness = (from) => from === "brightness";

/** Refuse a picture that is sure to have no see-through parts, unless the mask goes by brightness. */
export function checkMaskSource({ solid }, from) {
  if (solid && !byBrightness(from)) throw noSeeThrough();
}

/**
 * 1 for every pixel within `reach` of one that is 1: dx² + dy² ≤ reach². First the distance up or down in each column,
 * then, in each row, how far to both sides every column reaches.
 */
async function spread(on, w, h, reach, breathe) {
  const far = new Uint16Array(w * h).fill(reach + 1), out = new Uint8Array(w * h);
  const step = (row, from) => {
    for (let x = 0; x < w; x++) {
      const d = on[row + x] ? 0 : (from < 0 ? reach : far[from + x]) + 1;
      if (d < far[row + x]) far[row + x] = d;
    }
  };
  for (let y = 0; y < h; y++) { await breathe(); step(y * w, (y - 1) * w); }
  for (let y = h - 2; y >= 0; y--) { await breathe(); step(y * w, (y + 1) * w); }
  const half = Array.from({ length: reach + 1 }, (_, d) => Math.floor(Math.sqrt(reach * reach - d * d)));
  for (let y = 0; y < h; y++) {
    await breathe();
    const edges = new Int32Array(w + 1), row = y * w;
    for (let x = 0; x < w; x++) {
      if (far[row + x] > reach) continue;
      edges[Math.max(0, x - half[far[row + x]])]++;
      edges[Math.min(w, x + half[far[row + x]] + 1)]--;
    }
    for (let x = 0, inside = 0; x < w; x++) { inside += edges[x]; out[row + x] = inside > 0 ? 1 : 0; }
  }
  return out;
}

/** 1 where the mask of a picture { w, h, rgba } is white. Both limits are moved into their range. */
export async function maskOf({ w, h, rgba }, { from, level = 50, grow = 0, invert = false } = {}, breathe = async () => {}) {
  const bright = byBrightness(from), least = Math.min(100, Math.max(1, level)) * 2.55;
  let on = new Uint8Array(w * h), solid = true, white = false;
  for (let i = 0; i < on.length; i++) {
    if (i % 65536 === 0) await breathe();
    const at = i * 4, alpha = rgba[at + 3];
    if (alpha < 255) solid = false;
    const value = bright ? (0.299 * rgba[at] + 0.587 * rgba[at + 1] + 0.114 * rgba[at + 2]) * alpha / 255 : alpha;
    on[i] = (value + 1e-6 >= least) !== invert ? 1 : 0; // 1e-6: the grey 51 is 50.99999999999999 bright, and 20 % are 51
  }
  if (!bright && solid) throw noSeeThrough();
  const reach = Math.round(Math.min(1000, Math.max(-1000, grow)));
  const swap = () => { for (let i = 0; i < on.length; i++) on[i] = 1 - on[i]; };
  if (reach < 0) swap();
  if (reach) on = await spread(on, w, h, Math.abs(reach), breathe);
  if (reach < 0) swap();
  for (let i = 0; i < on.length && !white; i++) white = on[i] === 1;
  if (!white) throw failed("Nothing is white in this mask. Change the cut-off, or swap black and white.");
  return on;
}

/** A mask with black and white turned round, for a model that changes the black part. */
export async function turnedMask(url, { fetch, signal } = {}) {
  const breathe = breather(signal), { w, h, rgba } = await loadPixels(url, { fetch, signal }, breathe);
  for (let i = 0; i < rgba.length; i += 4) {
    if (i % 262144 === 0) await breathe();
    for (let c = i; c < i + 3; c++) rgba[c] = 255 - rgba[c];
  }
  return bytesToDataUrl(await encodePngRgba(w, h, rgba), "image/png");
}

/** The mask of a picture as a PNG data URL of the same size. */
export async function maskImage(url, options, { fetch, signal } = {}) {
  throwIfAborted(signal);
  const breathe = breather(signal), picture = await loadPixels(url, { fetch, signal }, breathe);
  const on = await maskOf(picture, options, breathe), { w, h, rgba } = picture;
  for (let i = 0; i < on.length; i++) rgba.fill(on[i] * 255, i * 4, i * 4 + 3).fill(255, i * 4 + 3, i * 4 + 4);
  return bytesToDataUrl(await encodePngRgba(w, h, rgba), "image/png");
}
