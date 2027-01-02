/**
 * The extra inputs of a video step.
 *
 * A video model can take more than the picture or clip its step always sends: an end frame, reference
 * pictures, clips and sounds, a sound for the lips, a second voice, named people. Its catalog entry says
 * which ones and under what name, and often which job it does with them. The same rules decide what a run
 * sends, what it refuses before paying and what the estimate counts.
 *
 * Twin of the website's scripts/lib/video-reference.js: the functions keep its names and results.
 */
import { catItem, inputMods, pricingAdvertisesRefs } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { KEYFRAME_PORT_RE, MIDDLE_PORT_RE, REF_AUDIO_PORT_RE, REF_PORT_RE, REF_VIDEO_PORT_RE, NODE_TYPES, isInputPort, portIdx } from "./graph.mjs";
import { keyframeSetting } from "./io-specs.mjs";
import { MAGIXX, MAGIXX_BAD_JOB, magixxMode, magixxOptions, magixxProblem } from "./magixx.mjs";
import { isDataUrl, MEDIA_INLINE_MAX, requestTooLarge } from "./media.mjs";
import { checkPortCap } from "./model-needs.mjs";
import { falOptions, falProblem, pixverseFal } from "./pixverse.mjs";
import { checkShots, insteadOfPrompt, jsonList, makesClip, shotsSecs } from "./shot-list.mjs";
import { leastSound } from "./sound-files.mjs";
import { isAlias, isLayoutJob, isOtherTalk, isSet, isSoundJob, modeOf, optionValues, paramsOf, savedVoices, showWhenOK, soundJobOpts, speakerKey, talkKey, withNamedSwitch } from "./video-jobs.mjs";

/** The names under which entries list their references, by the word a port starts with. */
export const REF_KEYS = {
  ref: ["reference_images", "reference_image_urls", "referenceImages"],
  refvideo: ["reference_videos", "reference_video_urls", "referenceVideos"],
  refaudio: ["reference_audios", "reference_audio_urls", "reference_audio", "referenceAudios"],
};
/** Settings that take a list as JSON text: shots, saved elements, pictures at set moments. */
export const JSON_PORTS = ["multi_prompt", "element_list", "keyframes"];
/** Ports with the name of their setting. */
const PLAIN_PORTS = ["presenter_image", "presenter_audio", "guest_image", "guest_audio", "background_music"];
/** Ports whose value a step sends itself, whatever the model. The others come and go with it. */
const OWN_PORTS = { tvideo: [], ivideo: ["image"], vedit: ["video", "image", "background"], lipsync: ["image", "audio"] };
/** Models that take an end frame although their entry does not say so. */
const LAST_FRAME_FAMILIES = /^(minimax-h3|minimax\/h3-max|minimax\/h3-max-turbo|alibaba\/wan-3\.0-prime|alibaba\/wan-3\.0\/image-to-video|google\/gemini-omni-flash\/v1\.1|google\/gemini-omni-flash\/v1\.2)$/i;

const isListPort = (port) => REF_PORT_RE.test(port) || REF_VIDEO_PORT_RE.test(port) || REF_AUDIO_PORT_RE.test(port);
/** One of several ports of its kind, whose files go out as one list. */
const isNumbered = (port) => isListPort(port) || KEYFRAME_PORT_RE.test(port) || MIDDLE_PORT_RE.test(port);
const portWord = (port) => (isNumbered(port) ? port.replace(/\d+$/, "") : port);
const isVideoExtraPort = (type, port) => !!OWN_PORTS[type] && !OWN_PORTS[type].includes(port) && isInputPort({ type }, port);

/** What an extra port takes: image, video, audio or text. */
function videoPortType(port) {
  if (JSON_PORTS.includes(port)) return "text";
  return REF_VIDEO_PORT_RE.test(port) ? "video" : /audio|music/.test(port) ? "audio" : "image";
}

/** The port in words, as the editor shows it. */
export function portName(port) {
  const names = {
    image: "character", endframe: "end frame", refvideo: "ref video", refaudio: "ref audio", audio2: "right voice",
    middle: "middle picture", look: "look picture", background_music: "background music",
    multi_prompt: "shots (JSON)", element_list: "elements (JSON)", keyframes: "keyframes (JSON)",
    presenter_image: "presenter", presenter_audio: "presenter’s voice", guest_image: "guest", guest_audio: "guest’s voice",
  };
  const word = portWord(port), slot = port.slice(word.length);
  return (names[word] ?? word) + (slot && ` ${slot}`);
}

/**
 * A catalog row as the functions here read it. A model without a row has only its id: it gets every wire
 * under its usual name, because the wires were made for it on purpose.
 */
export function videoEntry(catalog, model) {
  const row = catItem(catalog, "video", model);
  if (!row) return { id: model };
  const can = row.capabilities || {}, mods = inputMods(row);
  return {
    id: row.id, name: row.name || row.id, params: paramsOf(row), defaults: row.supported_parameters?.defaults || {}, pricing: row.pricing || {}, mods,
    description: row.description || "", startEndFrames: !!can.start_end_frames,
    t2v: !!can.text_to_video && !(mods.includes("video") && !mods.includes("image")),
  };
}

/** The most reference pictures of a model whose entry gives no number. */
function refMaxFor(model, pricing) {
  const id = String(model || "");
  if (/seedance|minimax-h3/i.test(id)) return 9; // of minimax-h3, 5 are included and the others cost extra_reference_image each
  if (/gemini-omni-flash\/v1\.2/i.test(id)) return 6;
  if (/luma|ray/i.test(id)) return 4;
  const included = +pricing?.included_reference_images;
  return included > 0 ? included : 4;
}

const says = (it, key) => String(it.params[key]?.description || "");
const listKey = (it, word) => REF_KEYS[word].find((key) => key in it.params) || null;

/** Can this step feed this value of a setting that picks the job (mode, generation_mode, task) or the number of people? */
export function videoModeOK(type, it, key, value) {
  const v = String(value), edit = type === "vedit";
  if (it.id === MAGIXX && key === "task") return edit ? /^(edit|extend)$/.test(v) : v === "generate";
  if (type === "lipsync" && key === talkKey(it)) return v === "talking-avatar";
  if (key === "task") return edit || !/^(edit|extend)$/.test(v);
  if (!/^(mode|generation_mode|people)$/.test(key)) return true;
  if (v === "lipsync" && edit) return "video" in it.params && "audio" in it.params; // new lips for the clip, from a sound
  if (/^(two|multi|talking-avatar|lipsync)$/.test(v)) return type === "lipsync";
  if (/^(edit|video-edit|extend|video-extend|motion-control|hdr)$/.test(v)) return edit; // these start from a clip
  if (v === "image") return !edit;
  if (v === "layout-to-render") return edit && "reference_image_url" in it.params; // the look picture has a port on Video edit only
  if (v === "text-to-video") return type !== "ivideo" && !edit;
  if (v === "image-to-video") return type === "ivideo";
  if (!/^reference(-to-video)?$/.test(v)) return true;
  if (!edit) return videoTakesRefs(type, it);
  // On Video edit the clip is what such a mode refers to, unless the entry keeps its clip and its references apart.
  const clips = listKey(it, "refvideo");
  return !("videoUrl" in it.params && clips && !isAlias(it, clips, "videoUrl"));
}

/** Modes that start from a sound, a clip or a look picture. */
const OTHER_START = /^(?:talking-avatar|lipsync|(?:video-)?(?:edit|extend)|motion-control|hdr|layout-to-render)$/;

/**
 * A saved mode that needs an input this step has no port for: { mode, step }, its name in the menu and the title of the
 * step that can do it, if there is one. Else null. It stays as it is and stops the run: the model would make a plain clip
 * instead. Other modes give way to the one that the step does.
 */
export function videoLostMode(type, it, opts) {
  for (const key of ["generation_mode", "mode"]) {
    const saved = String(opts?.[key] ?? ""), menu = Array.isArray(it.params[key]?.options) ? it.params[key].options : [];
    const option = OTHER_START.test(saved) && menu.find((o) => String(o?.value) === saved);
    if (!option || videoModeOK(type, it, key, saved)) continue;
    const step = saved === "talking-avatar" ? "lipsync" : it.mods.includes("video") && videoModeOK("vedit", it, key, saved) ? "vedit" : null;
    return { mode: String(option.label || saved), step: step && NODE_TYPES[step].title };
  }
  return null;
}

/**
 * The setting that picks the job: { key, value, def }, or null. `refs`: something is wired into a reference port.
 * A catalog default this step cannot feed gives way to the job a saved task names, else to the first job the
 * step can feed, and wired references to the job that uses them.
 */
export function videoMode(type, it, opts, refs) {
  if (!it?.params) return null;
  if (it.id === MAGIXX) return { key: "mode", value: magixxMode(type, opts, refs), def: "auto" };
  const key = type === "lipsync" ? talkKey(it) : ["generation_mode", "mode"].find((k) => optionValues(it.params[k]).some((v) => /-to-video$|^(reference|edit|extend)$/.test(v)));
  if (!key) return null;
  const kept = optionValues(it.params[key]).filter((v) => videoModeOK(type, it, key, v));
  const def = String(it.defaults[key] ?? it.params[key].default ?? "");
  const saved = String(opts?.[key] ?? ""), task = String(opts?.task || "");
  if (saved && videoLostMode(type, it, opts)) return { key, value: saved, def };
  let value = def;
  if (kept.includes(saved)) value = saved;
  else if (!kept.includes(def) && kept.length) {
    value = !task ? kept[0] : kept.find((v) => (task === "generate" ? !/(edit|extend)$/.test(v) : v.endsWith(task))) || def; // no such job: the task goes out alone
  }
  if (refs && type !== "vedit" && !/^(auto|reference)/.test(value)) value = kept.find((v) => /^reference/.test(v)) || value;
  return { key, value, def };
}

/**
 * Does this step take the model's references? Image→Video only where the entry says what becomes of the start
 * picture then, or where no other step lists the model.
 */
export function videoTakesRefs(type, it) {
  if (it.id === MAGIXX) return type === "ivideo" || type === "tvideo" || type === "vedit";
  const keys = Object.keys(REF_KEYS).map((word) => listKey(it, word)).filter(Boolean);
  // A mode called "reference" hints at pictures too, but an entry that names its media would list them.
  const hinted = hasReferenceMode(it) && !Object.keys(it.params).some((k) => /^(image|video|audio)_?(data)?_?url$/i.test(k));
  if (!keys.length && !pricingAdvertisesRefs(it.pricing) && !hinted) return false;
  if (type !== "ivideo") return type === "tvideo" || type === "vedit";
  return (!it.t2v && keys.length > 0) || ["imageUrl", "image_url", "start_image", ...keys].some((k) => it.params[k]
    && /\b(first|start)[^.]*\b(references?|counts?)\b|\binclud[^.]*\b(first|start)|combined with reference/i.test(says(it, k)));
}

const hasReferenceMode = (it) => optionValues(it.params.mode).some((v) => /^reference\b/i.test(v));

/** How many files the entry allows for a list: a number of its own, or one in the text ("Up to 30 reference images"). */
export function videoListMax(it, key) {
  const all = Object.keys(it.params).filter((k) => isAlias(it, k, key)).map((k) => it.params[k] || {});
  for (const d of all) {
    const n = Math.floor(d.maxItems ?? d.max_items ?? (/^(text|string)$/.test(d.type) ? 0 : d.max));
    if (n > 0) return n;
  }
  const words = ["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
  const inText = new RegExp(`(?:up to|[–-]|\\bor)\\s*(\\d+|${words.join("|")})\\s+(?:[\\w/]+\\s+){0,3}?(?:images?|photos?|videos?|clips?|files?|audios?|urls?)\\b`, "i");
  for (const d of all) {
    const [, n = "0"] = inText.exec(d.description || "") || [];
    const most = /\d/.test(n) ? +n : words.indexOf(n.toLowerCase()) + 2;
    if (most > 0) return most;
  }
  const whole = key === listKey(it, "ref") && /\bup to (\d+) (?:reference )?images\b/i.exec(it.description);
  return whole ? +whole[1] : null;
}

/**
 * The extra inputs that this model takes on this step with these options: { port: { key, cap?, required?, instead? } }.
 * A list port is there under its word (ref, refvideo, refaudio, keyframe, middle). `key` is the name in the request; null
 * is the request's own field for a sound (audioUrl or audioDataUrl). `instead`: it takes the place of the prompt.
 */
export function videoPorts(type, it, opts) {
  const out = {}, edit = type === "vedit";
  if (!it?.params) return out;
  const p = it.params, { mods } = it, job = videoMode(type, it, opts);
  const shown = (key) => showWhenOK(p[key]?.showWhen, opts, it);
  // "Reference/edit mode", "in image or extend mode": an input for some jobs only.
  const fits = (key) => {
    const only = /((?:text|image|reference|edit|extend)(?:(?:\/| or | and )(?:text|image|reference|edit|extend))*) mode\b/i.exec(says(it, key));
    if (!only || !job?.value || job.value === "auto") return true;
    const jobs = only[1].toLowerCase(), now = job.value.replace(/^video-|-to-video$/g, "");
    return jobs.includes(now) || (jobs.includes("reference") && !edit && videoModeOK(type, it, job.key, "reference-to-video"));
  };

  // One picture the clip ends on. An editor takes it when it lengthens clips; a model that also starts from a
  // picture has to say so.
  const last = ["last_image", "end_image", "lastImageUrl"].find((k) => k in p);
  const lastKey = last === "lastImageUrl" && isAlias(it, last, "last_image") ? "last_image" : last;
  const ends = type === "ivideo" ? lastKey || it.startEndFrames || LAST_FRAME_FAMILIES.test(String(it.id || ""))
    : edit && last && (!mods.includes("text") || !mods.includes("image") || (/\bextend/i.test(says(it, last)) && /extend/.test(job?.value)));
  if (ends && (!last || (shown(last) && fits(last)))) out.endframe = { key: lastKey || "last_image" };

  if (videoTakesRefs(type, it)) for (const word of Object.keys(REF_KEYS)) {
    if (it.id === MAGIXX && edit && (word === "refvideo" || (word === "refaudio" && job.value !== "video-extend"))) continue;
    const key = listKey(it, word) || (word === "ref" && (pricingAdvertisesRefs(it.pricing) || hasReferenceMode(it)) ? "reference_images" : null);
    if (!key || !shown(key) || !fits(key)) continue;
    // Video edit sends its clip as videoUrl. Where that is another name for the list, a second clip would replace the first.
    if (edit && word === "refvideo" && Object.keys(p).some((k) => isAlias(it, k, "videoUrl") && isAlias(it, k, key))) continue;
    let cap = videoListMax(it, key) || (word === "ref" ? refMaxFor(it.id, it.pricing) : 3);
    if (word === "ref" && type === "ivideo") { // the start picture can be one of them, and so can the end frame
      const text = Object.keys(p).filter((k) => isAlias(it, k, key)).map((k) => says(it, k)).join(" ");
      if (/images and [^.]*(start|end)[^.]*\bshare\b/i.test(text)) cap -= out.endframe ? 2 : 1;
      else if (it.id === MAGIXX || /\binclud[^.]*\b(first|start)|\bstart[^.]*\bcount/i.test(says(it, key))) cap--;
    }
    if (word === "refvideo" && edit && /alongside source/i.test(says(it, key))) cap--;
    out[word] = { key, cap: Math.max(0, cap), ...(p[key]?.required ? { required: true } : {}) };
  }

  // Pictures for moments of the clip on Video edit, or in order between the first and the last one.
  if (p.keyframes?.type === "array" && shown("keyframes")) {
    const text = says(it, "keyframes"), most = videoListMax(it, "keyframes") || 1, ordered = /\bmiddle\b/i.test(text);
    // LTX-2.5 Upscale works with them in one mode only. The one that could always be wired there stays.
    const other = /\blayout to render\b/i.test(text) && !isLayoutJob({ mode: modeOf(it, opts) });
    if (edit && !ordered) out.keyframe = { key: "keyframes", cap: other ? 1 : most, ...(p.keyframes.required ? { required: true } : {}) };
    const shared = +/\bshare a (\d+)/i.exec(text)?.[1] || Infinity;
    if (type === "ivideo" && ordered && fits("keyframes")) out.middle = { key: "keyframes", cap: Math.max(0, Math.min(most, shared - (out.endframe ? 2 : 1))) };
  }
  for (const key of JSON_PORTS) {
    if (isVideoExtraPort(type, key) && /^(text|string)$/.test(p[key]?.type) && shown(key)) out[key] = { key, ...(insteadOfPrompt(it, key) ? { instead: true } : {}) };
  }
  if (edit && p.reference_image_url && isLayoutJob(opts)) out.look = { key: "reference_image_url", required: true };
  for (const key of PLAIN_PORTS) if (isVideoExtraPort(type, key) && key in p) out[key] = { key };
  if (edit && !out.refaudio) {
    const own = ["audio", "audioUrl", "audio_url"].find((k) => k in p);
    const lips = !mods.includes("image") && ((mods.includes("audio") && !/audio references?/i.test(it.description)) || /input_audio/.test(it.pricing.unit || ""));
    if (own ? shown(own) : lips) out.audio = { key: own && !isAlias(it, own, "audioUrl") ? own : null, required: own ? !!p[own].required || isSoundJob(opts, it) : !mods.includes("text") };
  }
  if (type === "lipsync" && p.left_audio && p.right_audio && shown("right_audio")) {
    const people = speakerKey(p);
    if (!people || !showWhenOK({ [people]: "single" }, opts, it)) out.audio2 = { key: "right_audio", required: true };
  }
  return out;
}

/** The same for a run: a model without a catalog entry gets every wire under its usual name. */
function videoRunPorts(type, it, opts) {
  if (it?.params) return videoPorts(type, it, opts);
  return {
    endframe: { key: "last_image" }, ref: { key: "reference_images", cap: refMaxFor(it?.id) },
    refvideo: { key: "reference_videos", cap: 3 }, refaudio: { key: "reference_audios", cap: 3 },
    keyframe: { key: "keyframes" }, middle: { key: "keyframes", cap: 8 }, audio: { key: null }, audio2: { key: "right_audio" },
    ...Object.fromEntries([...JSON_PORTS, ...PLAIN_PORTS].map((key) => [key, { key }])),
  };
}

/** The wires that bring something. An optional input that was left empty brings "", and counts as not wired. */
export const videoFilled = (inp) => Object.keys(inp).filter((port) => isSet(inp[port]));

/** Does Video edit take a picture of whoever takes over the clip? Models do that read a picture and a clip but no text. */
const videoTakesPicture = (it) => it.mods.includes("image") && it.mods.includes("video") && !it.mods.includes("text");
/** The names under which a saved picture can stand in for it. */
const SAVED_PICTURES = ["image", "images", "imageUrl", "image_url", "imageDataUrl"];
/** They cannot do without it, except when they change an object, or take their references as they come. */
const videoNeedsPicture = (it, opts) => videoTakesPicture(it) && !/reference-to-video/i.test(it.id) && String(opts?.swap_type ?? "") !== "object"
  && !SAVED_PICTURES.some((key) => opts?.[key]);

/** How many ports of this kind the model takes, for those that come and go with it. */
function videoPortCap(type, it, opts, port) {
  if (type === "vedit" && port === "image") return videoTakesPicture(it) ? 1 : 0;
  if (type === "vedit" && port === "background") return it.params.background_image ? 1 : 0;
  const spec = videoPorts(type, it, opts)[portWord(port)];
  return spec ? spec.cap ?? Infinity : 0;
}

/**
 * The model options to send. They name the job when the catalog's default is one this step cannot feed, or when
 * wired references need another one. A task that was saved on Video edit is left out on the other steps, which make
 * a new clip, and so is a saved picture where a wire brings the character. The switch for the sound gets the name that the model has for it. Otherwise they are the saved options, untouched.
 * @param {string[]} wired the ports that bring something
 */
export function videoJobOpts(type, it, opts, wired) {
  opts = withNamedSwitch(it, opts);
  if (pixverseFal(it.id, opts)) return falOptions(type, opts);
  if (it.id === MAGIXX && it.params) return magixxOptions(type, it, opts, wired);
  if (it.params && opts?.task && !videoModeOK(type, it, "task", opts.task)) {
    const { task, ...rest } = opts;
    opts = rest;
  }
  for (const key of ["generation_mode", "mode"]) {
    if (!it.params || !isOtherTalk(it, key, opts?.[key])) continue;
    const { [key]: another, ...rest } = opts;
    opts = rest;
  }
  if (type === "vedit" && it.params && videoTakesPicture(it) && wired.includes("image")) {
    opts = Object.fromEntries(Object.entries(opts ?? {}).filter(([key]) => !SAVED_PICTURES.includes(key)));
  }
  const jobOpts = (refs) => {
    const job = videoMode(type, it, opts, refs);
    return !job || job.value === String(opts?.[job.key] ?? job.def) ? opts : { ...opts, [job.key]: job.value };
  };
  // A reference that the model does not take even for that job is not sent, so it asks for none.
  const withRefs = jobOpts(true), takes = videoPorts(type, it, withRefs);
  return wired.some((port) => isListPort(port) && takes[portWord(port)]) ? withRefs : jobOpts(false);
}

/** The names under which the wired extra inputs replace a saved setting. */
export function videoSentKeys(type, it, opts, wired) {
  const takes = videoPorts(type, it, opts);
  return [...new Set(wired.map((port) => takes[portWord(port)]?.key).filter(Boolean))];
}

/**
 * The references a price depends on: { refs: pictures and sounds, refImages, refVideos }. Those over the limit are not sent.
 * @param {string[]} wired the ports that bring something
 */
export function videoRefCounts(type, it, opts, wired) {
  const takes = videoPorts(type, it, opts);
  const sent = (word) => Math.min(wired.filter((port) => isListPort(port) && portWord(port) === word).length, takes[word]?.cap ?? 0);
  const refImages = sent("ref");
  return { refs: refImages + sent("refaudio"), refImages, refVideos: sent("refvideo") };
}

/** Does a saved setting bring what this port is for? Without its wire it goes out as it is. */
function isSaved(port, { key }, opts) {
  if (port === "audio2") return savedVoices(opts);
  return (port === "audio" ? ["audio", "audioUrl", "audio_url", "audioDataUrl"] : [key]).some((name) => isSet(opts?.[name]));
}

/** The second of the clip that a keyframe belongs to, or null where none was given. */
function keyframeTime(fields, port) {
  const { f, def } = keyframeSetting(port), secs = parseFloat(fields?.[f]);
  return secs >= 0 && secs < Infinity ? secs : def ? +def : null;
}

/**
 * What a run cannot do with these options and wires, or null: { why: "mode", mode, step }, { why: "prompt" }, or the ports
 * that it is about: { port, other?, why: "missing" | "untimed" | "sametime" | "apart" | "both" }.
 * @param {string[]} wired the ports that bring something
 * @param {{ fields?: object, hasPrompt?: boolean }} own the fields of the step, and whether it has a prompt
 */
function videoWireProblem(type, it, opts, wired, { fields, hasPrompt = true }) {
  if (!it.params) return null;
  const mode = videoLostMode(type, it, opts);
  if (mode) return { why: "mode", ...mode };
  const ports = videoPorts(type, it, opts);
  const missing = Object.keys(ports).find((port) => ports[port].required && !wired.some((name) => portWord(name) === port) && !isSaved(port, ports[port], opts));
  if (missing) return { port: isListPort(missing) ? `${missing}1` : missing, why: "missing" };
  if (type === "vedit" && videoNeedsPicture(it, opts) && !wired.includes("image")) return { port: "image", why: "missing" };
  if (type === "vedit" && isLayoutJob(opts) && !hasPrompt) return { why: "prompt" };
  const frames = ports.keyframe ? wired.filter((port) => portWord(port) === "keyframe").sort((a, b) => portIdx(a) - portIdx(b)) : [], times = frames.map((port) => keyframeTime(fields, port));
  if (times.includes(null)) return { port: frames[times.indexOf(null)], why: "untimed" };
  const again = times.findIndex((secs, i) => times.indexOf(secs) < i);
  if (again > 0) return { port: frames[again], other: frames[times.indexOf(times[again])], why: "sametime" };
  const middle = ports.middle && wired.find((port) => portWord(port) === "middle"), ref = middle && wired.find((port) => isListPort(port) && ports[portWord(port)]);
  if (ref) return { port: middle, other: ref, why: "apart" }; // references ask for another job
  const both = ports.endframe && wired.includes("endframe") && wired.some((port) => isListPort(port) && ports[portWord(port)]);
  return both && !/combined with reference/i.test(says(it, "end_image")) ? { port: "endframe", why: "both" } : null;
}

/** Throw for a wire into a port that this model does not have, or past the number that it takes. */
export function checkVideoPorts(type, it, opts, wired) {
  if (!it.params) return;
  const comesAndGoes = (port) => isVideoExtraPort(type, port) || (type === "vedit" && port !== "video");
  for (const word of new Set(wired.filter(comesAndGoes).map(portWord))) {
    checkPortCap(wired.filter((port) => portWord(port) === word), { cap: videoPortCap(type, it, opts, word), model: it.name, nameOf: portName, kind: videoPortType(word) });
  }
}

/** The provider refuses such a model without the token of a price quote. A saved one that has a token still goes out. */
export function checkQuote(it, opts) {
  if (it.params?.quote_token?.required && !String(opts.quote_token || "").trim()) {
    throw new NanoodleError("This model needs a price quote, which nanoodle can’t ask for yet. Pick another model.", { code: "invalid-setting" });
  }
}

/** What each problem says, and its code. */
const PROBLEMS = {
  mode: ({ mode, step }) => [`This step can’t do “${mode}”. ${step ? `Use the ${step} step, or pick` : "Pick"} another mode or model.`, "invalid-setting"],
  missing: ({ port }) => [`This model needs “${portName(port)}”. Connect it or pick another model.`, "missing-input"],
  prompt: () => ["This mode needs a prompt. Describe the result you want.", "missing-input"],
  untimed: ({ port }) => [`“${portName(port)}” has no time. Type the second of the clip it belongs to.`, "invalid-setting"],
  sametime: ({ port, other }) => [`“${portName(port)}” and “${portName(other)}” have the same time. Give each its own.`, "invalid-setting"],
  apart: ({ port, other }) => [`This model doesn’t take “${portName(port)}” and “${portName(other)}” together. Remove one of them.`, "unsupported-model-input"],
  both: () => ["This model takes an end frame or references, not both. Remove one of them.", "unsupported-model-input"],
};

/** Check known job and provider restrictions even while unrelated options are still pending. */
export function checkFixedVideoInputs(type, it, wired, { hasPrompt, prompt, opts }) {
  if (it.id === MAGIXX && it.params) {
    if (type === "lipsync") throw new NanoodleError(MAGIXX_BAD_JOB, { code: "invalid-setting" });
  } else if (pixverseFal(it.id, opts)) {
    const issue = falProblem(type, opts, wired, prompt);
    if (issue) throw new NanoodleError(issue, { code: "unsupported-model-input" });
  } else return;
  if (!hasPrompt) {
    const [message, code] = PROBLEMS.prompt();
    throw new NanoodleError(message, { code });
  }
}

/**
 * Throw when the step cannot run with these wires: the saved mode is not for this step, an input the model cannot do
 * without is missing, two rule each other out, or a value that is known already cannot be sent. Asked before anything
 * is paid for.
 * @param {object} opts the saved options
 * @param {string[]} wired the ports that bring something
 * @param {{ values: Map<string, string>, lists?: Map<string, number>, fields: object, hasPrompt: boolean }} own
 *   values: known files. lists: how many pictures arrive on a list wire. fields and hasPrompt as in videoWireProblem.
 */
export function checkVideoWires(type, it, opts, wired, { values, lists, ...own }) {
  const jobOpts = videoJobOpts(type, it, opts, wired);
  if (it.id === MAGIXX && it.params) {
    const files = wired.flatMap((port) => Array(lists?.get(port) || 1).fill(port));
    const issue = magixxProblem(type, it, jobOpts, files);
    if (issue) throw new NanoodleError(issue[0], { code: issue[1] });
  }
  const problem = videoWireProblem(type, it, opts, wired, own);
  if (problem) {
    const [message, code] = PROBLEMS[problem.why](problem);
    throw new NanoodleError(message, { code });
  }
  // A file that is not known yet takes its place in a list, as a link. A text that is not known yet is read later.
  const inp = Object.fromEntries(wired.map((port) => [port, isSet(values.get(port)) ? values.get(port) : videoPortType(port) === "text" ? "" : "https:"]));
  checkVideoPorts(type, it, jobOpts, wired); // references can ask for a job that lacks another input
  const files = videoWires(type, it, jobOpts, inp).filter(({ kind }) => kind !== "image");
  if (type === "vedit") files.push({ kind: "video", value: inp.video });
  const sizes = {};
  for (const { kind, value } of files) if (isDataUrl(value)) sizes[kind] = (sizes[kind] ?? 0) + (kind === "audio" && type !== "lipsync" ? leastSound(value) : value.length);
  if (Object.values(sizes).reduce((sum, length) => sum + length, 0) > MEDIA_INLINE_MAX) throw requestTooLarge(sizes);
}

/** The request's own fields: client.video lets them win over a copy in modelOpts. */
const OWN_FIELDS = ["last_image", "audioUrl", "audioDataUrl"];

/** The request's own field for a sound: a link or the file itself. */
export const soundKey = (sound) => (/^https?:/i.test(sound) ? "audioUrl" : "audioDataUrl");

/** The place of an avatar's own sound when it speaks with two voices. */
const LEFT_VOICE = { key: "left_audio" };

/** The provider opens some sounds, clips and 3D files itself. Their entry asks for a public link, and mentions no data in the request. */
export function isLinkOnly(it, key) {
  if (it.id === MAGIXX && key === "reference_audios") return true;
  if (it.id === MAGIXX && (key === "reference_videos" || key === "reference_images")) return false;
  const { label, description } = it.params?.[key] || {}, text = `${label || ""} ${description || ""}`;
  return /\b(https|public)\b/i.test(text) && !/data[ -]ur[il]/i.test(text);
}

/** The first of these ports that takes nothing but a link and gets a file, by its name on the step, or "". */
export function videoPortWithFile(type, it, opts, wired, isFile) {
  const ports = videoRunPorts(type, it, opts);
  if (type === "lipsync" && ports.audio2) ports.audio = LEFT_VOICE;
  const port = wired.find((name) => videoPortType(name) !== "image" && ports[portWord(name)] && isLinkOnly(it, ports[portWord(name)].key) && isFile(name));
  return !port ? "" : type === "lipsync" && port === "audio" ? "left voice" : portName(port);
}

/** The list as the model takes it (JSON text), or an error that shows what to write. */
function videoJsonList(it, port, text) {
  const list = jsonList(text);
  if (list && port === "multi_prompt") checkShots(it, list);
  if (list) return JSON.stringify(list);
  const example = it.params?.[port]?.placeholder || (port === "keyframes" ? '[{"image_url":"https://…","frame_index":0}]' : '[{"prompt":"Shot 1"},{"prompt":"Shot 2"}]');
  throw new NanoodleError(`“${portName(port)}” needs a JSON list, such as ${example}. Fix the text and run again.`, { code: "invalid-input" });
}

/** Do these wires bring a list of shots that goes out in place of the prompt? */
export const shotsForPrompt = (type, it, opts, wired) => wired.includes("multi_prompt") && !!videoPorts(type, it, opts).multi_prompt?.instead;

/** The step with the length that such shots add up to. `text`: the list, or undefined as long as nobody knows it. */
export function withShotSecs(node, it, opts, text) {
  const secs = isSet(text) && shotsForPrompt(node.type, it, opts, ["multi_prompt"]) ? shotsSecs(it, jsonList(text)) : null;
  return makesClip(it, secs) ? { ...node, fields: { ...node.fields, duration: secs } } : node;
}

/**
 * The extra wires a request carries: [{ port, key, kind, list, value, time? }], one for each file, in port order.
 * @param {object} opts the model options to send, from videoJobOpts
 * @param {{ fields?: object, note?: (message: string) => void }} [own] fields: those of the step, for the times of its
 *   keyframes. note: told what is left out
 */
export function videoWires(type, it, opts, inp, { fields, note = () => {} } = {}) {
  const wired = videoFilled(inp).filter((port) => isVideoExtraPort(type, port)).sort((a, b) => portIdx(a) - portIdx(b));
  const ports = videoRunPorts(type, it, opts), out = [], files = {};
  if (type === "lipsync" && ports.audio2 && wired.length) { // two people: the avatar's own sound is the left voice
    ports.audio = LEFT_VOICE;
    wired.unshift("audio");
  }
  for (const port of wired) {
    const word = portWord(port), spec = ports[word], kind = videoPortType(port), list = isNumbered(port);
    if (!spec) { // a model without an entry, which checkVideoPorts lets through
      note(`wired ${kind} ignored — this model doesn't take one`);
      continue;
    }
    const d = it.params?.[spec.key] ?? {}, time = word === "keyframe" ? keyframeTime(fields, port) ?? 0 : undefined;
    // "Enable generate_audio": the sound counts only with that switch on.
    const [, enables] = (kind === "audio" && /\bEnable (\w+)/.exec(d.description)) || [];
    for (const file of [].concat(inp[port]).filter(Boolean)) {
      const value = kind === "text" ? videoJsonList(it, port, file) : file;
      if (list) (files[word] ??= []).push(value);
      const key = spec.key ?? soundKey(value);
      if (!list || files[word].length <= (spec.cap ?? Infinity)) out.push({ port, key, kind, list, value, time, ...(it.params?.[enables] ? { enables } : {}) });
      if (!list) break;
    }
  }
  for (const [word, { length }] of Object.entries(files)) {
    const { cap } = ports[word];
    if (length > cap) note(`dropped ${length - cap} reference ${word === "ref" ? "image(s)" : "file(s)"} over this model's limit of ${cap}`);
  }
  return out;
}

/** The options of client.video with these wires in them, each under the name the model lists. */
export function withVideoWires(it, opts, wires) {
  const out = { ...opts, extra: { ...opts.extra } }, lists = {};
  for (const { key, kind, list, value, time, enables } of wires) {
    if (enables) out.extra[enables] = true;
    if (list) (lists[key] ??= []).push(time === undefined ? value : { time, image_url: value });
    else (OWN_FIELDS.includes(key) ? out : out.extra)[key] = value;
    if (!list) continue;
    if (kind !== "image") out.extra[key] = lists[key];
    else if (key === "keyframes") out.keyframes = lists[key].sort((a, b) => a.time - b.time); // pictures without a time keep their order
    else Object.assign(out, { refKey: key, refImages: lists[key] });
  }
  return soundJobOpts(it, out);
}
