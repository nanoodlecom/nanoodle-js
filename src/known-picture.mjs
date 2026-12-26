/**
 * What is known of a picture before the run, so that a step that is sure to fail with it is refused while nothing
 * has been paid for: { solid, short }. `solid`: it has no see-through parts. `short`: the pixels of its shorter
 * side, which a stored rotation does not change. Neither is there when it is not known.
 */
import { catItem, modelId, modelOpts } from "./catalog.mjs";
import { rowOptions } from "./image-options.mjs";
import { dataUrlBytes, dataUrlType } from "./media.mjs";
import { textureRecipe } from "./texture-recipe.mjs";

const IHDR = 0x49484452, IDAT = 0x49444154, TRNS = 0x74524e53, VP8 = 0x56503820;

const shorter = (w, h) => (w && h ? { short: Math.min(w, h) } : {});

const HEADS = {
  "image/png"(view) {
    if (view.getUint32(12) !== IHDR) return {};
    let solid = [0, 2, 3].includes(view.getUint8(25)); // the kinds without a channel for opacity
    for (let p = 33; solid && p + 12 <= view.byteLength; p += 12 + view.getUint32(p)) {
      if (view.getUint32(p + 4) === IDAT) break;
      if (view.getUint32(p + 4) === TRNS) solid = false; // a clear color
    }
    return { ...shorter(view.getUint32(16), view.getUint32(20)), solid };
  },
  "image/jpeg"(view) {
    // Segments before the picture data: FF, marker, big-endian size that counts itself.
    for (let p = 2; p + 9 <= view.byteLength && view.getUint8(p) === 0xff;) {
      const marker = view.getUint8(p + 1);
      if (marker === 0xff) { p++; continue; } // padding
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { ...shorter(view.getUint16(p + 7), view.getUint16(p + 5)), solid: true };
      }
      p += 2 + view.getUint16(p + 2);
    }
    return { solid: true };
  },
  // A plain lossy WebP. In the other kinds some parts may be clear.
  "image/webp": (view) => (view.getUint32(12) === VP8
    ? { ...shorter(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff), solid: true } : {}),
};

/** The same from the first bytes of a data: URL. Nothing for a link and for a kind that is not looked into. */
export function pictureHead(url) {
  const head = HEADS[dataUrlType(url)];
  if (!head) return {};
  const { bytes } = dataUrlBytes(url);
  try { return head(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)); }
  catch { return {}; } // cut off
}

/**
 * The same for what reaches the port `image` of a step.
 * @param {(id: string) => object[]} wiresTo the wires that arrive at a step
 * @param {Map<string, { node: object, pending: Set<string> }>} settled the steps with their fields as far as they are known
 * @param {(wire: object) => any} held what the input step at its start holds, undefined when that is not known
 * @param {object} [catalog]
 */
export function knownPicture(id, graph) {
  const { wiresTo, settled, held, catalog } = graph, wires = wiresTo(id).filter((wire) => wire.to.port === "image");
  if (wires.length !== 1) return {}; // of several, one comes: the others may fail
  const [wire] = wires, from = wire.from.node, { node, pending } = settled.get(from), before = () => knownPicture(from, graph);
  switch (node.type) {
    case "upload": {
      const recipe = textureRecipe(held(wire));
      return recipe ? { short: recipe.size === 1024 ? 1024 : 512, solid: true } : pictureHead(held(wire));
    }
    case "image": case "edit": case "inpaint": {
      if (["model", "modelOpts", "modelOpts.output_format"].some((field) => pending.has(field))) return {};
      const id = modelId(node), format = modelOpts(node).output_format || rowOptions(catItem(catalog, "image", id) ?? { id }).output_format?.default;
      return { solid: /^jpe?g$/i.test(format) };
    }
    case "lettering": {
      const canBe = (field, value) => pending.has(field) || node.fields[field] === value;
      const behind = wiresTo(from).filter((l) => l.to.port === "background"), isCovered = behind.length > 0 && behind.every(held);
      const cut = canBe("backing", "transparent") && !isCovered, shaped = behind.length > 0 && canBe("shape", "background");
      return { short: cut || shaped ? undefined : 1024, solid: !cut };
    }
    case "qr": return { short: wiresTo(from).some((l) => l.to.port === "image") ? before().short : 1024, solid: true };
    case "mask": return { short: before().short, solid: true };
    case "resize": return { solid: before().solid };
    default: return {};
  }
}
