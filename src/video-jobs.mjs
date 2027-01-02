/**
 * What a video model can do beside a plain clip: a portrait that talks, new lips for a clip, the video of a 3D layout in
 * the look of a picture. Its catalog entry says how to ask for such a job, which settings it has and what it costs. Asked
 * for wrongly, the model makes another clip, at full price.
 *
 * Twin of the website's scripts/lib/video-reference.js, as video-reference.mjs is: the functions keep its names.
 */
import { MAGIXX, magixxMode } from "./magixx.mjs";
import { fabricVersions } from "./fabric.mjs";

export const isSet = (value) => value != null && value !== "";
/** Is `name` another name for this parameter? */
export const isAlias = (it, key, name) => key === name || !!(it.params[key]?.aliases || []).includes(name);
export const optionValues = (descriptor) => (Array.isArray(descriptor?.options) ? descriptor.options : []).map((o) => o?.value).filter(isSet).map(String);

/** A value under a name that somebody else wrote, such as "constructor". */
const own = (object, key) => (object && Object.hasOwn(object, key) ? object[key] : undefined);

/**
 * Does this parameter apply with these options? showWhen names other settings and the values they may have:
 * the stored one, else the catalog default, else the first option of a list. A setting the entry does not
 * describe cannot be judged, so it hides nothing.
 */
export function showWhenOK(showWhen, opts, it) {
  if (!showWhen || typeof showWhen !== "object") return true;
  return Object.entries(showWhen).every(([key, allowed]) => {
    const d = own(it.params, key);
    const listed = /^(select|string|text)$/.test(d?.type) && Array.isArray(d.options) && d.options[0] ? d.options[0].value : undefined;
    const value = isSet(own(opts, key)) ? opts[key] : own(it.defaults, key) ?? d?.default ?? listed ?? (/^(switch|boolean)$/.test(d?.type) ? false : undefined);
    return value === undefined || [].concat(allowed).some((a) => String(a) === String(value));
  });
}

/** Two names of the same switch. The catalog uses either, and a graph can hold the other one. */
export const SOUND_SWITCHES = ["generate_audio", "generateAudio"];

/** The options with that switch under the name of the model, when its entry has only one of them. */
export function withNamedSwitch(it, opts) {
  for (const [key, other] of [SOUND_SWITCHES, SOUND_SWITCHES.toReversed()]) {
    if (!/^(?:switch|boolean)$/.test(it?.params?.[key]?.type) || it.params[other] || opts?.[other] == null) continue;
    const { [other]: saved, ...rest } = opts;
    return { ...rest, [key]: rest[key] ?? saved };
  }
  return opts;
}

/** The mode that these options ask for: the saved one, else the default of the entry. */
export const modeOf = (it, opts) => opts?.mode ?? it.defaults.mode ?? it.params.mode?.default;

const TALK = "talking-avatar", LAYOUT = "layout-to-render";
/** The setting in which a model that makes plain clips offers to make a portrait talk, or undefined. An avatar step always asks for that. */
export const talkKey = (it) => ["generation_mode", "mode"].find((key) => optionValues(it.params?.[key]).includes(TALK));

/** Is this the job of another model? It never stands for a setting of the same name that means something else here. */
export const isOtherTalk = (it, key, value) => value === TALK && key !== talkKey(it);

/** Does the job work on one sound? A mode that the model does not list was saved for another one, and asks for nothing. */
export const isSoundJob = (opts, it) => ["generation_mode", "mode"].some((key) => /^(?:talking-avatar|lipsync)$/.test(opts?.[key]) && (!it?.params || optionValues(it.params[key]).includes(opts[key])));
export const isLayoutJob = (opts) => opts?.mode === LAYOUT;

/** Models that make plain clips and can make a portrait talk. A step saved without the mode is known by these while there is no list. */
const TALK_MODELS = /^(bytedance\/seedance-2\.6(-flash)?|alibaba\/happy-wan(\/prime)?|pruna-ai\/p-video-2-pro(\/text-to-video)?)$/;

// Models whose Avatar length checks and quotes can use a recording held by Text or Choice.
const INLINE_VOICE = new Set([
  "pixverse/music-video/vibemv", "lightricks/ltx-2.5/fast", "lightricks/ltx-2.5/pro", "davinci-magihuman",
  "heygen/avatar-6", "heygen/avatar-6/turbo", "pruna-ai/p-video-2-pro/text-to-video",
]);
export const readsInlineVoice = (type, row) => type === "lipsync" && (INLINE_VOICE.has(row?.id) || !!fabricVersions(type, row));

/** Avatar rows whose two speakers are separate inputs. Older price-only rows do not describe the ports. */
const PAIR_MODELS = new Set(["longcat-avatar-1.5/multi", "longcat-avatar-1.6", "infinitetalk"]);
export function voicePairRow(row) {
  const p = paramsOf(row);
  return PAIR_MODELS.has(row?.id) && !!p.left_audio && !!p.right_audio;
}
export const speakerKey = p => ["people", "generation_mode"].find(k => optionValues(p[k]).includes("single"));
export const savedVoices = opts => isSet(opts?.left_audio) && isSet(opts?.right_audio);

/** These make a clip from a picture unless another job is named, and their entry says how. */
export const NAMED_JOB_MODELS = /^(?:kling-4\.0|vidu-q4)$/;

/** Can only the entry of the model tell how to ask for what this step wants? `model`: undefined as long as a wire still has to name it. */
export const needsVideoList = (type, model, opts) => /^(?:tvideo|ivideo|vedit|lipsync)$/.test(type)
  && (model === MAGIXX || isSoundJob(opts) || isLayoutJob(opts) || (type === "lipsync" && (model === undefined || TALK_MODELS.test(model))));

/* ---- the entry for one job ---- */

const SOUND_SWITCH = /audio|^(?:(?:generate|with|enable)_?)?sound$/i;
/** A portrait talks for as long as the sound, in the shape of the picture. */
const NOT_FOR_TALK = /^(?:duration|seconds|aspect_ratio|orientation|resolution_ratio|size)$/;

/** The rates that a model lists for a talking portrait, or undefined. */
const talkRates = (all) => all.talking_avatar?.per_second_by_resolution || all.talking_avatar_per_second_by_resolution;

/** What a talking portrait costs: its own rates, else those of a plain clip, for the length of the sound. */
function talkPricing(all) {
  const { billing, max_duration: longest } = all.talking_avatar || {}, rates = talkRates(all);
  if (!rates) return { ...all, minimum_billable_duration: null, maximum_billable_duration: null };
  return {
    per_second_by_resolution: rates, default_resolution: all.default_resolution,
    minimum_billable_duration: +/\bmax\((\d+)/.exec(billing || "")?.[1] || all.minimum_billable_duration,
    maximum_billable_duration: longest ?? all.maximum_billable_duration,
  };
}

/** The settings that a catalog row lists. */
export const paramsOf = (row) => row?.supported_parameters?.parameters || row?.supported_parameters || {};

/** What the mode costs where each mode has prices of its own (LTX-2.5 Upscale). The new video is as long as its clip. */
function modePricing(it, all, opts) {
  const mode = modeOf(it, opts), own = Object.hasOwn(all.modes ?? {}, mode) ? all.modes[mode] : undefined;
  return own?.unit === "output_video_second" ? { ...own, unit: "input_video_second" } : own;
}

/**
 * The catalog row as this step uses it: with the settings of its job, and with the prices of that job where it has its
 * own. The row itself for all other jobs.
 * @param {object} opts the model options, with the job that the wires ask for
 */
export function videoJobRow(type, row, opts) {
  const all = row?.pricing || {}, it = { params: paramsOf(row), defaults: row?.supported_parameters?.defaults || {} };
  if (type === "vedit" && row?.id === MAGIXX) {
    const { aspect_ratio, ...params } = it.params;
    if (magixxMode(type, opts) !== "video-extend") delete params.duration;
    return { ...row, supported_parameters: { ...row.supported_parameters, parameters: params } };
  }
  const talks = type === "lipsync" ? talkKey(it) : undefined, dubs = type === "vedit" && isSoundJob(opts, it);
  if (!talks && type !== "vedit") return row;
  const pricing = talks ? talkPricing(all) : (dubs ? all.lipsync : modePricing(it, all, opts)) || all;
  if (!talks && !dubs && !isLayoutJob(opts)) return pricing === all ? row : { ...row, pricing };
  const now = talks ? { ...opts, [talks]: TALK } : opts;
  const params = Object.fromEntries(Object.entries(it.params).filter(([key, d]) => showWhenOK(d?.showWhen, now, it)
    && !(talks && key !== talks && (NOT_FOR_TALK.test(key) || (/^(?:switch|boolean)$/.test(d?.type) && SOUND_SWITCH.test(key))))));
  const rates = talks && params.resolution && talkRates(all);
  if (rates) params.resolution = { ...params.resolution, options: (params.resolution.options || []).filter((o) => Object.hasOwn(rates, o?.value)) };
  return { ...row, pricing, supported_parameters: { ...row.supported_parameters, parameters: params } };
}

/** The saved options that the job has a use for: `job` is the row of videoJobRow. The others were chosen for another job. */
export function jobOptions(row, job, opts) {
  const all = paramsOf(row), own = paramsOf(job);
  if (all === own) return opts;
  const fits = (key, value) => own[key] === all[key] || optionValues(own[key]).includes(String(value));
  return Object.fromEntries(Object.entries(opts).filter(([key, value]) => fits(key, value)));
}

/** The request options of a job on one sound. P-Video 2 Pro reads videoUrl and audioUrl as references, and takes this clip and sound as video and audio. */
export function soundJobOpts(it, opts) {
  if (!it.params || !isSoundJob(opts.extra, it)) return opts;
  const out = { ...opts, extra: { ...opts.extra } };
  for (const word of ["video", "audio"]) {
    if (!it.params[word] || !Object.keys(it.params).some((key) => key !== word && isAlias(it, key, `${word}Url`))) continue;
    const names = [`${word}Url`, `${word}DataUrl`], file = names.map((name) => out[name]).find(isSet) ?? out.extra[word] ?? names.map((name) => out.extra[name]).find(isSet);
    if (file) out.extra[word] = file; // a wired one before a saved one
    for (const name of names) for (const at of [out, out.extra]) delete at[name];
  }
  return out;
}
