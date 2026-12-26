/**
 * Inputs that take a public link and no file, because the provider opens the file itself. Which steps are sure to hand on
 * a file is known before a run, so a run that would stop at such an input stops before anything is paid.
 */
import { filledText, opensTrack, trackLink } from "./audio-params.mjs";
import { CLEANVOICE_FILE } from "./cleanvoice.mjs";
import { catItem, modelId } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { CLIP_FILE, SONG_FILE } from "./linked-sound.mjs";
import { jsNumber } from "./values.mjs";
import { videoPortWithFile } from "./video-reference.mjs";

/** Input step → the field that holds its file. */
const HOLDS = { upload: "image", aupload: "audio", vupload: "video", mupload: "model" };
/** Steps that always make a new file here. What a model makes can be a link or a file, which shows only when it has run. */
const MAKES_FILE = new Set(["trim", "extractaudio", "mixaudio", "soundtrack", "combine", "overlayvideo", "vlettering", "vframes", "resize", "mask", "composite", "lettering", "qr",
  "draw2d", "build3d", "game", "render3d", "slice-3d", "sprite-stack-render", "depthshift", "videosound"]);

/** "https", "http" or "file" for what a wire brings, undefined when it says neither. */
export function linkKind(value) {
  const scheme = typeof value === "string" ? /^(https?|data|blob):/i.exec(value)?.[1].toLowerCase() : undefined;
  return scheme && !scheme.startsWith("http") ? "file" : scheme;
}

/**
 * What the wires of a graph are sure to bring, as a function of a step and one of its ports: "file", "http" or "https",
 * and undefined when only the run can tell or its wires differ.
 * @param {object[]} order the steps, each after those it takes something from
 * @param {{ fieldsOf: (id: string) => object, isPending: (id: string, field: string) => boolean, wiresTo: (id: string) => object[], isOpened: (link: string) => boolean, isJoined: (step: object) => boolean }} graph
 *   isPending: whether a wire decides the field. wiresTo: the wires into a step that bring something. isOpened: whether a paid
 *   step gets the file behind this link, because it leads to the user's own network. isJoined: whether a Speech step joins the
 *   sounds of a long text
 */
export function sureLinks(order, { fieldsOf, isPending, wiresTo, isOpened, isJoined }) {
  const made = new Map(), kindOf = (held) => ((held && typeof held === "object") || isOpened(held) ? "file" : linkKind(held)); // an object is a texture recipe
  const at = (id, port) => {
    if (port === "url") return isPending(id, port) ? undefined : kindOf(fieldsOf(id).url);
    const kinds = new Set(wiresTo(id).filter(({ to }) => to.port === port).map(({ from }) => made.get(from.node)));
    return kinds.size === 1 ? [...kinds][0] : undefined;
  };
  for (const step of order) {
    const { id, type } = step, fields = fieldsOf(id), field = HOLDS[type];
    if (MAKES_FILE.has(type) || isJoined(step)) made.set(id, "file");
    // A small MP4 that needs no cut goes on as it came, link included.
    else if (type === "trimvideo") {
      const isCut = !isPending(id, "start") && jsNumber(fields.start) >= 0.01;
      made.set(id, isCut || at(id, "video") === "file" ? "file" : undefined);
    } else if (field && !isPending(id, field)) made.set(id, kindOf(fields[field]));
  }
  return at;
}

const refusal = (message, code = "invalid-input") => new NanoodleError(message, { code });

/**
 * Throw when a file comes where this step takes only a link. A voice sample: voice-sample.mjs.
 * @param {{ has: (port: string) => boolean, known: (...fields: string[]) => boolean, link: (port: string) => string|undefined, catalog?: object }} given
 */
export function checkLinks(type, node, { has, known, link, catalog }) {
  if (type === "cleanvoice" && link(has("audio") ? "audio" : has("video") ? "video" : "url") === "file") throw refusal(CLEANVOICE_FILE);
  if (type === "splitsong" && link("audio") === "file") throw refusal(SONG_FILE);
  if (type === "videosound" && link("video") === "file") throw refusal(CLIP_FILE);
  if (type === "remix" && known("model", "extraJson") && opensTrack(node, catItem(catalog, "audio", modelId(node))) && !filledText(trackLink(node)) && link("audio") === "file") {
    throw refusal("This model needs a hosted track. Wire one from a Music step, or pick another model.", "unsupported-model-input");
  }
}

/** The same for the extra inputs of a video step with these options. `wired`: the ports that bring something. */
export function checkVideoLinks(type, it, opts, wired, link) {
  if (type === "vedit" && wired.includes("background")) {
    if ((opts.output_format || "mp4") !== "mp4") throw refusal("Choose MP4 to use a background image.", "invalid-setting");
    if (/^(?:file|http)$/.test(link("background"))) throw refusal("Use the sample background or connect an image with a public HTTPS URL.");
  }
  const name = videoPortWithFile(type, it, opts, wired, (port) => link(port) === "file");
  if (name) throw refusal(`“${name}” only takes a file with a public web link. Connect one made by another step, or pick another model.`);
}
