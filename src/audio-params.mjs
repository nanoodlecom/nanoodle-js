/** The settings of a Music, Speech or Remix step as request keys. */
import { catItem, modelId } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { SONG_COUNT_RE } from "./model-rules.mjs";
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

/**
 * The spoken language of a Speech step: { send } when it goes out, { ignored } with the reason when a
 * filled-in one does not, else {}. It goes out only to a model whose row lists languages.
 *
 * Until December 2026 the editor filled in the first language of the list where the row names no
 * default, or says that the model detects the language by itself: "ar" for HeyGen. Nobody chose that
 * one, and an English text must not be read as Arabic. So there the first one goes out only when it was
 * picked: the editor saves a picked language as `languagePicked` too, and a wire or a setting counts.
 */
export function speechLanguage(f, catalog) {
  const listed = catItem(catalog, "audio", modelId({ fields: f }))?.supported_parameters?.language;
  const language = typeof f.language === "string" ? f.language.trim() : "";
  if (!Array.isArray(listed?.values) || !listed.values.length || !language) return {};
  if (language.toLowerCase() === "auto" || language === listed.default) return {};
  const byHand = `To ask for it, put {"language": ${JSON.stringify(language)}} into extraJson.`;
  if (!listed.values.includes(language)) {
    return { ignored: `the language "${language}" was not sent, because this model does not list it. ${byHand}` };
  }
  if (language === listed.values[0] && String(f.languagePicked ?? "").trim() !== language && (listed.default == null || listed.autodetect_when_omitted === true)) {
    return { ignored: `the language "${language}" was not sent, because the editor used to fill it in by itself. The model detects the language. ${byHand}` };
  }
  return { send: language };
}

/**
 * Faithful to the app's collectAudioParams: only what is filled in, defaults left out, extraJson
 * last. With an opt-in catalog the app's cat:* gates apply: a setting is left out only when the
 * model is IN the catalog and does not list it. No catalog: everything goes out.
 */
export function audioParams(n, catalog) {
  const f = n.fields, body = {};
  const put = (key, value) => { if (value != null) body[key] = value; };
  const putText = (key) => { if (filledText(f[key])) body[key] = f[key]; };
  const m = catItem(catalog, "audio", modelId(n));
  const sp = m?.supported_parameters || null;
  const hasRange = !sp || (sp.min_duration != null && sp.max_duration != null);       // cat:duration
  const pricedBySecond = !sp || +(m.pricing || {}).per_second > 0;                      // cat:secduration
  const hasVoices = !sp || (Array.isArray(sp.voices) && sp.voices.length > 0);         // cat:voices
  const formats = Array.isArray(sp?.output_format?.values) ? sp.output_format.values : null;
  // A zero or false length (isUnset) is no length: left out, as the estimate prices it.
  const putDuration = () => { if (!isUnset(f.duration)) put("duration", jsNumber(f.duration)); };
  // Yue2 catalogs the file type as output_format (mp3/wav/flac). The OpenAI response_format key is
  // ignored there, so a wav or flac choice came back as mp3.
  const putFormat = () => {
    const format = f.response_format;
    if (!filledText(format)) return;
    if (!formats) { if (format !== "mp3") body.response_format = format; }
    else if (formats.includes(format) && format !== (sp.output_format.default ?? "mp3")) body.output_format = format;
  };

  if (n.type === "music") {
    putText("lyrics");
    if (f.instrumental === true || f.instrumental === "true") body.instrumental = true;
    if (hasRange) putDuration();
    putText("negative_prompt");
    put("seed", jsNumber(f.seed));
    putFormat();
  } else if (n.type === "tts") {
    if (hasVoices) putText("voice");
    const speed = jsNumber(f.speed);
    if (speed !== 1) put("speed", speed);
    putText("instructions");
    put("language", speechLanguage(f, catalog).send);
    putFormat();
  } else if (n.type === "remix") {
    putText("lyrics");
    if (hasRange && pricedBySecond) putDuration();
    // A cover model whose catalog row lists no formats must not receive a stale response_format.
    if (!sp || formats?.length) putFormat();
  }
  Object.assign(body, extraParams(f));
  // After extraJson, which could ask for (and bill) several songs while the step keeps one link:
  // no count means one track at the model's default.
  if (n.type === "music" || n.type === "remix") {
    for (const key of Object.keys(body)) if (SONG_COUNT_RE.test(key)) delete body[key];
  }
  return body;
}
