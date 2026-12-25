/** The settings of a Music, Speech or Remix step as request keys. */
import { catItem, modelId } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { AUDIO_FAMILIES, SONG_COUNT_RE, SOUND_EFFECT_RE } from "./model-rules.mjs";
import { isUnset } from "./unset.mjs";
import { jsNumber } from "./values.mjs";

export const filledText = (v) => v != null && String(v).trim() !== "";

/** fields.extraJson, the author's own request keys: JSON text, or an object a tool already parsed. */
export function extraParams(f) {
  let extra = f.extraJson;
  if (!extra || !filledText(extra)) return {};
  if (typeof extra === "string") {
    try { extra = JSON.parse(extra); }
    catch { throw new NanoodleError("advanced params: invalid JSON in extraJson", { code: "invalid-setting" }); }
  }
  if (extra === null || typeof extra !== "object" || Array.isArray(extra)) {
    throw new NanoodleError("advanced params: extraJson must be a JSON object", { code: "invalid-setting" });
  }
  return extra;
}

/* ---- what only some models take ---- */

/** The number of samples to make, as a catalog's price names it: its request key and its range. */
function catalogSamples(pricing) {
  const p = pricing || {}, key = p.multiplier_parameter;
  if (typeof key !== "string" || !key || p.multiplier_default == null) return null;
  const min = Math.max(1, Math.round(+(p.multiplier_min ?? 1))), max = Math.round(+(p.multiplier_max ?? p.multiplier_default));
  const def = Math.round(+p.multiplier_default);
  if (![min, max, def].every(Number.isFinite) || max < min || max - min > 16) return null;
  return { key, min, max, def: Math.min(max, Math.max(min, def)) };
}

const wordList = (values) => (Array.isArray(values) && values.length && values.every((v) => typeof v === "string") ? values : null);

/** The file types a catalog row lists, and the request key they go out under. */
function catalogFormat(sp) {
  const upload = sp.upload_audio_format?.options;
  const values = Array.isArray(upload) ? upload.map((o) => o?.value ?? o).filter((v) => v && typeof v === "string") : [];
  if (values.length) {
    const { default: def } = sp.upload_audio_format;
    return { key: "upload_audio_format", values, def: values.includes(def) ? def : values[0] };
  }
  // Yue2 lists the file type as output_format and ignores the usual response_format, so a wav or flac choice came back as mp3.
  const listed = wordList(sp.output_format?.values);
  return listed && { key: "output_format", values: listed, def: sp.output_format.default ?? "mp3" };
}

function catalogLanguage(sp) {
  const values = wordList(sp.language?.values);
  return values && { values, def: sp.language.default };
}

/**
 * What a model takes of the settings that few models know: from its catalog row, else from the table
 * of known families. null: it takes none. undefined: nothing says.
 */
function takes(m, model) {
  const sp = m?.supported_parameters, pricing = m?.pricing;
  const rule = AUDIO_FAMILIES.find(([family]) => family.test(model))?.[1];
  return {
    samples: sp || pricing ? catalogSamples(pricing) : rule?.samples,
    format: sp ? catalogFormat(sp) : rule?.format,
    language: sp ? catalogLanguage(sp) : rule?.language,
  };
}

const isAuto = (language) => /^\s*auto\s*$/i.test(language);

/**
 * The request keys of the step's own settings, and what was left out: request key → why. `m` is the
 * model's catalog row. The estimate prices these keys too.
 */
export function ownAudioParams(n, m) {
  const f = n.fields, model = modelId(n), body = {}, leftOut = {};
  const put = (key, value) => { if (value != null) body[key] = value; };
  const putText = (key) => { if (filledText(f[key])) body[key] = f[key]; };
  const sp = m?.supported_parameters || null;
  const hasRange = !sp || (sp.min_duration != null && sp.max_duration != null);       // cat:duration
  const pricedBySecond = !sp || +(m.pricing || {}).per_second > 0;                      // cat:secduration
  const hasVoices = !sp || (Array.isArray(sp.voices) && sp.voices.length > 0);         // cat:voices
  const { samples, format, language } = takes(m, model);
  const unknown = (field) => `${field} was not sent: nothing says that ${model} takes it. Give the run a catalog that lists the model (--catalog), or clear the setting`;
  const unlisted = (field, allowed) => `${field} was not sent: ${model} takes ${allowed} — got ${JSON.stringify(String(f[field]).slice(0, 60))}. Change or clear the setting`;
  const words = (values) => values.slice(0, 12).filter(Boolean).join(", ") + (values.length > 12 ? ", …" : "");

  // A zero or false length (isUnset) is no length: left out, as the estimate prices it.
  // One outside the model's range goes out as the nearest end of it.
  const putDuration = () => {
    const asked = isUnset(f.duration) ? null : jsNumber(f.duration);
    if (asked == null) return;
    body.duration = Math.min(jsNumber(sp?.max_duration) ?? Infinity, Math.max(jsNumber(sp?.min_duration) ?? -Infinity, asked));
  };
  const putFormat = () => {
    const chosen = f.response_format;
    if (!filledText(chosen)) return;
    if (!format) { if (chosen !== "mp3") body.response_format = chosen; }
    else if (format.values.includes(chosen)) { if (chosen !== format.def) body[format.key] = chosen; }
    else if (chosen !== "mp3") leftOut[format.key] = unlisted("response_format", words(format.values));
  };
  // Each sample is billed, so the number goes only to a model that is known to take it.
  const putSamples = () => {
    if (samples === null) return;
    const field = samples?.key ?? "num_samples", asked = jsNumber(f[field]);
    if (asked == null) return;
    const count = Math.round(asked);
    if (!samples) leftOut[field] = unknown(field);
    else if (count < samples.min || count > samples.max) leftOut[field] = unlisted(field, `${samples.min} to ${samples.max}`);
    else if (count !== samples.def) body[field] = count;
  };
  const putLanguage = () => {
    const chosen = f.language;
    if (!filledText(chosen) || language === null) return;
    if (language?.values?.includes(chosen)) { if (chosen !== language.def) body.language = chosen; }
    else if (isAuto(chosen)) return;   // what a model does without the key
    else if (!language) leftOut.language = unknown("language");
    else if (language.values) leftOut.language = unlisted("language", words(language.values));
    else body.language = chosen;
  };

  if (n.type === "music") {
    // Nothing is sung in a sound effect.
    if (!SOUND_EFFECT_RE.test(`${model} ${m?.name ?? ""}`)) {
      putText("lyrics");
      if (f.instrumental === true || f.instrumental === "true") body.instrumental = true;
    }
    if (hasRange) putDuration();
    putSamples();
    putText("negative_prompt");
    put("seed", jsNumber(f.seed));
    putFormat();
  } else if (n.type === "tts") {
    if (hasVoices) putText("voice");
    putLanguage();
    const speed = jsNumber(f.speed);
    if (speed !== 1) put("speed", speed);
    putText("instructions");
    putFormat();
  } else if (n.type === "remix") {
    putText("lyrics");
    if (hasRange && pricedBySecond) putDuration();
    // A cover model whose catalog row lists no formats must not receive a stale response_format.
    if (!sp || format) putFormat();
  }
  return { body, leftOut };
}

/**
 * Faithful to the app's collectAudioParams: only what is filled in, defaults left out, extraJson
 * last. With an opt-in catalog the app's cat:* gates apply: a setting is left out only when the
 * model is IN the catalog and does not list it. No catalog: what every sound model may get goes out,
 * and the rest only to the families known to take it. `warn` is told what was left out.
 */
export function audioParams(n, catalog, warn = () => {}) {
  const { body, leftOut } = ownAudioParams(n, catItem(catalog, "audio", modelId(n)));
  Object.assign(body, extraParams(n.fields));
  for (const [key, message] of Object.entries(leftOut)) if (!Object.hasOwn(body, key)) warn(message);
  // After extraJson, which could ask for (and bill) several songs while the step keeps one link:
  // no count means one track at the model's default.
  if (n.type === "music" || n.type === "remix") {
    for (const key of Object.keys(body)) if (SONG_COUNT_RE.test(key)) delete body[key];
  }
  return body;
}
