/**
 * A list of shots for a video, as JSON text on the input multi_prompt. Some models take it in place of the prompt. Then
 * shots that say how long they are make a clip as long as all of them together.
 */
import { NanoodleError } from "./errors.mjs";
import { safeJson } from "./json-depth.mjs";
import { optionValues } from "./video-jobs.mjs";

/** The list in a JSON text, or null. An LLM may fence its answer. */
export function jsonList(text) {
  let list = null;
  try { list = safeJson(String(text).trim().replace(/^```\w*|```$/g, "").trim()); } catch { /* not JSON */ }
  return Array.isArray(list) && list.length ? list : null;
}

/** "Use either prompt or multi_prompt": the list goes out in place of the prompt. */
export const insteadOfPrompt = (it, key) => /\beither prompt or\b/i.test(String(it.params?.[key]?.description || ""));

/** The seconds of the clip that these shots set, as the model lists them, or null where the length of the step counts. */
export function shotsSecs(it, list) {
  if (!list || !insteadOfPrompt(it, "multi_prompt") || !optionValues(it.params.duration).length) return null;
  const secs = list.reduce((sum, shot) => sum + parseFloat(shot?.duration), 0); // NaN when one shot does not say
  return secs > 0 ? String(+secs.toFixed(3)) : null;
}

/** Does the model make a clip of this length? */
export const makesClip = (it, secs) => optionValues(it.params?.duration).includes(secs);

/** Throw when the model makes no clip as long as these shots. */
export function checkShots(it, list) {
  const secs = shotsSecs(it, list), all = optionValues(it.params?.duration);
  if (!secs || makesClip(it, secs)) return;
  const inRow = all.length > 2 && all.every((v, i) => !i || +v === +all[i - 1] + 1);
  throw new NanoodleError(`The shots add up to ${secs} s. This model makes clips of ${inRow ? `${all[0]}–${all.at(-1)}` : all.join(", ")} s. Change their durations.`, { code: "invalid-input" });
}
