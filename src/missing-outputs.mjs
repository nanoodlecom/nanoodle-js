/**
 * Wires from a step that finished without what they should carry. The step they lead to must stop before it
 * sends anything: without the input it would be paid for something else.
 */
import { NanoodleError } from "./errors.mjs";
import { pictureNumber } from "./picture-sets.mjs";
import { flag } from "./sprite-projection.mjs";
import { jsNumber } from "./values.mjs";

/** The steps that make a picture or a video, never both, and what to change to get the video. */
const STILL = {
  render3d: "Render 3D is set to Still image. Set its Output to Video to use its video.",
  "sprite-stack-render": "Sprite stack render made a still picture. Turn on “Record turntable” to use its video.",
};
/**
 * Is this step sure to make a picture and no video? Not while a wire decides it. A strip with several poses gives a
 * video without a turntable too, and only one that Slice 3D makes with a single pose is sure to have no more.
 * @param {{ stepOf: (id: string) => object, fieldsOf: (id: string) => object, isPending: (id: string, field: string) => boolean, wiresTo: (id: string) => object[] }} graph
 */
export function isStillRender(id, { stepOf, fieldsOf, isPending, wiresTo }) {
  const { type } = stepOf(id);
  if (type === "render3d") return !isPending(id, "mode") && fieldsOf(id).mode !== "video";
  if (type !== "sprite-stack-render" || isPending(id, "turntable") || flag(fieldsOf(id).turntable, false)) return false;
  const strips = wiresTo(id).filter(({ to }) => to.port === "sheet").map(({ from }) => from.node);
  return strips.length > 0 && strips.every((from) => stepOf(from).type === "slice-3d" && !isPending(from, "frames") && !(jsNumber(fieldsOf(from).frames) > 1));
}

/**
 * A step that is wired to the video of a render stops when that makes a still image, unless the picture of the same
 * render goes to that step too, or another wire fills the port.
 * @param {object[]} links the wires into one step
 * @param {(id: string) => string|undefined} stillOf the type of a step that made a picture and no video
 * @param {(link: object) => boolean} brings whether this wire carries something
 */
export function checkStillRender(links, stillOf, brings) {
  for (const { from, to } of links) {
    const message = from.port === "video" && STILL[stillOf(from.node)];
    if (!message) continue;
    const served = links.some((l) => (l.from.node === from.node ? l.from.port === "image" : l.to.port === to.port && brings(l)));
    if (!served) throw new NanoodleError(message, { code: "missing-input" });
  }
}

/** The paid steps whose answer decides which of their outputs there are. */
export const MAY_LACK = new Set(["model3d", "splitsong", "videosound"]);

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
    if (MAY_LACK.has(typeOf(node))) {
      throw new NanoodleError(`"${nameOf(node)}" did not return "${port}" — change its settings, or remove that wire`, { code: "missing-input" });
    }
  }
}
