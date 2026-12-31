/**
 * What the inputs and the job of a video add to its price: references, a source clip, an edit, a longer clip,
 * borrowed motion. Newer catalog entries spell each rate out, so these functions read them by name.
 *
 * Twin of the website's scripts/lib/video-reference.js. A job with an explicit source formula needs its own rate.
 * Other tables can use pickByRes to take the dearest rate as a guess. An uncertain source length also gives a guess.
 */
import { _num, guess, pickByRes, pickObjByRes, videoLoraOn } from "./price-tables.mjs";

/** Seedance 2.6 lists a formula per job. Older entries use different terms for the same mode names. */
export function videoSourceJob(p, opts) {
  const mode = opts?.mode && opts.mode !== "auto" ? opts.mode : opts?.task || "";
  if (typeof mode !== "string") return null;
  const key = /^(video-)?extend$/.test(mode) ? "video_extend" : mode === "motion-control" ? "motion_control"
    : /^(auto|(video-)?edit)?$/.test(mode) ? "video_edit" : null;
  const rule = key && p?.[key]?.billing;
  if (typeof rule !== "string") return null;
  const expected = key === "video_extend" ? "new+max(ceil(2*new/3),min(30,ceil(source)))" : "max(4,ceil(source))";
  return rule.replace(/\s/g, "") === expected ? key : null;
}

/** The output length sets only the new segment. Never use it as a substitute for the clip. */
export function videoSourceUsd(p, f, dur) {
  const rate = _num(p[f.sourceJob]?.per_second_by_resolution?.[f.resolution || p.default_resolution]);
  const seconds = _num(f.inputVideoSeconds);
  if (!(rate > 0 && seconds > 0)) return null;
  // Read: the selected job replaces generation, reference and generic edit rates.
  void p.per_second_by_resolution, p.with_video_reference, p.video_edit;
  const source = Math.ceil(seconds);
  if (f.sourceJob !== "video_extend") return rate * Math.max(4, source);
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
