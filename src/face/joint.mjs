/** Where a whole head follows a single joint we can fit a surface to its
 * rigid triangles and attach the new parts to that joint. Never transfer
 * skin weights by proximity or place a static patch on a bending surface. */
import { readSkin, skinInfluences, skinMatrices } from "../gltf-skin.mjs";
import { coordinates } from "./geometry.mjs";
import { invalid } from "./file.mjs";

function headSlot(file, item) {
  const skin = file.g.skins?.[item.node.skin],
    list = skin?.joints;
  if (!Array.isArray(list) || !list.length || list.length > 4096) return -1;
  const head = (id) => /(?:^|[._:\s|/-]|mixamorig)head(?:\.\d+)?$/i.test(file.g.nodes[id]?.name ?? "");
  const index = list.findIndex(head);
  if (index !== -1 && list.findIndex((id, i) => i !== index && head(id)) < 0) return index;
  if (list.length === 1 && /^(?:head|face)$/i.test(item.node.name ?? "")) return 0;
  return -1;
}

export function supportsHead(file, item) {
  return !item.targets && item.node.skin != null && headSlot(file, item) !== -1;
}

export function rigidParts(file, item, front) {
  const index = headSlot(file, item);
  if (index === -1) invalid("A skinned surface needs a distinct Head joint or named facial shape keys.");
  const { g, world, accessor } = file;
  try {
    const joints = readSkin(g, item.node.skin, accessor, { active: world });
    const frame = coordinates(skinMatrices(joints, world)[index], front);
    const joint = joints[index].node;
    return item.parts.map((piece) => {
      const count = piece.positions.length / 3;
      const sets = skinInfluences(g, piece.p.attributes, count, joints, accessor);
      if (sets.length !== 1) invalid("Export at most four bone weights per vertex for the projected mouth.");
      const [{ joint: ids, weight }] = sets;
      const mask = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        let amount = 0,
          other = 0;
        for (let j = i * 4; j < i * 4 + 4; j++) {
          if (ids[j] === index) amount += weight[j];
          else other += weight[j];
        }
        if (Math.abs(amount - 1) < 1e-5 && other === 0) mask[i] = 1;
      }
      return { ...piece, mask, frame, joint };
    });
  } catch (error) {
    if (error.code) throw error;
    invalid("Check the head joint and skin weights. " + error.message.slice(0, 140));
  }
}
