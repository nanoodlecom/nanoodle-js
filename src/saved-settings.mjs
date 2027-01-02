/**
 * What a paid step holds that only the entry of its model can place: whether the model takes a saved setting, and under
 * which name. Without the entry they are left out, or go out under a name that the model may not read. The provider then
 * uses its own default, often a larger picture that costs more. So a run asks for the list first (planned-settings.mjs).
 */
import { audioParams, extraParams, needsSpeechOptions, opensTrack } from "./audio-params.mjs";
import { MODEL_KINDS, modelId, modelOpts } from "./catalog.mjs";
import { imageModelOpts } from "./image-options.mjs";
import { imageSettings, nothingSays, videoSettings } from "./model-settings.mjs";
import { broughtTo } from "./planned-settings.mjs";
import { isSettingPort } from "./setting-ports.mjs";
import { TRANSCRIPT_OUTPUTS } from "./transcript.mjs";
import { isUnset } from "./unset.mjs";
import { NAMED_JOB_MODELS, SOUND_SWITCHES } from "./video-jobs.mjs";

/** What stands for a text that an earlier step still has to write. */
const ANY_TEXT = { steps: "1", guidance: "1", negativePrompt: "any", promptExpansion: "true", output: "times", instructions: "any" };

const UNPLACED = {
  // A shape in modelOpts gives way to the one of the step where the entry lists shapes.
  image(node) {
    const { aspect_ratio: copy, ...taken } = imageModelOpts(modelOpts(node));
    return imageSettings(node, null, taken).notSent.some(nothingSays);
  },
  // Text→Video and Image→Video send a shape and a length under their usual names, which some models do not read. The switch
  // for the sound has two names.
  video: (node) => NAMED_JOB_MODELS.test(modelId(node)) || ["aspect", "duration"].some((field) => !isUnset(node.fields[field])) || videoSettings(node, null, {}).notSent.some(nothingSays)
    || SOUND_SWITCHES.some((key) => modelOpts(node)[key] != null),
  audio(node) {
    if (node.type === "transcribe") return TRANSCRIPT_OUTPUTS.slice(1).includes(String(node.fields.output ?? "").trim());
    if (needsSpeechOptions(node)) return true;
    if (node.type === "remix" && !opensTrack(node)) return true; // its track goes out as `audio` or as `audio_url`
    const { send, notSent } = audioParams(node);
    return notSent.some(nothingSays) || (Object.hasOwn(send, "response_format") && !Object.hasOwn(extraParams(node.fields), "response_format"));
  },
};

/** What was saved for another model than the one that a wire names is fitted to that one (wired-model.mjs), which takes its entry. */
const needsFitting = (kind, node) => ["image", "video", "model3d"].includes(kind) && [kind === "image" ? node.fields.size : null, ...Object.values(modelOpts(node))].some((value) => !isUnset(value));

/**
 * Does this step hold such a thing, saved or on a wire?
 * @param {string|undefined} model the one that will run, undefined as long as a wire still has to name it
 * @param {object[]} wires those into its fields. The settings that a text is read for ask for the list anyway.
 */
export function needsEntry({ type, fields }, model, wires, textOf) {
  const kind = MODEL_KINDS[type], isUnplaced = Object.hasOwn(UNPLACED, kind) && UNPLACED[kind], own = { ...fields, model: model ?? "" };
  if (model !== modelId({ fields }) && needsFitting(kind, { fields })) return true;
  if (!isUnplaced) return false;
  for (const { to: { port } } of wires) {
    if (!Object.hasOwn(ANY_TEXT, port) || isSettingPort(type, port)) continue;
    const text = broughtTo(port, wires, textOf);
    if (text !== null) own[port] = text ?? ANY_TEXT[port];
  }
  try { return isUnplaced({ type, fields: own }); } catch { return false; } // its check says what is wrong with extraJson
}
