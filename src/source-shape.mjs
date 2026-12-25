/**
 * An edit that keeps the shape of its picture (fields.matchSource). A model with an automatic choice gets
 * that one. Any other gets the listed shape nearest to the picture, which is known when the step runs.
 */
import { aspectRatios, catItem, imageSizes, modelId } from "./catalog.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { withinLimit } from "./http.mjs";
import { pictureSize } from "./image-fit.mjs";

/** How long a link may take before the step runs with the saved shape. */
const LOOK_MS = 10 * 1000;
/** Shapes this close to the nearest one count as equally near, as a difference of ln(width / height). */
const NEAR = 0.03;

const AUTOMATIC = /^(?:auto|match_input_image|adaptive)$/;
/** Names of sizes: width and height. */
const NAMED = {
  "1k": [1024, 1024], "2k": [2048, 2048], "4k": [4096, 4096], "8k": [8192, 8192],
  square: [1024, 1024], square_hd: [1536, 1536], portrait: [1024, 1536], landscape: [1536, 1024],
  portrait_4_3: [1024, 1365], landscape_4_3: [1365, 1024], portrait_16_9: [1080, 1920], landscape_16_9: [1920, 1080],
};

/** What "1024x1536", "2:3" or "portrait" stands for: { ratio, pixels }, where pixels is null for a bare ratio. null for other words. */
function shapeOf(value) {
  const text = String(value ?? "").trim().toLowerCase();
  const [, a, sign, b] = /^(\d+)\s*([x×*:])\s*(\d+)$/.exec(text) ?? [];
  const [w, h] = Object.hasOwn(NAMED, text) ? NAMED[text] : [Number(a), Number(b)];
  return w > 0 && h > 0 ? { ratio: w / h, pixels: sign === ":" ? null : w * h } : null;
}

/** The field that holds the shape for this model, and the values that the catalog lists for it. */
function shapeControl(catalog, model) {
  const ratios = aspectRatios(catalog, model);
  return ratios.length ? { field: "aspect", listed: ratios } : { field: "size", listed: imageSizes(catalog, model) };
}

/** The listed values that are shapes: 1k and 2k are sizes. [] when they all have the same one. */
export function shapesOf(listed) {
  const shapes = listed.filter((v) => !/^[\d.]+k$/i.test(v)).map((value) => ({ value, ...shapeOf(value) })).filter((s) => s.ratio);
  return new Set(shapes.map((s) => s.ratio.toFixed(2))).size > 1 ? shapes : [];
}

/** The shape nearest to a w × h picture. Among those that are about as near, the closest in pixels to the saved one. */
function nearestShape(shapes, { w, h }, saved) {
  const wanted = shapeOf(saved)?.pixels;
  const rated = shapes.map(({ value, ratio, pixels }) => ({
    value, off: Math.abs(Math.log(ratio * h / w)), grown: wanted && pixels ? Math.abs(Math.log(pixels / wanted)) : 0,
  }));
  const least = Math.min(...rated.map((s) => s.off));
  return rated.filter((s) => s.off <= least + NEAR).sort((a, b) => a.grown - b.grown || a.off - b.off)[0].value;
}

/** Do the fields leave the shape to the model they are saved for? Only its own control for it counts. */
export function leavesShapeToModel(catalog, fields) {
  const model = modelId({ fields });
  return !!catItem(catalog, "image", model) && AUTOMATIC.test(fields[shapeControl(catalog, model).field]);
}

/** The step with the shape that its first picture asks for. As it is when that cannot be told. */
export async function withSourceShape(n, source, { catalog, fetch, signal } = {}) {
  if (n.fields.matchSource !== true) return n;
  const { field, listed } = shapeControl(catalog, modelId(n));
  const automatic = listed.find((v) => AUTOMATIC.test(v));
  const shapes = automatic ? [] : shapesOf(listed);
  let value = automatic;
  if (shapes.length && source) {
    const size = await withinLimit((limit) => pictureSize(source, { fetch, signal: limit.signal }),
      { signal, ms: LOOK_MS, message: "the picture takes too long to load" }).catch(() => null);
    throwIfAborted(signal);
    if (size) value = nearestShape(shapes, size, n.fields[field]);
  }
  return value ? { ...n, fields: { ...n.fields, [field]: value } } : n;
}
