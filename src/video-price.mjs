/**
 * What the inputs and the job of a video add to its price: references, a source clip, an edit, a longer clip,
 * borrowed motion. Newer catalog entries spell each rate out, so these functions read them by name.
 *
 * Twin of the website's scripts/lib/video-reference.js. A job with an explicit source formula needs its own rate.
 * Other tables can use pickByRes to take the dearest rate as a guess. An uncertain source length also gives a guess.
 */
import { _num, guess, pickByRes, pickObjByRes, videoLoraOn } from "./price-tables.mjs";

/** A recognized source contract replaces the generic price, even when its own rate or a required length is missing. */
export function videoSourceJob(p, opts) {
  if (p?.billing === "source rate x source-video seconds (rounded up, billed for at least 2 s) + output rate x output seconds, never below the minimum rate x (source + output seconds)") return "source_output";
  if (p?.billing === "rate x (source-video seconds + output seconds), rounded up; standard bills the source for at least 2 s") return "variant";
  // Only the flat edit table has these terms. Older entries carry a nested video_edit price.
  if (p?.video_edit_billing === "input plus output seconds" && p.video_edit == null) return "input_output";
  // Subtitles use the same unit with a per-minute price and separate surcharges.
  if (p?.unit === "USD/input_video_second" && (p.per_second_by_resolution || p.minimum_billable_duration != null)) return "measured";
  if (p?.unit === "USD/driving_video_second") return "driving";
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

function within(seconds, min, max) {
  const low = _num(min), high = _num(max);
  return Number.isInteger(seconds) && low > 0 && seconds >= low && seconds <= high;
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
  if (!(seconds > 0)) return null;
  const source = Math.ceil(seconds), res = p.default_resolution === "source" ? "source" : f.resolution || p.default_resolution;
  const at = (table) => typeof res === "string" && table && typeof table === "object" && !Array.isArray(table) ? _num(table[res]) : null;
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
