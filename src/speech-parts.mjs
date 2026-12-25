/** A text that is longer than a Speech model takes: it is spoken in parts, one paid request each, and the sounds become one. */
import { NanoodleError } from "./errors.mjs";
import { bytesToDataUrl, dataUrlBytes, isDataUrl } from "./media.mjs";
import { inParts, mark, MOST_PARTS } from "./paid-parts.mjs";
import { promptCap, speaksInParts } from "./prompt-caps.mjs";
import { joinSounds } from "./sound-files.mjs";

/** Where a text can be cut, best first: after a sentence or a line, after a comma or a dash, and between words. */
const ENDS = [/[.!?…]["'”’»)\]]*(?=\s)|[。！？]["'”’」』）]*|\n/g, /[,;:](?=\s)|\s[—–](?=\s)|[、，；：]/g, /\s/g];
/** A part is not shorter than this share of the limit because of a better place for the cut. */
const LEAST = 0.4;

/** The texts to speak one after another, each with at most `cap` characters. Without a cap it is one. */
export function speechTexts(text, cap) {
  const parts = [];
  let rest = text.trim();
  while (cap > 0 && rest.length > cap) {
    const head = rest.slice(0, cap + 1);
    const at = ENDS.map((re) => [...head.matchAll(re)].map((m) => m.index + m[0].length).filter((end) => end <= cap).pop()).find((end) => end >= cap * LEAST)
      ?? (Math.max(1, cap - (/[\ud800-\udbff]/.test(rest[cap - 1]) ? 1 : 0))); // not between the two halves of an emoji
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** The texts that a step makes of this one, each of them a paid request. `known`: see promptCap. */
export const textsToSpeak = (node, text, known) => (speaksInParts(node) ? speechTexts(text, promptCap(node, known)) : [text]);

/** Refuse a text that would take too many requests. */
export function checkSpeechTexts(texts) {
  if (texts.length <= MOST_PARTS) return;
  throw new NanoodleError(`This text is too long for this model: ${texts.join(" ").length} characters, and at most about ${texts.slice(0, MOST_PARTS).join(" ").length} go in one run. Shorten it, or choose another model.`,
    { code: "unsupported-model-input" });
}

/**
 * One sound for all the texts.
 * @param {string[]} texts
 * @param {object} job
 * @param {any[]} job.name what else makes the sound what it is: the step, its model and its settings
 * @param {(text: string, part: object) => Promise<string>} job.speak buys the sound of one text and gives its link
 * @param {(link: string) => Promise<string|null>} job.open the file behind such a link as a data: URL, null when it cannot be read
 * @param {(said: string) => void} job.progress @param {(message: string) => void} job.note told when some of the text is not spoken
 */
export async function speakInParts(texts, { name, speak, open, progress, note, run = inParts, signal }) {
  checkSpeechTexts(texts);
  return run({
    name: `speech ${mark(JSON.stringify([...name, texts]))}`, count: texts.length, signal,
    step: (i) => progress(`speaking part ${i + 1}/${texts.length}…`),
    send: (i, part) => speak(texts[i], part),
    // A sound that cannot be read here cannot be joined, so nothing more is paid for.
    async isLast(link, i, replace) {
      if (isDataUrl(link)) return false;
      const file = await open(link);
      if (file) replace(i, file);
      return !file;
    },
    async finish(links) {
      const files = links.filter(isDataUrl), spoken = texts.slice(0, files.length || 1);
      if (files.length < texts.length) {
        note(`The parts can’t be joined here, so only the first ${spoken.join(" ").length} of ${texts.join(" ").length} characters are read out.`);
      }
      if (files.length < 2) return files[0] ?? links[0];
      const { bytes, type } = await joinSounds(files.map((file) => { const { bytes, mime } = dataUrlBytes(file); return { bytes, type: mime }; }), { signal });
      return bytesToDataUrl(bytes, type);
    },
  });
}
