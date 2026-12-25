/**
 * An edit that keeps the shape of its picture (fields.matchSource). A model with an automatic choice gets
 * that one. Any other gets the listed shape nearest to the picture, which is known when the step runs.
 * Also the size and shape of a step for a model that a wire names (listedShape).
 */
import { filledText } from "./audio-params.mjs";
import { aspectRatios, catItem, imageSizes, modelId } from "./catalog.mjs";
import { OWN_SIZES, ruleFor } from "./model-rules.mjs";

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
function shapesOf(listed) {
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

/**
 * A saved size or shape for a model that lists others: one that it lists stays, any other becomes its first.
 * When that is "auto", pixels whose exact ratio is listed become that ratio: 1920x1080 is 16:9.
 */
function listedValue(saved, listed) {
  if (!listed.length || listed.includes(String(saved))) return saved;
  const [, w, h] = listed[0] === "auto" && /^(\d+)\s*[x×*]\s*(\d+)$/i.exec(String(saved ?? "").trim()) || [];
  return listed.find((value) => { const shape = shapeOf(value); return shape?.pixels === null && shape.ratio === w / h; }) ?? listed[0];
}

/** The size and aspect saved for one model, moved to what the model in the fields lists: the ones that it has a list for. */
export function listedShape(catalog, fields) {
  const model = modelId({ fields }), sizes = imageSizes(catalog, model), ratios = aspectRatios(catalog, model);
  // An older graph keeps its shape among the settings.
  const aspect = filledText(fields.aspect) ? fields.aspect : fields.modelOpts?.aspect_ratio;
  return {
    ...(sizes.length ? { size: listedValue(fields.size, [...sizes, ...ruleFor(OWN_SIZES, model) ?? []]) } : {}),
    ...(ratios.length ? { aspect: listedValue(aspect, ratios) } : {}),
  };
}

/** Do the fields leave the shape to the model they are saved for? Only its own control for it counts. */
export function leavesShapeToModel(catalog, fields) {
  const model = modelId({ fields });
  return !!catItem(catalog, "image", model) && AUTOMATIC.test(fields[shapeControl(catalog, model).field]);
}

/**
 * What an edit with matchSource sends: { field, value }. When the picture decides and its size { w, h } is
 * not given: { field, open }, the values it can be. null when the saved values stay.
 */
export function sourceShape(catalog, fields, size) {
  if (fields.matchSource !== true) return null;
  const { field, listed } = shapeControl(catalog, modelId({ fields }));
  const automatic = listed.find((v) => AUTOMATIC.test(v));
  if (automatic) return { field, value: automatic };
  const shapes = shapesOf(listed);
  if (!shapes.length) return null;
  return size ? { field, value: nearestShape(shapes, size, fields[field]) } : { field, open: shapes.map((s) => s.value) };
}
