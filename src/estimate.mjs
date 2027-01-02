// Up-front run-cost estimate for a graph — a USD forecast computed from the
// public NanoGPT catalog BEFORE anything runs. Pure: it never fetches. The
// caller supplies the raw catalog arrays (the same ones the /api/v1/*-models
// endpoints return); this module walks the graph's billable nodes, prices each
// against its chosen model, and sums.
//
// This is the twin of the editor/play "~$X to run" chip (index.html /
// play.html): the resolver math is ported node-for-node so a hosted server and
// the app forecast the same number. Image is exact; chat/video/audio are
// estimates (marked `exact:false`) because their true cost depends on how many
// tokens/seconds the run actually produces. `unpriced` counts billable nodes we
// could not price (model missing from the catalog, or a pricing shape we don't
// recognise) — a nonzero count means the sum is a LOWER bound.
//
// Cost is only ever KNOWN after a run (the API reports it); this is the forecast
// that lets a paid server quote a deposit that actually covers the call on the
// very first request, instead of a flat guess.
//
// Each priced node also says how its number was found (`items[].basis`):
//   "catalog" — the catalog's own price for exactly what the run will request
//               (the size, resolution, duration, tier and inputs it sends);
//   "guess"   — the estimator had to assume something: the catalog lists no
//               price for the requested tier or length, does not say how long
//               a clip the run makes, bills the length of an input it cannot
//               measure, gives the billing only as text it cannot read, uses a
//               shape the estimator does not know, or carries a price
//               component (a per-request fee, a surcharge) this estimate does
//               not include; or the request carries something the estimate
//               cannot see (a modelOpts or extraJson key it does not price, a
//               setting a wire replaces at run time, a model listed twice).
//               `guesses` says why.
// A guess is still priced so the editor chip stays useful. Where the catalog
// bounds the unknown (a tier it does not list, a clip length it does not
// state) that is the dearest figure it allows, a length its duration list
// does not offer is priced at the next listed length up, and a fraction of a
// second on a whole-second duration at the next whole second; where it does not (a price
// field this estimator does not model, an input's length, a catalog whose only
// figure is a minimum charge) it is the figure without that part, and the run
// can cost more. A guess is never `exact`. A
// server that charges strangers should refuse guesses: pass { strict: true }
// and they count as `unpriced` instead; strict also takes as a guess any
// step that sends free-form settings (modelOpts or extraJson that is not
// empty). Deny-by-default: a node is "catalog"
// only when every price field that applies to its request was read by the
// pricing path.

import { designTarget } from "./atelier/settings.mjs";
import { directorTarget, fieldValue, jsNumber } from "./values.mjs";
import { EDIT_IMG_RE, REF_VIDEO_PORT_RE, isFieldWire, optionalNode, portIdx } from "./graph.mjs";
import { catItem, MODEL_KINDS, modelId, model3dInputMods, modelOpts } from "./catalog.mjs";
import { model3dViews, settingsInUse, SINGLE_PICTURE_KEYS } from "./model3d-request.mjs";
import { CLEANVOICE_DEFAULT_MODEL } from "./cleanvoice.mjs";
import { songSeconds, SONG_SPLITTER, videoSoundSeconds, VIDEO_SOUND_MODEL } from "./linked-sound.mjs";
import { knownText, lengthOf, partsNote, recordingParts, spokenTexts, stepBefore } from "./parts-forecast.mjs";
import { speechLength, utf8Speech } from "./speech-parts.mjs";
import { imageModelOpts, optionCost, rowOptions } from "./image-options.mjs";
import { isUnset } from "./unset.mjs";
import { AUDIO_PROMPT_MODEL_RE, AUDIO_STYLE_MODEL_RE, CRAFT_EFFORT, HARDWARE_LOOKS, HARDWARE_ROUNDS, HARDWARE_ROUNDS_MAX, LORA_PRICED_RE, QUALITY_PRICED_RE, SONG_COUNT_RE } from "./model-rules.mjs";
import { audioSettings, extraParams, filledText } from "./audio-params.mjs";
import { leastForVideo, musicFileKey } from "./music-files.mjs";
import { imageSettings, videoSettings } from "./model-settings.mjs";
import { avatarUsd } from "./avatar-price.mjs";
import { MAGIXX, magixxProblem, magixxUsd } from "./magixx.mjs";
import { falProblem, pixverseFal } from "./pixverse.mjs";
import { incompatibleVideoInput } from "./model-needs.mjs";
import { bandPrice, blockPrice, blockTariffs, megapixelPrice, pricedSize, sourceSize } from "./area-pricing.mjs";
import { takesLora } from "./lora.mjs";
import { takesList } from "./picture-lists.mjs";
import { MAX_PICTURES, picturesAsked, picturesPlanned } from "./picture-sets.mjs";
import { sureText, withKnownSettings } from "./planned-settings.mjs";
import { optionKey } from "./setting-ports.mjs";
import { _num, guess, pickByRes, pickObjByRes, probed, quietly, tierEntry, videoLoraOn } from "./price-tables.mjs";
import { FRAME_LIMIT_BILLING, frameLimitedBilling, guessClipLength, ltxSecondRate, ltxSource, openJutsuImages,
  extensionQuote, outputSecondsOnly, videoInputJob, videoJobUsd, videoListedUsd,
  videoRefFeeUsd, videoSourceJob, videoSourceUsd } from "./video-price.mjs";
import { isSoundJob, jobOptions, readsInlineVoice, savedVoices, speakerKey, talkKey, videoJobRow, voicePairRow } from "./video-jobs.mjs";
import { REF_KEYS, shotsForPrompt, videoEntry, videoJobOpts, videoLostMode, videoPorts, videoRefCounts, videoSentKeys, withShotSecs } from "./video-reference.mjs";

const MODEL3D_DEFAULT_MODEL = "tripo3d/v2.5";

/** Model id the run will actually send: the field, or the runner's default when the field is blank. */
function pricedModelId(node) {
  const id = modelId(node);
  if (id) return id;
  if (node.type === "model3d") return MODEL3D_DEFAULT_MODEL;
  if (node.type === "cleanvoice") return CLEANVOICE_DEFAULT_MODEL;
  if (node.type === "splitsong") return SONG_SPLITTER;
  if (node.type === "videosound") return VIDEO_SOUND_MODEL;
  return "";
}

// Fallback assumptions when a run's real quantity isn't knowable up front.
const EST = { llmInTokens: 1000, llmOutTokens: 500, gameIn: 2000, gameOut: 35000, gameRepairIn: 25000, gameRepairOut: 10000, craftIn: 1500, craftOut: 7000, craftLookIn: 12000, craftLookOut: 2500, circuitPlanIn: 1800, circuitPlanOut: 1000, circuitIn: 9000, circuitOut: 6500, circuitRepairIn: 14000, circuitRepairOut: 3000, circuitLookIn: 8500, circuitLookOut: 1500, circuitPicture: 1100, programIn: 3400, programOut: 5000, programRepairIn: 8400, programRepairOut: 3000, motionIn: 950, ttsChars: 600, audioSeconds: 30, sttMinutes: 1, songSeconds: 180, clipSeconds: 5, videoFps: 30 };

/** A literal wire overrides the saved setting. A blank optional input leaves it alone. */
function hardwareSettings(node, graph) {
  const setting = (key) => knownText(node, graph, key) ?? node.fields?.[key];
  const rounds = jsNumber(setting("rounds")) ?? HARDWARE_ROUNDS;
  return { rounds: Math.min(HARDWARE_ROUNDS_MAX, Math.max(0, Math.trunc(rounds))), effort: setting("reasoningEffort") };
}
const withAllRepairs = (rounds, usd) => (usd == null ? "" : ` With ${rounds === 1 ? "the 1 repair" : `all ${rounds} repairs`} it can come to about $${usd.toPrecision(3)}`);

function pickDur(p, raw, fields) {
  const f = parseFloat(fields && fields.duration);
  if (isFinite(f) && f > 0) return f;
  const d = _num(p.default_duration ?? p.default_duration_seconds) ?? _num(raw.defaultDuration);
  if (d != null && d > 0) return d;
  if (p.per_duration) { const k = Object.keys(p.per_duration)[0]; if (k && isFinite(+k)) return +k; }
  if (Array.isArray(p.supported_durations) && p.supported_durations.length) return +p.supported_durations[0];
  if (p.fixed_duration_seconds != null) return _num(p.fixed_duration_seconds) || 5;
  return 5;
}

// Catalog billing is model-specific: a per-second rate alone does not imply
// started-second billing. Recognize quantity contracts, never vendor families or
// reference-input notes. Unknown contracts retain a fractional, inexact forecast.
const WHOLE_SECOND_BILLING = new Set([
  "duration rounded up to whole seconds, then clamped to the minimum and maximum billable duration",
  "verified source-video duration, rounded up to whole seconds",
  "verified source-video duration, rounded up to whole seconds and clamped to the minimum and maximum billable duration",
  "verified source-video duration, rounded up to whole seconds; longer videos are trimmed to 10 minutes",
  "per generated second (source length rounded up to whole seconds), multiplied by num_samples",
]);
const billingRule = (p) => String(p.billing || "").trim().toLowerCase();
const clampSeconds = (seconds, lo, hi) => Math.min(_num(hi) ?? seconds, Math.max(_num(lo) ?? seconds, seconds));
function perSecondQuantity(pricing, seconds) {
  const p = pricing || {};
  if (p.unit === "per_verified_source_second_plus_image" || WHOLE_SECOND_BILLING.has(billingRule(p))) {
    return clampSeconds(Math.ceil(seconds), p.minimum_billable_duration, p.maximum_billable_duration);
  }
  // Whatever the billing wording, a request shorter than the catalog's minimum
  // billable (or shortest accepted) duration is priced at that minimum. Only
  // the known contracts above round up or cap; elsewhere a longer request is
  // priced as requested.
  const floor = Math.max(...["minimum_billable_duration", "minimum_billable_seconds", "minimum_duration", "minimum_request_duration", "minimum_duration_seconds", "minimum_seconds"]
    .map((k) => _num(p[k]) ?? 0));
  return Math.max(p.rounding === "ceil_whole_seconds" ? Math.ceil(seconds) : seconds, floor);
}

// Untouched audio switch: modelOpts omits the key. The checkbox paints the catalog
// default and only writes it once the user flips it; the generate-video body omits
// it the same way. NanoGPT then bills that catalog default (42 models default on).
// An explicit false stays on the silent tier. No param descriptor stays off.
// Only the switch the catalog lists turns audio off: the provider ignores any
// other audio-named key (Vidu Q4's reference_audios text, a stray note), and a
// switch set to null or blank text is not a choice either. Both are priced as
// an untouched switch, at the catalog default. The listed switch is off only
// for false, "false", 0, "0", "off" or "no".
// Kling names its audio switch "sound" (keep_original_sound keeps the source's);
// generate_sound, with_sound and enable_sound ask for audio the same way.
// A provider whose entry does not list one of those three may ignore it, so
// nodeUnitUsd also prices the request as if they were not audio switches
// (ctx.withoutSoundNames) and keeps the dearer figure.
const AUDIO_SWITCH_RE = /audio|^(?:(?:generate|with|enable)_?)?sound$/i;
const SOUND_NAME_RE = /^(?:generate|with|enable)_?sound$/i;
const isSwitch = (d) => !!d && typeof d === "object" && (d.type === "switch" || d.type === "boolean");
function videoAudioOn(fields, audioCtx) {
  const f = fields || {};
  const opts = (f.modelOpts && typeof f.modelOpts === "object") ? f.modelOpts : {};
  const ctx = audioCtx || {}, pp = ctx.params || {}, dflt = ctx.defaults || {};
  const audioKey = (k) => AUDIO_SWITCH_RE.test(k) && !/^(no|disable|without|mute)/i.test(k) && !(ctx.withoutSoundNames && SOUND_NAME_RE.test(k));
  let explicit = false;
  for (const k in opts) {
    if (opts[k] == null || (typeof opts[k] === "string" && opts[k].trim() === "")) continue;
    if (audioKey(k)) {
      const val = opts[k];
      if (val === true || val === "true" || val === 1 || val === "1" || val === "on" || val === "yes") return true;
      if (isSwitch(pp[k])) {
        // Only a plain off value turns the listed switch off. Anything else (a
        // list, an object, 2, "maybe") goes out as written and the provider may
        // read it as on: priced with audio, as a guess.
        if (!(val === false || val === "false" || val === 0 || val === "0" || val === "off" || val === "no")) {
          guess(`the catalog does not say how the provider reads the audio switch ${k} set to something other than on or off`);
          return true;
        }
        explicit = true;
      }
    }
  }
  if (explicit) return false;
  for (const k of Object.keys(pp)) {
    const d = pp[k];
    if (!d || typeof d !== "object") continue;
    if (d.type !== "switch" && d.type !== "boolean") continue;
    if (!audioKey(k)) continue;
    const def = dflt[k] != null ? dflt[k] : d.default;
    return def === true || def === "true" || def === 1 || def === "1" || def === "on" || def === "yes";
  }
  return false;
}

// Source-video billing is distinct from a requested output duration. Never use
// maximum_seconds (an input limit) or the node's legacy five-second default as money.
function inputVideoPriceFields(pricing, fields, source, measuredSeconds) {
  if (!pricing || pricing.unit !== "input_video_second") return fields;
  // A source length its own runner does not send (isUnset) is no hint: the source makes its default length.
  const srcDur = source && source.fields && source.fields.duration;
  const measured = _num(measuredSeconds), hint = isUnset(srcDur) ? null : _num(srcDur);
  const seconds = measured > 0 ? measured : (hint > 0 ? hint : null);
  return Object.assign({}, fields || {}, { inputVideoSeconds: seconds });
}
function inputVideoSecondRate(pricing, fields, ctx) {
  const p = pricing || {}, f = fields || {}, c = ctx || {}, pp = c.params || {};
  if (ltxSource(f.sourceJob)) return ltxSecondRate(p, f, c.sp);
  // Some prices go by the size of the clip. It shows only when the run measures it, so 1080p is counted, whatever size is set.
  const bySize = (p.per_second_by_output_short_side || p.per_second_by_input_short_side)?.up_to_1080 ?? p.per_second_by_input_pixel_count?.up_to_2073600;
  if (bySize != null) {
    guess("the price follows the size of the clip, which is not known, so 1080p is priced");
    return _num(bySize);
  }
  const res = f.resolution || (f.modelOpts || {}).resolution
    || (pp.resolution && pp.resolution.default) || (c.defaults || {}).resolution || p.default_resolution;
  const rates = p.per_second_by_output_resolution;
  const rate = rates && _num(rates[res]);
  return rate != null && rate >= 0 ? rate : null;
}

// A video run bills a HIGHER tier when reference images are wired or the model's
// audio switch is on. The audio switch and the job ride in fields.modelOpts.
// fields also counts the wired references (videoRefCounts): refs (pictures and
// sounds), refImages and refVideos, and says whether a source clip is wired.
// audioCtx is { params, defaults } from the catalog's supported_parameters — an
// untouched switch uses that default instead of assuming audio off.
function videoUnitUsd(pricing, fields, audioCtx, nodeType, imageInputs = 0, endFrame = false) {
  const p = pricing || {};
  const f = fields || {};
  const opts = (f.modelOpts && typeof f.modelOpts === "object") ? f.modelOpts : {};
  const audioOn = videoAudioOn(f, audioCtx);
  const refCount = f.refs || 0;
  const refOn = refCount > 0 || f.refVideos > 0 || /reference/i.test(String(opts.mode || ""));
  let usd = videoBaseUsd(p, f, audioOn, refOn, audioCtx, nodeType, endFrame);
  if (usd != null && isFinite(usd) && audioOn && p.audio_multiplier != null) usd *= (_num(p.audio_multiplier) ?? 1);
  // MiniMax H3 LoRA: each wired reference image/audio adds
  // pricing.lora.reference_image_or_audio ($0.02). This number is the quote,
  // not the hold. x402 settlement on POST /api/generate-video (402
  // payment.amountUsd, nothing runs) matches it with no added headroom:
  // LoRA 5s 480p $0.25, +1 ref $0.32, +2 $0.34. GET /api/estimate-video-cost
  // ignores lora/ref fields and stays on the non-LoRA floor ($0.65); this
  // forecast does not. nanoodle-mcp's deposit (gate priceFor:
  // ceil(basis × 1.2 × 2) for inexact video, 1.25× when exact) is applied by
  // that caller on top of this usd and is intentionally left unchanged.
  if (usd != null && isFinite(usd) && refCount > 0 && videoLoraOn(f)) {
    const tier = (p.lora && typeof p.lora === "object") ? p.lora : null;
    const per = tier && _num(tier.reference_image_or_audio);
    if (per != null) usd += per * refCount;
  }
  // "multiplied by high_fps_multiplier unless fps is a number at or below high_fps_threshold".
  // frameLimitedBilling counts it by itself.
  if (usd != null && isFinite(usd) && p.high_fps_multiplier != null && billingRule(p) !== FRAME_LIMIT_BILLING) {
    const fps = _num(f.fps ?? opts.fps ?? opts.frames_per_second ?? p.default_fps);
    if (!(fps != null && fps <= (_num(p.high_fps_threshold) ?? 30))) usd *= _num(p.high_fps_multiplier) ?? 1;
  }
  if (usd != null && isFinite(usd)) usd += videoFeesUsd(p, f, imageInputs);
  return videoMinimumUsd(p, f, usd);
}
// Charges on top of the seconds: a fee per request (CopyCat), per input image
// sent (Grok Imagine), and for reference pictures (HeyGen, MiniMax H3).
function videoFeesUsd(p, f, imageInputs) {
  // Grok Imagine 1.5 names the fee of a reference by itself.
  const inputs = imageInputs + (p.reference_mode?.per_reference_image != null ? 0 : f.refImages || 0);
  return (_num(p.fixed_per_request) || 0) + (_num(p.image_input_fee) || 0) * inputs + videoRefFeeUsd(p, f);
}
// The catalog's minimum charge holds on every pricing shape.
function videoMinimumUsd(p, f, usd) {
  if (usd == null || !isFinite(usd)) return usd;
  const byRes = p.minimum_price_by_resolution;
  const resFloor = byRes && typeof byRes === "object" ? pickByRes(byRes, f.resolution, p.default_resolution) : null;
  return Math.max(usd, _num(p.minimum) ?? 0, _num(p.minimum_price) ?? 0, resFloor ?? 0);
}
// A table's entry for a task, keyed "text_to_video" or "text-to-video".
const taskEntry = (map, task) => map[task] ?? map[task.replace(/_/g, "-")];
// The task a video request asks for, in the words catalogs key their rates by.
function videoTask(nodeType, refOn) {
  if (nodeType === "vedit") return "video_edit";
  if (nodeType === "lipsync") return "lipsync";
  if (nodeType === "ivideo") return "image_to_video";
  return refOn ? "reference_to_video" : "text_to_video";
}
// Rates listed per request mode (Grok Imagine 1.5, MiniMax H3 Max). The clip of
// a video edit is a reference.
function modeRates(p, task) {
  const table = p[{ text_to_video: "text_mode", image_to_video: "image_mode", reference_to_video: "reference_mode", video_edit: "reference_mode" }[task]];
  return table && typeof table === "object" && table.per_second != null ? table : null;
}
// Billing text by request mode (Wan 2.7, HappyHorse). "generated output
// seconds" is what the per-second rate prices; "5 reference seconds plus
// generated output seconds" bills five seconds more at that rate. A request
// with reference images is billed as reference-to-video (the with-video entry
// only when it sends a video). Other wording, a mode the table does not
// mention, or modes that disagree are a guess; the dearest reading is priced.
const MODE_BILLING_RE = /^(?:(\d+(?:\.\d+)?) reference seconds plus )?generated output seconds$/;
function modeBillingSeconds(p, nodeType, refOn) {
  const table = p.mode_billing;
  if (!table || typeof table !== "object") return 0;
  const task = videoTask(nodeType, refOn), sendsVideo = nodeType === "vedit" || nodeType === "lipsync";
  const keys = Object.keys(table).filter((k) => {
    const name = k.toLowerCase().replace(/-/g, "_");
    if (!name.startsWith("reference_to_video")) return name === task;
    return refOn && (sendsVideo || !/video$/.test(name.slice("reference_to_video".length)));
  });
  if (!keys.length) {
    guess(`the catalog's mode_billing does not say how a ${task.replace(/_/g, " ")} request is billed`);
    return 0;
  }
  const extras = [];
  for (const k of keys) {
    const m = MODE_BILLING_RE.exec(String(table[k]).trim().toLowerCase());
    if (m) extras.push(m[1] ? +m[1] : 0);
    else guess(`the catalog bills a ${k.replace(/_/g, " ")} request as "${table[k]}"`);
  }
  if (new Set(extras).size > 1) guess("the catalog bills the request's possible modes differently");
  return extras.length ? Math.max(...extras) : 0;
}

const videoJob = (opts) => String(opts?.mode ?? opts?.task ?? "");
// Whether a catalog price field can apply to this video request. A field for
// an input the run does not send (a source or reference video, reference
// images, a LoRA), a task it does not ask for, or an audio tier it does not
// select cannot change its price; every other field can.
function videoFieldApplies(key, req) {
  const k = key.toLowerCase();
  const sendsVideo = req.nodeType === "vedit" || req.nodeType === "lipsync";
  // A field applies only if every condition its name states holds.
  const rules = [
    [/source_video|input_video|video_input|reference_video|video_reference/, sendsVideo || req.refVideos > 0],
    [/without_audio/, !req.audioOn],
    [/(?:^|_)with_audio|audio_(?:surcharge|addons|fee|multiplier)/, req.audioOn],
    [/first_last_frame/, !!req.endFrame],
    // Lists that price the clip of an edit call it a reference video.
    [/reference|(?:^|_)refs?(?:_|$)/, req.refOn || (req.nodeType === "vedit" && /reference_video|video_reference|^reference_mode$/.test(k))],
    [/reference_image/, req.refImages > 0],
    [/^text_mode$|text_to_video/, req.task === "text_to_video"],
    [/^image_mode$|image_to_video/, req.task === "image_to_video"],
    [/lora/, req.loraOn],
    [/edit|extend|motion_control|upscale|lipsync|dubbing/, sendsVideo],
    [/video_extend/, /extend/.test(req.job)],
    [/motion_control/, /motion/.test(req.job)],
    [/talking_avatar/, /avatar/.test(req.job)],
    [/^lipsync$/, false],   // the prices of another job: videoJobRow gives a lip-sync its own
    [/transition/, sendsVideo || !!req.endFrame],   // PixVerse C1 bills start + end frame requests as transitions
    // A request mode with its own table (Grok Imagine 1.5 text_mode) is not billed the top-level rates.
    [/^per_second/, !req.ownModeTable],
  ];
  // A transition request (PixVerse C1) is billed its transition rates, not the other per-second tables.
  if (req.transition && /per_second/.test(k) && !/transition/.test(k)) return false;
  return rules.every(([re, ok]) => !re.test(k) || ok);
}

const isFlux3 = (p) => !!(p.full_per_second_by_mode_and_resolution || p.draft_per_second_by_mode);
const TIER_ALIASES = { std: "standard" };
const TASK_WORD_RE = /(?:^|_)(?:text_to_video|image_to_video|reference_to_video|reference_video|video_reference|reference|video_edit|with_audio|without_audio)(?=_|$)/g;

// The rate tables split by quality tier and by task, and the tier each one bills.
function rateTables(p) {
  const named = [];
  for (const k of Object.keys(p)) {
    const m = /^(.+?)_per_second(?:_by_resolution)?$/.exec(k);
    if (m && !/(?:^|_)(?:min|minimum|max|maximum)(?:_|$)/.test(m[1])) named.push({ key: k, name: m[1], table: () => p[k] });
  }
  const nested = p.rates_per_second;
  if (nested && typeof nested === "object") for (const k of Object.keys(nested)) named.push({ key: "rates_per_second", name: k, table: () => nested[k] });
  return named;
}
function tierOf(t) {
  const word = t.name.replace(TASK_WORD_RE, "").replace(/^_+|_+$/g, "");
  return TIER_ALIASES[word] || word;
}
const tierWord = (v) => typeof v === "string" ? TIER_ALIASES[v.toLowerCase()] || v.toLowerCase() : null;
// Rate tables split by quality tier and by task: <tier>_per_second_by_resolution,
// <tier>_<task>_per_second, rates_per_second.<tier>. The run uses the table for
// its task and the tier its request selects: modelOpts first, else the
// catalog's defaults (a select's value, or a switch named after the tier).
// When the request does not single out one table, the dearest is a guess.
// A value the request sends on the catalog's own tier setting (one whose
// default names a tier) that names no tier has no price here: a guess.
function tieredRate(p, f, req, pickRate) {
  const named = rateTables(p);
  let tables = named.filter((t) => videoFieldApplies(t.name, req));
  if (req.nodeType === "vedit" && tables.some((t) => /video_edit/.test(t.name))) tables = tables.filter((t) => /video_edit/.test(t.name));
  if (!tables.length) return null;
  for (const t of named) t.table(); // read: the request decided about each table
  const tiers = [...new Set(tables.map(tierOf))];
  let chosen = tiers.length === 1 ? tiers[0] : null;
  const sp = req.sp || {}, params = (sp.parameters && typeof sp.parameters === "object") ? sp.parameters : {};
  const paramDefaults = {};
  for (const [k, d] of Object.entries(params)) if (d && typeof d === "object" && d.default != null) paramDefaults[k] = d.default;
  const sources = [f.modelOpts || {}, { ...paramDefaults, ...(sp.defaults || {}), default_mode: p.default_mode, default_variant: p.default_variant }];
  const opts = (f.modelOpts && typeof f.modelOpts === "object") ? f.modelOpts : {};
  for (const [k, v] of Object.entries(opts)) {
    const dflt = tierWord(sources[1][k] ?? (k === "mode" ? p.default_mode : k === "variant" ? p.default_variant : undefined));
    if (dflt && tiers.includes(dflt) && !tiers.includes(tierWord(v)) && (!isUnset(v) || sentAsWritten(v))) {
      guess(typeof v === "string" ? `the catalog lists no price for "${v}"` : `the catalog lists no price for the ${k} the run sends`);
    }
  }
  for (const src of sources) {
    if (chosen) break;
    const hits = new Set();
    for (const [k, v] of Object.entries(src)) {
      if (typeof v === "string" && tiers.includes(TIER_ALIASES[v.toLowerCase()] || v.toLowerCase())) hits.add(TIER_ALIASES[v.toLowerCase()] || v.toLowerCase());
      if (typeof v === "boolean" && tiers.includes(k.toLowerCase())) {
        if (v) hits.add(k.toLowerCase());
        else if (tiers.length === 2) hits.add(tiers.find((t) => t !== k.toLowerCase()));
      }
    }
    if (hits.size === 1) chosen = [...hits][0];
  }
  const picked = chosen ? tables.filter((t) => tierOf(t) === chosen) : tables;
  if (picked.length !== 1) guess("the catalog has several rate tables and the request does not pick one");
  const rates = picked.map((t) => { const tbl = t.table(); return tbl && typeof tbl === "object" ? pickRate(tbl) : _num(tbl); }).filter((v) => v != null);
  return rates.length ? Math.max(...rates) : null;
}

// FLUX.3 lists rates by quality (full, draft, enhance), then by mode (standard, or extend for a clip that
// goes on or is edited), and those of full by resolution.
function flux3Rate(p, f, pickRate) {
  const full = p.full_per_second_by_mode_and_resolution, draft = p.draft_per_second_by_mode;
  if (!full && !draft) return null;
  const opts = f.modelOpts || {}, enhance = _num(p.enhance_per_second);
  const quality = String(opts.quality ?? "full").toLowerCase();
  const mode = f.clip || /extend/i.test(`${opts.mode} ${opts.task}`) ? "extend" : "standard";
  if (f.clip) guessClipLength();
  const ofMode = (table) => {
    if (!table || typeof table !== "object") return null;
    if (table[mode] == null) guess(`the catalog lists no ${mode} rate`);
    const own = table[mode] ?? table.standard ?? Object.values(table)[0];
    return own && typeof own === "object" ? pickRate(own) : _num(own);
  };
  return (quality === "draft" ? ofMode(draft) : quality === "enhance" ? enhance : null) ?? ofMode(full) ?? enhance;
}

function videoBaseUsd(pricing, fields, audioOn, refOn, audioCtx, nodeType, endFrame = false) {
  const p = pricing || {}, raw = (p.raw && typeof p.raw === "object") ? p.raw : {};
  const f = fields || {};
  const res = f.resolution, defRes = p.default_resolution ?? raw.defaultResolution;
  if (p.unit === "input_video_second") {
    const seconds = _num(f.inputVideoSeconds), rate = inputVideoSecondRate(p, f, audioCtx);
    const max = _num(p.maximum_seconds), min = _num(p.minimum_billable_seconds);
    return seconds > 0 && (max == null || seconds <= max) && rate != null ? (min > 0 ? Math.max(min, Math.ceil(seconds)) : seconds) * rate : null;
  }
  const dur = pickDur(p, raw, f);
  if (f.sourceJob) return videoSourceUsd(p, f, dur, audioCtx.sp);
  const frameBill = frameLimitedBilling(p, f, dur);
  // A minimum only the pricing block gives (MiniMax H3 bills at least 5 s
  // without a LoRA) holds on every per-second path below; the LoRA path keeps
  // the LoRA block's own minimum, so it is not folded into perSecondQuantity.
  let billDur = frameBill ? frameBill.seconds * frameBill.multiplier : perSecondQuantity(p, Math.max(dur, _num(p.min_duration) ?? 0));
  // CopyCat Podcast: B-roll adds billable seconds.
  if (p.b_roll_extra_seconds != null) {
    const sp = (audioCtx && audioCtx.sp) || {}, opts = f.modelOpts || {};
    const bRoll = opts.b_roll ?? (sp.defaults || {}).b_roll ?? ((sp.parameters || {}).b_roll || {}).default;
    if (bRoll === true || bRoll === "true") billDur += _num(p.b_roll_extra_seconds) || 0;
  }
  if ((refOn || f.clip) && p.reference_mode?.per_1000_extra_reference_tokens != null) guess("the catalog bills large references by tokens, which the estimate does not count");
  const jobUsd = videoJobUsd(p, f, billDur, f.clip);
  if (jobUsd != null) {
    void p.per_second_by_resolution, p.output_per_second;   // read: the job's own rate supersedes the plain one
    return jobUsd;
  }
  // Wan 2.7: a reference request also bills reference seconds.
  billDur += modeBillingSeconds(p, nodeType, refOn);
  const rp = (m) => pickByRes(m, frameBill ? frameBill.resolution : res, defRes);
  const req = { nodeType, refOn, refImages: f.refImages, refVideos: f.refVideos, job: videoJob(f.modelOpts), audioOn, loraOn: videoLoraOn(f), task: videoTask(nodeType, refOn), sp: audioCtx && audioCtx.sp };
  let v = flux3Rate(p, f, rp);
  if (v != null) return v * billDur;
  // PixVerse C1 bills a start + end frame request as a transition: the base
  // rate × the resolution's multiplier × seconds, plus a flat fee with audio on.
  if (endFrame && nodeType === "ivideo" && p.transition_base_price_per_second != null) {
    const base = _num(p.transition_base_price_per_second);
    const mult = p.transition_resolution_multipliers && typeof p.transition_resolution_multipliers === "object" ? rp(p.transition_resolution_multipliers) : 1;
    if (base != null && mult != null) return base * mult * billDur + (audioOn ? _num(p.transition_audio_fee_per_video) || 0 : 0);
  }
  if ((v = rp(p.per_requested_second)) != null) return Math.max(v * billDur, _num(p.minimum) || 0);
  if (p.per_megapixel != null && p.megapixels_by_resolution) {
    const opts = f.modelOpts || {};
    let mp = rp(p.megapixels_by_resolution);
    // With a clip or a reference beside the prompt, "auto" is the size of that source.
    if ((res ?? defRes) === "auto" && (nodeType === "vedit" || refOn || /hdr|extend/i.test(opts.mode))) {
      guess("the size follows the source, which is not measured");
      mp = Math.max(...Object.values(p.megapixels_by_resolution).map(_num));
    }
    const fps = _num(f.fps ?? opts.frames_per_second ?? opts.fps ?? p.default_frames_per_second) || 24;
    // LTX generates the terminal frame as well as duration × FPS frames.
    const frames = Math.round(dur * fps) + 1;
    const premium = opts.mode === "hdr" || videoLoraOn(f) || [1, 2, 3].some(i => String(opts[`lora_url_${i}`] || "").trim());
    const rate = _num(premium ? p.hdr_or_lora_per_megapixel : p.per_megapixel);
    if (mp != null && rate != null) return rate * Math.ceil(frames * mp);
    return null;
  }
  // The top-level rates describe the modes without a table of their own.
  const modeTable = modeRates(p, req.task);
  if (modeTable) {
    v = typeof modeTable.per_second === "object" ? rp(modeTable.per_second) : _num(modeTable.per_second);
    if (v != null) return v * billDur;
  }
  // Rates by task and resolution: the request's own task table wins over a
  // plain per-resolution table (Wan 3.0 lists both, keyed "text-to-video").
  const modeTables = untracked(p).per_second_by_mode_and_resolution;
  const ownTask = modeTables && typeof modeTables === "object" ? taskEntry(modeTables, req.task) : null;
  if (ownTask && typeof ownTask === "object") {
    void p.per_second_by_mode_and_resolution, p.per_second_by_resolution;   // read: the task's own table supersedes the plain one
    if ((v = rp(ownTask)) != null) return v * billDur;
  }
  if ((v = rp(p.per_second_by_resolution)) != null) return v * billDur;
  if ((v = rp(p.standard_prices_per_second)) != null) return v * billDur;
  if (p.per_second_by_mode) {
    const mm = p.per_second_by_mode;
    v = refOn ? (_num(mm.reference_to_video_image) ?? _num(mm.reference_to_video_video)) : null;
    // An edit that also sends references is still an edit: never below its own rate (Kling O1).
    const own = _num(mm[req.task]);
    if (v != null && own != null && (nodeType === "vedit" || nodeType === "lipsync")) v = Math.max(v, own);
    if (v == null) v = own ?? _num(mm.text_to_video) ?? pickByRes(mm);
    if (v != null) return v * billDur;
  }
  // A rate named for the other task (Veo 3.1: image_to_video_* beside
  // text_to_video_per_second) is not this request's rate.
  const otherTask = (k) => (nodeType === "tvideo" && /^image_to_video/.test(k) && p.text_to_video_per_second != null)
    || (nodeType === "ivideo" && /^text_to_video/.test(k) && Object.keys(p).some((x) => /^image_to_video_.*per_second/.test(x)));
  if (audioOn) {
    for (const k of ["text_image_with_audio_per_second", "image_to_video_with_audio_per_second", "text_to_video_with_audio_per_second", "per_second_with_audio"]) {
      if (otherTask(k)) continue;
      if (p[k] != null) { v = (typeof p[k] === "object") ? rp(p[k]) : _num(p[k]); if (v != null) return v * billDur; }
    }
  }
  for (const k of ["text_to_video_per_second", "text_image_without_audio_per_second", "image_to_video_without_audio_per_second", "per_second_without_audio"]) {
    // An image-to-video request is billed its own rate when the catalog lists one (tieredRate below).
    if (k === "text_to_video_per_second" && nodeType === "ivideo" && p.image_to_video_per_second != null) continue;
    if (otherTask(k)) continue;
    if (p[k] != null) { v = (typeof p[k] === "object") ? rp(p[k]) : _num(p[k]); if (v != null) return v * billDur; }
  }
  if (p.base_price_per_second != null) { const m = p.resolution_multipliers ? (rp(p.resolution_multipliers) ?? 1) : 1; v = _num(p.base_price_per_second); if (v != null) return v * billDur * m; }
  if (p.per_second != null) {
    v = typeof p.per_second === "object" ? rp(p.per_second) : _num(p.per_second);
    // Grok Imagine lists a dearer high-resolution rate without naming the
    // resolutions it covers: only the lowest listed resolution is surely standard.
    const high = _num(p.high_resolution_per_second);
    if (v != null && high != null) {
      const opts = req.sp && req.sp.parameters && req.sp.parameters.resolution;
      const list = opts && Array.isArray(opts.options) ? opts.options.map((o) => String(o && o.value != null ? o.value : o)) : [];
      if (!(list.length > 1 && res != null && String(res) === list[0])) {
        if (high > v) guess("the catalog does not say which resolutions bill the high-resolution rate");
        v = Math.max(v, high);
      }
    }
    if (v != null) return v * billDur;
  }
  // Clip prices by duration key ("5s"), else the per-second rate.
  if (p.prices_by_duration && typeof p.prices_by_duration === "object") {
    const dk = String(Math.round(dur));
    v = _num(p.prices_by_duration[dk + "s"]) ?? _num(p.prices_by_duration[dk]);
    const rate = _num(p.price_per_second);   // the same tariff per second; the dearer reading wins
    if (v != null) return Math.max(v, rate != null ? rate * billDur : 0);
  }
  if (p.per_duration) {
    // Hailuo 2.3: image-to-video has its own clip prices.
    const table = nodeType === "ivideo" && p.image_to_video_per_duration && typeof p.image_to_video_per_duration === "object" ? p.image_to_video_per_duration : p.per_duration;
    const dk = String(Math.round(dur)); v = _num(table[dk]) ?? _num(table[String(dur)]) ?? pickByRes(table); if (v != null) return v;
  }
  if (p.without_audio != null || p.with_audio != null) {
    const own = audioOn ? (p.with_audio ?? p.without_audio) : (p.without_audio ?? p.with_audio);
    // Per-clip prices by resolution, then by duration (Wan 2.6 reference Flash).
    if (own && typeof own === "object") { const inner = pickObjByRes(own, res, defRes); v = inner ? byDuration(inner, dur) : null; }
    else v = _num(own);
    if (v != null) return v;
  }
  if (p.per_duration_by_resolution && typeof p.per_duration_by_resolution === "object") {
    // Per-clip prices by duration, then by resolution.
    const byDur = p.per_duration_by_resolution, dk = String(Math.round(dur));
    const inner = byDur[dk] && typeof byDur[dk] === "object" ? byDur[dk] : (guess(`the catalog lists no ${dk}-second price`), pickObjByRes(byDur));
    v = inner ? rp(inner) : null;
    if (v != null) return v;
  }
  if (p.base_prices_by_resolution) {
    const dk = String(Math.round(dur));
    if (p.duration_overrides && p.duration_overrides[dk]) { v = rp(p.duration_overrides[dk]); if (v != null) return v; }
    const base = rp(p.base_prices_by_resolution);
    let mult = 1;
    // The multiplier is for the longer clip only: Seedance lists the price of 5 seconds.
    if (p.duration_multiplier != null) mult = dur > (_num(p.base_duration) || 5) ? _num(p.duration_multiplier) ?? 1 : 1;
    else if (p.duration_multipliers) mult = _num(p.duration_multipliers[dk]) ?? pickByRes(p.duration_multipliers) ?? 1;
    if (base != null) return base * mult;
  }
  if ((v = rp(p.per_resolution)) != null) return v;
  if (p.base_price != null && p.per_extra_second != null) { const bd = _num(p.base_duration) || 0; return _num(p.base_price) + Math.max(0, billDur - bd) * _num(p.per_extra_second); }
  if (p.per_video != null) { v = _num(p.per_video); if (v != null) return v; }
  if (p.per_target_megapixel_second != null) { const mp = _num(p.default_target_megapixels) || 1; v = _num(p.per_target_megapixel_second) * mp * billDur; return Math.max(v, _num(p.minimum_price) || 0); }
  if (p.per_frame_unit != null) { if (f.clip) guess("the catalog bills the frames of a clip, and how many it has is not known"); const fpu = _num(p.frames_per_unit) || 1; return (dur * EST.videoFps / fpu) * _num(p.per_frame_unit); }
  if (p.base_price != null) {
    v = _num(p.base_price);
    // Hunyuan Video: pro mode multiplies the price.
    const pro = p.pro_multiplier != null && [f.modelOpts || {}, (req.sp && req.sp.defaults) || {}]
      .map((o) => o.pro_mode ?? o.pro).find((x) => x != null);
    if (v != null && (pro === true || pro === "true")) v *= _num(p.pro_multiplier) ?? 1;
    if (v != null) return v;
  }
  if (Object.keys(raw).length) {
    if (refOn) {
      if (raw.referenceToVideoPrices) { const inner = pickObjByRes(raw.referenceToVideoPrices, res, defRes); if (inner) { const dk = String(Math.round(dur)); v = _num(inner[dk]) ?? pickByRes(inner); if (v != null) return v; } }
      for (const k of ["textToVideoWithReferenceVideoPricesPerSecond", "standardTextToVideoWithReferenceVideoPricesPerSecond", "turboTextToVideoWithReferenceVideoPricesPerSecond",
        "standardReferenceVideoPricesPerSecond", "fastReferenceVideoPricesPerSecond"]) {
        if (raw[k]) { v = pickByRes(raw[k], res, defRes); if (v != null) return v * billDur; }
      }
    }
    if (audioOn) {
      if (raw.withAudioPricesPerSecond) { v = pickByRes(raw.withAudioPricesPerSecond, res, defRes); if (v != null) return v * billDur; }
      if (raw.withAudioPrices) { const inner = pickObjByRes(raw.withAudioPrices, res, defRes); if (inner) { const dk = String(Math.round(dur)); v = _num(inner[dk]) ?? pickByRes(inner); if (v != null) return v; } }
    }
    for (const k of ["pricesPerSecond", "textToVideoPricesPerSecond", "withoutAudioPricesPerSecond",
      "standardPricesPerSecond", "standardTextToVideoPricesPerSecond", "outputPricesPerSecond", "fastPricesPerSecond"]) {
      if (raw[k]) { v = pickByRes(raw[k], res, defRes); if (v != null) return v * billDur; }
    }
    for (const k of ["withoutAudioPrices", "withAudioPrices", "referenceToVideoPrices"]) {
      if (raw[k]) { const inner = pickObjByRes(raw[k], res, defRes); if (inner) { const dk = String(Math.round(dur)); v = _num(inner[dk]) ?? pickByRes(inner); if (v != null) return v; } }
    }
    if (raw.pricePerMegapixel != null && raw.megapixelsByResolution) {
      const mp = _num(raw.megapixelsByResolution[res]) ?? _num(raw.megapixelsByResolution[defRes]) ?? pickByRes(raw.megapixelsByResolution);
      const nf = _num(raw.defaultNumFrames) || (dur * (_num(raw.defaultFramesPerSecond) || 24));
      if (mp != null) return _num(raw.pricePerMegapixel) * mp * nf;
    }
  }
  // MiniMax H3 with a LoRA URL. Without one, fall through: non-LoRA H3 is
  // priced by its output_per_second rule below (× duration → 5s $0.65) and
  // every other shape keeps its existing handler. A LoRA URL switches to
  // lora.text_or_image_per_second by resolution, or lora.reference_per_second
  // once refs are wired. The per-ref surcharge is added in videoUnitUsd.
  if (p.output_per_second != null && p.lora && typeof p.lora === "object" && videoLoraOn(f)) {
    const L = p.lora;
    const tbl = (refOn && L.reference_per_second) ? L.reference_per_second : L.text_or_image_per_second;
    v = (tbl && typeof tbl === "object") ? rp(tbl) : _num(tbl);
    if (v != null) return v * perSecondQuantity(L.billing ? L : p, clampSeconds(dur, L.min_duration, L.max_duration));
  }
  // Rates by task and resolution (Gemini Omni, HeyGen): the table for this
  // request's task, at the requested resolution.
  if (p.per_second_by_mode_and_resolution && typeof p.per_second_by_mode_and_resolution === "object") {
    const modes = p.per_second_by_mode_and_resolution, own = taskEntry(modes, req.task);
    if (own && typeof own === "object") { v = rp(own); if (v != null) return v * billDur; }
    guess(`the catalog lists no ${req.task.replace(/_/g, " ")} rate`);
    const all = Object.values(modes).filter((m) => m && typeof m === "object").map(rp).filter((x) => x != null);
    if (all.length) return Math.max(...all) * billDur;
  }
  if (p.per_video_by_mode && typeof p.per_video_by_mode === "object") {
    v = _num(p.per_video_by_mode[req.task]);
    if (v != null) return v;
    v = pickByRes(p.per_video_by_mode);
    if (v != null) return v;
  }
  // Newer entries name each rate after what it covers. A source clip or a reference clip has its own.
  const listed = () => {
    if (f.clip && !/rate x output seconds/i.test(p.billing)) guessClipLength();
    return videoListedUsd(p, f, { dur: billDur, audio: audioOn, image: nodeType === "ivideo", video: f.clip, refs: refOn || hasAuthoredVideoRefs(f.modelOpts) ? f.refs || 1 : 0, refVideos: f.refVideos });
  };
  const namesClip = Object.keys(p).some((k) => /(?:reference|source|input)_video/.test(k)) || /\(source-video seconds/i.test(p.billing);
  if (namesClip && (f.clip || f.refVideos > 0) && (v = listed()) != null) return v;
  // Audio and silent rates by resolution (Wan 2.6 Flash): the audio switch picks one.
  const audioTable = audioOn ? p.with_audio_per_second_by_resolution : p.without_audio_per_second_by_resolution;
  if (audioTable && typeof audioTable === "object") { v = rp(audioTable); if (v != null) return v * billDur; }
  if ((v = _num(p.price_per_second)) != null) return v * billDur;
  // MiniMax H3 without a LoRA: one output rate; wired references are priced in videoUnitUsd.
  if ((v = _num(p.output_per_second)) != null) return v * billDur;
  if ((v = tieredRate(p, f, req, rp)) != null) return v * billDur;
  if ((v = listed()) != null) return v;
  v = genericScanUsd(p, billDur, frameBill ? frameBill.resolution : res);
  // Gemini Omni 1.2: the provider holds this amount and gives back what the run did not use.
  return _num(p.reservation_usd) > 0 ? Math.max(v ?? 0, _num(p.reservation_usd)) : v;
}
// A per-clip price for the requested duration; the dearest clip is a guess.
function byDuration(table, dur) {
  if (table == null || typeof table !== "object") return _num(table);
  const dk = String(Math.round(dur));
  return _num(table[dk]) ?? _num(table[String(dur)]) ?? pickByRes(table, dk);
}
// Last resort so a never-seen pricing shape estimates SOMETHING rather than
// blanking. It is always a guess: the dearest per-second rate scaled by the
// billed seconds, else the dearest flat price, never the cheapest number. It
// cannot bound what an unknown shape bills on top, so it is not an upper
// bound. Where the catalog's only figure is a minimum charge ("Output duration
// and resolution determine pricing"), that minimum is a floor and the guess
// says so. Strict callers get the node unpriced instead.
// Where a table is keyed by resolution, only the requested resolution's entry
// counts (an entry keyed "720p" is a per-second rate when its table's name
// says so). Numbers that are not prices (durations, limits, counts) are skipped.
const NOT_A_PRICE_RE = /^(?:default|supported|max|min(?!imum(?:_price)?$))|(?:^|_)(?:duration|seconds|frames|fps|steps?|count|tokens|bytes|width|height|megapixels|pixels|multipliers?|limits?|threshold|ratio|version|images|videos|outputs)(?:_|$)/i;
const RES_KEY_RE = /^(?:\d{3,4}p|\d+(?:\.\d+)?k|\d+x\d+)$/i;
function genericScanUsd(p, dur, res) {
  guess("the catalog uses a pricing shape this estimator does not recognise");
  let perSec = null, flat = null, onlyMinimums = true;
  const note = (v, perSecond, path) => {
    if (perSecond) perSec = Math.max(perSec ?? 0, v); else flat = Math.max(flat ?? 0, v);
    if (!path.some((k) => /^minimum(?:_price)?$/i.test(k))) onlyMinimums = false;
  };
  (function walk(o, path) {
    if (o == null) return;
    if (typeof o === "number") {
      // Skip anything under a key that names a limit, a duration or a count.
      if (o > 0 && o < 500 && !path.some((k) => NOT_A_PRICE_RE.test(k))) note(o, path.some((k) => /second|persec/i.test(k)), path);
      return;
    }
    if (typeof o !== "object") return;
    const keys = Object.keys(o);
    // A resolution-keyed table: only the requested tier, when it is listed.
    const hasRes = res != null && keys.some((k) => RES_KEY_RE.test(k));
    const own = hasRes ? keys.find((k) => k.toLowerCase() === String(res).toLowerCase()) : undefined;
    for (const k of keys) if (own === undefined || k === own || !RES_KEY_RE.test(k)) walk(o[k], path.concat(k));
  })(p, []);
  if (onlyMinimums && (perSec != null || flat != null)) guess("the catalog gives only a minimum charge, so the run can cost more");
  if (perSec != null) return perSec * dur;
  if (flat != null) return flat;
  return null;
}
// Long prompts move the whole request to a dearer rate: above
// highContextThresholdTokens input tokens, else above firstContextThresholdTokens.
// Rates past a threshold are quoted per 1k tokens.
const CONTEXT_TIERS = [
  ["highContextThresholdTokens", "inputPer1kTokensAbove200k", "outputPer1kTokensAbove200k"],
  ["firstContextThresholdTokens", "inputPer1kTokensAboveFirstThreshold", "outputPer1kTokensAboveFirstThreshold"],
];
function chatUnitUsd(pricing, inTok, outTok) {
  if (!pricing) return null;
  let pin = _num(pricing.prompt), pout = _num(pricing.completion);     // $ per 1M tokens
  const request = _num(pricing.request);                               // $ per call (search models)
  if (pin == null && pout == null && request == null) return null;     // omni "varies_by_modality" → unknown
  const tin = inTok ?? EST.llmInTokens, tout = outTok ?? EST.llmOutTokens;
  const tiers = CONTEXT_TIERS.map(([t, i, o]) => [_num(pricing[t]), _num(pricing[i]), _num(pricing[o])]);
  const tier = tiers.find(([threshold, i, o]) => threshold != null && tin > threshold && (i != null || o != null));
  if (tier) { if (tier[1] != null) pin = tier[1] * 1000; if (tier[2] != null) pout = tier[2] * 1000; }
  // The full input selects the context tier. The cap limits only the tokens billed at that rate.
  const rawCap = pricing.max_billable_prompt_tokens;
  const cap = typeof rawCap === "string" && /^\d+$/.test(rawCap.trim()) ? Number(rawCap) : rawCap;
  const billed = Number.isInteger(cap) && cap >= 0 ? Math.min(tin, cap) : tin;
  return ((pin || 0) * billed + (pout || 0) * tout) / 1e6 + (request || 0);
}
// byLength: a per_minute price bills the whole minutes of the length. Without a
// known length it stays one minute or the minimum.
function audioUnitUsd(pricing, chars, seconds, byLength = false, byByte = false) {
  const p = pricing || {}, c = chars ?? EST.ttsChars;
  const secs = (seconds != null && isFinite(seconds)) ? seconds : EST.audioSeconds;
  const perThousand = byByte ? p.per_thousand_utf8_bytes : p.per_thousand_chars;
  if (perThousand != null) { let cost = _num(perThousand) * (c / 1000); if (p.per_generation != null) cost += _num(p.per_generation); return Math.max(cost, _num(p.minimum) || 0); }
  if (p.per_prompt_char_block != null) { const bs = _num(p.prompt_char_block_size) || 1; return Math.max(Math.ceil(c / bs) * _num(p.per_prompt_char_block), _num(p.minimum) || 0); }
  if (p.per_generation != null) return _num(p.per_generation);
  if (p.per_second != null) return Math.max(_num(p.per_second) * perSecondQuantity(p, secs), _num(p.minimum) || 0);
  // per started billing interval (ElevenLabs Music / VEED Clean Audio: $/started minute)
  if (p.per_billing_interval != null) {
    const iv = _num(p.billing_interval_seconds) || 60;
    return Math.max(Math.ceil(secs / iv) * _num(p.per_billing_interval), _num(p.minimum) || 0);
  }
  if (p.per_minute != null) return _num(p.per_minute) * Math.max(EST.sttMinutes, (_num(p.minimum_billable_seconds) ?? 0) / 60, byLength ? Math.ceil(secs / 60) : 0);
  return null;
}
// Models that bill per sample (Mirelo SFX: num_samples, default 2) multiply
// the price by the count the request sends, else the catalog default, within
// the catalog's range. `sent` is what the runner sends: the step's own settings
// and its free-form ones.
// The request key a per-sample price multiplies by. A catalog may instead
// describe the count inline: num_samples: { min, max, default }.
function multiplierParam(pricing) {
  const p = pricing || {};
  return typeof p.multiplier_parameter === "string" && p.multiplier_parameter ? p.multiplier_parameter
    : (p.num_samples && typeof p.num_samples === "object" ? "num_samples" : null);
}
function sampleCount(pricing, model, sent, whole = false) {
  const p = pricing || {};
  const param = multiplierParam(p);
  if (!param) return 1;
  const sp = model.supported_parameters || {};
  const spec = (p[param] && typeof p[param] === "object" && p[param]) || sp[param] || (sp.parameters || {})[param] || {};
  // Some catalogs give the range beside the parameter's name instead (Mureka: max_generations).
  const named = sp.sample_count_parameter === param ? { min: sp.min_samples, max: sp.max_samples }
    : sp.generation_count_parameter === param ? { max: sp.max_generations } : {};
  const dflt = _num(p.multiplier_default) ?? _num(spec.default);
  const lo = _num(p.multiplier_min) ?? _num(spec.min) ?? _num(named.min) ?? 1;
  const hi = _num(p.multiplier_max) ?? _num(spec.max) ?? _num(named.max);
  let n = _num(sent && Object.hasOwn(sent, param) ? sent[param] : null) ?? dflt;
  if (n == null) { guess(`the catalog bills per ${param} but names no default`); n = hi ?? 1; }
  if (whole && !Number.isInteger(n)) {
    guess(`${param} ${n} is not a whole number of samples`);
    n = hi ?? Math.ceil(n);
  }
  // A count outside the catalog's range may be refused or clamped by the provider: price the most it can bill.
  if (n < lo || (hi != null && n > hi)) { guess(`${param} ${n} is outside the catalog's range`); n = hi ?? Math.max(n, lo); }
  return n;
}

// Free-form settings go out as written, after the step's own: a video or 3D
// step's modelOpts, an image step's modelOpts (less the keys imageModelOpts
// keeps for the request itself), a Music, Speech or Remix step's extraJson
// (less the song counts the runner drops). The pricing reads some of their keys
// (a length, a resolution, an audio switch, a tier, a sample count). A key whose
// name matches one of the patterns below makes the item a guess where it can
// change the price: a model other than the step's (or a version of it), a count
// of outputs, media (a link, an inline file, a list of them), a LoRA, another
// name for a length or a size, or text in place of a char-priced prompt. In
// loose mode a key under any other name is not read, and the catalog's price
// stands. Names cannot list every key a provider bills by, so strict mode
// leaves every step that sends free-form settings unpriced (sendsFreeForm).
const snakeKey = (k) => String(k).replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/-/g, "_").toLowerCase();
const OUTPUTS = "(?:images?|outputs?|videos?|samples?|generations?|results?|variations?|clips?|songs?|tracks?|audios?|candidates?)";
// A cap on the outputs (max_images) counts too: a provider that makes a set bills each one it makes.
const COUNT_KEY_RE = new RegExp(`^(?:n|num|count|number|samples|batch|batch_size|batch_count|copies|quantity|variations|generations|outputs)$`
  + `|^(?:n|num|number|count|max)_(?:of_)?${OUTPUTS}(?:_per_(?:prompt|request|run))?$|^${OUTPUTS}_(?:count|num|per_(?:prompt|request|run))$`);
const MODEL_ALIAS_RE = /^model_(?:version|id|name)$/;
// A lower or upper bound on the length (min_duration, max_duration) can set the
// length too, and so can an end time or a cap on the tokens an audio model makes.
const LENGTH_KEY_RE = /(?:^|_)(?:duration|seconds|secs?|length|frames|frame_count)(?:_|$)|^(?:time|len|end_time|stop_time|max_(?:new_|output_)?tokens)$/;
const NOT_LENGTH_KEY_RE = /per_second|fps|frames_per|step/;
const isLengthKey = (k) => { const n = snakeKey(k); return LENGTH_KEY_RE.test(n) && !NOT_LENGTH_KEY_RE.test(n); };
// The lengths a sent length may be read as. A number, or text a number can
// hold, is that length. Other text, a list or true goes out as written, and a
// provider may read it as any length: its leading number ("1000s" as 1000 s)
// and a far length (FAR_SECONDS, or `far`) stand for those readings.
const FAR_SECONDS = 86400;
function lengthReadings(v, far = FAR_SECONDS) {
  if (typeof v === "number") return [v];
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return [Number(v)];
  if (isUnset(v) && !sentAsWritten(v)) return [];
  const lead = typeof v === "string" ? parseFloat(v) : NaN;
  return [...(Number.isFinite(lead) ? [lead] : []), far];
}
const MEDIA_KEY_RE = /(?:^|_)(?:images?|videos?|audios?|refs?|references?|frames?|elements?|keyframes|urls?)(?:_|$)|(?:image|video|audio|data)_?url/;
const TEXT_KEY_RE = /^(?:input|prompt|text|style|lyrics|script|transcript)$/;
const IMAGE_SIZE_KEY_RE = /^(?:resolution|image_size|output_size|width|height|image_width|image_height|output_width|output_height|output_resolution|megapixels?|quality|image_quality|output_quality|aspect_ratio|aspect|scale|scale_factor|upscale|upscale_factor)$/;
// An aspect ratio or a scale sets the size an image is made at, which matters only where sizes bill differently.
const IMAGE_SHAPE_KEY_RE = /^(?:aspect_ratio|aspect|scale|scale_factor|upscale|upscale_factor)$/;
const VIDEO_SIZE_KEY_RE = /^(?:size|video_size|image_size|output_size|width|height|megapixels?|output_resolution|target_resolution)$/;
// A quality or an upscale may make the provider bill another resolution
// (some entries even name their resolution setting "quality").
const VIDEO_RES_KEY_RE = /^(?:quality|video_quality|video_resolution|upscale|upscale_factor|scale|scale_factor)$/;
const LINK_RE = /^\s*(?:https?:|data:|blob:)/i;
const isLink = (v) => typeof v === "string" && LINK_RE.test(v);
// A value that carries media: a link or inline file, a list written as text, or a non-empty list or object.
function carriesMedia(v) {
  if (typeof v === "string") return LINK_RE.test(v) || /^\s*[[{]\s*[^\s\]}]/.test(v);
  if (Array.isArray(v)) return v.length > 0;
  return !!v && typeof v === "object" && Object.keys(v).length > 0;
}
function freeFormGuesses(opts, where, c) {
  if (!opts || typeof opts !== "object") return;
  for (const [k, v] of Object.entries(opts)) {
    if (c.handled && c.handled.has(k)) continue;
    const n = snakeKey(k);
    if (k === "model") {
      if ("model" in c && v !== c.model) guess(`the run sends the model ${where} names, not the step's`);
      continue;
    }
    if (MODEL_ALIAS_RE.test(n)) {
      if ((!isUnset(v) || sentAsWritten(v)) && v !== c.model) guess(`the run sends a model version from ${where}, which the estimate does not price`);
      continue;
    }
    if (/lora/.test(n)) {
      if (c.lora && (isLink(v) || (typeof v === "object" && carriesMedia(v))) && c.lora(k)) guess(`the run sends a LoRA from ${where}, which the estimate does not price`);
      continue;
    }
    if (COUNT_KEY_RE.test(n) && k !== c.countParam) {
      if (v != null && v !== "" && v !== 1 && v !== "1") guess(`the run sends a count of outputs from ${where}, which the estimate does not price`);
      continue;
    }
    if (c.lengthMatters && isLengthKey(k)) {
      if (!isUnset(v) || sentAsWritten(v)) guess(`the run sends a length from ${where} under another name, which the estimate does not price`);
      continue;
    }
    if (c.sizeRe && c.sizeRe.test(n)) {
      if ((!isUnset(v) || sentAsWritten(v)) && !(c.consumed && c.consumed(k, v))) guess(`the run sends a size or quality from ${where}, which the estimate does not price`);
      continue;
    }
    if (c.media && (isLink(v) || (MEDIA_KEY_RE.test(n) && carriesMedia(v))) && c.media(k)) {
      guess(`the run sends media from ${where}, which the estimate does not count`);
      continue;
    }
    if (c.textMatters && TEXT_KEY_RE.test(n) && typeof v === "string" && v.trim()) guess(`the run sends text from ${where} in place of the prompt, which the estimate does not count`);
  }
}

// The price of one image at the size the run sends. A per_image table keyed by
// some other naming ("1k", "auto", "16:9") does not say which entry that size
// bills, so the dearest entry is a guess. One price for every size needs no size.
function imagePrice(per, size) {
  const hit = _num(tierEntry(per, size)) ?? _num(tierEntry(per, String(size).replace("x", "*")));
  return hit != null ? hit : pickByRes(per, size);
}
// A nested pricing table for a variant of the model, which a request selects
// through modelOpts: by the selector the table carries (FLUX 3.1 "fast" holds
// flux31_speed: "fast"), or, for a table of options (nano-banana-3 modes), by
// naming one of them. null when the field is not such a table.
const VARIANT_INFO_RE = /^(?:legacy_model_id|unit|currency|note|billing|description)$/;
function imageVariantSelected(v, opts) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = (opts && typeof opts === "object") ? opts : {};
  const same = (a, b) => a != null && String(a).toLowerCase() === String(b).toLowerCase();
  const selectors = Object.entries(v).filter(([k, x]) => typeof x === "string" && !VARIANT_INFO_RE.test(k));
  if (selectors.length) return selectors.some(([k, x]) => same(o[k], x));
  const names = Object.keys(v), vals = Object.values(v);
  const options = names.length > 0 && vals.every((x) => x && typeof x === "object" && !Array.isArray(x)) && !names.some((k) => PRICE_WORD_RE.test(k));
  if (!options) return null;
  const named = Object.values(o).filter((x) => typeof x === "string");
  return names.some((name) => named.some((x) => same(x, name)));
}
// A per-megapixel rate that the per_image table is built from (MOSS: every
// WxH entry is the rate × its megapixels). It then prices the sizes the table
// does not list, and a listed size is priced from the table. A rate the table
// does not follow is something else, and stays unread (a guess).
function megapixelRate(p, per) {
  const raw = untracked(p), rate = _num(raw.per_megapixel);
  if (rate == null || !(rate > 0)) return null;
  const pixels = _num(raw.megapixel_pixels) || 1e6;
  const sized = Object.entries(per).map(([k, x]) => [/^(\d+)\s*[x*]\s*(\d+)$/i.exec(k), _num(x)]).filter(([m, x]) => m && x != null);
  if (!sized.length || !sized.every(([m, x]) => Math.abs(x - rate * (+m[1] * +m[2]) / pixels) <= Math.max(1e-6, x * 0.005))) return null;
  return { rate: _num(p.per_megapixel), pixels: _num(p.megapixel_pixels) || 1e6 };
}
// count = images the request returns; refs = reference images it sends
// (an edit's sources). A with-references price and a fee per reference beyond
// the included ones apply per output image. times, plus: what the settings do (optionCost).
function imageUsd(pricing, size, count, refs = 0, opts = {}, { times = 1, plus = 0 } = {}) {
  const p = pricing || {};
  let per = (p.per_image && typeof p.per_image === "object") ? p.per_image : {};
  // Riverflow: the prices of another version stand under its name.
  if (opts.version != null && Object.hasOwn(untracked(p), opts.version)) per = p[opts.version]?.per_image ?? per;
  // Ideogram: a rendering_speed in modelOpts picks its own table; unset, per_image applies.
  const speeds = p.by_rendering_speed;
  if (speeds && typeof speeds === "object" && opts.rendering_speed != null) {
    const table = tierEntry(speeds, String(opts.rendering_speed));
    if (table && typeof table === "object") per = table;
    else guess(`the catalog lists no "${opts.rendering_speed}" rendering speed`);
  }
  // A variant modelOpts selects (FLUX 3.1 "fast", Recraft "pro") bills its own per_image table.
  const all = untracked(p);
  const variants = Object.keys(all).filter((k) => k !== "by_rendering_speed" && imageVariantSelected(all[k], opts));
  if (variants.length > 1) guess("modelOpts selects more than one priced variant");
  else if (variants.length === 1) {
    const table = all[variants[0]].per_image;
    if (table && typeof table === "object") per = p[variants[0]].per_image;
    else guess(`the catalog does not price the "${variants[0]}" variant per image`);
  }
  // MOSS lists common sizes and bills any other size at its per-megapixel rate.
  const mp = megapixelRate(p, per);
  const wh = /^(\d+)\s*[x*]\s*(\d+)$/i.exec(String(size));
  let v = mp != null && wh && _num(tierEntry(per, size)) == null && _num(tierEntry(per, String(size).replace("x", "*"))) == null
    ? mp.rate * (+wh[1] * +wh[2]) / mp.pixels
    : imagePrice(per, size);
  if (v == null) return null;
  if (refs > 0) {
    const byRes = p.per_image_with_references_by_resolution, flat = _num(p.per_image_with_references);
    const withRefs = byRes && typeof byRes === "object" ? imagePrice(byRes, size) ?? flat : flat;
    if (withRefs != null) v = withRefs;
  }
  if (times !== 1 || plus) v = Math.round((v * times + plus) * 1e6) / 1e6;
  if (refs > 0) {
    const extraByRes = p.extra_reference_image_per_output_by_resolution;
    const extra = extraByRes && typeof extraByRes === "object" ? imagePrice(extraByRes, size) : _num(p.extra_reference_image_per_output);
    if (extra != null) v += extra * Math.max(0, refs - (_num(p.included_reference_images) ?? 0));
  }
  if (String(opts.enable_web_search) === "true") v += _num(p.web_search_per_call) || 0;   // paid on top
  return v * (count || 1);
}

// Meshy T3 bills one of nine variants based on texture and motion.
// Topology, polycount, PBR maps and export formats don't add to the price.
// Keep unknown knobs on the conservative fallback in model3dOptionsPrice.
const MESHY_T3_FIELDS = new Set([
  "topology", "target_polycount", "auto_polycount", "should_texture", "texture_model",
  "texture_resolution", "enable_pbr", "texture_prompt", "pose_mode", "target_formats",
  "enable_rigging", "rigging_height_meters", "skeleton_template", "include_fingers",
  "enable_animation", "animation_action_id", "enable_prompt_expansion",
]);
function meshyT3Price(model, opts) {
  if (typeof opts !== "object" || Array.isArray(opts) || Object.keys(opts).some(k => !MESHY_T3_FIELDS.has(k))) return null;
  const p = model.pricing || {}, by = p.per_run_by_variant;
  if (!by || typeof by !== "object") return null;
  const sp = model.supported_parameters || {};
  const pick = k => Object.hasOwn(opts, k) ? opts[k] : sp.defaults?.[k] ?? sp.parameters?.[k]?.default;
  const textured = pick("should_texture"), size = pick("texture_resolution");
  const rig = pick("enable_rigging"), animation = pick("enable_animation");
  if (![textured, rig, animation].every(v => typeof v === "boolean") || (animation && !rig)) return null;
  if (textured && !["2k", "4k", "8k"].includes(size)) return null;
  const surface = !textured ? "geometry" : size === "8k" ? "textured-8k" : "textured-2k-4k";
  const key = surface + ":" + (animation ? "animated" : rig ? "rigged" : "static");
  return Object.hasOwn(by, key) ? _num(by[key]) : null;
}

// Only interpret variant names for known contracts. TRELLIS.2 publishes an
// explicit resolution tier and a 4K-texture surcharge tier.
function model3dVariantPrice(model, fields) {
  if (model.id === "meshy/t3-preview") {
    const price = meshyT3Price(model, fields?.modelOpts ?? {});
    if (price == null) guess("the catalog has no matching Meshy T3 texture and motion price");
    return price;
  }
  if (model.id !== "wavespeed-ai/trellis-2/image-to-3d") return null;
  const p = model.pricing || {}, by = p.per_run_by_variant;
  if (!by || typeof by !== "object") return null;
  const sp = model.supported_parameters || {}, defs = sp.defaults || {}, params = sp.parameters || {};
  const opts = (fields && fields.modelOpts) || {};
  const pick = (key) => opts[key] ?? defs[key] ?? (params[key] && params[key].default);
  const resolution = pick("resolution") ?? p.default_variant;
  const texture = pick("texture_size");
  // Unknown sizes are not certified as a known variant, even if they would
  // happen to select an existing base-resolution entry.
  if (!["1024", "2048", "4096"].includes(String(texture))) return null;
  const key = String(resolution) + (String(texture) === "4096" ? "+4k-texture" : "");
  return Object.hasOwn(by, key) ? _num(by[key]) : null;
}

// Variant tables keyed "<input>:<quality>" (Tripo P1: text:standard $0.48,
// image:standard $0.60) are priced for the input the run sends: two or more
// wired views are multiview, a wired or stored image is image, else text.
// The quality part is the catalog default, or a modelOpts value naming one.
// A model with no variants for that input falls back to per_run.
// The runner sends views only as model3dInputs says; else the one image, and
// that only to a model that takes images. Where that differs from what is
// wired, the dearer of the two inputs is a guess. A wired input with no
// variant of its own was priced as the run price (per_run, or the dearest
// variant), so that price still stands where it is the dearer.
function model3dInputPrice(model, node, graph) {
  const p = model.pricing || {}, by = p.per_run_by_variant;
  if (!by || typeof by !== "object") return null;
  const keys = Object.keys(by);
  if (!keys.some((k) => /^(?:text|image|multiview):/.test(k))) return null;
  const f = node.fields || {};
  const { views, mods, viewsGo, meshGoes } = model3dInputs(model, node, graph);
  if (meshGoes && !mods.mesh) guess("the catalog does not say that this model takes the mesh that the run sends");
  const wired = views > 1 ? "multiview" : views ? "image" : "text";
  const input = !mods.image || wired === "text" ? "text" : wired === "multiview" && viewsGo ? "multiview" : "image";
  if (input === wired) return model3dInputTable(model, f, input);
  const sent = model3dInputTable(model, f, input);
  const asWired = quietly(() => model3dInputTable(model, f, wired));
  if (asWired == null && sent != null) {
    const runPrice = quietly(() => model3dOptionsPrice(model, f) ?? model3dRunPrice(p, false));
    if (runPrice == null || runPrice === sent) return sent;
    guess("the run does not send every wired input to this model");
    return Math.max(sent, runPrice);
  }
  if (asWired == null || (sent != null && asWired <= sent)) return sent;
  guess("the run does not send every wired input to this model");
  return asWired;
}
// What the 3D runner does with the wired inputs (nodes.mjs model3d): a wired
// mesh goes out unless the model is known to take none, and replaces modelOpts'
// model_url. The wired views go out as one list only to a model that takes
// images and declares a view list, and beside a wired mesh only under a key made
// for that; the list replaces every image key in modelOpts. Else one image goes
// out and those modelOpts keys stay.
function model3dInputs(model, node, graph) {
  const at = picturesAt(node, model, graph, EDIT_IMG_RE);
  let meshWired = false;
  for (const l of (graph && graph.links) || []) if (l.to && l.to.node === node.id) {
    if (l.to.port === "model" && !isFieldWire(node, { from: {}, ...l }, graph.nodes.find((n) => n.id === l.from?.node))) meshWired = true; // a text names the model
  }
  const mods = model3dInputMods({ model3d: [model] }, model.id);
  if (!at.has("image") && String((node.fields || {}).image || "").trim()) at.set("image", 1); // a wire replaces the stored one
  const list = model3dViews(model), all = sumOf(at), views = all > at.size ? Math.min(all, list.max) : all; // of a list goes out what fits
  const meshGoes = mods.mesh !== false && meshWired;
  const viewsGo = mods.image && views > 1 && !!list && views >= list.min && views <= list.max && (!meshGoes || list.key === "multiview_image_urls");
  return { views, mods, viewsGo, meshGoes, viewKey: list && list.key };
}
function model3dInputTable(model, f, input) {
  const p = model.pricing || {}, by = p.per_run_by_variant;
  const keys = Object.keys(by);
  const rests = keys.filter((k) => k.startsWith(input + ":")).map((k) => k.slice(input.length + 1));
  if (!rests.length) return null;
  const def = String(p.default_variant || "");
  let rest = def.includes(":") ? def.slice(def.indexOf(":") + 1) : "";
  const opts = (f.modelOpts && typeof f.modelOpts === "object") ? f.modelOpts : {};
  const named = [...new Set(Object.values(opts).filter((v) => typeof v === "string")
    .map((v) => rests.find((r) => r.toLowerCase() === v.toLowerCase())).filter(Boolean))];
  if (named.length === 1) rest = named[0];
  const multiPart = rests.some((r) => r.includes(":"));
  if (named.length <= 1 && !(multiPart && Object.keys(opts).length) && Object.hasOwn(by, `${input}:${rest}`)) return _num(by[`${input}:${rest}`]);
  guess(`the catalog prices ${input} input by variants the request does not pin down`);
  const vals = rests.map((r) => _num(by[`${input}:${r}`])).filter((v) => v != null);
  return vals.length ? Math.max(...vals) : null;
}

// Other variant tables: with no modelOpts the run sends the catalog defaults
// and per_run is their price. modelOpts may select a dearer variant this
// estimator cannot map, so the dearest variant is a guess.
function model3dOptionsPrice(model, f) {
  const p = model.pricing || {}, by = p.per_run_by_variant;
  if (!by || typeof by !== "object") return null;
  const vals = Object.values(by).map(_num).filter((v) => v != null);
  if (!vals.length || Math.min(...vals) === Math.max(...vals)) return null;
  const opts = (f.modelOpts && typeof f.modelOpts === "object") ? f.modelOpts : {};
  if (!Object.keys(opts).length && _num(p.per_run) != null) return null;
  guess("the catalog prices variants by options this estimator cannot map");
  return Math.max(...vals, _num(p.per_run) ?? 0);
}

// per_run, which some catalogs restate as per_generation, or as per_request ×
// requests_per_generation (Hyper3D). Restatements that disagree are a guess at
// the dearest when this is the price used.
function model3dRunPrice(pricing, used) {
  const p = pricing || {};
  const perRequest = _num(p.per_request);
  const all = [_num(p.per_run), _num(p.per_generation), perRequest != null ? perRequest * (_num(p.requests_per_generation) ?? 1) : null]
    .filter((x) => x != null);
  if (!all.length) return null;
  if (used && all.some((x) => Math.abs(x - all[0]) > 1e-12)) guess("the catalog gives this model more than one run price");
  return Math.max(...all);
}

/** Which pricing kinds a graph touches — so a caller fetches only the catalogs it needs. */
export function graphModelKinds(graph) {
  const kinds = new Set();
  for (const n of (graph && graph.nodes) || []) { const k = MODEL_KINDS[n.type]; if (k) kinds.add(k); }
  return kinds;
}

// 🎬 Avatar / lip-sync models bill the AUDIO's length, not the 5 s video default
// (twin of the app's avatarAudioEstSeconds, nanoodle #782). Seconds the forecast
// assumes for the wired audio source: its measured length when known, else its
// duration knob, else (a Speech/tts node) the words it will speak at ~2.8 words/s —
// the wired/typed text, or EST.ttsChars at ~15 chars/s when the text isn't known.
// Whole seconds, rounded up (LongCat billed 14 s for a 13.1 s voice). null =
// nothing usable wired → keep the model default.
export function avatarAudioEstSeconds(src, srcText, measuredSecs) {
  if (!src) return null;
  const m = +measuredSecs; if (isFinite(m) && m > 0) return Math.max(1, Math.ceil(m - 1e-6));
  // A knob the source's runner does not send (isUnset: a list, true, 0) is no length.
  const knob = src.fields && src.fields.duration;
  const d = isUnset(knob) ? NaN : parseFloat(knob); if (isFinite(d) && d > 0) return Math.max(1, Math.ceil(d - 1e-6));
  if (src.type !== "tts") return null;
  const txt = String(srcText || (src.fields && src.fields.prompt) || "").trim();
  const secs = txt ? txt.split(/\s+/).length / 2.8 : EST.ttsChars / 15;
  return Math.max(1, Math.ceil(secs - 1e-6));
}
// LongCat Avatar bills whole voice seconds clamped to the catalog's minimum/
// maximum_billable_duration (longcat-avatar-1.5 = 3–30 s); fall back to 3–30 s for
// longcat-avatar-1.5 when the catalog omits them. Other avatar models: unchanged.
// (Twin of the app's avatarClampSecs.)
export function avatarClampSecs(model, secs, pricing) {
  if (secs == null || !isFinite(secs)) return secs;
  const p = pricing || {};
  let lo = +p.minimum_billable_duration, hi = +p.maximum_billable_duration;
  if (!(lo > 0) || !(hi >= lo)) { if (!/^longcat-avatar-1\.5(?!\/)/i.test(String(model || ""))) return secs; lo = 3; hi = 30; }
  return Math.min(hi, Math.max(lo, secs));
}
// A missing or known-empty track is different from a recording still to come.
function hasVoice(node, graph, port) {
  const src = stepBefore(node, graph, port);
  if (!src) return false;
  const upload = src.type === "aupload";
  const text = upload ? knownText(src, graph, "audio") : knownText(node, graph, port);
  if (!upload || text !== null) return text === undefined || filledText(text);
  // A caller can price a file by duration alone. An empty optional upload gives no file.
  if (!optionalNode(src) && !Object.hasOwn(src.fields ?? {}, "audio")) return avatarAudioEstSeconds(src) != null;
  return filledText(src.fields?.audio);
}

// Keep the length that made the price certain: a file's own bytes or a cut
// can say more than the saved duration. A guess from words stays a guess.
function lipsyncAudio(node, graph, port = "audio", row) {
  const src = stepBefore(node, graph, port);
  // The text might be a recording. Measure the same bytes as Audio Upload,
  // without opening a link or reading a stored value that a writer replaces.
  if ((src?.type === "text" || src?.type === "choice") && readsInlineVoice(node.type, row)) {
    try {
      const audio = knownText(node, graph, port)?.trim();
      const file = { id: src.id, type: "aupload", fields: { audio } };
      const { seconds, known } = lengthOf(file, graph);
      return { seconds: avatarAudioEstSeconds(file, "", seconds), measured: seconds, known };
    } catch {
      return { seconds: null, measured: null, known: false };
    }
  }
  const { seconds, known } = lengthOf(src, graph);
  const ts = src && stepBefore(src, graph, "prompt");
  const txt = ts ? ((ts.out && typeof ts.out.text === "string" && ts.out.text) || (ts.type === "text" && ts.fields && ts.fields.text) || "") : "";
  return { seconds: avatarAudioEstSeconds(src, txt, seconds), known, measured: seconds };
}
// The length of the sound or clip that the step before hands on: { seconds, known }, `seconds` being null when
// that step has none. Of several ports the first one with a wire counts, as in the run.
const sourceSeconds = (node, graph, ...ports) => lengthOf(stepBefore(node, graph, ...ports), graph);
// The step whose video a Music step makes a sound for, when its model takes one.
const scoredClip = (node, row, graph) => (node.type === "music" && musicFileKey(row, "video") ? stepBefore(node, graph, "video") : undefined);
// Whether what a step hands on is sure to be as long as its `duration` says: an upload, a render3d, or a step
// that sends the length (`sent`) to a model whose row takes one. An avatar can last as long as its voice instead.
function keepsLength(node, row, sent, graph) {
  if ((graph.links || []).some((l) => l.to && l.to.node === node.id && /^(?:duration|model|modelOpts|modelOpts\..*|extraJson)$/.test(l.to.port))) return false;
  const f = node.fields || {}, sp = row?.supported_parameters;
  switch (MODEL_KINDS[node.type]) {
    case undefined: return ["aupload", "vupload", "render3d"].includes(node.type);
    case "audio": return !!sp && sent != null && emptyFreeForm(f.extraJson, true) && !scoredClip(node, row, graph);
    // MAGIXX extensions set only the added seconds, not the length of the resulting clip.
    case "video": return node.type !== "lipsync" && !(node.type === "vedit" && row?.id === MAGIXX) && sent != null
      && !!(sp?.parameters?.duration || sp?.parameters?.seconds || (row.pricing?.supported_durations || []).map?.(_num).includes(_num(sent)))
      && !Object.keys(f.modelOpts || {}).some((k) => isLengthKey(k) || snakeKey(k) === "model");
    default: return false;
  }
}

// Under these names a wired picture, clip or sound replaces a saved one (client.video).
const VIDEO_OWN_MEDIA = { image: ["imageDataUrl"], video: ["videoUrl", "videoDataUrl"], audio: ["audioUrl", "audioDataUrl"] };

/**
 * How many files the wires bring to the ports of a step that this expression fits: port → number. Of several wires into one
 * port one is open at a time. The output `images` brings a whole list to some inputs (picture-lists.mjs), of the length
 * that its step asks for. Where only the run can tell, graph.uncounted stands for it.
 */
function picturesAt(node, model, graph, fits) {
  const at = new Map(), catalog = { [MODEL_KINDS[node.type]]: [model] };
  for (const { from, to } of graph?.links || []) {
    if (to?.node !== node.id || !fits.test(to.port)) continue;
    const isList = from?.port === "images" && takesList(node, to.port, catalog);
    at.set(to.port, Math.max(at.get(to.port) ?? 0, (isList && (graph.listLengths?.get(from.node) || graph.uncounted)) || 1));
  }
  return at;
}
const sumOf = (at) => [...at.values()].reduce((sum, count) => sum + count, 0);

// What the wires of a video step make of its request (video-reference.mjs).
function videoRun(node, model, graph) {
  const entry = videoEntry({ video: [{ ...model, pricing: untracked(model.pricing) }] }, model.id);
  const at = picturesAt(node, model, graph, /./), ports = [...at.keys()], each = [...at].flatMap(([port, count]) => Array(count).fill(port));
  const jobOpts = videoJobOpts(node.type, entry, modelOpts(node), ports);
  return { entry, ports, each, jobOpts, counts: videoRefCounts(node.type, entry, jobOpts, each), hears: ports.includes("audio") && !!videoPorts(node.type, entry, jobOpts).audio };
}

// A JSON object can hide Object.prototype.toString with a field of the same name.
// Job selection also reads lists as text. Keep the same types on a forecast-only copy.
function safeSelector(value) {
  if (Array.isArray(value)) return value.map(safeSelector);
  if (!value || typeof value !== "object" || !Object.hasOwn(value, "toString")) return value;
  const { toString, ...plain } = value;
  return plain;
}

function forecastSelectors(node) {
  if (MODEL_KINDS[node.type] !== "video" || !node.fields?.modelOpts) return node;
  const opts = modelOpts(node);
  let copy;
  for (const key of ["mode", "task", "generation_mode", "variant"]) {
    const value = safeSelector(opts[key]);
    if (value !== opts[key]) (copy ??= { ...opts })[key] = value;
  }
  return copy ? { ...node, fields: { ...node.fields, modelOpts: copy } } : node;
}

/**
 * A video step and its model as the job of the step has them (video-jobs.mjs): { node, model, openShots }. The options of
 * another job are gone, and shots that go out in place of the prompt set the length. openShots: the run still has to bring them.
 */
function videoJobOf(node, model, graph) {
  const { entry, ports, jobOpts } = videoRun(node, model, graph), job = videoJobRow(node.type, model, jobOpts);
  if (job !== model || entry.id === MAGIXX) node = { ...node, fields: { ...node.fields, modelOpts: jobOptions(model, job, jobOpts) } };
  if (!shotsForPrompt(node.type, entry, jobOpts, ports)) return { node, model: job, openShots: false };
  const source = stepBefore(node, graph, "multi_prompt"), shots = sureText(source, "text", source?.fields ?? {}, graph.links.some((l) => l.to?.node === source?.id));
  return { node: withShotSecs(node, entry, jobOpts, shots), model: job, openShots: !shots };
}

// Video edit can send its primary clip as a reference. A second clip could change the combined billing.
function singleReferenceClip(node, graph, opts) {
  const clips = (graph?.links ?? []).filter(({ to }) => to?.node === node.id && (to.port === "video" || REF_VIDEO_PORT_RE.test(to.port)));
  return clips.length === 1 && clips[0].to.port === "video" && REF_KEYS.refvideo.every(key => {
    const value = opts?.[key];
    return value == null || (Array.isArray(value) ? !value.length : typeof value === "string" && /^(?:\[\s*\])?$/.test(value.trim()));
  });
}

// A wired list replaces a saved one under that key. Other saved URLs have no measurable length.
function savedVideoClips(opts, replaced, edit) {
  const names = [...REF_KEYS.refvideo, "videos", "video_urls"];
  if (!edit) names.push("videoUrl", "videoDataUrl", "video_url");
  return names.some(k => !replaced.has(k) && savedVideoMedia(opts?.[k]));
}

function savedVideoMedia(value) {
  return value != null && !(Array.isArray(value) && !value.length)
    && !(typeof value === "string" && /^(?:\[\s*\])?$/.test(value.trim()));
}

// PixVerse's direct route takes text or one starting frame. Even a free
// image or sound reference switches the job to reference-to-video.
function directVideoMode(type, opts, ports) {
  const selected = value => typeof value === "string" ? value.trim().toLowerCase() : value;
  if (!["tvideo", "ivideo"].includes(type) || ![undefined, null, "", "generate"].includes(selected(opts?.task))) return null;
  const has = k => savedVideoMedia(opts?.[k]);
  const extras = [...REF_KEYS.ref, ...REF_KEYS.refaudio, "images", "image_urls", "audios", "audio_urls", "audioUrl", "audioDataUrl", "last_image"];
  if (extras.some(has) || ports.some(port => /^(?:ref(?:audio|video)?\d*|endframe)$/.test(port))) return null;
  const saved = type === "ivideo" ? [] : ["imageUrl", "imageDataUrl", "image", "image_url"].filter(has);
  if (saved.length > 1 || saved.some(k => typeof opts[k] !== "string")) return null;
  const mode = type === "ivideo" || saved.length ? "image-to-video" : "text-to-video";
  return [undefined, null, "", "auto", mode].includes(selected(opts?.mode)) ? mode : null;
}

// Respect the sender's numeric order and cap. No duration is known if
// more than one wire can supply the same port.
function timedVideoInputs(node, graph, fields, ports) {
  const { clip, sourceJob, refVideos } = fields;
  if (outputSecondsOnly(sourceJob)) return { inputVideoSeconds: 0, referenceVideoSeconds: 0 };
  const names = ports.filter(port => REF_VIDEO_PORT_RE.test(port)).sort((a, b) => portIdx(a) - portIdx(b)).slice(0, refVideos);
  if (clip) names.unshift("video");
  let inputVideoSeconds = 0, referenceVideoSeconds = 0;
  for (const port of names) {
    const links = (graph.links ?? []).filter(l => l.to?.node === node.id && l.to.port === port);
    if (links.length !== 1) return null;
    const { seconds, known } = lengthOf(stepBefore(node, graph, port), graph, _num);
    if (seconds == null && sourceJob === "auto_edit") continue;
    if (!(seconds > 0 && Number.isFinite(seconds))) return null;
    if (!known) guess("the length of an input video is uncertain");
    if (!Number.isInteger(seconds) && ["video_inputs", "matching_output", "motion_source"].includes(sourceJob)) {
      guess("the catalog does not say how fractional input seconds are rounded");
    }
    if (port === "video") inputVideoSeconds = seconds;
    else referenceVideoSeconds += seconds;
  }
  return Number.isFinite(inputVideoSeconds + referenceVideoSeconds) ? { inputVideoSeconds, referenceVideoSeconds } : null;
}

function hasAuthoredVideoRefs(options) {
  return REF_KEYS.ref.some(key => {
    const value = options?.[key];
    if (Array.isArray(value)) return value.length > 0;
    // Catalog fields can carry a list as text, including an empty JSON array.
    return typeof value === "string" && !/^(?:\[\s*\])?$/.test(value.trim());
  });
}

// The clip length a video request is billed for when neither the request nor
// the catalog states it: the run sends no duration, so the provider bills its
// own default, which the catalog does not give. The longest length the catalog
// lists or bills bounds it (with nothing listed, 5 s is assumed). null when it
// is stated: a sent duration, a catalog default or fixed length, or one listed
// length. `shortest` is the other end of the range, to see whether it matters.
function assumedClipSeconds(pricing, fields, sp) {
  const p = pricing || {}, raw = (p.raw && typeof p.raw === "object") ? p.raw : {};
  if (!isUnset(fields.duration)) return null;
  if (_num(p.default_duration ?? p.default_duration_seconds) > 0 || _num(raw.defaultDuration) > 0 || _num(p.fixed_duration_seconds) > 0) return null;
  const dims = (sp && sp.parameters && typeof sp.parameters === "object") ? sp.parameters : {};
  const dP = dims.duration || dims.seconds;
  const options = dP && Array.isArray(dP.options) ? dP.options.map((o) => (o && typeof o === "object" ? o.value : o)) : [];
  const pos = (xs) => xs.map(_num).filter((s) => s != null && s > 0);
  const listed = pos([...(p.per_duration && typeof p.per_duration === "object" ? Object.keys(p.per_duration) : []),
    ...(Array.isArray(p.supported_durations) ? p.supported_durations : []), ...options]);
  const bounds = pos([dP && dP.max, p.maximum_billable_duration, p.max_duration]);
  if (new Set(listed).size === 1 && !bounds.some((b) => b > listed[0])) return null;
  const highs = [...listed, ...bounds], lows = pos([dP && dP.min, p.minimum_billable_duration, p.min_duration]);
  const seconds = highs.length ? Math.max(...highs) : Math.max(5, ...lows);
  const shortest = Math.min(...highs, ...lows, seconds);
  return { seconds, shortest: shortest < seconds ? shortest : seconds / 2, listed: highs.length > 0 };
}
// Billing that follows the length of an input the run sends (a driving video,
// a source clip, a voice track) rather than a length the request asks for.
// input_video_second has its own contract: priced from the measured or
// hinted source length, else unpriced (inputVideoPriceFields).
const INPUT_LENGTH_UNIT_RE = /input|source|driving/i;
const INPUT_LENGTH_BILLING_RE = /^(?:measured|verified|input (?:audio|video))\b|\(source length|source[- ]video seconds|measured source seconds/i;
// The same, said of a clip beside the price: Flux 3.1 in a note, Wan 3.0 reference in its description.
const CLIP_BILLING_RE = /(?:input|source|reference)[- ]videos? (?:is|are) billed|second of (?:input|source|reference)[- ]video/i;
function billsInputLength(p) {
  if (!p || p.unit === "input_video_second") return false;
  return INPUT_LENGTH_UNIT_RE.test(String(p.unit || "")) || INPUT_LENGTH_BILLING_RE.test(billingRule(p));
}

// A modelOpts value goes out as written (client.video). One that is not text,
// a number, null or false (a list, an object, true) is no setting (isUnset),
// yet it is still sent, and the catalog cannot say what the provider bills for it.
const sentAsWritten = (v) => v != null && v !== false && typeof v !== "string" && typeof v !== "number";
// A video length goes out as written, or as a length the catalog lists
// (model-settings.mjs). The catalog prices a positive
// number or plain decimal text ("5", "7.5") that a number can hold. Other text
// ("5s", "-5", "0:0", "1e-9", "null", 400 digits) may be refused, read as another
// length, or billed at the provider's default length, unless it is the
// catalog's own spelling of a length (Luma and Veo 2 list "5s"; see
// videoRequestFields).
const plainSeconds = (v) => typeof v === "number" ? Number.isFinite(v) && v > 0
  : typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v.trim()) && Number.isFinite(Number(v));

// The lengths that a model makes: those of its duration select, else the ones in the pricing
// block (MiniMax Hailuo 2.3 Pro makes 5 s clips and has no duration parameter).
function listedLengths(pricing, param) {
  const seconds = (list) => (Array.isArray(list) ? list : []).map((o) => _num(o && typeof o === "object" ? o.value : o)).filter((s) => s > 0);
  const own = seconds(param?.options);
  return own.length ? own : seconds(pricing?.supported_durations);
}

// The resolution, duration and frame rate a video request sends: `sent`, the
// keys of model-settings.mjs, else a modelOpts copy, else nothing, and the
// provider bills its default. A shorter length than the parameter's minimum is
// priced at that minimum.
function videoRequestFields(model, f, nodeType, sent, sourceJob) {
  const sp = model.supported_parameters || {}, pricing = model.pricing || {};
  const dims = (sp.parameters && typeof sp.parameters === "object") ? sp.parameters : null;
  const opts = (f.modelOpts && typeof f.modelOpts === "object") ? f.modelOpts : {};
  // The runner's own test (isUnset): a blank, false or zero dim is no dim. A
  // duration of 0 is not sent, so the provider bills its default length; it
  // must not be priced as the shortest length the catalog lists.
  const blank = isUnset;
  const out = { ...f, fps: sent.fps ?? sent.frames_per_second };
  // "720p_9:16": a size can name the resolution. It goes out beside no other one.
  let res = sent.resolution ?? (dims?.size && !dims.resolution ? /^\d+p(?=_)/.exec(sent.size ?? opts.size)?.[0] : null);
  if (res == null && !dims && !blank(f.resolution)) {
    res = f.resolution;
    // Without a parameter list the run's catalog check cannot be mirrored.
    guess("the catalog does not say whether the run sends the resolution");
  } else if (res == null && !blank(opts.resolution)) res = opts.resolution;
  else if (res == null) {
    if (sentAsWritten(opts.resolution)) guess("the run sends a modelOpts resolution that is not text or a number");
    res = !blank(sp.defaults && sp.defaults.resolution) ? sp.defaults.resolution : pricing.default_resolution ?? (pricing.raw && pricing.raw.defaultResolution);
  }
  out.resolution = blank(res) ? undefined : res;
  const dP = dims && (dims.duration || dims.seconds);
  // A video edit or avatar step sends the node's length only to a model that
  // lists a duration parameter (model-settings.mjs). To any other model a modelOpts
  // copy is what goes out, else the provider bills its own length or the
  // input's. The node's figure then stands only as the author's hint of the
  // input's length: still priced, so the editor's estimate follows it, but as
  // a guess (lengthHint; nodeUnitUsd says so).
  const hint = !sourceJob && !dP && (nodeType === "vedit" || nodeType === "lipsync") && !blank(f.duration)
    && untracked(pricing).unit !== "input_video_second" ? f.duration : undefined;
  out.duration = sent.duration ?? sent.seconds;
  // A node length that goes out but is neither a plain number of
  // seconds (plainSeconds) nor a length the duration parameter itself lists or
  // defaults to ("5s" on Luma) is priced as read below, as a guess. A listed
  // choice that names no length ("auto") is a guess too.
  const spelt = (v) => !!dP && [dP.default, ...(Array.isArray(dP.options) ? dP.options : [])]
    .some((o) => o != null && String(o && typeof o === "object" ? o.value : o) === String(v)) && parseFloat(v) > 0 && isFinite(parseFloat(v));
  const readable = (v) => plainSeconds(v) || spelt(v);
  if (!blank(f.duration) && out.duration != null && !readable(out.duration)) guess("the catalog does not say how the provider reads a length that is not a plain number of seconds");
  // No node duration and no parameter default: a modelOpts copy goes out
  // instead (client.video), under the wire name the model lists.
  // It is held to the same rules as a node duration below.
  const optsDur = opts[dims && !dims.duration && dims.seconds ? "seconds" : "duration"];
  if (blank(out.duration) && !blank(optsDur)) {
    out.duration = optsDur;
    if (!readable(optsDur)) guess("the catalog does not say how the provider reads a length that is not a plain number of seconds");
  } else if (blank(out.duration) && sentAsWritten(optsDur)) guess("the run sends a modelOpts length that is not text or a number");
  out.lengthHint = blank(out.duration) && hint !== undefined;
  if (out.lengthHint) out.duration = hint;
  // Still no length: none goes out, and the length rules below do not apply.
  if (blank(out.duration)) out.duration = undefined;
  const lo = dP && _num(dP.min), d = parseFloat(out.duration);
  if (lo != null && isFinite(d) && d < lo) out.duration = lo;
  // A length the duration list does not offer is not known to bill as asked
  // (Kling O1 runs 5 or 10 s and bills the larger of that and the request):
  // the next listed length up is priced, or the requested one above the
  // longest, as a guess.
  const listed = listedLengths(pricing, dP);
  const want = parseFloat(out.duration);
  if (listed.length && isFinite(want) && !listed.includes(want)) {
    const up = listed.filter((s) => s > want);
    if (up.length) out.duration = Math.min(...up);
    guess(`the catalog does not list a ${want}-second clip`);
  }
  // A duration parameter that takes whole seconds (type integer, or a whole
  // step) does not take a fraction: the provider refuses it or bills the
  // started second, so the next step up is priced, as a guess.
  const stated = dP ? _num(dP.step) : null;
  const step = !listed.length && dP ? (stated > 0 ? stated : dP.type === "integer" ? 1 : null) : null;
  if (step != null && Number.isInteger(step) && step >= 1 && isFinite(want) && want > 0) {
    const base = Number.isInteger(lo) ? lo : 0;
    const up = base + Math.ceil((want - base) / step) * step;
    if (up !== want) {
      out.duration = up;
      guess(step === 1 ? `the catalog takes whole seconds, not a ${want}-second clip` : `the catalog takes ${step}-second steps, not a ${want}-second clip`);
    }
  }
  return out;
}

// Source images an Edit sends: image, image2, … (the first may come from an
// input rather than a wire), capped at the model's max_input_images as the
// runner caps them. Inpaint sends its one source; Image sends none.
function imageRefCount(node, model, graph) {
  if (node.type === "inpaint") return 1;
  if (node.type !== "edit") return 0;
  const at = picturesAt(node, model, graph, EDIT_IMG_RE);
  const mi = model.supported_parameters && model.supported_parameters.max_input_images;
  return Math.min(sumOf(at) + (at.has("image") ? 0 : 1), mi > 0 ? mi : 1);
}

// Is the listed price the one for this quality? A model that does not declare a quality says nothing about it.
function isListedQuality(quality, m) {
  const { options = [], default: usual = "high" } = rowOptions(m).quality ?? {}, at = (level) => options.findIndex(({ value }) => value === String(level));
  return at(quality) >= 0 && (!QUALITY_PRICED_RE.test(m.id) || at(quality) <= at(usual));
}

// What one picture step costs with this size.
function imageStepUsd(node, m, graph, size) {
  const { pricing } = m, f = { ...node.fields, size };
  const count = picturesAsked({ type: node.type, fields: f }, m);
  const opts = (f.modelOpts && typeof f.modelOpts === "object") ? f.modelOpts : {}, cost = optionCost(m.id, opts);
  if (cost.more) guess("a setting in modelOpts costs more than the listed price, and no list says how much");
  if (/^gif$/i.test(opts.output_format)) guess("an animation is billed as one sheet of all its pictures, and no list says what that costs");
  if (LORA_PRICED_RE.test(m.id) && videoLoraOn(f)) guess("the run sends a LoRA, and the catalog does not say what it adds");
  // A size or quality in modelOpts is priced only where it selects a variant
  // table; an aspect ratio or a scale is no guess where every size bills alike.
  const all = untracked(pricing) || {}, refs = imageRefCount(node, m, graph), rows = blockTariffs(m);
  let sizesDiffer;
  const sizeMatters = () => sizesDiffer ??= new Set([size, "512x512", "1024x1024", "1536x1024", "1024x1536", "2048x2048", "4096x4096", "auto",
    ...(all.per_image && typeof all.per_image === "object" ? Object.keys(all.per_image) : [])]
    .map((s) => quietly(() => imageUsd(all, s, count, refs, opts)))).size > 1;
  freeFormGuesses(imageModelOpts(f.modelOpts), "modelOpts", {
    handled: new Set(cost.known.filter((k) => k !== "quality" || !QUALITY_PRICED_RE.test(m.id))), sizeRe: IMAGE_SIZE_KEY_RE, media: () => true, lora: () => LORA_PRICED_RE.test(m.id),
    consumed: (k, v) => (typeof v === "string" && Object.keys(all).some((t) => t !== "by_rendering_speed" && imageVariantSelected(all[t], { [k]: v }) === true))
      || (rows && k === "upscale_factor") || (k === "quality" && isListedQuality(v, m)) || (IMAGE_SHAPE_KEY_RE.test(snakeKey(k)) && !sizeMatters()),
  });
  const usd = rows ? blockPrice(m, rows, f, sourceSize(node, graph), guess) : Array.isArray(pricing?.bands) ? bandPrice(m, f, sourceSize(node, graph), guess) : null;
  return usd != null ? usd * count : imageUsd(pricing, size, count, refs, opts, cost);
}

// One node's USD/run from its chosen model + settings. `catItem` is the raw
// catalog entry for node.fields.model (null → unpriceable). `graph` is needed
// only to detect wired reference-image ports (video ref tier).
function nodeUnitUsd(node, catItem, graph, speechPart) {
  const kind = MODEL_KINDS[node.type]; if (!kind) return null;
  const id = pricedModelId(node); if (!id) return null;
  const m = catItem; if (!m) return null;
  const pricing = m.pricing, f = node.fields || {};
  if (kind === "image") {
    const step = { type: node.type, fields: f };
    let sent = imageSettings(step, m);
    // An edit can follow the shape of its picture, which only the run may know.
    if (sent.open) sent = imageSettings(step, m, {}, sourceSize(node, graph));
    const sizes = sent.open?.key === "size" ? sent.open.values : [pricedSize(m, node.type, sent.send.size, () => sourceSize(node, graph), guess)];
    const prices = sizes.map((size) => imageStepUsd(node, m, graph, size)).filter((v) => v != null);
    if (new Set(prices).size > 1) guess("the shape of the picture decides the size, and the sizes have different prices");
    return prices.length ? Math.max(...prices) : null;
  }
  if (kind === "video") {
    const sp = m.supported_parameters || {}, pp = sp.parameters || sp;
    // The job these wires ask for, and the references the run will send with them.
    const { entry, ports, each, jobOpts, counts, hears } = videoRun({ ...node, fields: f }, m, graph);
    if (node.type === "lipsync" && voicePairRow(m)) {
      const key = speakerKey(pp), second = videoPorts(node.type, entry, jobOpts).audio2;
      try {
        // A writer can still switch the number of speakers unless the individual setting is fixed.
        const pending = knownText(node, graph, "modelOpts") === undefined;
        const selected = key && knownText(node, graph, `modelOpts.${key}`);
        if (key && (selected === undefined || (selected === null && pending))) return null;
        if (!hasVoice(node, graph, "audio")) return null;
        if (hasVoice(node, graph, "audio2") ? !second : second?.required && (pending || !savedVoices(jobOpts))) return null;
      } catch { return null; }
    }
    if (pixverseFal(id, jobOpts)) {
      // A malformed Text value cannot be priced. Null uses the field, undefined waits for a writer.
      let text;
      try { text = knownText(node, graph, "prompt"); } catch { return null; }
      const prompt = text === null ? f.prompt : text;
      if (prompt != null && typeof prompt === "object") return null;
      if (falProblem(node.type, jobOpts, ports, prompt)) return null;
    }
    // modelOpts goes out after the step's own settings (client.video). The length
    // under the model's wire name (videoRequestFields), a resolution, an audio
    // switch, a tier and the sample count are priced; see freeFormGuesses for the rest.
    const lp = untracked(pricing) || {};
    const dims0 = (sp.parameters && typeof sp.parameters === "object") ? sp.parameters : null;
    const wiredPort = (port) => ((graph && graph.links) || []).some((l) => l.to && l.to.node === node.id && l.to.port === port);
    // The step's own settings, which go out over a modelOpts copy under the same name.
    const { send } = videoSettings({ type: node.type, fields: f }, m, jobOpts);
    // Keys that never go out as saved: the step's own settings, wired media under their
    // own names or the model's key (videoSentKeys), and the background image or keyframes a
    // video edit drops where its entry does not take them, or replaces with a
    // wired one (nodes.mjs vedit).
    const mediaGone = new Set([...videoSentKeys(node.type, entry, jobOpts, ports), ...ports.flatMap((port) => VIDEO_OWN_MEDIA[port] || []),
      ...(node.type === "vedit" && (!pp.background_image || wiredPort("background")) ? ["background_image"] : []),
      ...(node.type === "vedit" && !(pp.keyframes && pp.keyframes.type === "array") ? ["keyframes"] : [])]);
    const replaced = new Set([...mediaGone, ...Object.keys(send)]);
    const freeForm = (lengthMatters) => freeFormGuesses(f.modelOpts, "modelOpts", {
      model: id, countParam: multiplierParam(lp), lengthMatters, sizeRe: VIDEO_SIZE_KEY_RE,
      handled: new Set([dims0 && !dims0.duration && dims0.seconds ? "seconds" : "duration",
        ...(id === "openjutsu" && node.type === "vedit" ? openJutsuImages : []),
        // LTX bills the verified video duration and size, with no charge per still.
        ...(node.type === "vedit" && id === "lightricks/ltx-2.5/shot-edit" ? ["keyframes"] : []),
        ...(node.type === "vedit" && id === "lightricks/ltx-2.5/upscale" && jobOpts?.mode === "layout-to-render"
          ? ["keyframes", "reference_image_url"] : []),
        ...(billingRule(lp) === FRAME_LIMIT_BILLING ? ["target_resolution"] : []),
        ...(lp.duration_basis === "max_source_output" && lp.reference_photos_free === true ? ["reference_image_urls", "reference_images", "referenceImages"] : [])]),
      media: (k) => !replaced.has(k),
      // The LTX megapixel rate prices lora_url_1..3; a LoRA row on the node is priced already.
      lora: (k) => !videoLoraOn(f) && Object.keys(lp).some((x) => /lora/i.test(x) && !(x === "hdr_or_lora_per_megapixel" && /^lora_url_[123]$/.test(k))),
    });
    if (id === MAGIXX) {
      if (magixxProblem(node.type, entry, jobOpts, each)) return null;
      for (const key of ["reference_images", "reference_videos", "reference_audios", "lastImageUrl"]) replaced.add(key);
      freeForm(jobOpts.mode !== "video-edit");
      return magixxUsd(pricing, node.type, { ...jobOpts, ...send }, each, (port, file) => {
        if (port && graph.links.filter((l) => l.to?.node === node.id && l.to.port === port).length !== 1) return null;
        const source = port ? stepBefore(node, graph, port) : { type: "vupload", fields: { video: file } };
        const { seconds, known } = lengthOf(source, graph, _num);
        return known && seconds > 0 && Number.isFinite(seconds) ? seconds : null;
      });
    }
    const mode = jobOpts?.mode ?? sp.defaults?.mode ?? pp.mode?.default ?? "auto";
    if (pricing?.duration_meter === "requested_whole_seconds" &&
        (pricing.text_to_video_per_duration || pricing.image_to_video_per_duration) &&
        !counts.refs && mode !== "reference-to-video" && (node.type === "tvideo" || node.type === "ivideo") &&
        !hasAuthoredVideoRefs(f.modelOpts)) {
      // A runtime wire can replace the stored duration after a forecast is made.
      if ((graph?.links || []).some(l => l.to?.node === node.id && l.to.port === "duration")) return null;
      const image = node.type === "ivideo";
      if (mode !== "auto" && mode !== (image ? "image-to-video" : "text-to-video")) return null;
      const hasEndFrame = image && (graph?.links || []).some(l => l.to?.node === node.id && l.to.port === "endframe");
      // Both image tables are considered: an end frame bills the first/last-frame one instead.
      const imageRates = image ? pricing.image_to_video_per_duration : null;
      const rates = image
        ? (hasEndFrame && pricing.first_last_frame_per_duration) || imageRates
        : pricing.text_to_video_per_duration;
      // The node-owned duration wins over modelOpts, just as on the wire.
      const seconds = Number(send.duration ?? f.modelOpts?.duration ?? sp.defaults?.duration ?? pricing.default_duration);
      freeForm(true);
      return Number.isInteger(seconds) ? _num(rates?.[seconds]) : null;
    }
    const audioCtx = { params: pp, defaults: sp.defaults || {}, sp };
    const sourceLink = (graph?.links || []).find(l => l.to?.node === node.id && l.to.port === "video");
    const source = sourceLink && (graph.nodes || []).find(n => n.id === sourceLink.from.node);
    // An avatar lasts as long as its voice, a lip-sync model on a clip bills that too, and an edit that is sent no length lasts as long as its clip.
    if (lp.unit === "USD/source_video_second" && node.type !== "vedit") return null;
    const edit = node.type === "vedit";
    const savedClips = savedVideoClips(jobOpts, replaced, edit);
    const inputJob = videoInputJob(lp, jobOpts, edit, counts.refVideos || savedClips, sp);
    const sourceJob = inputJob || (edit && videoSourceJob(lp, jobOpts, id));
    let quoteFields = { ...inputVideoPriceFields(pricing, videoRequestFields(m, f, node.type, send, sourceJob), source, null),
      modelOpts: jobOpts, ...counts, clip: edit, inputJob, sourceJob };
    if (inputJob) {
      if (savedClips && !outputSecondsOnly(inputJob)) return null;
      if (inputJob === "direct_generation") quoteFields.providerMode = directVideoMode(node.type, f.modelOpts, ports);
      const lengths = timedVideoInputs(node, graph, quoteFields, ports);
      if (!lengths) return null;
      Object.assign(quoteFields, lengths);
    } else if (sourceJob) {
      if (sourceJob === "with_video_reference" && !singleReferenceClip(node, graph, jobOpts)) return null;
      const videoInfo = sourceJob === "veed/subtitles" || ltxSource(sourceJob) ? { size: source?.fields } : null;
      const { seconds, known } = lengthOf(source, graph, _num, [], videoInfo);
      if (!(seconds > 0 && Number.isFinite(seconds))) return null;
      if (sourceJob === "prorated" && (!known || !singleReferenceClip(node, graph, jobOpts))) return null;
      if (!known) guess("the length of the source video is uncertain");
      quoteFields.inputVideoSeconds = seconds;
      if (sourceJob === "openjutsu") quoteFields.sourceImage = ports.includes("image");
      if (videoInfo) quoteFields.inputVideoSize = videoInfo.size;
    }
    // New lips for a clip last as long as the shorter of the clip and its sound.
    const dubs = node.type === "vedit" && isSoundJob(jobOpts, entry), clip = dubs && sourceSeconds(node, graph, "video");
    // MagiHuman uses the requested output length. Its optional voice only drives lip sync.
    const selected = id === "davinci-magihuman" && lp.billing === "Selected output duration multiplied by the resolution rate.";
    const bySource = lp.unit === "input_video_second", voiced = (node.type === "lipsync" && !selected) || dubs || /input_audio/.test(lp.unit || "");
    const follows = voiced ? "audio" : !sourceJob && node.type === "vedit" && (bySource || isUnset(quoteFields.duration)) ? "video" : null;
    let input = voiced ? lipsyncAudio(node, graph, "audio", m) : follows && sourceSeconds(node, graph, follows), ownLength = null;
    if (follows === "video" && hears && !bySource) {
      // A clip and a sound for its lips: nothing says which of the two the new video follows.
      const voice = lipsyncAudio(node, graph);
      input = { seconds: Math.max(input.seconds, voice.seconds) || null, known: input.known && Math.ceil(input.seconds) === voice.seconds && voice.known };
    }
    if (voiced) {
      if (node.type === "lipsync") {
        const price = avatarUsd(m, pp, quoteFields, input, send);
        if (price !== undefined) {
          freeForm(false);
          return price;
        }
      }
      let secs = input.known && readsInlineVoice(node.type, m) ? Math.ceil(input.measured) : input.seconds;
      if (dubs) {
        if (clip.seconds > 0 && !(secs <= clip.seconds)) secs = Math.ceil(clip.seconds);
        input = { seconds: secs, known: input.known && clip.known };
      }
      if (dubs || talkKey(entry)) secs ??= EST.clipSeconds;
      if (mediaGone.has("right_audio")) {
        // Two people: the longer voice when they speak together, both when they take turns. The catalog says so in words only.
        guess("the catalog bills two voices by the order they speak in, which it does not give as a price");
        const other = lipsyncAudio(node, graph, "audio2").seconds, inTurn = /^(?:left|right)_/.test(String(jobOpts?.order ?? ""));
        if (secs != null && other != null) secs = inTurn ? secs + other : Math.max(secs, other);
      }
      if (secs != null) {
        if (!quoteFields.lengthHint) ownLength = quoteFields.duration;
        quoteFields = { ...quoteFields, duration: avatarClampSecs(id, secs, pricing), lengthHint: false };
      }
    } else if (input?.seconds != null && !bySource) quoteFields = { ...quoteFields, duration: input.seconds };
    if (!sourceJob && quoteFields.lengthHint) guess("the run does not send this length to the model, which bills its own or the input's length");
    // (A modelOpts duration is merged by videoRequestFields, under the same length rules.)
    const assumed = bySource || sourceJob ? null : assumedClipSeconds(untracked(pricing), quoteFields, sp);
    if (assumed != null) quoteFields = { ...quoteFields, duration: assumed.seconds };
    // Still images the request carries: Image→Video's start frame (wired or an input) and end frame.
    const stills = new Set(node.type === "ivideo" ? ["image"] : []);
    for (const l of graph?.links || []) if (l.to?.node === node.id && (l.to.port === "image" || l.to.port === "endframe")) stills.add(l.to.port);
    const endFrame = stills.has("endframe");
    let u = videoUnitUsd(pricing, quoteFields, audioCtx, node.type, stills.size, endFrame);
    if (u != null && isFinite(u)) {
      // An assumed length is a guess only when the price depends on it (a flat clip price does not).
      const other = assumed != null && quietly(() => videoUnitUsd(untracked(pricing), { ...quoteFields, duration: assumed.shortest }, audioCtx, node.type, stills.size, endFrame));
      if (assumed != null && other !== u) {
        guess(`the catalog does not say how long a clip the provider makes by default, so ${assumed.seconds} s${assumed.listed ? ", the longest it lists," : ""} is priced`);
      }
      // Text/Image→Video sends a length even to a model whose catalog lists no
      // duration parameter and no lengths. The provider may ignore
      // it and bill its own length, so where that changes the price it is a guess.
      const dims = (sp.parameters && typeof sp.parameters === "object") ? sp.parameters : {};
      if ((node.type === "tvideo" || node.type === "ivideo") && assumed == null && !isUnset(quoteFields.duration)
          && !(dims.duration || dims.seconds) && !Array.isArray(untracked(pricing).supported_durations)) {
        // The provider's own length is unknown, so any length that prices differently
        // (its assumed default, or a much longer one) makes this a guess.
        const own = assumedClipSeconds(untracked(pricing), { ...quoteFields, duration: undefined }, sp);
        const at = (secs) => quietly(() => videoUnitUsd(untracked(pricing), { ...quoteFields, duration: secs }, audioCtx, node.type, stills.size, endFrame));
        const longer = Math.max(300, (Number(quoteFields.duration) || 0) * 10);
        if ((own != null && at(own.seconds) !== u) || at(longer) !== u) {
          guess("the catalog lists no duration parameter for this model, so the provider may bill its own length");
        }
      }
      // A recognized source rule has already priced the clip. Other descriptions of input billing are uncertain.
      if (!sourceJob) {
        const said = [lp.notes, lp.note, m.description];
        if ((!dubs && billsInputLength(lp)) || (node.type === "vedit" && said.some((text) => CLIP_BILLING_RE.test(String(text ?? ""))))) guessClipLength();
        const editBilling = String(lp.video_edit_billing ?? "").trim();
        if (node.type === "vedit" && editBilling && !/^generated output seconds$/i.test(editBilling)) {
          guess(`the catalog bills a video edit as "${editBilling}"`);
        }
      }
      // Comparing output lengths must not invent a source clip or change the measured inputs of this job.
      const priceAt = (secs) => quietly(() => videoUnitUsd(untracked(pricing), {
        ...quoteFields, duration: secs, inputVideoSeconds: inputJob ? quoteFields.inputVideoSeconds : secs,
      }, audioCtx, node.type, stills.size, endFrame));
      const made = listedLengths(untracked(pricing), pp.duration || pp.seconds), listed = voiced || !made.length || made.includes(input?.seconds);
      if (follows && !(input.known && listed) && assumed == null && priceAt(Math.max(300, (Number(quoteFields.duration) || 0) * 10)) !== u) {
        guess(input.known ? `the catalog does not list a ${input.seconds}-second clip`
          : `the price follows the length of the ${dubs ? "clip or its sound" : voiced ? "voice" : hears ? "clip or its sound" : "clip"}, which is not known`);
      }
      // A model that is sent a length beside the voice may bill either.
      const own = isUnset(ownLength) ? null : priceAt(ownLength);
      if (own > u) {
        guess("the run sends a length beside a shorter voice, and the catalog does not say which one is billed");
        u = own;
      }
      // A model that is not listed as taking a clip has no price for one.
      const inputs = m.architecture && m.architecture.input_modalities;
      if (node.type === "vedit" && Array.isArray(inputs) && !inputs.includes("video")) guess("the catalog does not list a clip as an input of this model");
    }
    // The length matters where a long clip, or a length another modelOpts key
    // names (read every way it may be, lengthReadings), bills differently or is
    // a length the catalog gives no price for (past a table of clip lengths).
    const opts = f.modelOpts && typeof f.modelOpts === "object" ? f.modelOpts : {};
    const longest = Math.max(300, (Number(quoteFields.duration) || 0) * 10);
    const named = Object.entries(opts).filter(([k]) => isLengthKey(k))
      .flatMap(([, v]) => lengthReadings(v, Math.max(FAR_SECONDS, longest))).filter((d) => d > 0);
    const atLength = (d) => probed(() => videoUnitUsd(untracked(pricing), { ...quoteFields, duration: d }, audioCtx, node.type, stills.size, endFrame));
    const asSent = u != null && isFinite(u) ? atLength(quoteFields.duration) : null;
    freeForm(asSent != null && [longest, ...named].some((d) => {
      const r = atLength(d);
      return r.v !== u || r.why.some((w) => !asSent.why.includes(w));
    }));
    // A quality or an upscale goes out as written. Unless it names a tier the
    // pricing reads, the provider may bill it as another resolution: where that
    // changes the price, the dearer reading is priced, as a guess.
    if (u != null && isFinite(u)) {
      const tierNames = new Set([...rateTables(lp).map(tierOf).filter(Boolean), ...(isFlux3(lp) ? ["full", "draft", "enhance"] : [])]);
      for (const [k, v] of Object.entries(opts)) {
        if (!VIDEO_RES_KEY_RE.test(snakeKey(k)) || (isUnset(v) && !sentAsWritten(v)) || tierNames.has(tierWord(v))) continue;
        const other = quietly(() => videoUnitUsd(untracked(pricing), { ...quoteFields, resolution: v }, audioCtx, node.type, stills.size, endFrame));
        if (other === u) continue;
        guess(`the run sends ${k} from modelOpts, which the provider may bill as another resolution`);
        if (other != null && isFinite(other) && other > u) u = other;
      }
    }
    // generate_sound, with_sound and enable_sound set on are priced with audio
    // (videoAudioOn). A provider whose entry does not list the key may ignore
    // it: where that bills differently, or the catalog cannot price that
    // reading for sure, the dearer figure is a guess. Where the entry lists it,
    // its reading stands unless reading the key as no switch at all bills more;
    // the dearer figure is then a guess too.
    const soundCtx = { ...audioCtx, withoutSoundNames: true };
    const unlisted = Object.keys(opts).some((k) => SOUND_NAME_RE.test(k) && !isSwitch(audioCtx.params[k]));
    if (u != null && isFinite(u) && (unlisted || quietly(() => videoAudioOn(f, soundCtx) !== videoAudioOn(f, audioCtx)))) {
      const { v: other, why } = probed(() => videoUnitUsd(untracked(pricing), quoteFields, soundCtx, node.type, stills.size, endFrame));
      if ((other !== u || (unlisted && why.length)) && (unlisted || !(other < u))) {
        guess("the run sends a sound switch the provider may not read as the model's audio switch");
        if (other != null && isFinite(other) && other > u) u = other;
      }
    }
    if (u != null && isFinite(u)) u *= sampleCount(pricing, m, { ...f.modelOpts, ...send },
      sourceJob === "clip_sound" || sourceJob === "clip_sound_limit");
    // OpenJutsu's primary character/object image is the image port, not a refN.
    // Count only inputs that this runner forwards, not arbitrary stale ref wires.
    if (u != null && sourceJob !== "openjutsu" && pricing?.unit === "per_verified_source_second_plus_image") {
      const imageCount = (graph?.links || []).filter(l => l.to?.node === node.id && l.to.port === "image").length;
      u += imageCount * (_num(pricing.per_image) || 0);
    }
    return (u != null && isFinite(u)) ? u : null;
  }
  if (kind === "model3d") {
    const byArea = megapixelPrice(m, f, () => sourceSize(node, graph), guess);
    if (byArea != null) return byArea;
    const variant = model3dVariantPrice(m, f) ?? model3dInputPrice(m, node, graph) ?? model3dOptionsPrice(m, f);
    const perRun = model3dRunPrice(pricing, variant == null);   // the price of the default variant
    // modelOpts goes out after the step's own settings (nodes.mjs model3d). Media
    // there matters where the variants bill inputs differently, unless the views
    // or the mesh the runner sends replace it.
    const by = (untracked(pricing) || {}).per_run_by_variant;
    const vals = by && typeof by === "object" ? Object.values(by).map(_num).filter((v) => v != null) : [];
    const sends = model3dInputs(m, node, graph);
    // With one price for every input and the run, media cannot change the price.
    const onePrice = new Set([...vals, _num((untracked(pricing) || {}).per_run)].filter((v) => v != null)).size <= 1;
    // The views the runner sends replace every image key, and a mesh it sends replaces model_url.
    const replaced = new Set([...(sends.viewsGo ? [...SINGLE_PICTURE_KEYS, sends.viewKey] : []), ...(sends.meshGoes ? ["model_url"] : [])]);
    freeFormGuesses(f.modelOpts, "modelOpts", {
      model: id,
      media: vals.length && Math.min(...vals) !== Math.max(...vals)
        ? (k) => !replaced.has(k)
        : onePrice ? () => false : null,
    });
    return variant ?? perRun;
  }
  if (node.type === "decide" || node.type === "decide-branch") {
    // input tokens only (twin of the editor's Decide estimate); pick asks twice (in order + reversed)
    const imgs = (graph && Array.isArray(graph.links))
      ? graph.links.filter((l) => l.to && l.to.node === node.id && /^img\d+$/.test(l.to.port)).length : 0;
    const inTok = 120 + Math.round(((f.question || "").length + (f.options || "").length + (f.levels || "").length) / 4) + 250 + imgs * 400;
    const u = chatUnitUsd(pricing, inTok, 0);
    const pick = !(node.type === "decide-branch" || f.branch === true || ["choose", "score", "yesno"].includes(fieldValue(node, "mode")));
    return u == null ? null : u * (pick ? 2 : 1);
  }
  if (node.type === "game") {
    // Measured on finished games: one build and about one repair. How long a model writes and thinks varies a lot.
    guess("a game takes as many tokens and repairs as its model needs");
    const changing = !!String(f.game ?? "").trim() || !!(graph && Array.isArray(graph.links) && graph.links.some((l) => l.to && l.to.node === node.id && l.to.port === "game"));
    const none = String(f.rounds ?? "").trim() !== "" && Number(f.rounds) === 0;
    return chatUnitUsd(pricing, (changing ? 0 : EST.gameIn) + (none ? 0 : EST.gameRepairIn), (changing ? 0 : EST.gameOut) + (none ? 0 : EST.gameRepairOut));
  }
  if (node.type === "skeleton") {
    guess("one Patchling fit varies with the model, the views and the fitting notes");
    const notes = knownText(node, graph, "prompt") ?? f.prompt ?? "";
    return chatUnitUsd(pricing, 1000 + Math.round(String(notes).length / 4), 150);
  }
  if (node.type === "facerig") {
    guess("Face Rig estimates one placement edit with a view of the face.");
    return chatUnitUsd(pricing, EST.craftLookIn, EST.craftLookOut);
  }
  if (node.type === "draw2d" || node.type === "build3d" || node.type === "trainnet" || node.type === "animated") {
    guess(node.type === "animated" ? "Animated estimates one motion edit. A longer plan or a correction can cost more."
      : node.type === "trainnet" ? "the program that makes the examples takes as many tokens as its model needs. The training itself is free"
      : "a drawing or a 3D model takes as many tokens as its model needs");
    const port = node.type === "draw2d" ? "drawing" : node.type === "trainnet" ? "network" : "mesh", changing = node.type === "animated" || !!(graph && Array.isArray(graph.links) && graph.links.some((l) => l.to && l.to.node === node.id && l.to.port === port));
    const asked = String(f.rounds ?? "").trim() === "" ? NaN : Number(f.rounds), looks = asked === 0 && !changing ? 0 : 1;
    // Measured with Gemini 4 Helium: at its own effort it writes about six times as much as at a low one.
    const more = isUnset(f.reasoningEffort) || f.reasoningEffort === CRAFT_EFFORT ? 1 : 6;
    return chatUnitUsd(pricing, (changing ? 0 : EST.craftIn) + looks * EST.craftLookIn, more * ((changing ? 0 : EST.craftOut) + looks * EST.craftLookOut));
  }
  if (node.type === "circuit" || node.type === "case") {
    const saved = knownText(node, graph, "circuit"), changing = node.type === "circuit" && (saved === undefined || !!saved?.trim()), design = changing ? 0 : 1;
    const { effort, rounds: limit } = hardwareSettings(node, graph), rounds = Math.max(changing ? 1 : 0, limit);
    const repairs = Math.min(rounds, 2 - design), looks = 1 + (repairs + design > 1 ? 1 : 0); // one repair (after the change, if it is one), and a comparison before and after it
    const more = isUnset(effort) || effort === CRAFT_EFFORT ? 1 : 6; // as for a 3D model
    const extra = Math.max(0, sumOf(picturesAt(node, catItem, graph, EDIT_IMG_RE)) - 1); // one picture is in the sizes above. A repair of a failed check goes without them
    // Each extra sketch goes with the list, the design or requested change, and every comparison.
    const cost = (repairs, looks) => chatUnitUsd(pricing, EST.circuitPlanIn + design * EST.circuitIn + repairs * EST.circuitRepairIn + looks * EST.circuitLookIn + extra * (2 + looks) * EST.circuitPicture,
      more * (EST.circuitPlanOut + design * EST.circuitOut + repairs * EST.circuitRepairOut + looks * EST.circuitLookOut));
    guess("a circuit and its case take as many tokens and repairs as their model needs. The sizes of a design and a repair come from three trial runs of one model." + (rounds > repairs ? withAllRepairs(rounds, cost(rounds, Math.min(HARDWARE_LOOKS, rounds + design))) : ""));
    return cost(repairs, looks);
  }
  if (node.type === "program") {
    const { effort, rounds } = hardwareSettings(node, graph);
    const more = isUnset(effort) || ["none", "minimal", CRAFT_EFFORT, "medium"].includes(effort) ? 1 : 3;
    const pictures = Math.max(0, sumOf(picturesAt(node, catItem, graph, EDIT_IMG_RE)) - 1) * EST.circuitPicture;
    const cost = (repairs) => chatUnitUsd(pricing, EST.programIn + pictures + repairs * (EST.programRepairIn + pictures), more * (EST.programOut + repairs * EST.programRepairOut));
    guess("a program takes as many tokens as its model needs. The size comes from two trial runs of one model at medium effort, and no repair is in it." + (rounds ? withAllRepairs(rounds, cost(rounds)) : ""));
    return cost(0);
  }
  if (node.type === "motiondirector" || node.type === "artdirector") {
    // The brief of the step and the plan come to about 950 tokens. Like the editor, count a text that only the run can tell as its placeholder.
    const length = (field) => {
      const text = knownText(node, graph, field), held = text === null ? f[field] ?? "" : text ?? `<wired ${field}>`;
      return (typeof held === "string" ? held : JSON.stringify(held)).length;
    };
    return chatUnitUsd(pricing, EST.motionIn + Math.round((length("prompt") + length("plan")) / 4), EST.llmOutTokens);
  }
  if (kind === "chat") {
    if (node.type === "llm" && graph?.links?.some((l) => l.to?.node === node.id && /^(?:audio|video|document)$/.test(l.to.port))) {
      guess("a sound, a clip or a document is billed by its length, which is not known");
    }
    const inTok = Math.max(200, Math.round(((f.system || "").length + (f.prompt || "").length) / 4) + 200);
    // An explicit maxTokens cap prices the output at the cap (D1 ruling);
    // absent, the default estimate applies — twin of nanoodle-py estimate.py.
    // A blank or zero cap is not sent (chatOpts), so it is no cap here either.
    const outTok = !isUnset(f.maxTokens) && Number.isFinite(+f.maxTokens) ? Math.trunc(+f.maxTokens) : EST.llmOutTokens;
    // A cap below one token ("0.5", "-5") still goes out, but no provider bills it
    // as a cap: it refuses the request or ignores the cap. Such a node is unpriced,
    // as a negative figure always is, never priced below its input.
    if (outTok < 1) return null;
    return chatUnitUsd(pricing, inTok, outTok);
  }
  if (kind === "audio") {
    if (node.type === "transcribe" || node.type === "cleanvoice") {
      // The provider bills the recording, whose length only the step before may state.
      const { seconds, known, count = 1 } = node.type === "transcribe" ? recordingParts(node, m, graph) : sourceSeconds(node, graph, "audio", "video");
      if (!count) return null;
      // Only explicit transcription rules turn a per-minute rate into a
      // per-second quote. The final charge still comes from the response.
      const stt = node.type === "transcribe" && pricing;
      const whole = stt && (pricing.reservation === "ceil(verified_input_audio_seconds)" ||
        (pricing.rounding === "ceil" && pricing.billing_increment_seconds === 1));
      const timed = whole || (stt && pricing.rounding === "proportional");
      const rate = timed ? _num(pricing.per_second) ?? (_num(pricing.per_minute) ?? NaN) / 60 : null;
      const price = (duration) => {
        if (!Number.isFinite(rate)) return audioUnitUsd(pricing, undefined, duration, duration != null);
        const length = duration ?? EST.audioSeconds;
        const billed = Math.min(_num(pricing.maximum_billable_seconds) ?? Infinity,
          Math.max(_num(pricing.minimum_billable_seconds) ?? 0, whole ? Math.ceil(length) : length));
        return Math.max(rate * billed, _num(pricing.minimum) ?? 0);
      };
      const u = price(seconds == null ? null : seconds / count);
      if (whole && count > 1) guess("each part is billed separately and the cuts can move");
      if (!known && quietly(() => price(FAR_SECONDS)) !== u) guess("the price follows the length of the recording, which is not known");
      return (u != null && isFinite(u)) ? count * u * sampleCount(pricing, m, null) : null;
    }
    if (node.type === "splitsong" || node.type === "videosound") {
      const isSong = node.type === "splitsong", { seconds, known } = sourceSeconds(node, graph, isSong ? "audio" : "video");
      const billed = isSong ? songSeconds(seconds ?? EST.songSeconds) : videoSoundSeconds(seconds ?? EST.clipSeconds);
      if (!known) guess("the price follows the length of what is wired, which is not known");
      return audioUnitUsd(pricing, undefined, billed, true);
    }
    let chars = (f.prompt || "").length || EST.ttsChars, pricedInput = false, unknownSpeech = false, extraJson = f.extraJson;
    const byByte = node.type === "tts" && utf8Speech(m);
    if (node.type === "tts") {
      // Price each request once. Re-reading the original input here would
      // split a long override all over again for each of its parts.
      const speech = speechPart ?? spokenTexts(node, m, graph);
      if (speech.note) return null;
      if (speech.texts.length > 1) {
        const each = speech.texts.map((part) => nodeUnitUsd(node, m, graph, { ...speech, texts: [part] }));
        return each.includes(null) ? null : each.reduce((sum, usd) => sum + usd, 0);
      }
      pricedInput = !!speech.override;
      unknownSpeech = speech.unknown;
      extraJson = speech.extraJson;
      chars = speech.measured ?? (speechLength(speech.texts[0] || "", m) || EST.ttsChars);
    }
    // extraJson goes out last, over the step's own settings (audioParams), and the
    // runner then drops every song-count key from a Music or Remix request.
    let own = {}, sent = null;
    const sp = m.supported_parameters, raw = untracked(pricing) || {};
    if (node.type === "music" || node.type === "tts" || node.type === "remix") {
      // The plain pricing: asking whether the model bills per second does not price that
      // rate, so a per_second rate the pricing does not use stays a guess (pricedNode).
      own = audioSettings({ type: node.type, fields: f }, { ...m, pricing: raw }).send;
      try { sent = extraParams({ extraJson }); } catch { sent = null; }   // the run refuses it
      if (node.type !== "tts") {
        const kept = (params) => params && Object.fromEntries(Object.entries(params).filter(([k]) => !SONG_COUNT_RE.test(k)));
        own = kept(own);
        sent = kept(sent);
      }
    }
    const longer = Math.max(EST.audioSeconds * 10, _num((sp || {}).max_duration) ?? 0);
    let lengthMatters = false;
    let u = null;
    // The length the request carries: extraJson's, else the step's own.
    const ownLength = own.duration ?? null;
    const fromExtra = !!sent && typeof sent === "object" && Object.hasOwn(sent, "duration");
    const out = fromExtra ? sent.duration : ownLength;
    // With no length sent the provider makes its own default length. Where the
    // catalog states it, that is priced; else EST.audioSeconds (null here), as a
    // guess wherever the price depends on the length (the twin of
    // assumedClipSeconds for video).
    // A sound for a video ends with it, and has a default and a least length of its own.
    const clip = scoredClip(node, m, graph), videoKey = node.type === "music" && musicFileKey(m, "video");
    // Nobody measures a video that only extraJson names.
    const film = clip ? lengthOf(clip, graph) : videoKey && filledText(sent?.[videoKey]) ? { seconds: null, known: false } : null;
    // A sent length is billed within the catalog's min/max_duration.
    const ranged = !!sp && sp.min_duration != null && sp.max_duration != null;
    const lo = ranged ? _num(sp.min_duration) : null, hi = ranged ? _num(sp.max_duration) : null;
    // A duration control can declare the default even when pricing omits it.
    // An automatic duration is chosen from the prompt and has no such default.
    const duration = sp?.duration, nested = _num(duration?.default);
    const hasDefault = sp?.duration_seconds?.automatic_when_omitted !== true && nested > 0
      && nested >= (_num(duration?.min) ?? lo ?? 0) && nested <= (_num(duration?.max) ?? hi ?? Infinity);
    const stated = _num((film && (sp.default_video_duration ?? sp.default_text_duration)) ?? raw.default_duration)
      ?? _num(sp?.default_duration) ?? (hasDefault ? nested : null);
    const dflt = stated > 0 ? stated : null;
    const billed = (d) => {
      const s = typeof d === "number" && isFinite(d) ? Math.min(hi ?? d, Math.max(lo ?? d, d)) : NaN, asked = s > 0 ? s : dflt;
      return film && asked != null ? Math.max(leastForVideo(m), film.known ? Math.min(asked, film.seconds) : asked) : asked;
    };
    // The length matters where any two lengths in play bill differently: a
    // short and a long clip, the catalog's default, the estimate's own (null,
    // EST.audioSeconds), the step's length, and every length the request
    // sends, under any name, read every way it may be (lengthReadings). A
    // minimum charge or a long billing interval can make the price flat over
    // a short window and still change at the default or past the long clip.
    const far = Math.max(FAR_SECONDS, longer * 10);
    const inPlay = [1, longer, null, dflt, ownLength, ...(out == null ? [] : lengthReadings(out, far)),
      ...(sent && typeof sent === "object" ? Object.entries(sent).filter(([k]) => isLengthKey(k)).flatMap(([, v]) => lengthReadings(v, far)) : [])];
    lengthMatters = new Set([...inPlay, ...inPlay.map(billed)].map((s) => quietly(() => audioUnitUsd(raw, chars, s, true, byByte)))).size > 1;
    // Where the catalog cannot say which length is billed, every length the
    // provider may bill is priced, and the dearest is the guess.
    const lengths = [billed(out)];
    if (typeof out === "number" && out < 0) {
      // A negative length still goes out; the provider may refuse it or bill its default.
      guess("the run sends a negative length, which the catalog does not price");
      lengths.push(dflt);
    }
    if (out != null && typeof out !== "number") {
      // extraJson text or a list goes out as written; it may be read as a length
      // (text by its leading number) or ignored. The far reading is not priced.
      if (lengthMatters) guess("the run sends a length from extraJson that is not a number, which the catalog does not price");
      lengths.push(...lengthReadings(out, NaN).filter((s) => !Number.isNaN(s)).map(billed), dflt);
    }
    if (out != null && !ranged && lengthMatters) {
      guess("the catalog lists no length for this model, so the provider may bill its own");
      lengths.push(dflt);
    }
    if (fromExtra && out !== ownLength && lengthMatters) {
      guess("extraJson sets the length the run sends, in place of the step's own");
      lengths.push(billed(ownLength));
    }
    for (const s of new Set(lengths)) {
      const v = audioUnitUsd(pricing, chars, s, true, byByte);
      if (v != null && isFinite(v) && (u == null || v > u)) u = v;
    }
    if (dflt == null && lengths.includes(null) && u != null && lengthMatters) {
      guess(out == null
        ? `the run sends no length and the catalog does not say how long the provider makes it by default, so ${EST.audioSeconds} s is priced`
        : `the catalog does not say how long the provider makes it by default, so ${EST.audioSeconds} s is priced`);
    }
    if (film && !film.known && quietly(() => audioUnitUsd(raw, chars, leastForVideo(m), true, byByte)) !== u) guess("the sound ends with the video, and its length is not known");
    const textMatters = quietly(() => audioUnitUsd(raw, chars, null, false, byByte)) !== quietly(() => audioUnitUsd(raw, (chars || 0) * 10 + 1000, null, false, byByte));
    if (unknownSpeech && textMatters) guess(`the length of the spoken text is not known, so ${EST.ttsChars} units are priced`);
    // Music models that take the text as prompt, or as style, never get an
    // input (nor, taking style, a prompt): the client deletes those keys
    // before sending (client.audio), so they cannot change the price.
    const dropped = AUDIO_PROMPT_MODEL_RE.test(id) ? ["input"] : AUDIO_STYLE_MODEL_RE.test(id) ? ["input", "prompt"] : [];
    freeFormGuesses(sent, "extraJson", {
      model: id, countParam: multiplierParam(raw), handled: new Set(["duration", ...dropped, ...(pricedInput ? ["input"] : [])]), lengthMatters,
      textMatters,
    });
    // One track — the sent song count is clamped to 1 at run — but per-sample models bill each sample.
    // With the count dropped, the provider bills its own default, which some catalogs do not name.
    return (u != null && isFinite(u)) ? u * sampleCount(pricing, m, { ...own, ...sent }) : null;
  }
  return null;
}

// Catalog fields that never add to a price: defaults and option lists the
// request picks from, cached-input discounts, promotions, refundable holds,
// price caps, and the limits a multiplier is clamped to.
const INERT_FIELD_RE = /^(?:default|supported|cache|cached_)|^(?:promotion|rounding|reservation(?:_usd)?|maximum|max|included_reference_images|multiplier_(?:min|max)|pixels_per_megapixel|upscale_factor)$/;
// Words that make a field a price: rates, fees, surcharges, multipliers,
// minimum charges and extra billed units. Other fields naming a duration, a
// limit or a count (NOT_A_PRICE_RE) describe the request, not its price.
const PRICE_WORD_RE = /price|per_|cost|rate|fee|surcharge|multiplier|^minimum$|^minimum_(?:price|charge|billable|per|request_duration|duration)|extra|usd|tariff/i;
const priceLike = (v) => (typeof v === "number" ? v > 0
  : v && typeof v === "object" ? Object.entries(v).some(([k, x]) => !NOT_A_PRICE_RE.test(k) && priceLike(x)) : false);
const isPriceField = (k, v) => !INERT_FIELD_RE.test(k) && (PRICE_WORD_RE.test(k) || !NOT_A_PRICE_RE.test(k)) && priceLike(v);

/** A pricing object that records which fields are read, so unread ones can be found. */
const TRACKED = new WeakMap();   // proxy → the catalog's own pricing object
function trackReads(pricing, read) {
  if (!pricing || typeof pricing !== "object") return pricing;
  const proxy = new Proxy(pricing, { get(t, k, r) { if (typeof k === "string") read.add(k); return Reflect.get(t, k, r); } });
  TRACKED.set(proxy, pricing);
  return proxy;
}
// Capability probes look at fields without pricing them, so they get the untracked object.
const untracked = (pricing) => (pricing && TRACKED.get(pricing)) || pricing;

// Whether a price field can apply to this node's request (see videoFieldApplies).
function fieldApplies(node, model, graph) {
  const kind = MODEL_KINDS[node.type], f = node.fields || {};
  const links = (graph && Array.isArray(graph.links)) ? graph.links : [];
  const wired = (re) => links.some((l) => l.to && l.to.node === node.id && re.test(l.to.port));
  const opts = (f.modelOpts && typeof f.modelOpts === "object") ? f.modelOpts : {};
  const optsMention = (re) => Object.keys(opts).some((k) => re.test(k) && opts[k] !== false && opts[k] !== "" && opts[k] != null);
  if (kind === "video") {
    const sp = model.supported_parameters || {};
    const { jobOpts, counts } = videoRun(node, model, graph);
    const refOn = counts.refs > 0 || counts.refVideos > 0 || /reference/i.test(String(jobOpts?.mode || ""));
    const audioCtx = { params: sp.parameters || sp, defaults: sp.defaults || {} };
    const task = videoTask(node.type, refOn), p = model.pricing || {};
    const endFrame = node.type === "ivideo" && wired(/^endframe$/);
    const req = { nodeType: node.type, refOn, ...counts, job: videoJob(jobOpts),
      audioOn: videoAudioOn(f, audioCtx), loraOn: videoLoraOn(f), task,
      endFrame, transition: endFrame && p.transition_base_price_per_second != null,
      ownModeTable: !!modeRates(p, task) };
    // A sound switch the entry does not list may be ignored (nodeUnitUsd): fields for either audio reading apply.
    const unlisted = Object.keys(opts).some((k) => SOUND_NAME_RE.test(k) && !isSwitch(audioCtx.params[k]));
    const plainOn = unlisted ? quietly(() => videoAudioOn(f, { ...audioCtx, withoutSoundNames: true })) : req.audioOn;
    return (k) => videoFieldApplies(k, req) || (plainOn !== req.audioOn && videoFieldApplies(k, { ...req, audioOn: plainOn }));
  }
  if (kind === "image") {
    const p = model.pricing || {};
    const usageBilled = /usage/i.test(String(p.billing || "")), versions = rowOptions(model).version?.options ?? [];
    // A variant table applies only to a request whose modelOpts selects it. A
    // LoRA price applies when modelOpts or the node's LoRA rows (loraParams) send one.
    return (k) => (versions.some(({ value }) => value === k) ? k === String(opts.version) : imageVariantSelected(p[k], opts)) ?? (/reference/i.test(k) ? node.type !== "image"
      : /lora/i.test(k) ? optsMention(/lora/i) || videoLoraOn(f)
      : /web_search/i.test(k) ? optsMention(/search/i)
      // Usage-billed models explain their per-image estimate with token rates.
      : /token|estimate_/i.test(k) ? !usageBilled
      : true);
  }
  if (kind === "audio") {
    const p = model.pricing || {};
    // per_minute beside per_second is the same rate in other units; keyterms are never sent.
    return (k) => /keyterms/i.test(k) ? false : k === "per_minute" ? p.per_second == null : true;
  }
  if (kind === "model3d") return (k) => /pbr/i.test(k) ? optsMention(/pbr/i) : true;
  if (kind === "chat" || kind === "decision") {
    return (k) => /video/i.test(k) ? wired(/^video$/) : /audio/i.test(k) ? wired(/^audio$/) : true;
  }
  return () => true;
}

// A promotion's standard rate is what the catalog's rate returns to; the
// catalog's own rate is what a run is billed now.
const promoReference = (p, k) => k === "standard_per_second" && p.promotion != null;

/** Price one node and say whether it is a guess (see the note at the top of this file). */
function pricedNode(node, model, graph) {
  if (MODEL_KINDS[node.type] === "video" && incompatibleVideoInput(node.type, model)) return { usd: null, guesses: [] };
  // Inspect a saved clip-only mode before selecting the talking-avatar job.
  if (node.type === "lipsync" && videoLostMode(node.type, videoEntry({ video: [model] }, model.id), modelOpts(node))) return { usd: null, guesses: [] };
  const read = new Set();
  let openShots = false;
  if (MODEL_KINDS[node.type] === "video") ({ node, model, openShots } = videoJobOf(node, model, graph));
  const quote = MODEL_KINDS[node.type] === "video" && extensionQuote(model);
  if (quote) model = { ...model, pricing: quote };
  if (!takesLora(node, model)) node = { ...node, fields: { ...node.fields, loras: [] } };
  const { v: usd, why } = probed(() => {
    if (quote) guess("the catalog lists only a minimum charge, so this estimate uses an earlier extension quote");
    let usd = nodeUnitUsd(node, { ...model, pricing: trackReads(model.pricing, read) }, graph);
    const isOpen = graph.links?.some(({ from, to }) => to?.node === node.id && from?.port === "images" && graph.listLengths.get(from.node) === 0);
    const single = isOpen ? quietly(() => nodeUnitUsd(node, model, { ...graph, uncounted: 1 })) : usd;
    if (single !== usd) {
      guess("only the run can tell how many pictures a step before this one hands on");
      usd = Math.max(usd, single);
    }
    if (openShots) guess("shots with durations of their own set the length of the clip, and nothing says yet what they are");
    const p = model.pricing;
    if (usd != null && isFinite(usd) && p && typeof p === "object") {
      const applies = fieldApplies(node, model, graph);
      for (const k of Object.keys(p)) {
        if (!read.has(k) && !promoReference(p, k) && isPriceField(k, p[k]) && applies(k)) guess(`the catalog's ${k} is not part of this estimate`);
      }
      // A usage-billed model's per-image estimate leaves out what references add.
      if (MODEL_KINDS[node.type] === "image" && node.type !== "image" && /usage/i.test(String(p.billing || ""))) {
        guess("the model bills actual usage, and the reference images add to it");
      }
    }
    return usd;
  });
  return { usd, guesses: why };
}

// The runner reads the first catalog entry with a model's id (catalog.mjs
// catItem), and so does the estimate. Where the catalog lists the id again with
// another entry, which one the provider bills by is not known: each is priced,
// and the dearest is a guess.
function entryKey(e) {
  try { return JSON.stringify(e); } catch { return e; }
}
function priceEntries(node, entries, graph) {
  const first = pricedNode(node, entries[0], graph);
  const seen = new Set([entryKey(entries[0])]);
  const others = entries.slice(1).filter((e) => {
    const k = entryKey(e);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (!others.length) return first;
  const priced = [first, ...others.map((e) => pricedNode(node, e, graph))].filter((r) => r.usd != null && isFinite(r.usd) && r.usd >= 0);
  const top = priced.length ? priced.reduce((a, b) => (b.usd > a.usd ? b : a)) : first;
  return { usd: top.usd, guesses: [...new Set([...top.guesses, "the catalog lists this model more than once, with different entries"])] };
}
// Steps whose runner looks up what can change the price in the catalog (nodes.mjs). Where it finds
// no entry, or another one, the run's catalog checks (a length, a resolution, a
// reference or image limit) do not follow the entry priced here.
const CHECKED_BY_CATALOG = new Set(["image", "edit", "model3d", "tvideo", "ivideo", "vedit", "lipsync", "music", "tts", "remix"]);
// A wire into a setting replaces it at run time (workflow.mjs), so the value
// saved on the node, which is what the estimate reads, may not be what goes
// out. These are the settings the pricing reads. The prompt and the other text
// a chat or decision model reads are left out: their length is a forecast
// either way.
const PRICED_SETTINGS = new Set(["model", "duration", "resolution", "aspect", "fps", "num_samples", "size", "variations", "maxTokens",
  "modelOpts", "extraJson", "loras", "loraUrl", "loraStrength", "mode", "branch", "inputVideoSeconds"]);
function wiredSetting(node, graph) {
  return ((graph && graph.links) || []).some((l) => l.to && l.to.node === node.id && (PRICED_SETTINGS.has(l.to.port) || optionKey(l.to.port))
    && isFieldWire(node, { from: {}, ...l }, graph.nodes.find((n) => n.id === l.from?.node)));
}

// Free-form settings (modelOpts, extraJson) go out as written, and no list of
// key names can say which of them a provider bills by. So strict mode prices no
// step that sends them, on any node type, whatever the keys. Whether a field is
// empty is judged from its value alone: null, undefined, false, "", an object
// with no own key or a list with no item; extraJson text is also empty when it
// is blank or parses to {}. modelOpts text other than "" is not empty: it
// sends nothing, but strict mode does not vouch for a graph that holds it.
const FREE_FORM_GUESS = "the step sends free-form settings (modelOpts or extraJson), which strict mode does not price";
function emptyFreeForm(v, json) {
  if (v == null || v === false || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Reflect.ownKeys(v).length === 0;
  if (!json || typeof v !== "string") return false;
  if (v.trim() === "") return true;
  try {
    const o = JSON.parse(v);
    return !!o && typeof o === "object" && !Array.isArray(o) && Reflect.ownKeys(o).length === 0;
  } catch { return false; }
}
function sendsFreeForm(node) {
  const f = (node && node.fields) || {};
  return !emptyFreeForm(f.modelOpts, false) || !emptyFreeForm(f.extraJson, true);
}

/**
 * Forecast a graph's per-run cost from the public catalog.
 *
 * @param {{nodes:Array, links?:Array}} graph  a materialized graph (Workflow#graph)
 * @param {{chat?:Array, decision?:Array, image?:Array, video?:Array, audio?:Array, model3d?:Array}} catalogs
 *        raw catalog arrays (as /api/v1/*-models return them, `.data`), indexed here by model id
 * @param {{strict?: boolean}} [opts]  strict: a guessed node is not priced; it counts
 *        as unpriced and adds nothing to usd (for servers that charge strangers).
 *        Strict also takes as a guess a node whose modelOpts or extraJson is
 *        not empty (see sendsFreeForm)
 * @returns {{usd:number, exact:boolean, priced:number, unpriced:number, guessed:number, items:Array}}
 *          usd = sum over priced billable nodes; exact = every priced node has a fixed
 *          catalog price (image, or a 3D model with one price); priced/unpriced =
 *          billable node counts, unpriced>0 ⇒ usd is a lower bound; guessed = billable
 *          nodes whose price is a guess (in strict mode they are also unpriced);
 *          items = one line per billable node, in graph order:
 *          { nodeId, type, kind, model, usd, exact, basis: "catalog"|"guess"|null, guesses?, requests?, requestsAtMost?, note? }
 *          (usd and basis are null when the node could not be priced).
 */
export function estimateGraphCost(graph, catalogs = {}, opts = {}) {
  const strict = !!(opts && opts.strict);
  // A missing catalog or a wired plan must never turn an invalid target into a quote for Animate 2D.
  if (Array.isArray(graph?.nodes)) {
    for (const n of graph.nodes) {
      if (n?.type === "motiondirector") directorTarget(n.fields?.target, n.id);
      if (n?.type === "artdirector") designTarget(n.fields?.target, n.id);
    }
  }
  // The texts on wires into settings are the saved ones. The run can be given others, so such a step stays a guess.
  const nodes = (graph && Array.isArray(graph.nodes)) ? withKnownSettings(graph, catalogs, forecastSelectors) : [];
  const byKind = {};
  for (const kind of ["chat", "decision", "image", "video", "audio", "model3d"]) {
    const arr = Array.isArray(catalogs[kind]) ? catalogs[kind] : [];
    const map = new Map();
    for (const m of arr) {
      if (!m || m.id == null) continue;
      const list = map.get(String(m.id));
      if (list) list.push(m); else map.set(String(m.id), [m]);
    }
    byKind[kind] = map;
  }
  // A step can send another length than the one saved in it. The steps after it get a clip of that length.
  const ofKnownLength = new Set();
  const made = { ...graph, ofKnownLength, nodes: nodes.map((n) => {
    if (isUnset(n.fields?.duration)) return n;
    const kind = MODEL_KINDS[n.type], settings = { video: videoSettings, audio: audioSettings }[kind];
    const row = settings && byKind[kind].get(pricedModelId(n))?.[0];
    const { node, model, openShots } = row && kind === "video" ? videoJobOf(n, row, graph) : { node: n, model: row };
    const { send } = row ? settings(node, model) : { send: {} }, duration = send.duration ?? send.seconds;
    if (!openShots && keepsLength(n, row, duration, graph)) ofKnownLength.add(n.id);
    return duration == null ? n : { ...n, fields: { ...n.fields, duration } };
  }) };
  // How many pictures come out of `images`, 0 where only the run can tell. The most that a step can make are priced then.
  const listed = new Set((graph?.links ?? []).filter((l) => l?.from?.port === "images").map((l) => l.from.node));
  made.listLengths = new Map(nodes.filter((n) => listed.has(n.id)).map((node) => {
    const pending = new Set(graph.links.filter((l) => l?.to?.node === node.id).map((l) => l.to.port));
    return [node.id, MODEL_KINDS[node.type] === "image" ? picturesPlanned({ node, pending }, catalogs) : 0];
  }));
  made.uncounted = MAX_PICTURES;
  let usd = 0, priced = 0, unpriced = 0, guessed = 0, exact = true;
  const items = [];
  for (const saved of nodes) {
    const kind = MODEL_KINDS[saved.type]; if (!kind) continue;   // free/local node
    const id = pricedModelId(saved);
    const entries = id ? byKind[kind].get(String(id)) : null;
    const m = entries ? entries[0] : null;
    const n = m && kind === "model3d" ? { ...saved, fields: { ...saved.fields, modelOpts: settingsInUse(modelOpts(saved), { catalog: catalogs, model: id }).settings } } : saved;
    const r = m ? priceEntries(n, entries, made) : { usd: null, guesses: [] };
    if (m && CHECKED_BY_CATALOG.has(n.type) && catItem(catalogs, kind, id) !== m) {
      r.guesses = [...r.guesses, "the run's catalog checks find another entry for this model, or none"];
    }
    if (m && wiredSetting(n, graph)) r.guesses = [...r.guesses, "a wire sets this step's settings at run time, which the estimate does not know"];
    // Strict mode only: free-form settings may hold any key a provider bills by.
    if (strict && sendsFreeForm(saved)) r.guesses = [...r.guesses, FREE_FORM_GUESS];
    const u = r.usd;
    const item = { nodeId: n.id, type: n.type, kind, model: id || null, usd: null, exact: false, basis: null };
    if (m) Object.assign(item, partsNote(n, m, made));
    items.push(item);
    // A negative figure (a negative maxTokens, say) is not a price: never subtract it.
    if (u == null || !isFinite(u) || u < 0) { unpriced++; continue; }
    if (r.guesses.length) {
      item.basis = "guess";
      item.guesses = r.guesses;
      guessed++;
      if (strict) { unpriced++; continue; }
    } else item.basis = "catalog";
    // A guess is never exact. Otherwise an image has a fixed price unless the
    // model bills actual usage, and a 3D model when its variants cost the same
    // or the request names one.
    let nodeExact = false;
    if (item.basis === "catalog") {
      if (kind === "model3d") {
        const by = m.pricing && m.pricing.per_run_by_variant;
        const vals = by && typeof by === "object" ? Object.values(by).map(_num).filter((v) => v != null) : [];
        nodeExact = !(vals.length && Math.min(...vals) !== Math.max(...vals) && model3dVariantPrice(m, n.fields) == null);
      } else if (kind === "image") nodeExact = !/usage/i.test(String((m.pricing || {}).billing || ""));
    }
    item.usd = u;
    item.exact = nodeExact;
    usd += u; priced++;
    if (!nodeExact) exact = false;
  }
  return { usd, exact, priced, unpriced, guessed, items };
}
