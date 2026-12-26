/**
 * The picture or the video that some Music models work from beside the text. The catalog row of the model names the key
 * it goes out under. NanoGPT opens the file itself, so only a public link will do (link-only.mjs).
 */
import { extraParams, filledText } from "./audio-params.mjs";
import { catItem, modelId } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { checkPortCap } from "./model-needs.mjs";
import { jsNumber } from "./values.mjs";
import { unread } from "./wired-settings.mjs";

const LINK_ONLY = {
  image: "This model takes a picture by public link only. Paste a link into an Image input. A file from your device or a picture made here has none.",
  video: "This model takes a video by public link only. Paste a link into a Video input, or connect a step that makes a video. A file from your device has none.",
};
const PORTS = Object.keys(LINK_ONLY);
const linkOnly = (port) => new NanoodleError(LINK_ONLY[port], { code: "invalid-input" });

/** The request key for what comes in at this port, or null when the model of this row takes no such file. */
export function musicFileKey(row, port) {
  const key = `${port}_url`, listed = row?.supported_parameters?.[key];
  return listed && typeof listed === "object" ? key : null;
}

/** Do these wires into a Music step bring a file that only the row of its model can place? */
export const bringsMusicFile = (type, wires) => type === "music" && wires.some(({ to }) => PORTS.includes(to.port));

/**
 * Refuse a file that this model has no use for or cannot open, or its absence where the model needs one.
 * @param {{ has: (port: string) => boolean, known: (field: string) => boolean, link: (port: string) => string|undefined, catalog?: object }} given as in checkRequirements
 */
export function checkMusicFiles(node, { has, known, link, catalog }) {
  const row = catItem(catalog, "audio", modelId(node)), wired = PORTS.filter(has);
  if (wired.length && !row) throw unread();
  for (const port of wired) if (!musicFileKey(row, port)) checkPortCap([port], { cap: 0, model: row.name || row.id, nameOf: () => port });
  for (const port of PORTS) {
    const key = musicFileKey(row, port), brought = link(port);
    if (has(port)) {
      // An Image, Edit or Inpaint step gets its picture inside the answer.
      if (brought && brought !== "https") throw linkOnly(port);
    } else if (key && row.supported_parameters[key].required === true && known("extraJson") && !filledText(extraParams(node.fields)[key])) {
      throw new NanoodleError(`This model needs “${port}”. Connect it or pick another model.`, { code: "missing-input" });
    }
  }
}

/** The shortest sound that the model of this row makes for a video. */
export const leastForVideo = (row) => jsNumber(row.supported_parameters.video_min_duration) ?? 0;

/** What audioParams gave, with the wired files under the keys of the model. A wire wins over extraJson. */
export function withMusicFiles(inp, { send, notSent }, row) {
  const out = { ...send }, key = musicFileKey(row, "video");
  for (const port of PORTS) if (filledText(inp[port])) out[musicFileKey(row, port)] = inp[port];
  const asked = parseFloat(out.duration);
  if (!key || !filledText(out[key]) || !(asked > 0)) return { send: out, notSent };
  const used = out.duration = Math.max(asked, leastForVideo(row)), typed = notSent.find(({ field }) => field === "duration");
  if (used === asked) return { send: out, notSent };
  return { send: out, notSent: [...notSent.filter((entry) => entry !== typed), { field: "duration", value: typed?.value ?? asked, used }] };
}
