/**
 * Wires from a step that finished without what they should carry. The step they lead to must stop before it
 * sends anything: without the input it would be paid for something else.
 */
import { NanoodleError } from "./errors.mjs";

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
