/**
 * Prices that follow the pixels of the source picture, for the estimate. An upscaler or restorer bills
 * started blocks of megapixels, with a rate for each algorithm. A 3D model can bill started megapixels.
 */
import { dataUrlBytes, isDataUrl } from "./media.mjs";
import { PICTURE_BLOCKS, ruleFor } from "./model-rules.mjs";
import { headerSize, sizeLimit, upscaleFactor } from "./picture-size.mjs";
import { EDIT_IMG_RE } from "./graph.mjs";

const above = (x) => (x != null && Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : null);
/** Started blocks. A division that is off in the last digit does not start another. */
const started = (pixels, block) => Math.max(1, Math.ceil(pixels / block - 1e-9));

/** Size { w, h } of the first picture that a step gets, as far as the graph holds it. null for a link or a result of another step. */
export function sourceSize(node, graph) {
  const links = (graph?.links || []).filter((l) => l.to?.node === node.id && EDIT_IMG_RE.test(l.to.port))
    .sort((a, b) => a.to.port.localeCompare(b.to.port, "en", { numeric: true }));
  const from = links.length ? (graph.nodes || []).find((n) => n.id === links[0].from?.node) : node;
  const url = from === node || from?.type === "upload" ? from.fields?.image : null;
  if (!isDataUrl(url)) return null;
  try { return headerSize(dataUrlBytes(url).bytes); } catch { return null; }
}

/** Ideogram 4.6 gives an edit the size of its picture, and a picture of more pixels than this costs what the largest listed size does. */
const SOURCE_SIZED = "ideogram/v4.6", SOURCE_PIXELS = 2048 * 2048, LARGEST = "4096x4096";

/** The size in the price list that counts for a picture sent with `size`. sizeOf(): the size { w, h } of its source, null when it is not known. */
export function pricedSize({ id }, type, size, sizeOf, guess) {
  if (id !== SOURCE_SIZED || type === "image" || size !== "auto") return size;
  const source = sizeOf();
  if (!source) guess("the price follows the size of the picture, which is not known: this is the least");
  return source && source.w * source.h > SOURCE_PIXELS ? LARGEST : size;
}

/** The pixels of the source as it goes out: within the model's limit. null when they are not known. */
function sentPixels(model, fields, size) {
  if (!size) return null;
  const { w, h } = sizeLimit(model, fields)?.(size) ?? size;
  return w * h;
}

/** The rows of a price list in blocks of megapixels, or null for another kind of list. */
export function blockTariffs(model) {
  const own = model.pricing?.tariffs, block = ruleFor(PICTURE_BLOCKS, model.id), price = block && model.pricing?.per_image?.source;
  if (price) return [{ source: { usd_per_started_block: price, megapixels_per_block: block } }];
  return Array.isArray(own) && own.length ? own.filter((row) => row && typeof row === "object") : null;
}

/**
 * The price of one picture by such a list, or null. guess(why) hears what the graph does not say: then it
 * is the dearest price that the list allows, but only the least for a picture of unknown size.
 */
export function blockPrice(model, rows, fields, size, guess) {
  const pricing = model.pricing, unit = above(pricing.megapixel_pixels) ?? 1e6, algorithm = fields.modelOpts?.topaz_model;
  const target = above(pricing.target_megapixels?.[fields.size]), pixels = sentPixels(model, fields, size), factor = upscaleFactor(model, fields);
  const named = rows.filter((row) => row.algorithm === algorithm);
  /** What one mode of a row asks: `area` in pixels, null when it is not known. */
  const usd = ({ usd_per_started_block: rate, megapixels_per_block: block } = {}, area) => {
    if (above(rate) == null) return null;
    return Math.round(rate * (area != null && above(block) ? started(area, block * unit) : 1) * 1e6) / 1e6;
  };
  const priceOf = (row) => {
    if (target == null) return usd(row[fields.size] ?? row.source, pixels == null ? null : row[fields.size] === row.scale ? pixels * factor ** 2 : pixels);
    const full = usd(row.target, target * unit), scaled = usd(row.scale, target * unit);
    // A target of exactly 1, 2, 3 or 4 times the picture bills as that scale.
    if (!pricing.target_integer_scale_tariff || scaled == null || scaled === full) return full ?? scaled;
    const times = pixels && Math.sqrt(target * unit / pixels);
    if (times) return full == null || (Number.isInteger(times) && times <= 4) ? scaled : full;
    if (full != null) guess("a target that is a whole multiple of the picture bills another rate, and the size of the picture is not known");
    return Math.max(full ?? 0, scaled);
  };
  const prices = (named.length ? named : rows).map(priceOf).filter((v) => v != null);
  const least = above(pricing.starting_at);
  if (!prices.length) {
    if (least != null) guess("the catalog does not price this size, only the least that the model costs");
    return least;
  }
  if (target == null && pixels == null) guess("the price follows the size of the picture, which is not known: this is the least");
  if (new Set(prices).size > 1) guess(algorithm ? `the catalog lists no price for the algorithm "${algorithm}"` : "the step names no algorithm, and they have different prices");
  return Math.max(...prices);
}

/** The price of one picture by the size of the result, for a list of bands (Bria Upscale Exact). The least when nobody knows the size. */
export function bandPrice(model, fields, size, guess) {
  const { bands, starting_at: least } = model.pricing, pixels = sentPixels(model, fields, size);
  const band = pixels == null ? null : bands.find((b) => pixels * upscaleFactor(model, fields) ** 2 / 1e6 <= b?.max_output_megapixels);
  if (band) return above(band.usd_per_image);
  guess("the price follows the size of the picture, which is not known: this is the least");
  return above(least);
}

/** The price of a 3D model by the started megapixels of its picture, or null when it has another kind of price. */
export function megapixelPrice(model, fields, sizeOf, guess) {
  // per_run_by_variant says per_run once more. It is read here, so the estimate knows that nothing is left out.
  const { per_started_input_megapixel: rate, minimum_megapixels: least, pixels_per_megapixel: unit, per_run: run, per_run_by_variant: runs } = model.pricing || {};
  if (above(rate) == null) return null;
  const pixels = sentPixels(model, fields, sizeOf());
  if (pixels != null) return rate * Math.max(above(least) ?? 1, started(pixels, above(unit) ?? 1e6));
  guess("the price follows the size of the picture, which is not known: this is the least");
  return above(run) ?? above(runs?.default) ?? rate * (above(least) ?? 1);
}
