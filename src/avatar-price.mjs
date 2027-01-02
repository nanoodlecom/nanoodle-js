import { _num, guess } from "./price-tables.mjs";
import { fabricProblem, fabricVersion } from "./fabric.mjs";

// VibeMV publishes the rates in its description and resolution labels. The
// reviewed catalog keeps the minimum, audio requirement and tiers without labels.
const VIBE = { "720p": 0.06, "1080p": 0.09 };
function trackUsd(p, pp, resolution, voice) {
  const { known, measured } = voice;
  if (!known || !(measured >= 10 && measured <= 360) || p.currency !== "USD" || p.minimum !== 0.6 ||
      pp.audio_url?.required !== true || !Array.isArray(pp.resolution?.options)) return null;
  // The site can supply its copy of these rates alongside the raw minimum.
  if (Object.keys(p).some(k => !["currency", "minimum", "note", "default_resolution", "default_duration", "per_second_by_resolution"].includes(k))) return null;
  if ((Object.hasOwn(p, "default_duration") && p.default_duration !== 10) ||
      (Object.hasOwn(p, "default_resolution") && p.default_resolution !== "720p")) return null;
  if (typeof resolution !== "string") return null;
  const rate = VIBE[resolution], tier = pp.resolution.options.find(o => o?.value === resolution);
  if (!tier || typeof rate !== "number") return null;
  if (tier.label != null && tier.label !== `${resolution} ($${rate}/second)`) return null;
  const rates = p.per_second_by_resolution;
  if (Object.hasOwn(p, "per_second_by_resolution") && (Object.keys(rates ?? {}).length !== 2 ||
      Object.entries(VIBE).some(([key, value]) => rates[key] !== value))) return null;
  return Math.ceil(measured) * rate;
}

/** Undefined lets the common video rules price the job. Null means no quote. */
export function avatarUsd(row, params, fields, voice, sent) {
  const { id, pricing } = row;
  const p = pricing || {};
  const version = fabricVersion("lipsync", row, fields.modelOpts);
  if (version !== undefined) {
    const resolution = sent.resolution ?? fields.modelOpts?.resolution ?? version?.default_resolution;
    if (fabricProblem(version, resolution)) return null;
    // The top-level rates repeat the default version. A disagreement
    // would leave two different quotes for the same request.
    if (p.unit !== "USD/input_audio_second") return null;
    const rates = p.per_second_by_resolution, defaults = p.versions[p.default_version]?.per_second_by_resolution;
    if (rates && defaults && Object.keys(defaults).length && (Object.keys(rates).length !== Object.keys(defaults).length ||
        Object.entries(defaults).some(([key, rate]) => rates[key] !== rate))) return null;
    const floor = _num(version.minimum_billable_duration), limit = _num(version.maximum_duration);
    const rate = _num(version.per_second_by_resolution?.[resolution]);
    const seconds = voice.known ? voice.measured : voice.seconds;
    if (!(seconds > 0 && seconds <= limit && floor > 0 && floor <= limit && rate > 0)) return null;
    if (!voice.known) guess("the length of the voice is uncertain");
    return rate * Math.max(floor, Math.ceil(seconds));
  }
  if (id === "pixverse/music-video/vibemv") return trackUsd(p, params, fields.resolution, voice);
  // Clip length selectors do not replace the spoken input on either job.
  // Keep the common video rates, but only for a recording this job takes.
  const heygen = (id === "heygen/avatar-6" || id === "heygen/avatar-6/turbo") &&
    p.unit === "generated_video_second" && _num(p.maximum_input_audio_seconds) > 0;
  const pruna = id === "pruna-ai/p-video-2-pro/text-to-video" && fields.modelOpts?.generation_mode === "talking-avatar";
  if (heygen || pruna) {
    const seconds = voice.known ? voice.measured : voice.seconds;
    if (!(seconds > 0) || (heygen ? seconds > p.maximum_input_audio_seconds : seconds < 1 || seconds > 180)) return null;
    if (heygen) guess("the generated clip's rounded length can differ from the recording");
    else if (voice.known && !Number.isInteger(seconds)) guess("the catalog does not say how fractions of an audio second are billed");
  }
  if (id === "lightricks/ltx-2.5/fast" || id === "lightricks/ltx-2.5/pro") {
    // Duration and resolution selectors are for the text and image jobs.
    // Audio-to-video follows the voice at 1080p, even on a shorter recording.
    const rate = _num(p.per_second_by_resolution?.["1080p"]);
    if (!(rate > 0 && voice.seconds > 0) || p.currency !== "USD") return null;
    if (!voice.known) guess("the length of the voice is uncertain");
    else if (!Number.isInteger(voice.measured)) guess("the catalog does not say how fractions of an audio second are billed");
    return rate * (voice.known ? Math.ceil(voice.measured) : voice.seconds);
  }
}
