/**
 * The voice sample of a Speech step: some models copy the voice of a recording that is wired in. The key it goes out
 * under is in the catalog row, or known from live runs (VOICE_SAMPLES in model-rules.mjs).
 */
import { extraParams } from "./audio-params.mjs";
import { sampleFile } from "./audio-ops.mjs";
import { catItem, modelId } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { INLINE_IMAGE_BUDGET } from "./image-fit.mjs";
import { isDataUrl, soundFormat } from "./media.mjs";
import { ruleFor, VOICE_SAMPLES } from "./model-rules.mjs";
import { unread } from "./wired-settings.mjs";

/** Plenty to copy a voice. More only makes the request larger. */
const SAMPLE_SECONDS = 30;

/**
 * How a model takes the recording: { key, link, only }, link: only as a public link, because the provider opens it itself.
 * only: the model has no voices of its own. null when it copies no voice, undefined when nothing says.
 */
export function sampleKey(model, row) {
  const listed = row?.supported_parameters ?? {}, key = Object.keys(listed).find((k) => /^ref(?:erence)?_audio(?:_url)?$/.test(k) && listed[k] && typeof listed[k] === "object");
  if (key) return { key, link: key.endsWith("_url"), only: listed[key].required === true };
  return ruleFor(VOICE_SAMPLES, model) ?? (row ? null : undefined);
}

const linkOnly = (name) => new NanoodleError(`${name} only takes a voice sample by public link. Give the Audio input a link instead of a file, or pick another model.`, { code: "unsupported-model-input" });
const rowOf = (catalog, model) => catItem(catalog, "audio", model);

/** Does the list of models have to say whether this one takes a sample? */
export const isUnknownSampler = (model, catalog) => sampleKey(model, rowOf(catalog, model)) === undefined;

/**
 * Refuse a sample that this model cannot use, or its absence where the model has no other voice.
 * @param {{ wired: boolean, sound?: string, fields?: object, catalog?: object }} given sound: what the wire brings, where that is
 *   known. fields: only when extraJson is known, which can hold a sample too
 */
export function checkVoiceSample(model, { wired, sound, fields, catalog }) {
  const row = rowOf(catalog, model), sample = sampleKey(model, row), name = row?.name || model;
  if (wired && sample === undefined) throw unread();
  if (wired && !sample) throw new NanoodleError(`${name} can’t use a voice sample. Pick another model.`, { code: "unsupported-model-input" });
  if (wired && sample.link && sound && !/^\s*https:/i.test(sound)) throw linkOnly(name);
  if (!wired && sample?.only && fields && !extraParams(fields)[sample.key]) {
    throw new NanoodleError(`${name} needs a voice sample. Connect an Audio input with a public link to a recording.`, { code: "missing-input" });
  }
}

/** Is this sound a file that goes out itself and is no WAV? Then it is measured first, and most are converted. */
export function needsConverting(model, sound, catalog) {
  return isDataUrl(sound) && sampleKey(model, rowOf(catalog, model))?.link === false && soundFormat(sound) !== "wav";
}

/**
 * The request keys of a Speech step with its sample: a link, or the file as bare base64. It takes the place of the voice,
 * also when extraJson holds it.
 * @param {{ catalog?: object, onCut: () => void, trim?: function }} how onCut: told when only the first part is used. The rest is for sampleFile
 */
export async function withVoiceSample(node, sound, params, { catalog, onCut, ...io }) {
  const model = modelId(node), sample = sampleKey(model, rowOf(catalog, model));
  if (!sample) return params;
  if (sound) checkVoiceSample(model, { wired: true, sound, catalog });
  const out = { ...params };
  if (sound && sample.link) out[sample.key] = sound;
  else if (sound) {
    const file = await sampleFile(sound, { ...io, seconds: SAMPLE_SECONDS, most: INLINE_IMAGE_BUDGET, onCut });
    out[sample.key] = file.slice(file.indexOf(",") + 1);
  }
  if (out[sample.key]) delete out.voice;
  return out;
}
