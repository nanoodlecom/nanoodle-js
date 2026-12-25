/**
 * What a picture or video model cannot run without, and what a step has no port for. The catalog has no field for it, so
 * this goes by the tags, the input types and the words of the row. A run that lacks such an input would be refused by the
 * provider, or paid for a result that nobody asked for. Twin of imageNeeds and videoNeeds of the website.
 */
import { inputMods } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { NODE_TYPES, portIdx } from "./graph.mjs";

/** Models that need a picture although neither their tags nor their names say so. Live runs showed it. */
const NEEDS_PICTURE = new Set(["hidream-e1-1", "wan-2.6-image-edit", "vidu-q2-reference"]);

/** "mask" for models that repaint a marked area, "picture" for those that change one, else null. */
function imageNeed({ id, tags, capabilities }) {
  if (/inpaint|\/erase/i.test(id)) return "mask";
  const named = Array.isArray(tags) ? tags : [], edits = named.some((tag) => /^image-(?:edit|to-image)$/.test(tag)) || /[-/]edit\b/i.test(id);
  const fromText = named.some((tag) => /^(?:text-to-.*|image-generation)$/.test(tag));
  return NEEDS_PICTURE.has(id) || /upscal|image-to-image|img2img/i.test(id) || (capabilities?.image_to_image && edits && !fromText) ? "picture" : null;
}

/** A video row as the rules below read it. */
function videoRow(row) {
  const listed = row.supported_parameters || {}, tags = Array.isArray(row.tags) ? row.tags : [];
  return { id: row.id, tags: tags.map((tag) => String(tag).toLowerCase()), about: row.description || "", mods: inputMods(row), can: row.capabilities || {}, params: listed.parameters || listed };
}

/** "audio", "video", "picture", and "photo" for a reference picture that the row has no setting for. */
function videoNeeds({ id, tags, about, mods, can, params }) {
  const takes = (kind) => mods.includes(kind), needs = new Set();
  // Reference models take pictures, clips or sounds as they come.
  const refs = /reference-to-video/i.test(id) || ["reference_images", "reference_audios", "reference_audio", "reference_audio_urls"].some((key) => key in params);
  // A few talking heads list their picture or clip but not the voice.
  const face = mods.length === 1 && !takes("audio") && (tags.includes("avatar") || tags.includes("talking-avatar"));
  if (tags.includes("audio-driven") || (!takes("text") && !refs && (takes("audio") || face) && !/optional audio/i.test(about))) needs.add("audio");
  // Some models that only edit or lengthen a clip say they start from words too.
  const tasks = params.task?.options, jobs = (Array.isArray(tasks) ? tasks : []).map((option) => option?.value).filter(Boolean);
  if (params.videoUrl?.required || (jobs.length > 0 && jobs.every((job) => /^(?:edit|extend)$/.test(job))) || (takes("video") && !refs && !(takes("text") && takes("image")))) needs.add("video");
  if (can.image_to_video && can.text_to_video === false && !refs && !takes("video") && !takes("text")) needs.add("picture");
  if (!takes("image") && !Object.keys(params).some((key) => /image|photo/i.test(key))
      && /\b(?:using|with)\b[^.;]*\breference (?:photo|image|picture)/i.test(about) && !/optional [^.]*\bimage/i.test(about)) needs.add("photo");
  return needs;
}

/** What each step has no port for. Video edit has one for the sound of a lip-sync to a clip. */
const NO_PORT = { tvideo: ["audio", "video", "picture"], ivideo: ["audio", "video"], vedit: ["audio"] };

function videoLack(type, needs) {
  if (needs.has("photo")) return "photo";
  return type === "vedit" && needs.has("video") ? undefined : NO_PORT[type]?.find((need) => needs.has(need));
}

/** Is this a model for the Avatar step: a portrait or a stock face that speaks, two people, or a video for a song? */
function isAvatar({ tags, mods, can, params }, category, needs) {
  if (mods.includes("video")) return false;
  const single = ["people", "generation_mode"].some((key) => Array.isArray(params[key]?.options) && params[key].options.some((option) => option?.value === "single"));
  const two = !single && ("left_audio" in params || "right_audio" in params);
  if (two) return !!can.audio_input && !!can.image_to_video && "left_audio" in params && "right_audio" in params;
  if (["reference_audios", "reference_audio", "reference_audio_urls"].some((key) => key in params)) return false;
  const soundOnly = String(mods) === "audio", face = tags.some((tag) => /^(?:avatar|lip-sync|talking-avatar)$/.test(tag)) || /avatars?/i.test(category || "");
  if ((can.audio_input || needs.has("audio")) && (can.image_to_video || (soundOnly && face))) return true;
  return !!can.audio_input && soundOnly && ["audio_url", "audioUrl", "audioDataUrl"].some((key) => key in params);
}

/** The first step that can run this video model, by its title. */
function stepFor(row, needs, category) {
  const { can, mods } = row;
  const offers = {
    tvideo: () => can.text_to_video && !(mods.includes("video") && !mods.includes("image")),
    ivideo: () => can.image_to_video, vedit: () => can.video_to_video, lipsync: () => isAvatar(row, category, needs),
  };
  const type = Object.keys(offers).find((step) => offers[step]() && !videoLack(step, needs));
  return type && NODE_TYPES[type].title;
}

const WORDS = { picture: "a picture", mask: "a brushed area", audio: "a sound", video: "a video" };
const refusal = (message) => new NanoodleError(message, { code: "unsupported-model-input" });

/** Throw when the model of this row needs something that the step has no port for. */
export function checkNeeds(type, row) {
  let need, step;
  if (type === "image" || type === "edit") {
    const needs = imageNeed(row);
    if (needs === "mask" || type === "image") need = needs;
    step = NODE_TYPES[needs === "mask" ? "inpaint" : "edit"].title;
  } else {
    const video = videoRow(row), needs = videoNeeds(video);
    need = videoLack(type, needs);
    if (need && need !== "photo") step = stepFor(video, needs, row.category);
  }
  if (!need) return;
  if (need === "photo") throw refusal("This model needs a reference picture, which nanoodle can’t send yet. Pick another model.");
  throw refusal(step ? `This model needs ${WORDS[need]}. Use it on the ${step} step.` : `This model needs ${WORDS[need]}, which this step can’t take. Pick another model.`);
}

/**
 * Throw when more ports of one kind are wired than the model takes. The run would be paid for without the rest. The ports
 * count in their order, and a gap between them is no place.
 * @param {string[]} wired those that bring something
 * @param {{ cap: number, model: string, nameOf: (port: string) => string, kind: string }} takes cap: 0 when the model has no such input
 */
export function checkPortCap(wired, { cap, model, nameOf, kind }) {
  const over = [...wired].sort((a, b) => portIdx(a) - portIdx(b))[cap], name = over && nameOf(over);
  if (!over) return;
  if (!cap) throw refusal(`nanoodle can’t send “${name}” to ${model}. Remove that wire or pick another model.`);
  throw refusal(kind === "image" ? `nanoodle’s picture limit for ${model} is ${cap}. Remove the wire to “${name}” or pick another model.`
    : `${model} takes up to ${cap} of these. Remove the wire to “${name}” or pick another model.`);
}
