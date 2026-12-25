/**
 * An edit that keeps the shape of its picture (fields.matchSource). A model with an automatic choice gets
 * that one. Any other gets the listed shape nearest to the picture, which is known when the step runs.
 * Which list of the model holds its shapes is decided in model-settings.mjs.
 */

/** Shapes this close to the nearest one count as equally near, as a difference of ln(width / height). */
const NEAR = 0.03;

/** Names of sizes: width and height. */
const NAMED = {
  "1k": [1024, 1024], "2k": [2048, 2048], "4k": [4096, 4096], "8k": [8192, 8192],
  square: [1024, 1024], square_hd: [1536, 1536], portrait: [1024, 1536], landscape: [1536, 1024],
  portrait_4_3: [1024, 1365], landscape_4_3: [1365, 1024], portrait_16_9: [1080, 1920], landscape_16_9: [1920, 1080],
};

/** Is this a value that leaves the shape to the model? */
export const isAutomatic = (value) => /^(?:auto|match_input_image|adaptive)$/.test(value);

/** The two numbers of "1024x1536" or "2:3", else null. `bare` tells a ratio from pixels. */
export function sidesOf(text) {
  const [, w, sign, h] = /^(\d+)\s*([x×*:])\s*(\d+)$/i.exec(text) ?? [];
  return +w > 0 && +h > 0 ? { w: +w, h: +h, bare: sign === ":" } : null;
}

/** What "1024x1536", "2:3" or "portrait" stands for: { ratio, pixels }, where pixels is null for a bare ratio. null for other words. */
export function shapeOf(value) {
  const text = String(value ?? "").trim().toLowerCase();
  const [w, h] = Object.hasOwn(NAMED, text) ? NAMED[text] : [];
  const sides = w ? { w, h } : sidesOf(text);
  return sides && { ratio: sides.w / sides.h, pixels: sides.bare ? null : sides.w * sides.h };
}

/** The listed values that are shapes: 1k and 2k are sizes. [] when they all have the same one. */
function shapesOf(listed) {
  const shapes = listed.filter((v) => !/^[\d.]+k$/i.test(v)).map((value) => ({ value, ...shapeOf(value) })).filter((s) => s.ratio);
  return new Set(shapes.map((s) => s.ratio.toFixed(2))).size > 1 ? shapes : [];
}

/** The shape nearest to a w × h picture. Among those that are about as near, the closest in pixels to the chosen one. */
function nearestShape(shapes, { w, h }, chosen) {
  const wanted = shapeOf(chosen)?.pixels;
  const rated = shapes.map(({ value, ratio, pixels }) => ({
    value, off: Math.abs(Math.log(ratio * h / w)), grown: wanted && pixels ? Math.abs(Math.log(pixels / wanted)) : 0,
  }));
  const least = Math.min(...rated.map((s) => s.off));
  return rated.filter((s) => s.off <= least + NEAR).sort((a, b) => a.grown - b.grown || a.off - b.off)[0].value;
}

/**
 * What an edit with matchSource sends out of the `listed` values: { value }. When the picture decides and
 * its size { w, h } is not given: { open }, the values it can be. null when the chosen one stays.
 */
export function sourceShape(listed, chosen, size) {
  const automatic = listed.find(isAutomatic);
  if (automatic) return { value: automatic };
  const shapes = shapesOf(listed);
  if (!shapes.length) return null;
  return size ? { value: nearestShape(shapes, size, chosen) } : { open: shapes.map((s) => s.value) };
}
