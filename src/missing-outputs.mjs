/**
 * Wires from a step that finished without what they should carry. The step they lead to must stop before it
 * sends anything: without the input it would be paid for something else.
 */
import { NanoodleError } from "./errors.mjs";
import { pictureNumber } from "./picture-sets.mjs";

/**
 * Render 3D makes a picture or a video, never both. A step that is wired to its video stops when it is set to a
 * still image, unless the picture of the same render goes to that step too, or another wire fills the port.
 * @param {object[]} links the wires into one step
 * @param {(id: string) => boolean} isStill whether this step is a Render 3D that makes a picture
 * @param {(link: object) => boolean} brings whether this wire carries something
 */
export function checkStillRender(links, isStill, brings) {
  for (const { from, to } of links) {
    if (from.port !== "video" || !isStill(from.node)) continue;
    const served = links.some((l) => (l.from.node === from.node ? l.from.port === "image" : l.to.port === to.port && brings(l)));
    if (!served) throw new NanoodleError("Render 3D is set to Still image. Set its Output to Video to use its video.", { code: "missing-input" });
  }
}

/**
 * A paid step can finish without a file that is wired on: it was lost on the way, a 3D model did not return it, or there were
 * fewer pictures. Another wire that fills the same port will do, but not for a picture: the wire says which one is meant.
 * @param {object[]} links the wires into one step
 * @param {{ out: (id: string) => object | null, brings: (link: object) => boolean, lost: (link: object) => string | undefined,
 *   typeOf: (id: string) => string, made: (id: string) => number, nameOf: (id: string) => string }} sources `out` is null for a
 *   step that did not finish, `lost` the link of a lost file, `made` the number of pictures
 */
export function checkMissingFiles(links, { out, brings, lost, typeOf, made, nameOf }) {
  for (const link of links) {
    const { node, port } = link.from;
    if (!out(node) || brings(link)) continue;
    const url = lost(link), k = pictureNumber(typeOf(node), port);
    if (k && url === undefined) {
      throw new NanoodleError(`There is no picture ${k}: ${nameOf(node)} made ${made(node)}. Wire another picture or remove the wire.`, { code: "missing-input" });
    }
    if (links.some((l) => l.to.port === link.to.port && brings(l))) continue;
    if (url !== undefined) {
      throw new NanoodleError(`the ${port} file of "${nameOf(node)}" could not be downloaded, so this step was not run`, { code: "download", url });
    }
    if (["model3d", "splitsong", "videosound"].includes(typeOf(node))) {
      throw new NanoodleError(`"${nameOf(node)}" did not return "${port}" — change its settings, or remove that wire`, { code: "missing-input" });
    }
  }
}
