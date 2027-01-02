/**
 * What the inputs and the job of a video add to its price: references, a source clip, an edit, a longer clip,
 * borrowed motion. Newer catalog entries spell each rate out, so these functions read them by name.
 *
 * Twin of the website's scripts/lib/video-reference.js. A job with an explicit source formula needs its own rate.
 * Other tables can use pickByRes to take the dearest rate as a guess. An uncertain source length also gives a guess.
 */
import { _num, guess, pickByRes, pickObjByRes, videoLoraOn } from "./price-tables.mjs";

export const FRAME_LIMIT_BILLING = "rate × ceil(min(measured source seconds, (frame limit − 2) / fps)); 60 fps doubles the rate; turbo has no surcharge";

function clipSourceJob(p) {
  if (!p) return null;
  if (p.unit === "USD/video_clip" && (p.up_to_5s_by_resolution || p.over_5s_up_to_10s_by_resolution)) return "clip_tiers";
  if (p.duration_basis === "max_source_output") return "clip_longer";
  const rule = typeof p.billing === "string" ? p.billing.trim().toLowerCase() : "";
  if (rule === FRAME_LIMIT_BILLING) return "clip_frames";
  if (rule === "per generated second (source length rounded up to whole seconds), multiplied by num_samples") return "clip_sound";
  if (rule === "output sound seconds per sample. video sound duration clamps to source length verified from media bytes. fractional seconds are preserved.") return "clip_sound_limit";
  return null;
}

// The output FPS determines both the source trim and the rate. An explicit source
// formula needs the selected tier's own frame limit, even if only one other tier exists.
export function frameLimitedBilling(p, f, seconds) {
  if (typeof p.billing !== "string" || p.billing.trim().toLowerCase() !== FRAME_LIMIT_BILLING) return null;
  const opts = f.modelOpts || {}, fps = _num(f.fps ?? opts.fps ?? p.default_fps);
  const res = opts.target_resolution ?? f.resolution ?? opts.resolution ?? p.default_resolution;
  if (typeof res !== "string" || !(fps > 0)) return null;
  const frames = f.sourceJob ? _num(p.frame_limits_by_resolution?.[res]) : pickByRes(p.frame_limits_by_resolution, res, p.default_resolution);
  if (!(frames > 2) || (Array.isArray(p.supported_fps) && !p.supported_fps.some((x) => _num(x) === fps))) return null;
  const multiplier = fps === 60 ? _num(p.high_fps_multiplier) : 1;
  if (!(multiplier > 0)) return null;
  return { seconds: Math.ceil(Math.min(seconds, (frames - 2) / fps)), multiplier, resolution: res };
}

// Return the base price. The request's sample count is applied once by sampleCount.
function clipSourceUsd(p, f, seconds, at) {
  const job = f.sourceJob;
  if (job === "clip_tiers") {
    const short = p.up_to_5s_by_resolution, long = p.over_5s_up_to_10s_by_resolution;
    const rate = at(seconds <= 5 ? short : long);
    return rate > 0 && seconds <= 10 && seconds <= _num(p.maximum_duration_seconds) ? rate : null;
  }
  if (job === "clip_frames") {
    const bill = frameLimitedBilling(p, f, seconds);
    const rate = bill && _num(p.per_second_by_resolution?.[bill.resolution]);
    return rate > 0 ? rate * bill.seconds * bill.multiplier : null;
  }
  if (job === "clip_longer") {
    const rate = at(p.price_per_second), lo = _num(p.minimum_seconds), hi = _num(p.maximum_seconds);
    const reserve = _num(p.reservation_seconds);
    if (!(rate > 0 && lo > 0 && seconds >= lo && seconds <= hi && reserve >= hi) || p.rounding !== "ceil_whole_seconds") return null;
    if (Math.ceil(seconds) < hi) guess(`the provider reserves ${reserve} seconds and bills the longer of source and output. Only the source length is known`);
    return rate * Math.ceil(seconds);
  }
  const rate = _num(p.per_second);
  if (!(rate > 0)) return null;
  if (job === "clip_sound") {
    const billed = Math.ceil(seconds);
    return p.num_samples && Array.isArray(p.supported_durations) && p.supported_durations.some(d => _num(d) === billed) ? rate * billed : null;
  }
  const output = _num(f.duration ?? p.default_duration), low = _num(p.min_duration), high = _num(p.max_duration);
  if (p.multiplier_parameter !== "num_samples" || !(low > 0 && seconds >= low && output >= low && output <= high)) return null;
  return rate * Math.min(seconds, output);
}

// Topaz publishes the conversion from source seconds to credits only for
// these two jobs. Other processing jobs need a frame model or a live quote.
// Match the complete billing terms so a changed divisor cannot reuse old rates.
const TOPAZ_VIDEO_JOBS = new Set([
  "topaz/video/bit-depth", "topaz/video/colorize", "topaz/video/upscale", "topaz/video/upscale-creative",
  "topaz/video/upscale-generative", "topaz/video/denoise", "topaz/video/deblur", "topaz/video/hdr",
  "topaz/video/frame-interpolation",
]);
function topazVideoUsd(p, job, seconds, resolution) {
  if (p.currency !== "USD" || p.unit !== "job" || typeof resolution !== "string") return null;
  const terms = "USD 0.10 per started processing credit. Bill ceil(measured input seconds) × 30 processing frames, divided by ";
  const high = resolution === "2k" || resolution === "4k";
  let divisor;
  if (job === "topaz/video/bit-depth") {
    if (seconds > 300 || _num(p.minimum_price) !== 0.3 ||
        p.note !== terms + "13.0208 at 720p/1080p or 5.9589 at 2K/4K, then round credits up once per job. " +
          "Minimum USD 0.30 (1-second job at 720p/1080p); maximum 300 seconds.") return null;
    divisor = high ? 5.9589 : resolution === "720p" || resolution === "1080p" ? 13.0208 : null;
  } else if (job === "topaz/video/colorize") {
    if (seconds > 15 || _num(p.minimum_price) !== 0.1 ||
        p.note !== terms + "518 at 1080p or 129 at 2K/4K, then round credits up once per job. Maximum 15 seconds.") return null;
    divisor = high ? 129 : resolution === "1080p" ? 518 : null;
  }
  return divisor ? Math.ceil(Math.ceil(seconds) * 30 / divisor) / 10 : null;
}

// Historical pre-charge quotes from the editor's VIDEO_QUOTE_PER_SECOND.
// Use them only for the corresponding minimum-only rows and always as a guess.
export function extensionQuote({ id, pricing: p }) {
  const turbo = id === "minimax/h3-max-turbo/extend-video";
  if ((!turbo && id !== "minimax/h3-max/extend-video") || p?.minimum !== (turbo ? 0.025 : 0.25)
      || (p.currency ?? "USD") !== "USD" || Object.keys(p).some(k => !["currency", "minimum", "note"].includes(k))) return null;
  return { ...p, default_duration: 5, default_resolution: "768p", per_second_by_resolution: turbo
    ? { "480p": 0.025, "768p": 0.04, "1080p": 0.08, "2k": 0.16 }
    : { "480p": 0.05, "768p": 0.08, "1080p": 0.16, "2k": 0.32 } };
}

/** Jobs with their own rules for the main video and/or a list of reference clips.
 * An unsupported selection must not fall through to the generation rate. */
export function videoInputJob(p, opts, clip, refs, sp) {
  if (clip && p.video_edit_billing === "verified source-video seconds, rounded up and clamped to 3-16"
      && p.video_reference_billing === "generated seconds, clamped to 3-15") {
    const mode = opts?.source_video_mode ?? sp?.defaults?.source_video_mode ?? sp?.parameters?.source_video_mode?.default ?? "video-edit";
    return mode === "video-edit" ? "clamped_edit" : mode === "video-reference" ? "clamped_reference" : "unsupported";
  }
  const mode = opts?.mode, job = mode == null || mode === "" || mode === "auto" ? opts?.task ?? "" : mode;
  if (p.formula === "(requested duration in seconds + ceil(sum of reference video durations in seconds)) * resolution rate"
      && typeof p.billing === "string" && p.billing.includes("Reference videos add ceil(total reference video seconds) up to 30s total.")) {
    // A direct route has its own rate even when there are no video inputs.
    if (!clip && !refs && typeof opts?.provider === "string" && opts.provider.trim().toLowerCase() === "fal") return "direct_generation";
    const generated = !clip && !refs && ["text-to-video", "image-to-video"].includes(job);
    return (opts?.provider ?? "auto") === "auto" && (generated || ["", "auto", "generate", "reference-to-video"].includes(job))
      ? "summed_reference" : "unsupported";
  }
  if (!clip && !refs) return null;
  if (clip && p.video_edit_billing === "verified source-video seconds, rounded up and clamped to 3-10, and at least the requested duration") {
    if (job === "reference-to-video") return "reference_output";
    if (job === "" || job === "auto") return "auto_edit";
    return job === "edit" || job === "video-edit" ? "requested_floor" : "unsupported";
  }
  if (p.billing === "Selected mode rate * (output seconds + reference-video seconds). Input seconds apply only to reference-to-video with video inputs; durations are rounded up independently.") {
    return ["", "auto", "generate", "reference-to-video"].includes(job) ? "rounded_reference" : "unsupported";
  }
  if (p.note === "Video reference/edit: output seconds plus max(output seconds, combined input-video seconds capped at 30 and rounded up to the next whole second). Reference audio is not charged. Extension charges only new seconds. Input-video duration is verified before billing.") {
    if (!clip) return "counted";
    if (job === "video-extend" || job === "extend") return "new_seconds";
    return ["", "edit", "video-edit", "reference-to-video"].includes(job) ? "counted" : "unsupported";
  }
  if (typeof p.billing === "string" && p.billing.includes("input/reference videos bill at ") && p.billing.includes("Motion control bills ")) {
    if (clip && job === "motion-control") return "motion_source";
    if (clip && job === "edit") return "matching_output";
    // Auto detects extension or reference from the media. Both bill the requested output.
    return !clip || ["", "auto", "extend", "reference-to-video"].includes(job) ? "video_inputs" : "unsupported";
  }
  return null;
}

export const outputSecondsOnly = job => job === "new_seconds" || job === "clamped_reference" || job === "reference_output";

function videoInputUsd(p, f, at, seconds, dur) {
  const job = f.sourceJob, refs = f.referenceVideoSeconds;
  if (job === "unsupported") return null;
  if (job === "direct_generation") {
    void p.per_second; // Replaced by the direct provider's table.
    const route = p.providers?.fal, mode = f.providerMode, rate = at(route?.per_second);
    if (!mode || !Array.isArray(route?.modes) || !route.modes.includes(mode) || !(rate > 0)) return null;
    return within(dur, p.minimum_billable_duration, p.maximum_billable_duration) ? rate * dur : null;
  }
  if (job === "summed_reference") {
    const rate = at(p.per_second), automatic = p.providers?.auto, input = Math.ceil(seconds + refs);
    if (!(rate > 0) || (automatic && at(automatic.per_second) !== rate) || input > 30) return null;
    return within(dur, p.minimum_billable_duration, p.maximum_billable_duration) ? rate * (dur + input) : null;
  }
  if (job === "requested_floor" || job === "auto_edit" || job === "reference_output") {
    const edit = _num(p.per_second_by_mode?.video_edit), reference = _num(p.per_second_by_mode?.reference_to_video_video);
    if (!(Number.isInteger(dur) && dur > 0)) return null;
    if (job === "reference_output") return reference > 0 ? reference * dur : null;
    if (!(edit > 0)) return null;
    const usd = edit * Math.max(dur, 3, Math.min(10, Math.ceil(seconds)));
    if (job !== "auto_edit") return usd;
    if (!(reference > 0)) return null;
    if (!(seconds > 0)) guess("the edit bills verified source-video seconds, so only the requested minimum is known");
    else if (usd !== reference * dur) guess("auto can bill the video as an edit or a reference");
    return Math.max(usd, reference * dur);
  }
  if (job === "clamped_edit" || job === "clamped_reference") {
    // The source rate applies to either upload mode. Only a direct edit follows its length.
    void p.generated_per_second;
    const rate = _num(p.source_video_per_second), edit = job === "clamped_edit";
    const length = edit ? Math.ceil(seconds) : dur;
    return rate > 0 && Number.isInteger(length) && length > 0 ? rate * Math.max(3, Math.min(edit ? 16 : 15, length)) : null;
  }
  const output = at(p.per_second_by_resolution);
  if (job === "rounded_reference") {
    const rate = at(p.per_second_by_mode_and_resolution?.["reference-to-video"]);
    const input = Math.ceil(seconds) + Math.ceil(refs), total = input + Math.ceil(dur);
    const max = _num(p.maximum_reference_video_seconds), limit = _num(p.maximum_combined_seconds_with_reference_video);
    return rate > 0 && dur > 0 && input <= max && total <= limit ? rate * total : null;
  }
  if (job === "counted" || job === "new_seconds") {
    const counted = at(p.video_input_per_counted_second_by_resolution);
    const length = f.duration === "auto" ? (f.clip && job === "counted" ? Math.ceil(seconds) : null) : dur;
    if (!within(length, 3, 30)) return null;
    if (job === "new_seconds") return output > 0 ? output * length : null;
    const input = Math.min(30, Math.ceil(seconds + refs));
    return counted > 0 ? counted * (length + Math.max(length, input)) : null;
  }
  // Happy Wan's duration setting applies to generation and extension. Editing
  // matches the source, and motion control charges only the driving video.
  const lo = _num(p.minimum_billable_duration), hi = _num(p.maximum_billable_duration);
  const input = at(p.input_video_per_second_by_resolution);
  if (!(lo > 0 && hi >= lo) || (f.clip && seconds < lo) || seconds + refs > hi) return null;
  if (job === "motion_source") {
    const rate = at(p.motion_control_per_second_by_resolution);
    return rate > 0 && !refs ? rate * seconds : null;
  }
  if (job !== "matching_output" && !within(dur, lo, hi)) return null;
  return input > 0 && output > 0 ? input * (seconds + refs) + output * (job === "matching_output" ? seconds : dur) : null;
}

/** A recognized source contract replaces the generic price, even when its own rate or a required length is missing. */
export function videoSourceJob(p, opts, model) {
  if (clipPricing.has(model) || ltxSource(model)) return model;
  if (TOPAZ_VIDEO_JOBS.has(model)) return model;
  const clip = clipSourceJob(p);
  if (clip) return clip;
  if (p?.billing === "source rate x source-video seconds (rounded up, billed for at least 2 s) + output rate x output seconds, never below the minimum rate x (source + output seconds)") return "source_output";
  if (p?.billing === "rate x (source-video seconds + output seconds), rounded up; standard bills the source for at least 2 s") return "variant";
  // Only the flat edit table has these terms. Older entries carry a nested video_edit price.
  if (p?.video_edit_billing === "input plus output seconds" && p.video_edit == null) return "input_output";
  if (LANGUAGE_VIDEO_JOBS.has(model)) return model;
  if (p?.unit === "USD/input_video_second" && (p.per_second_by_resolution || p.minimum_billable_duration != null)) return "measured";
  if (p?.unit === "USD/driving_video_second") return "driving";
  if (p?.unit === "USD/source_video_second") return "prorated";
  if (p?.unit === "USD/rounded_source_second" && opts?.mode === "video-edit") return "rounded";
  if (p?.unit === "USD/added_second" && opts?.mode === "video-extend") return "added";
  const reference = p?.with_video_reference?.billing;
  if (opts?.mode === "reference-to-video" && typeof reference === "string"
      && reference.replace(/\s/g, "") === "output+max(ceil(2*output/3),ceil(sum(max(2,clip))))") return "with_video_reference";
  const mode = opts?.mode && opts.mode !== "auto" ? opts.mode : opts?.task || "";
  if (typeof mode !== "string") return null;
  const key = /^(video-)?extend$/.test(mode) ? "video_extend" : mode === "motion-control" ? "motion_control"
    : /^(auto|(video-)?edit)?$/.test(mode) ? "video_edit" : null;
  if (p?.type === "seedance25-flash") return key;
  const rule = key && p?.[key]?.billing;
  if (typeof rule !== "string") return null;
  const expected = key === "video_extend" ? "new+max(ceil(2*new/3),min(30,ceil(source)))" : "max(4,ceil(source))";
  return rule.replace(/\s/g, "") === expected ? key : null;
}

export const ltxSource = id => id === "lightricks/ltx-2.5/upscale" || id === "lightricks/ltx-2.5/shot-edit";

// Only Upscale and Reframe have a target resolution. For the other jobs,
// use the input's dimensions, never an old output setting. In compositing
// the pixel-area table limits the frame count but does not select a rate.
export function ltxSecondRate(p, f, sp) {
  const shot = f.sourceJob === "lightricks/ltx-2.5/shot-edit";
  const mode = shot ? "shot-edit" : f.modelOpts?.mode ?? sp?.defaults?.mode ?? sp?.parameters?.mode?.default;
  // videoJobRow selects the mode's own terms. A missing mode leaves the
  // outer table behind, whose default upscale price cannot cover that job.
  if (p.modes || typeof mode !== "string") return null;
  if (mode === "upscale" || mode === "reframe") {
    const rate = typeof f.resolution === "string" && _num(p.per_second_by_output_resolution?.[f.resolution]);
    return rate > 0 ? rate : null;
  }
  const output = mode === "layout-to-render", pixels = mode === "hdr";
  const bands = shot ? [720, 1080] : output ? [720, 1080, 1920] : pixels ? [2073600, 3686400, 8294400]
    : mode === "alpha-gen" ? [1080, 1440, 2160] : mode === "compositing" ? [720, 1080, 1440, 2176] : null;
  if (!bands) return null;
  const rates = output ? p.per_second_by_output_short_side : pixels ? p.per_second_by_input_pixel_count : p.per_second_by_input_short_side;
  const at = bound => _num(rates?.["up_to_" + bound]);
  const w = _num(f.inputVideoSize?.width), h = _num(f.inputVideoSize?.height);
  if (output || !(Number.isInteger(w) && w > 0 && Number.isInteger(h) && h > 0)) {
    const choices = bands.map(at);
    if (!choices.every(rate => rate > 0)) return null;
    guess("the " + (output ? "rendered" : "source") + " video size is unknown, so the highest rate for this mode is used");
    return Math.max(...choices);
  }
  if (shot && Math.max(w, h) > 1920) return null;
  const size = pixels ? w * h : Math.min(w, h);
  const bound = bands.find(n => size <= n), rate = bound && at(bound);
  return rate > 0 ? rate : null;
}

function within(seconds, min, max) {
  const low = _num(min), high = _num(max);
  return Number.isInteger(seconds) && low > 0 && seconds >= low && seconds <= high;
}

// These edits have no output duration setting. Other models with similarly
// named rates charge for generated seconds, so opt in by model.
const clipPricing = new Map([
  ["grok-imagine-video-edit", "multiplier"], ["pruna-ai/p-video/edit", "draft"],
  ["video-music-remover", "flat"], ["seedvr2-video-upscaler", "resolution"],
  ["pruna-ai/p-video/animate", "resolution"], ["pixverse/motion-control/mimic", "motion"],
  ["openjutsu", "images"], ["black-forest-labs/flux-3/video-upscale", "upscale"],
]);

export const openJutsuImages = ["image", "imageUrl", "image_url", "imageDataUrl", "images"];

// A wired picture replaces all saved pictures. The single-image aliases
// and the list are alternate ways to supply them, not additive charges.
function openJutsuCount(opts) {
  const keys = openJutsuImages.filter(k => opts[k] != null && opts[k] !== "" && !(Array.isArray(opts[k]) && !opts[k].length));
  if (!keys.length) return 0;
  if (keys.length !== 1) return null;
  const list = keys[0] === "images" ? opts.images : [opts[keys[0]]];
  return Array.isArray(list) && list.every(s => typeof s === "string" && s.trim()) ? list.length : null;
}

function clipUsd(rule, p, fields, seconds, tier, sp) {
  const low = _num(p.minimum_billable_duration), high = _num(p.maximum_billable_duration);
  if (!(low > 0 && high >= low)) return null;
  if ((rule === "motion" && seconds < low) || (seconds > high && ["motion", "upscale", "draft"].includes(rule))) return null;
  const opts = fields.modelOpts || {};
  const setting = key => opts[key] ?? sp?.parameters?.[key]?.default ?? sp?.defaults?.[key];
  let rate, extra = 0;
  if (rule === "multiplier") {
    const base = _num(p.base_price_per_second), factor = tier(p.resolution_multipliers);
    if (!(base > 0 && factor > 0)) return null;
    rate = base * factor;
  } else if (rule === "draft") {
    const draft = setting("draft") ?? false;
    if (![false, true, "false", "true"].includes(draft)) return null;
    const reduced = p.draft_per_second, full = p.full_per_second;
    rate = _num(draft === true || draft === "true" ? reduced : full);
  } else if (rule === "flat") {
    rate = _num(p.per_second);
  } else if (rule === "upscale") {
    const mode = setting("creativity");
    if (![0, 1, "0", "1"].includes(mode)) return null;
    const table = p.per_second_by_mode_and_resolution?.[+mode ? "creative" : "precise"];
    // The provider chooses the output tier from the scaled clip. A resolution
    // saved from another model is never sent to this one.
    const rates = ["1080p", "2k", "4k"].map(key => _num(table?.[key]));
    if (!rates.every(v => v > 0)) return null;
    guess("the upscaled output size is unknown, so the highest rate for this mode is used");
    rate = Math.max(...rates);
  } else {
    rate = tier(p.per_second_by_resolution);
    if (rule === "images") {
      const fee = _num(p.per_image);
      const count = fields.sourceImage ? 1 : openJutsuCount(opts);
      const limit = _num((opts.swap_type === "object" ? p.object_images : p.character_images)?.max);
      if (!(fee > 0) || count == null || (limit != null && count > limit)) return null;
      extra = count * fee;
    }
  }
  return rate > 0 ? rate * Math.max(low, Math.min(high, Math.ceil(seconds))) + extra : null;
}

const LANGUAGE_VIDEO_JOBS = new Set(["veed/dubbing", "veed/dubbing/pro", "veed/reframe", "veed/subtitles",
  "ai-video-editor/video-translator", "ai-video-editor/video-captioner"]);

// Orientation does not change whether the source exceeds 1080p. Never read the edit's output setting here.
function above1080p(size) {
  const w = _num(size?.width), h = _num(size?.height);
  if (w > 0 && h > 0) return Math.min(w, h) > 1080;
  const tier = typeof size?.resolution === "string" ? size.resolution.trim().toLowerCase() : "";
  if (/^[1-9]\d*p$/.test(tier)) return parseInt(tier, 10) > 1080;
  return /^(?:2|4|8)k$/.test(tier) ? true : null;
}

function languageVideoUsd(p, f, seconds, sp) {
  const job = f.sourceJob, minimum = _num(p.minimum ?? 0);
  if (minimum == null || minimum < 0) return null;
  if (job !== "veed/subtitles") {
    const minutes = job.startsWith("ai-video-editor/"), reframe = job === "veed/reframe";
    const limit = _num(minutes ? p.maxMinutes : p.maxSeconds);
    const rate = _num(minutes || reframe ? p.pricePerMinute : p.pricePerSecond);
    if (!(limit > 0 && rate > 0)) return null;
    if (seconds > limit * (minutes ? 60 : 1) && job !== "ai-video-editor/video-captioner") return null;
    // Reframe rounds to whole seconds before counting started minutes. Only Captioner truncates long clips.
    const units = minutes ? Math.min(limit, Math.ceil(seconds / 60))
      : reframe ? Math.max(1, Math.ceil(Math.round(seconds) / 60)) : Math.ceil(seconds);
    return Math.max(minimum, rate * units);
  }
  const low = _num(p.minimum_billable_seconds), high = _num(p.maximum_billable_seconds);
  const base = _num(p.base_price_per_minute), large = _num(p.above_1080p_multiplier);
  const animated = _num(p.dynamic_preset_multiplier), extra = _num(p.translation_surcharge_per_minute);
  if (!(low > 0 && high >= low && seconds <= high && base > 0 && large >= 1 && animated >= 1 && extra > 0)) return null;
  const param = sp?.parameters?.preset, opts = f.modelOpts || {};
  const preset = opts.preset ?? sp?.defaults?.preset ?? param?.default;
  const label = Array.isArray(param?.options) && param.options.find(o => o?.value === preset)?.label;
  const dynamic = typeof label === "string" && label.trim() ? /\bdynamic\b/i.test(label) : null;
  const above = above1080p(f.inputVideoSize);
  const translation = opts.translation_language ?? sp?.defaults?.translation_language ?? "";
  if (typeof translation !== "string") return null;
  if (above == null) guess("the source video size is unknown, so the above-1080p rate is priced");
  if (dynamic == null) guess("the subtitle preset has no catalog label, so the dynamic rate is priced");
  const rate = base * (above === false ? 1 : large) * (dynamic === false ? 1 : animated) + (translation.trim() ? extra : 0);
  return Math.max(minimum, Math.max(low, Math.ceil(seconds)) * rate / 60);
}

/** Seedance 2.5 Flash refuses fractional sources. Edits and motion charge the source once, extensions also charge the new clip. */
function flashSourceUsd(p, job, at, seconds, dur) {
  const edit = job === "video_edit", rule = edit ? p : p[job];
  if (!rule || !within(seconds, edit ? p.min_duration : rule.min_source_duration, edit ? p.max_duration : rule.max_source_duration)) return null;
  // The selected job supersedes generation and reference rates.
  void p.per_second_by_resolution, p.video_reference_per_second_by_resolution, p.video_edit_per_second_by_resolution;
  const rate = at(edit ? p.video_edit_per_second_by_resolution : rule.per_second_by_resolution);
  if (!(rate > 0)) return null;
  if (job !== "video_extend") return rate * seconds;
  const min = _num(rule.minimum_billable_source_seconds);
  if (!(min > 0) || rule.minimum_source_fraction_of_output !== "2/3" || !within(dur, rule.min_duration, rule.max_duration)) return null;
  return rate * (dur + Math.max(min, seconds, Math.ceil(2 * dur / 3)));
}

/** The output length sets only the new segment. Never use it as a substitute for the clip. */
export function videoSourceUsd(p, f, dur, sp) {
  const seconds = _num(f.inputVideoSeconds), job = f.sourceJob;
  const source = Math.ceil(seconds), res = p.default_resolution === "source" ? "source" : f.resolution || p.default_resolution;
  const at = (table) => typeof res === "string" && table && typeof table === "object" && !Array.isArray(table) ? _num(table[res]) : null;
  if (f.inputJob) return videoInputUsd(p, f, at, seconds, dur);
  if (!(seconds > 0)) return null;
  if (job === "prorated") {
    // Aleph 2 prorates the measured clip within the accepted interval. Its other prices
    // express the same rate for five seconds and for the two ends of that interval.
    const rate = _num(p.price_per_second), min = _num(p.minimum_billable_duration), max = _num(p.maximum_billable_duration);
    if (!(rate > 0 && min > 0 && seconds >= min && seconds <= max)) return null;
    for (const [price, length] of [[p.price_per_5_seconds, 5], [p.minimum, min], [p.maximum, max]]) {
      if (price != null && (_num(price) == null || Math.abs(_num(price) - rate * length) > 1e-10)) return null;
    }
    return rate * seconds;
  }
  if (TOPAZ_VIDEO_JOBS.has(job)) return topazVideoUsd(p, job, seconds, res);
  if (job.startsWith("clip_")) return clipSourceUsd(p, f, seconds, at);
  if (job === "input_output") {
    const { mode, task } = f.modelOpts ?? {};
    const selected = mode == null || mode === "" || mode === "auto" ? task ?? "" : mode;
    if (!["", "auto", "edit", "video-edit"].includes(selected)) return null;
    const output = _num(f.duration ?? p.default_duration), rate = at(p.video_edit_per_second_by_resolution);
    if (!(rate > 0) || !within(output, p.min_duration ?? 1, p.max_duration ?? Number.MAX_SAFE_INTEGER)) return null;
    // An edit uses its own rate in place of generation or video reference charges.
    void p.per_second_by_resolution, p.video_reference_per_second_by_resolution, p.video_reference_input_per_second,
      p.video_reference_output_per_second_by_resolution, p.video_reference_minimum_per_output_second_by_resolution;
    if (!Number.isInteger(seconds)) guess("the catalog does not say how fractional source seconds are rounded");
    return rate * (seconds + output);
  }
  if (clipPricing.has(job)) return clipUsd(clipPricing.get(job), p, f, seconds, at, sp);
  if (job === "source_output" || job === "variant") {
    if (!(Number.isInteger(dur) && dur > 0)) return null;
    if (job === "variant") {
      const variant = f.modelOpts?.variant ?? sp?.defaults?.variant ?? sp?.parameters?.variant?.default;
      const standard = p.standard_per_second_by_resolution, turbo = p.turbo_per_second_by_resolution;
      const rate = at(variant === "standard" ? standard : variant === "turbo" ? turbo : null);
      return rate > 0 ? rate * (dur + Math.max(variant === "standard" ? 2 : 1, source)) : null;
    }
    const input = _num(p.source_video_per_second), output = at(p.output_per_second_by_resolution), floor = at(p.minimum_per_second_by_resolution);
    const clip = Math.max(2, source);
    return input > 0 && output > 0 && floor > 0 ? Math.max(input * clip + output * dur, floor * (clip + dur)) : null;
  }
  if (job === "added") {
    const rate = _num(p.per_second), min = _num(p.min_source_seconds);
    return rate > 0 && min > 0 && seconds >= min && within(dur, p.min_seconds, p.max_seconds) ? rate * dur : null;
  }
  if (LANGUAGE_VIDEO_JOBS.has(job)) return languageVideoUsd(p, f, seconds, sp);
  if (job === "measured" || job === "driving" || job === "rounded") {
    const lo = _num(job === "rounded" ? p.min_seconds : p.minimum_billable_duration);
    const hi = _num(job === "rounded" ? p.max_seconds : p.maximum_billable_duration);
    const rate = job === "measured" ? at(p.per_second_by_resolution) : _num(job === "driving" ? p.price_per_second : p.per_second);
    if (!(lo > 0 && hi >= lo && rate > 0)) return null;
    if (seconds > hi && (job === "driving" || /are refused/.test(p.billing))) return null;
    return rate * Math.min(hi, Math.max(lo, source));
  }
  if (p.type === "seedance25-flash") return flashSourceUsd(p, job, at, seconds, dur);
  const rate = at(p[job]?.per_second_by_resolution);
  if (!(rate > 0)) return null;
  // Read: the selected job replaces generation, reference and generic edit rates.
  void p.per_second_by_resolution, p.with_video_reference, p.video_edit;
  if (job === "with_video_reference") {
    const limit = _num(p.with_video_reference.max_reference_seconds), output = _num(f.duration ?? p.default_duration);
    if (!(limit > 0) || seconds > limit || !within(output, p.min_duration, p.max_duration)) return null;
    return rate * (output + Math.max(Math.ceil(2 * output / 3), 2, source));
  }
  if (job !== "video_extend") return rate * Math.max(4, source);
  const low = _num(p.min_duration), high = _num(p.max_duration);
  if (!Number.isInteger(dur) || dur < (low || 1) || (high != null && dur > high)) return null;
  return rate * (dur + Math.max(Math.ceil(2 * dur / 3), Math.min(30, source)));
}

/** Other billing rules can require a length the estimate cannot measure. */
export const guessClipLength = () => guess("the catalog bills the length of an input the estimate cannot measure");
const OUTPUT_ONLY_RE = /^(?:\d+ reference seconds plus )?generated output seconds$/i;

/**
 * The price of a video with a source clip or references, or null when the entry has no rule for them, so that the
 * new video alone is billed. Without a source formula, each input clip counts as long as the new video, up to
 * the combined seconds the entry states.
 * @param {object} p pricing
 * @param {object} f the step's fields, with `refs` and `refVideos`: how many references are wired
 * @param {number} dur seconds of the new video
 * @param {boolean} clip is a source clip wired?
 */
export function videoJobUsd(p, f, dur, clip) {
  const at = (v) => (v && typeof v === "object" ? pickByRes(v.per_second_by_resolution || v, f.resolution, p.default_resolution) : _num(v));
  const o = f.modelOpts || {}, job = String(o.mode && o.mode !== "auto" ? o.mode : o.task || "");
  const longer = /extend/.test(job), refs = /reference/.test(job);
  const editRate = p.video_edit ?? p.video_edit_per_second_by_resolution;
  if (clip) {
    const moved = /motion/.test(job) ? at(p.motion_control ?? p.motion_control_per_second_by_resolution) : null;
    if (moved != null) { guessClipLength(); return moved * dur; }
    // MiniMax H3 bills "auto" by its output rate, so its edit and extend rates wait until the job is named.
    const own = longer ? p.video_extend ?? p.video_extend_per_second_by_resolution
      : !refs && (p.output_per_second == null || /edit/.test(job)) ? editRate : null;
    const both = longer ? /source/i.test(own?.billing || "") : /input plus output/i.test(p.video_edit_billing);
    const rate = at(own);
    if (rate != null) {
      if (!(longer ? /only new seconds/i.test(p.note) : OUTPUT_ONLY_RE.test(p.video_edit_billing ?? p.mode_billing?.video_edit))) guessClipLength();
      return rate * dur * (both ? 2 : 1);
    }
    if (own == null && editRate && !longer && !refs) guess("the catalog has a rate for an edit, and the run does not name its job");
  }
  // Without an edit rate the clip is one more reference video.
  const clips = (clip && (refs || !editRate) ? 1 : 0) + (f.refVideos || 0);
  if (!(clips || f.refs > 0) || (p.lora && videoLoraOn(f))) return null;
  const named = longer ? null : at(p.reference_mode?.per_second);
  if (named != null) {
    if (clips) guessClipLength();
    return named * dur;
  }
  // "5 reference seconds plus generated output seconds", "first up to 5 seconds of input video plus …"
  const rule = p.mode_billing?.[clips ? "reference_to_video_with_video" : "reference_to_video_image_only"] || "";
  const [, more] = /(\d+)[^.]* seconds.* plus /.exec(rule) || [];
  const rate = at(p.per_second_by_resolution);
  if (more && rate != null) {
    if (!OUTPUT_ONLY_RE.test(rule)) guessClipLength();
    return rate * (dur + (/up to/.test(rule) ? Math.min(+more, dur) : +more));
  }
  if (!clips) return null;

  const says = [p.billing, p.note, p.formula, p.video_reference_billing, p.reference_video_billing].join(" ");
  const cap = /(\d+) ?s(?:econds)? (?:combined|total)|capped at (\d+)/i.exec(says) || [];
  const most = _num(p.max_reference_video_seconds ?? p.maximum_reference_video_seconds ?? p.with_video_reference?.max_reference_seconds ?? cap[1] ?? cap[2]);
  const secs = Math.min(clips * dur, most || Infinity);
  const counted = longer ? null : at(p.video_input_per_counted_second_by_resolution);
  if (counted != null) {
    guessClipLength();
    return counted * (dur + Math.max(dur, secs));
  }
  const mixed = at(p.with_video_reference ?? p.video_reference_per_second_by_resolution);
  if (mixed != null) {
    guessClipLength();
    return mixed * (dur + Math.max(p.with_video_reference ? Math.ceil(2 * dur / 3) : 0, secs));
  }
  const own = "text_to_video_with_reference_video_";
  const all = !longer && /\+[^.]*reference[ -]video/i.test(says) ? at(p.per_second ?? p.per_second_by_resolution) : null;
  const input = all ?? at(p.reference_video_input_per_second ?? p[`${own}input_per_second`] ?? p.input_video_per_second_by_resolution);
  const output = all ?? at(p[`${own}output_per_second`] ?? p.output_per_second ?? p.per_second_by_resolution);
  if (input == null || output == null) return null;
  guessClipLength();
  return Math.max(input * secs + output * dur, (at(p[`${own}minimum_per_output_second`]) || 0) * dur);
}

/** What wired reference pictures add to the bill: a fee for each, or only for those past the included ones. */
export function videoRefFeeUsd(p, f) {
  const pictures = f.refImages || 0;
  if (!pictures) return 0;
  const each = _num(p.reference_image_price ?? p.reference_mode?.per_reference_image);
  if (each != null) return each * pictures;
  return p.extra_reference_image == null || videoLoraOn(f) ? 0
    : _num(p.extra_reference_image) * Math.max(0, pictures - (_num(p.included_reference_images) || 0));
}

/**
 * The price that an entry lists under the name of what it covers, or null: price_per_second {480p, 1080p},
 * turbo_image_to_video_per_second, without_audio_per_second_by_resolution, up_to_5s_by_resolution.
 * @param {{ dur, audio, image, video, refs, refVideos }} run seconds, sound on, starts from a picture or a clip, and
 *   how many references are wired. A wired clip counts as long as the new one.
 */
export function videoListedUsd(p, f, run) {
  const o = f.modelOpts || {}, tier = String(o.variant || o.mode || p.default_mode || ""), { dur } = run;
  const rate = (v) => {
    if (!v || typeof v !== "object") return _num(v);
    const modes = Object.values(v).every((x) => x && typeof x === "object"); // { precise: { 1080p: … }, creative: … }
    return pickByRes(modes ? v[Object.values(o).find((x) => v[x])] || Object.values(v)[0] : v, f.resolution, p.default_resolution);
  };
  const byLength = (v) => {
    const all = Object.keys(v).sort((a, b) => parseFloat(a) - parseFloat(b));
    return v[all.find((k) => parseFloat(k) >= dur) || all.at(-1)];
  };
  // The listed names that fit, narrowed by the words that describe this run. All are read: the run decides between them.
  const listed = (re) => Object.keys(p).filter((k) => re.test(k) && p[k] != null);
  const pick = (re) => {
    let keys = listed(re);
    for (const [word, on] of [["reference_video", run.refVideos > 0 || run.video], ["with_audio", run.audio], ["fast", tier === "fast"], ["turbo", tier === "turbo"], ["image_to_video", run.image]]) {
      const fit = keys.filter((k) => k.includes(word) === !!on);
      if (fit.length) keys = fit;
    }
    if (keys.length > 1) guess("the catalog has several rate tables and the request does not pick one");
    return keys[0];
  };
  const least = (usd) => (usd == null ? null : Math.max(usd, _num(p.minimum) || 0));

  const pictures = run.refs > 0 && p.reference_to_video?.per_image_count;
  if (pictures) return _num(pictures[Object.keys(pictures).find((k) => +k >= run.refs) || Object.keys(pictures).pop()]);
  const clips = p[pick(/_per_duration$|^per_duration_by_resolution$|^with(out)?_audio$/)];
  if (clips && typeof clips === "object") {
    return least(/^\d+s?$/.test(Object.keys(clips)[0]) ? rate(byLength(clips))
      : _num(byLength(pickObjByRes(clips, f.resolution, p.default_resolution) || {})));
  }
  const top = (k) => +/up_to_(\d+)s/.exec(k)[1];
  const steps = listed(/up_to_\d+s_by_resolution$/).sort((a, b) => top(a) - top(b));
  if (steps.length) return least(rate(p[steps.find((k) => top(k) >= dur) || steps.at(-1)]));
  const minute = _num(p.pricePerMinute ?? p.base_price_per_minute);
  if (minute != null) return minute * Math.ceil(dur / 60);

  const key = pick(/^(?!.*(minimum|maximum|transition|source|input)).*per_(requested_)?second(_by_resolution|_by_mode_and_resolution)?$|^pricePerSecond$/);
  const each = key ? rate(p[key]) : null;
  if (each == null) return null;
  const secs = Math.max(_num(p.minimum_seconds ?? p.minimum_billable_duration ?? (key.includes("reference_video") ? p.reference_video_minimum_billable_duration : null)) || 0,
    Math.min(dur, _num(p.maximum_seconds ?? p.maximum_billable_duration) || dur));
  const source = run.video ? rate(p.source_video_per_second ?? p.input_video_per_second) : null;
  const both = run.video && /\(source-video seconds \+ output/i.test(p.billing || "");
  if (source != null && p.video_edit_billing) return least(source * secs); // an edit is billed by the clip alone
  const floorKey = key.replace("output_per_second", "minimum_per_output_second");
  const floor = run.refVideos > 0 ? floorKey !== key && rate(p[floorKey])
    : run.video ? 2 * (rate(p.minimum_per_second_by_resolution) || 0) : 0;
  if (run.refVideos > 0 && floor) guessClipLength();
  return least(Math.max(each * secs * (both ? 2 : 1) + (source || 0) * dur, (floor || 0) * secs));
}
