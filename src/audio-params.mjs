/** The settings of a Music, Speech or Remix step as request keys. */
import { modelId } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { safeJson } from "./json-depth.mjs";
import { MEDIA_INLINE_MAX } from "./media.mjs";
import { AUDIO_FORMAT_MODELS, AUDIO_LANGUAGE_RE, AUDIO_URL_MODELS, FILLED_IN_LANGUAGES, SONG_COUNT_RE, SOUND_EFFECT_RE } from "./model-rules.mjs";
import { clamp, isSame, rangeOf, samplesOf } from "./model-settings.mjs";
import { isUnset } from "./unset.mjs";
import { jsNumber } from "./values.mjs";

/** Is this a text, number or yes/no value that is not blank? */
export const filledText = (v) => v != null && typeof v !== "object" && String(v).trim() !== "";

/** fields.extraJson, the author's own request keys: JSON text, or an object a tool already parsed. */
export function extraParams(f) {
  let extra = f.extraJson;
  if (!extra || String(extra).trim() === "") return {};
  if (typeof extra === "string") {
    try { extra = safeJson(extra); }
    catch { throw new NanoodleError("advanced params: invalid JSON in extraJson", { code: "invalid-setting" }); }
  }
  if (extra === null || typeof extra !== "object" || Array.isArray(extra)) {
    throw new NanoodleError("advanced params: extraJson must be a JSON object", { code: "invalid-setting" });
  }
  return extra;
}

/* ---- what only some models take ---- */

export const wordList = (values) => (Array.isArray(values) && values.length && values.every((v) => typeof v === "string") ? values : null);

/** The file types a catalog row lists, and the request key they go out under. */
export function catalogFormat(sp, type) {
  const upload = sp.upload_audio_format?.options;
  const values = Array.isArray(upload) ? upload.map((o) => o?.value ?? o).filter((v) => v && typeof v === "string") : [];
  if (values.length) {
    const { default: def } = sp.upload_audio_format;
    return { key: "upload_audio_format", values, def: values.includes(def) ? def : values[0] };
  }
  // Yue2 lists the file type as output_format and ignores the usual response_format, so a wav or flac choice came back as mp3.
  const listed = wordList(sp.output_format?.values);
  if (listed) return { key: "output_format", values: listed, def: sp.output_format.default ?? "mp3" };
  const formats = type === "tts" && wordList(sp.response_format?.values);
  if (!formats || !formats.every(v => v.trim())) return null;
  const def = sp.response_format.default;
  return { key: "response_format", values: formats, def: formats.includes(def) ? def : undefined };
}

/** A complete speed range replaces the editor's fallback for a wire. */
export function speechSpeed(sp) {
  const range = rangeOf(sp?.speed);
  return range?.min > 0 ? range : null;
}

/** A saved mp3, speed or instruction used to need no lookup. Only ask for
 * an otherwise absent row on models known to constrain these fields. */
const SPEECH_OPTIONS = new Set(["qwen-audio-4-tts", "qwen-audio-3.1-tts-flash", "qwen-audio-3.1-tts-plus", "heygen/heygen-voice", "heygen/heygen-voice/turbo"]);
export function needsSpeechOptions(node) {
  if (node.type !== "tts" || !SPEECH_OPTIONS.has(modelId(node))) return false;
  const f = node.fields, extra = extraParams(f), speed = jsNumber(f.speed);
  const supplied = (key) => typeof extra[key] === "string" && extra[key].length > 0;
  return (f.response_format === "mp3" && !Object.hasOwn(extra, "response_format"))
    || (speed != null && speed !== 1 && !Object.hasOwn(extra, "speed"))
    || (Object.hasOwn(extra, "instructions") ? supplied("instructions") : filledText(f.instructions)) || supplied("instruction");
}

/** Check the instructions actually sent. A max_length counts code points, independently of the spoken text's units. */
export function checkSpeechInstructions(fields, row) {
  const rule = row?.supported_parameters?.instructions, cap = jsNumber(rule?.max_length);
  if (!Number.isSafeInteger(cap) || cap <= 0) return;
  const extra = extraParams(fields);
  const check = (value) => {
    if (typeof value !== "string" || value.length <= cap) return;
    let count = 0;
    for (const point of value) {
      if (++count > cap) {
        const message = `Voice instructions can be at most ${cap} character${cap === 1 ? "" : "s"}. Shorten them or choose another model.`;
        throw new NanoodleError(message, { code: "invalid-setting" });
      }
    }
  };
  if (Object.hasOwn(extra, "instructions")) check(extra.instructions);
  else if (filledText(fields.instructions)) check(fields.instructions);
  if (rule.alias === "instruction") check(extra.instruction);
}

const isAuto = (language) => /^\s*auto\s*$/i.test(language);

/** What a remix model can do with a track. "text" is not among it: that writes a new song from the prompt. */
export const trackModes = (sp) => (Array.isArray(sp?.music_mode) ? sp.music_mode.filter((mode) => mode !== "text") : []);

/**
 * The step's own settings as request keys: { send, notSent }, as in model-settings.mjs. `row` is the
 * model's catalog row. A row without supported_parameters says nothing. The estimate prices these keys too.
 */
export function audioSettings(n, row) {
  const f = n.fields, model = modelId(n), sp = row?.supported_parameters, send = {}, notSent = [];
  const put = (key, value) => { if (value != null) send[key] = value; };
  const putText = (key) => { if (filledText(f[key])) send[key] = f[key]; };
  const hasRange = !sp || (sp.min_duration != null && sp.max_duration != null);       // cat:duration
  const pricedBySecond = !sp || +(row.pricing || {}).per_second > 0;                    // cat:secduration
  const hasVoices = !sp || (Array.isArray(sp.voices) && sp.voices.length > 0);         // cat:voices
  const format = sp ? catalogFormat(sp, n.type) : AUDIO_FORMAT_MODELS.find(([re]) => re.test(model))?.[1];

  // One of a list. What the model does without the key is not sent, and a value that is not in the list is left out.
  const putListed = (field, { key = field, values, def }, isDefault) => {
    const chosen = f[field], listed = values.find((v) => isSame(chosen, v));
    if (listed === undefined && !isDefault(chosen)) notSent.push({ field, key, value: chosen, used: def || null });
    else if (listed !== undefined && listed !== def) send[key] = listed;
  };
  // A zero or false length (isUnset) is no length: left out, as the estimate prices it.
  // One outside the model's range goes out as the nearest end of it.
  const putDuration = () => {
    const asked = isUnset(f.duration) ? null : jsNumber(f.duration);
    if (asked == null) return;
    send.duration = clamp(asked, { min: jsNumber(sp?.min_duration) ?? -Infinity, max: jsNumber(sp?.max_duration) ?? Infinity });
    if (send.duration !== asked) notSent.push({ field: "duration", value: asked, used: send.duration });
  };
  const putFormat = () => {
    if (!filledText(f.response_format)) return;
    if (format) putListed("response_format", format, (type) => type === "mp3");
    else if (f.response_format !== "mp3") send.response_format = f.response_format;
  };
  const putSamples = () => {
    const { key, count, def, warn } = samplesOf(n, row);
    if (count != null && count !== def) send[key] = count;
    if (warn) notSent.push(warn);
  };
  // Until December 2026 the editor filled in the first language of the list where the row names no default,
  // or says that the model detects the language by itself: "ar" for HeyGen. Nobody chose that one, and an
  // English text must not be read as Arabic. So it goes out only when it was picked: the editor saves a
  // picked language as `languagePicked` too, and a wire or a setting counts.
  const putLanguage = () => {
    const language = typeof f.language === "string" ? f.language.trim() : "";
    const listed = sp?.language, values = wordList(listed?.values);
    if (!language || (sp && !values) || language === listed?.default) return;
    const filledIn = values ? (listed.default == null || listed.autodetect_when_omitted === true) && values[0]
      : FILLED_IN_LANGUAGES.find(([re]) => re.test(model))?.[1];
    const picked = language !== filledIn || String(f.languagePicked ?? "").trim() === language;
    if (isAuto(language) && (!values || !picked)) return;
    if (!picked) notSent.push({ field: "language", value: language, filledIn: true });
    else if (values) putListed("language", { values, def: listed.default }, isAuto);
    else if (AUDIO_LANGUAGE_RE.test(model)) send.language = language;
    else notSent.push({ field: "language", value: language });
  };

  // What a Remix step does with its track. audioParams adds the mode of a step that has none.
  const putTrackWork = () => {
    const modes = trackModes(sp), mode = filledText(f.music_mode) ? String(f.music_mode).trim() : "";
    if (modes.includes(mode)) send.music_mode = mode;
    else if (mode && (modes.length || !sp)) notSent.push({ field: "music_mode", value: mode, used: modes[0] });
    for (const field of ["strength", "repainting_start", "repainting_end"]) {
      const asked = jsNumber(f[field]), limits = sp?.[field];
      if (asked == null || (sp && !limits)) continue;
      if (limits) send[field] = clamp(asked, { min: jsNumber(limits.min) ?? -Infinity, max: jsNumber(limits.max) ?? Infinity });
      if (send[field] !== asked) notSent.push({ field, value: asked, used: send[field] });
    }
  };

  if (n.type === "music") {
    // Nothing is sung in a sound effect.
    if (!SOUND_EFFECT_RE.test(`${model} ${row?.name ?? ""}`)) {
      putText("lyrics");
      if (f.instrumental === true || f.instrumental === "true") send.instrumental = true;
    }
    if (hasRange) putDuration();
    putSamples();
    putText("negative_prompt");
    put("seed", jsNumber(f.seed));
    putFormat();
  } else if (n.type === "tts") {
    if (hasVoices) putText("voice");
    putLanguage();
    const asked = jsNumber(f.speed), range = speechSpeed(sp);
    if (asked != null) {
      const speed = range ? clamp(asked, range) : asked;
      const def = range && jsNumber(sp.speed.default);
      if (speed !== (def != null && clamp(def, range) === def ? def : 1)) put("speed", speed);
      if (speed !== asked) notSent.push({ field: "speed", value: asked, used: speed });
    }
    putText("instructions");
    putFormat();
  } else if (n.type === "remix") {
    putText("lyrics");
    if (hasRange && pricedBySecond) putDuration();
    // A cover model whose catalog row lists no formats must not receive a stale response_format.
    if (!sp || format) putFormat();
    putTrackWork();
  }
  return { send, notSent };
}

/** What a Music, Speech or Remix request sends: the step's own settings, and extraJson over them. */
export function audioParams(n, row) {
  const { send, notSent } = audioSettings(n, row), extra = extraParams(n.fields);
  Object.assign(send, extra);
  // After extraJson, which could ask for (and bill) several songs while the step keeps one link:
  // no count means one track at the model's default.
  if (n.type === "music" || n.type === "remix") {
    for (const key of Object.keys(send)) if (SONG_COUNT_RE.test(key)) delete send[key];
  }
  let dropped = [];
  if (n.type === "remix") {
    // A model with modes must be told what to do with the track, or it could write a new song.
    const [first] = trackModes(row?.supported_parameters);
    if (first && !filledText(send.music_mode)) send.music_mode = first;
    if (send.music_mode === "cover") dropped = ["repainting_start", "repainting_end"]; // it takes the whole track
    for (const key of dropped) delete send[key];
  }
  return { send, notSent: notSent.filter(({ field, key = field }) => !Object.hasOwn(extra, key) && !dropped.includes(key)) };
}

/** Does the model open the track itself, so that only a link will do? */
export const opensTrack = (n, row) => !!row?.supported_parameters?.audio_url || AUDIO_URL_MODELS.has(modelId(n).toLowerCase());
/** The link to a track in extraJson. It wins over the wire. */
export const trackLink = (n) => extraParams(n.fields).audio_url;

/** The source track of a Remix step under the name that its model reads: `audio_url` for a link, else mostly `audio`. */
export function remixTrack(n, source, row) {
  if (opensTrack(n, row)) return { audio_url: filledText(trackLink(n)) ? trackLink(n) : source };
  if (!/^https?:/i.test(source) && source.length > MEDIA_INLINE_MAX) {
    throw new NanoodleError("source audio is too large to inline (~4 MB send limit) — cut it with a Trim audio step", { code: "body-too-large" });
  }
  return { audio: source };
}
