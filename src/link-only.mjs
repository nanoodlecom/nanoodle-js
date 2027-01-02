/**
 * Inputs that take a public link and no file, because the provider opens the file itself. Which steps are sure to hand on
 * a file is known before a run, so a run that would stop at such an input stops before anything is paid.
 */
import { filledText, opensTrack, trackLink } from "./audio-params.mjs";
import { CLEANVOICE_FILE } from "./cleanvoice.mjs";
import { catItem, modelId } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { decideMode } from "./decide.mjs";
import { IMG_PORT_RE, portIdx } from "./graph.mjs";
import { MOTION_FILMS } from "./io-specs.mjs";
import { MAGIXX, MAGIXX_MEDIA_LINK, MAGIXX_SOUND_LINK } from "./magixx.mjs";
import { CLIP_FILE, SONG_FILE } from "./linked-sound.mjs";
import { jsNumber } from "./values.mjs";
import { videoPortWithFile } from "./video-reference.mjs";

/** Input step → the field that holds its file. */
const HOLDS = { upload: "image", aupload: "audio", vupload: "video", mupload: "model" };
/** Steps that always make a new file here. What a model makes can be a link or a file, which shows only when it has run. */
const MAKES_FILE = new Set(["trim", "extractaudio", "mixaudio", "soundtrack", "combine", "transitionvideo", "overlayvideo", ...MOTION_FILMS, "vlettering", "vframes", "resize", "mask", "composite", "lettering", "qr",
  "spellforge", "livingworlds", "skeleton", "localskeleton", "moveset", "draw2d", "build3d", "trainnet", "animated", "circuit", "case", "program", "facerig", "lipsync3d", "game", "render3d", "slice-3d", "sprite-stack-render", "depthshift", "videosound"]);
/** Steps whose model answers with the picture itself. */
const DRAWS = new Set(["image", "edit", "inpaint"]);
/** Some of these models answer with a link. */
const LINKS_RE = /^recraft-ai\//i;
/** What a wire can bring. An input that takes one of these takes every later one too. undefined: only the run can tell. */
const KINDS = ["file", "http", "drawn", "https", undefined];
/** The best that one of several wires brings. */
const bestOf = (kinds) => KINDS[Math.max(...kinds.map((kind) => KINDS.indexOf(kind)))];

/** "https", "http" or "file" for what a wire brings, undefined when it says neither. */
export function linkKind(value) {
  const scheme = typeof value === "string" ? /^(https?|data|blob):/i.exec(value)?.[1].toLowerCase() : undefined;
  return scheme && !scheme.startsWith("http") ? "file" : scheme;
}

/** The same for a text that is known before the run, and "words" for one that is neither. The run trims it too. */
export const textKind = (text) => (text ? linkKind(text.trim()) ?? "words" : undefined);

/**
 * What the wires of a graph are sure to bring, as a function of a step and one of its ports: "file", "drawn" (the picture
 * of a model, see DRAWS), "http" or "https", and undefined when only the run can tell. Of several wires the best counts.
 * @param {object[]} order the steps, each after those it takes something from
 * @param {{ fieldsOf: (id: string) => object, isPending: (id: string, field: string) => boolean, wiresTo: (id: string) => object[], isOpened: (link: string) => boolean, isJoined: (step: object) => boolean, isSure: (wire: object) => boolean }} graph
 *   isPending: whether a wire decides the field and its value is not known yet. wiresTo: the wires into a step that bring
 *   something. isOpened: whether a paid step gets the file behind this link, because it leads to the user's own network.
 *   isJoined: whether a Speech step joins the sounds of a long text. isSure: whether this wire is not left without a value
 *   by a run that goes on
 */
export function sureLinks(order, { fieldsOf, isPending, wiresTo, isOpened, isJoined, isSure }) {
  const made = new Map(), kindOf = (held) => ((held && typeof held === "object") || isOpened(held) ? "file" : linkKind(held)); // an object is a texture recipe
  const best = (wires) => bestOf(wires.map(({ from }) => (/^(?:text|yes|no)$/.test(from.port) ? undefined : made.get(from.node))));
  const at = (id, port) => {
    if (port === "url") return isPending(id, port) ? undefined : kindOf(fieldsOf(id).url);
    return best(wiresTo(id).filter(({ to }) => to.port === port));
  };
  /** The pictures that a Decide can hand on: any one to pick from, else the first that comes. */
  const handedOn = (id) => {
    const pictures = wiresTo(id).filter(({ to }) => IMG_PORT_RE.test(to.port)).sort((a, b) => portIdx(a.to.port) - portIdx(b.to.port));
    const first = pictures.findIndex(isSure), picks = isPending(id, "mode") || decideMode(fieldsOf(id)) === "pick";
    return picks || first < 0 ? pictures : pictures.slice(0, first + 1);
  };
  for (const step of order) {
    const { id, type } = step, fields = fieldsOf(id), field = HOLDS[type];
    if (MAKES_FILE.has(type) || isJoined(step)) made.set(id, "file");
    else if (DRAWS.has(type)) made.set(id, isPending(id, "model") || LINKS_RE.test(modelId({ type, fields })) ? undefined : "drawn");
    else if (type === "decide") made.set(id, best(handedOn(id)));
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
 * Throw when a file comes where this step takes only a link. A voice sample: voice-sample.mjs. Music: music-files.mjs.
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
export function checkVideoLinks(type, it, opts, wired, link, original = link) {
  if (it.id === MAGIXX) for (const port of wired) {
    if (/^refaudio\d*$/.test(port) && /^(?:http|file|drawn|words)$/.test(link(port))) throw refusal(MAGIXX_SOUND_LINK);
    if (/^ref(?:video)?\d*$/.test(port) && /^(?:http|words)$/.test(original(port))) throw refusal(MAGIXX_MEDIA_LINK);
  }
  if (type === "vedit" && wired.includes("background")) {
    if ((opts.output_format || "mp4") !== "mp4") throw refusal("Choose MP4 to use a background image.", "invalid-setting");
    if (/^(?:file|http|drawn)$/.test(link("background"))) throw refusal("Use the sample background or connect an image with a public HTTPS URL.");
  }
  const name = videoPortWithFile(type, it, opts, wired, (port) => link(port) === "file");
  if (name) throw refusal(`“${name}” only takes a file with a public web link. Connect one made by another step, or pick another model.`);
}
