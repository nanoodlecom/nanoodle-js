/**
 * What a step can take on a wire into a setting: the choices and ranges of the controls that the editor shows for its
 * model, read from the catalog row. wired-settings.mjs fits the text of a wire to them.
 */
import { catalogFormat, trackModes, wordList } from "./audio-params.mjs";
import { catItem, MODEL_KINDS, modelId, modelOpts } from "./catalog.mjs";
import { rowOptions } from "./image-options.mjs";
import { SOUND_EFFECT_RE, TEMPERATURE_LOCKED_RE } from "./model-rules.mjs";
import { choicesOf, imageLists, imageSettings, rangeOf, rangeValues, sampleRule, videoSettings } from "./model-settings.mjs";
import { videoLoraOn } from "./price-tables.mjs";
import { sourceShape } from "./source-shape.mjs";
import { showWhenOK, videoEntry, videoMode } from "./video-reference.mjs";

/** The sizes offered for a picture model that lists none. Such a model gets any other size as well. */
const PICTURE_SIZES = [["1024x1024", "square"], ["1024x1536", "portrait"], ["1536x1024", "landscape"], ["auto", "auto"]];
/** The same for a Text to video or Image to video model with a shape or a length that its row does not describe. */
const CLIP_SHAPES = ["16:9", "9:16", "1:1"], CLIP_LENGTHS = ["5", "10"];
const SOUND_TYPES = ["mp3", "opus", "aac", "flac", "wav", "pcm"];
/** More samples than this are no list of choices. */
const MOST_SAMPLES = 16;

const list = (values) => ({ options: values.map((v) => [v, v]) });
const upTo = (min, max) => list(Array.from({ length: max - min + 1 }, (_, i) => String(min + i)));

/** The options that a picture model declares, in the form of a video entry. */
function pictureEntry(row) {
  const params = {};
  for (const [key, { values, min, max, int, default: def, only, hidden }] of Object.entries(rowOptions(row))) {
    params[key] = {
      label: (key[0].toUpperCase() + key.slice(1)).replaceAll("_", " "), default: def, hidden, showWhen: only && { [only[0]]: only[1] },
      ...(values ? { type: "select", options: values.map((value) => ({ value })) } : min != null ? { type: int ? "integer" : "number", min, max } : {}),
    };
  }
  return { params, defaults: {}, pricing: row.pricing || {} };
}

function pictureSettings(node, row) {
  const { sizes, shapes } = imageLists(node, row), { send } = imageSettings(node, row, modelOpts(node));
  const { fixed_image_count: fixed, max_output_images: most } = row.supported_parameters ?? {};
  const out = [{ port: "size", label: "size", ...(sizes.length ? list(sizes) : { options: PICTURE_SIZES, free: true }), saved: send.size }];
  if (shapes) out.push({ port: "aspect", label: "aspect", ...list(shapes), saved: send.aspect_ratio });
  const match = node.type !== "image" && sizes.length ? sourceShape(shapes ?? sizes) : null;
  if (match) out.at(-1).match = match.value ?? "";
  if (fixed > 1) out.push({ port: "variations", label: "variations", ...list([String(fixed)]), locked: true });
  else if (most > 1 && (node.type === "image" || modelOpts(node).vector_operation !== "convert")) out.push({ port: "variations", label: "variations", ...upTo(1, most) });
  out.push({ port: "seed", label: "Seed", int: true });
  return out;
}

function clipSettings(node, row, { params }) {
  const { send } = videoSettings(node, row), out = [], makesClip = node.type === "tvideo" || node.type === "ivideo";
  const add = (port, key, takes) => out.push({ port, label: port, saved: send[key], ...takes });
  // A resolution that says it is for LoRAs does nothing without one.
  const forLora = node.type !== "vedit" && /\blora\b/i.test(params.resolution?.label ?? "") && !videoLoraOn(node.fields);
  const resolutions = forLora ? [] : choicesOf(params.resolution);
  if (resolutions.length) add("resolution", "resolution", { options: resolutions });
  const shapeKey = ["aspect_ratio", "orientation", "resolution_ratio"].find((key) => params[key]), shapes = choicesOf(params[shapeKey]);
  if (shapes.length) add("aspect", shapeKey, { options: shapes });
  else if (shapeKey && makesClip) add("aspect", shapeKey, list(CLIP_SHAPES));
  const sizes = choicesOf(params.size);
  if (sizes.length) add("size", "size", { options: sizes });
  const lengthKey = params.duration ? "duration" : "seconds", length = params[lengthKey];
  if (length) {
    const seconds = (values) => ({ options: values.map((v) => [v, `${v} sec`]) }), range = rangeOf(length);
    const listed = choicesOf(length, send.size ?? modelOpts(node).size), values = rangeValues(length);
    add("duration", lengthKey, { time: true, ...(listed.length ? { options: listed } : values.length ? seconds(values) : range ?? seconds(CLIP_LENGTHS)) });
  }
  const rule = sampleRule(node, row);
  if (rule && rule.max - rule.min <= MOST_SAMPLES) out.push({ port: rule.key, label: "samples", ...upTo(rule.min, rule.max) });
  const rateKey = params.fps ? "fps" : "frames_per_second", rates = choicesOf(params[rateKey]);
  if (rates.length) add("fps", rateKey, { options: rates });
  return out;
}

/** A voice that no model lists can be one of your own. Its id has no spaces. */
const isOwnVoice = (catalog) => (voice) => !/\s/.test(voice) && !catalog.audio.some((row) => row?.supported_parameters?.voices?.includes?.(voice));

function soundSettings(node, row, catalog) {
  const sp = row.supported_parameters ?? {}, out = [];
  const add = (port, label, takes) => out.push({ port, label, ...takes });
  const limits = (d) => ({ min: d.min, max: d.max });
  if (node.type === "transcribe") {
    const languages = wordList(sp.supported_languages) ?? [];
    add("language", "language", { ...list([...new Set(["auto", ...languages])]), own: (word) => !languages.length && !/\s/.test(word) });
    return out;
  }
  const hasLength = sp.min_duration != null && sp.max_duration != null, length = { min: sp.min_duration, max: sp.max_duration, time: true };
  const format = catalogFormat(sp), types = list(format?.values ?? SOUND_TYPES);
  if (node.type === "music") {
    if (hasLength) add("duration", "Duration (sec)", length);
    const rule = sampleRule(node, row), most = Number.isFinite(rule?.max) ? rule.max : rule?.def;
    if (rule?.def != null && most - rule.min <= MOST_SAMPLES) add(rule.key, "Samples", upTo(rule.min, most));
    add("seed", "Seed", { int: true });
    add("response_format", "Format", types);
    if (!SOUND_EFFECT_RE.test(`${modelId(node)} ${row.name ?? ""}`)) add("instrumental", "Instrumental (no vocals)", { onoff: true });
  } else if (node.type === "tts") {
    if (wordList(sp.voices)) add("voice", "Voice", { ...list(sp.voices), own: isOwnVoice(catalog) });
    const languages = wordList(sp.language?.values);
    if (languages) {
      const def = sp.language.default ?? languages.find((v) => /^auto$/i.test(v)) ?? "";
      add("language", "Language", { options: (languages.includes(def) ? languages : [def, ...languages]).map((v) => [v, v || "Auto"]) });
    }
    add("speed", "Speed", { min: 0.25, max: 2 });
    add("response_format", "Format", types);
  } else {
    if (hasLength && row.pricing?.per_second > 0) add("duration", "Duration (sec)", length);
    if (format) add("response_format", "Format", types);
    const modes = trackModes(sp);
    if (modes.length) add("music_mode", "What to do with the track", list(modes));
    if (sp.strength) add("strength", "Strength", limits(sp.strength));
    if (sp.repainting_start) add("repainting_start", "Repaint or extend from (sec)", { ...limits(sp.repainting_start), time: true });
    if (sp.repainting_end) add("repainting_end", "Repaint or extend to (sec)", { ...limits(sp.repainting_end), time: true });
  }
  return out;
}

/** A chat model has these with or without a list that knows it. */
function chatControls(model, row) {
  const out = TEMPERATURE_LOCKED_RE.test(model) ? [] : [{ port: "temperature", label: "temperature", min: 0, max: 2 }];
  if (!row?.capabilities || row.capabilities.reasoning) out.push({ port: "showThinking", label: "show thinking", onoff: true });
  return out;
}

const PIECE = [{ port: "start", label: "start (sec)", min: 0, time: true }, { port: "length", label: "length (sec)", min: 0, time: true }];
const PLACED = [
  { port: "scale", label: "Size (%)", min: 1, max: 400, percent: true }, { port: "x", label: "Left to right (%)", min: 0, max: 100, percent: true },
  { port: "y", label: "Top to bottom (%)", min: 0, max: 100, percent: true }, { port: "start", label: "Start (s)", min: 0, time: true },
];
const SIDES = [{ port: "width", label: "width (px)", min: 1, int: true }, { port: "height", label: "height (px)", min: 1, int: true }];

/**
 * The settings of a step with its fields (its model among them): null when no list has the model, so that no text can be
 * read. Else
 * - settings(fields): the plain ones that the model has: [{ port, label, options: [[value, label], …] or min and max, time,
 *   int, percent, onoff, saved, match, free, own, locked }]. One can change which choices another has. `time`: a length.
 *   `percent`: "30%" is the number 30. `onoff`: a switch. `saved`: what goes out for the value in the fields. `match`: an edit can take the shape of its picture, "" or the choice that says so.
 *   `free`: any text will do, `own(text)`: this one will. `locked`: the model leaves no choice.
 * - entry: its options and their defaults, as in videoEntry, or null for a step without ports for them. jobKey: the one that
 *   follows from what is wired in
 * - applies(showWhen, fields): are the other choices such that an option with this showWhen counts?
 * - elsewhere(key): does another model of the list have this option?
 */
export function settingKit({ type, fields }, catalog) {
  const kind = MODEL_KINDS[type];
  if (!kind) return { settings: () => (type === "resize" ? SIDES : type === "overlayvideo" ? PLACED : PIECE), entry: null };
  const model = modelId({ fields }), row = catItem(catalog, kind, model);
  if (type === "llm") return { settings: () => chatControls(model, row), entry: null };
  if (!row) return null;
  if (kind === "audio") return { settings: (own) => soundSettings({ type, fields: own }, row, catalog), entry: null };
  const video = kind === "video", entry = video ? videoEntry(catalog, model) : pictureEntry(row);
  const read = video ? clipSettings : pictureSettings;
  const optionsOf = (other) => (video ? other.supported_parameters?.parameters ?? other.supported_parameters ?? {} : rowOptions(other));
  return {
    settings: (own) => read({ type, fields: own }, row, entry), entry, jobKey: video ? videoMode(type, entry)?.key : null,
    applies: (showWhen, own) => showWhenOK(showWhen, video ? modelOpts({ fields: own })
      : { size: imageSettings({ type, fields: own }, row).send.size, ...modelOpts({ fields: own }) }, entry),
    elsewhere: (key) => catalog[kind].some((other) => other && Object.hasOwn(optionsOf(other), key)),
  };
}
