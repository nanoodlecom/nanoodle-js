/** A text that is longer than a Speech model takes: it is spoken in parts, one paid request each, and the sounds become one. */
import { extraParams } from "./audio-params.mjs";
import { catItem, modelId } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { bytesToDataUrl, dataUrlBytes, isDataUrl } from "./media.mjs";
import { AUDIO_PROMPT_MODEL_RE, AUDIO_STYLE_MODEL_RE } from "./model-rules.mjs";
import { inParts, mark, MOST_PARTS } from "./paid-parts.mjs";
import { fitPromptText, promptCap, speaksInParts } from "./prompt-caps.mjs";
import { joinSounds } from "./sound-files.mjs";

/** Where a text can be cut, best first: after a sentence or a line, after a comma or a dash, and between words. */
const ENDS = [/[.!?…]["'”’»)\]]*(?=\s)|[。！？]["'”’」』）]*|\n/g, /[,;:](?=\s)|\s[—–](?=\s)|[、，；：]/g, /\s/g];
/** A part is not shorter than this share of the limit because of a better place for the cut. */
const LEAST = 0.4;

// Only a declared rule changes both the cap and the price. Other rows
// still count UTF-16 units, including two for an emoji.
export const hanWeighted = (row) => row?.supported_parameters?.character_weighting === "Han characters count twice. Other Unicode code points count once.";
export const HAN_TOO_WIDE = "A Han character needs two units, but this model allows only one. Choose another model.";
export const BAD_SPEECH_INPUT = "The extraJson.input setting for Speech must be a nonempty string.";
const weight = (point) => /\p{Script=Han}/u.test(point) ? 2 : 1;

// undefined keeps the prompt. null is an invalid override. The client discards
// input on song models that take a prompt or style instead.
export function speechOverride(node) {
  if (!speaksInParts(node) || AUDIO_PROMPT_MODEL_RE.test(modelId(node)) || AUDIO_STYLE_MODEL_RE.test(modelId(node))) return;
  let extra;
  try { extra = extraParams(node.fields ?? {}); } catch { return; } // extraParams gives its own error at preflight
  if (!Object.hasOwn(extra, "input")) return;
  return typeof extra.input === "string" && extra.input.trim() ? extra.input : null;
}

export function speechLength(text, row) {
  if (!hanWeighted(row)) return text.length;
  let units = 0;
  for (const point of text) units += weight(point);
  return units;
}

// The split regexes and String.slice use UTF-16 positions. Stop before
// the first whole code point that would exceed the weighted limit.
function weightedEnd(text, cap) {
  let units = 0, end = 0;
  for (const point of text) {
    units += weight(point);
    if (units > cap) break;
    end += point.length;
  }
  return end;
}

/** The hosted single-request path trims a prompt instead of buying more
 * parts. Convert only the cap to the string offset fitPromptText expects. */
export function fitSpeechText(text, cap, row) {
  if (!(cap > 0)) return "";
  return fitPromptText(text, hanWeighted(row) ? weightedEnd(text, cap) : cap);
}

/** The texts to speak one after another. null if a single character cannot fit in any request. */
function speechTexts(text, cap, row) {
  const parts = [];
  const weighted = hanWeighted(row);
  let rest = text.trim();
  while (cap > 0 && rest) {
    const limit = weighted ? weightedEnd(rest, cap) : cap;
    if (rest.length <= limit) break;
    if (!limit) return null;
    const head = rest.slice(0, limit + 1);
    const at = ENDS.map((re) => [...head.matchAll(re)].map((m) => m.index + m[0].length).filter((end) => end <= limit).pop())
      .find((end) => end && (weighted ? speechLength(head.slice(0, end), row) : end) >= cap * LEAST)
      ?? (!weighted && /[\ud800-\udbff]/.test(rest[limit - 1]) ? limit - 1 || 2 : limit);
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** The texts that a step makes of this one, each of them a paid request. `known`: see promptCap. */
export function textsToSpeak(node, text, known, override = speechOverride(node)) {
  if (!speaksInParts(node)) return [text];
  const cap = promptCap(node, known), row = catItem(known?.catalog, "audio", modelId(node));
  // Keep the exact input of an existing single request, including spaces.
  if (override && (!cap || speechLength(override, row) <= cap)) return [override];
  return speechTexts(override ?? text, cap, row);
}

// Check the effective limit for weighted text and explicit overrides even
// before an earlier paid step. Keep the catalog-only preflight for other rows.
export function plannedSpeech(node, text, catalog, promptCaps, override = speechOverride(node)) {
  const row = catItem(catalog, "audio", modelId(node));
  return textsToSpeak(node, text, { catalog, learned: override || hanWeighted(row) ? promptCaps : undefined }, override);
}

const countText = (texts, row) => hanWeighted(row)
  ? texts.reduce((total, text) => total + speechLength(text, row), 0) : texts.join(" ").length;

/** Refuse a text that would take too many requests. */
export function checkSpeechTexts(texts, row) {
  if (texts === null) throw new NanoodleError(HAN_TOO_WIDE, { code: "unsupported-model-input" });
  if (texts.length <= MOST_PARTS) return;
  throw new NanoodleError(`This text is too long for this model: ${countText(texts, row)} characters, and at most about ${countText(texts.slice(0, MOST_PARTS), row)} go in one run. Shorten it, or choose another model.`,
    { code: "unsupported-model-input" });
}

/**
 * One sound for all the texts.
 * @param {string[]} texts
 * @param {object} job
 * @param {object} [job.row] the catalog entry that declares how characters count
 * @param {any[]} job.name what else makes the sound what it is: the step, its model and its settings
 * @param {(text: string, part: object) => Promise<string>} job.speak buys the sound of one text and gives its link
 * @param {(link: string) => Promise<string|null>} job.open the file behind such a link as a data: URL, null when it cannot be read
 * @param {(said: string) => void} job.progress @param {(message: string) => void} job.note told when some of the text is not spoken
 */
export async function speakInParts(texts, { name, row, speak, open, progress, note, run = inParts, signal }) {
  checkSpeechTexts(texts, row);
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
        note(`The parts can’t be joined here, so only the first ${countText(spoken, row)} of ${countText(texts, row)} characters are read out.`);
      }
      if (files.length < 2) return files[0] ?? links[0];
      const { bytes, type } = await joinSounds(files.map((file) => { const { bytes, mime } = dataUrlBytes(file); return { bytes, type: mime }; }), { signal });
      return bytesToDataUrl(bytes, type);
    },
  });
}
