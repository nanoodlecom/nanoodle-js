/**
 * MAGIXX uses one catalog row for five jobs. An edit needs an explicit source mode. A first frame wins
 * over references in auto, so ask for reference-to-video when both are present. The provider then
 * counts that picture as @image_1, although it still travels in the first-frame field.
 */
import { isLocalLink } from "./local-link.mjs";
import { _num } from "./price-tables.mjs";

export const MAGIXX = "wavespeed-ai/magixx";
export const MAGIXX_BAD_JOB = "Choose a mode and task that match this step.";
export const MAGIXX_SOUND_LINK = "Use a public HTTPS link for each reference sound.";
export const MAGIXX_MEDIA_LINK = "Use public HTTPS links or uploaded files for reference images and videos.";

const has = (value) => value != null && value !== "";
const refs = [
  ["reference_images", /^ref\d*$/], ["reference_videos", /^refvideo\d*$/], ["reference_audios", /^refaudio\d*$/],
];

/** The same link check for saved references, known text and files delivered by a run. */
export function magixxLink(value) {
  if (Array.isArray(value)) return value.some((item) => magixxLink(item) === "words") ? "words" : "file";
  if (typeof value !== "string" || !value) return undefined;
  if (/^data:/i.test(value)) return "file";
  if (!/^https:\/\//i.test(value) || !URL.canParse(value) || isLocalLink(value)) return "words";
  const { username, password } = new URL(value);
  return username || password ? "words" : "https";
}

export function magixxMode(type, opts, references) {
  if (has(opts?.mode) && opts.mode !== "auto") return opts.mode;
  if (type === "vedit") return opts?.task === "extend" ? "video-extend" : "video-edit";
  return references ? "reference-to-video" : "auto";
}

/** Collapse aliases in modelOpts. A wire replaces all spellings of its input. */
export function magixxOptions(type, it, opts, wired) {
  const out = { ...opts };
  delete out.model; // keep the request on the model whose options and prices were checked
  delete out.prompt; // the step's required prompt has already been fitted to the catalog limit
  for (const key of ["mode", "task", "seed", "generate_audio"]) {
    const value = out[key], text = typeof value === "string" ? value.trim() : value;
    if (!has(text)) delete out[key];
    else if (key === "seed" && typeof text === "string" && /^[+-]?\d+$/.test(text)) out.seed = Number(text);
    else if (key === "generate_audio" && ["string", "number"].includes(typeof text)) {
      if (/^(true|yes|on|1)$/i.test(text)) out.generate_audio = true;
      if (/^(false|no|off|0)$/i.test(text)) out.generate_audio = false;
    }
  }
  for (const key of ["imageUrl", "lastImageUrl", "videoUrl", ...refs.map(([name]) => name)]) {
    const names = [key, ...(it.params[key]?.aliases || [])];
    const value = names.map((name) => out[name]).find(has);
    for (const name of names) delete out[name];
    if (!has(value)) continue;
    const list = refs.find(([name]) => name === key);
    if (list) {
      if (wired.some((wire) => list[1].test(wire))) continue;
      let entries = value;
      if (typeof value === "string") {
        try { entries = JSON.parse(value); } catch { /* the check below rejects malformed lists */ }
      }
      if (!Array.isArray(entries)) out[key] = value;
      else if (entries.length) out[key] = entries;
    } else if (!(key === "imageUrl" && type === "ivideo") && !(key === "videoUrl" && type === "vedit") &&
        !(key === "lastImageUrl" && wired.includes("endframe"))) out[key] = value;
  }
  const references = refs.some(([key, test]) => has(out[key]) || wired.some((wire) => test.test(wire)));
  const mode = magixxMode(type, out, references);
  if (mode !== "auto") out.mode = mode;
  if (type === "vedit") {
    delete out.aspect;
    delete out.aspect_ratio;
    if (mode === "video-edit") {
      delete out.duration;
      delete out.seconds;
    }
  }
  return out;
}

/** Refuse inconsistent choices before paying. The forecast can use the same test without throwing. */
export function magixxProblem(type, it, opts, wired) {
  const mode = magixxMode(type, opts), source = type === "vedit", image = type === "ivideo";
  const extend = mode === "video-extend", reference = mode === "reference-to-video";
  const fits = source ? extend || mode === "video-edit" : (image || type === "tvideo")
    && (mode === "auto" || reference || mode === (image ? "image-to-video" : "text-to-video"));
  if (!fits || (has(opts.task) && opts.task !== (source ? extend ? "extend" : "edit" : "generate"))) {
    return [MAGIXX_BAD_JOB, "invalid-setting"];
  }
  const { min = -1, max = 2147483647 } = it.params.seed || {};
  if (has(opts.seed) && !(Number.isInteger(opts.seed) && opts.seed >= min && opts.seed <= max)) {
    return [`Choose a seed from ${min} to ${max}.`, "invalid-setting"];
  }
  if (has(opts.generate_audio) && typeof opts.generate_audio !== "boolean") return ["Turn Generate sound on or off.", "invalid-setting"];
  if (has(opts.imageUrl) || has(opts.videoUrl) || (!image && has(opts.lastImageUrl))) {
    return ["Use a matching step for the source video or first frame.", "unsupported-model-input"];
  }
  let any = false;
  for (const [key, test] of refs) {
    const list = opts[key] ?? [], audio = key === "reference_audios";
    const cap = (it.params[key]?.max_items ?? (key === "reference_images" ? 10 : 3)) - (image && key === "reference_images" ? 1 : 0);
    if (!Array.isArray(list) || list.length > cap || list.some((file) => typeof file !== "string" || !file.trim())) {
      return [`Use up to ${cap} entries in ${key}.`, "invalid-setting"];
    }
    const count = list.length + wired.filter((wire) => test.test(wire)).length;
    if (!count) continue;
    any = true;
    if (count > cap || (source && (key === "reference_videos" || (audio && !extend)))) {
      return ["This mode does not take those references.", "unsupported-model-input"];
    }
    if (list.some((file) => audio ? magixxLink(file) !== "https" : magixxLink(file) === "words")) {
      return [audio ? MAGIXX_SOUND_LINK : MAGIXX_MEDIA_LINK, "invalid-input"];
    }
  }
  if (reference && !image && !any) return ["Reference-to-video needs a reference image, video or sound.", "missing-input"];
  if (!source && !reference && any) return ["This mode does not take references. Pick reference-to-video or remove the references.", "unsupported-model-input"];
  if (reference && (wired.includes("endframe") || has(opts.lastImageUrl))) {
    return ["This model takes an end frame or references, not both. Remove one of them.", "unsupported-model-input"];
  }
  return null;
}

/** Bill only the selected job. Clip lengths are measured before rounding. An extension never reads
 * the source length for pricing, and the first and last frames of a plain image job are free. */
export function magixxUsd(pricing, type, opts, wired, secondsOf) {
  if (pricing?.unit !== "USD/billed_second" || (type === "vedit" && !wired.includes("video"))) return null;
  const mode = magixxMode(type, opts), edit = mode === "video-edit";
  const { per_second_by_resolution: normal, video_edit_per_second_by_resolution: edits } = pricing;
  const table = edit ? edits : normal, tier = opts.resolution ?? pricing.default_resolution;
  const rate = typeof tier === "string" && _num(table?.[tier]);
  const min = _num(pricing.minimum_duration), max = _num(pricing.maximum_duration);
  if (!(rate > 0 && min > 0 && max >= min)) return null;
  let billed;
  if (edit) {
    const seconds = secondsOf("video");
    if (!seconds) return null;
    billed = Math.min(max, Math.max(min, Math.ceil(seconds)));
  } else {
    billed = _num(opts.duration ?? pricing.default_duration);
    if (!Number.isInteger(billed) || billed < min || billed > max) return null;
    if (mode === "video-extend") {
      const read = _num(pricing.video_extend_read_surcharge_seconds);
      if (!(read >= 0 && Number.isInteger(read))) return null;
      billed += read;
    } else if (mode === "reference-to-video") {
      const clips = wired.filter((port) => /^refvideo\d*$/.test(port)).map((port) => secondsOf(port));
      for (const file of opts.reference_videos ?? []) clips.push(secondsOf(null, file));
      // The minimum of each unknown clip can already bring the rounded total to the cap.
      const total = Math.ceil(clips.reduce((sum, seconds) => sum + Math.max(2, seconds ?? 0), 0));
      if (total < 30 && clips.includes(null)) return null;
      billed += Math.min(30, total);
    }
  }
  const pictures = (opts.reference_images?.length ?? 0) + wired.filter((port) => /^ref\d*$/.test(port)).length
    + (type === "ivideo" && mode === "reference-to-video" ? 1 : 0);
  const sounds = (opts.reference_audios?.length ?? 0) + wired.filter((port) => /^refaudio\d*$/.test(port)).length;
  const picture = _num(pricing.reference_image_usd), sound = _num(pricing.reference_audio_usd);
  if ((pictures && (picture == null || picture < 0)) || (sounds && (sound == null || sound < 0))) return null;
  return rate * billed + pictures * (picture ?? 0) + sounds * (sound ?? 0);
}
