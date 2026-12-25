/**
 * Opt-in model catalog (replace-prep: catalog gates behave like play RUNTIME_JS).
 *
 * Data-only: pass `{ catalog: { chat, image, video, audio, model3d, decision } }` to Workflow with
 * the raw arrays the NanoGPT public catalog endpoints return (/api/v1/models,
 * /api/v1/image-models, …). The library fetches one itself only where nothing
 * can run without it (model-lists.mjs). Every other gate
 * is permissive: no catalog, or a model absent from it, changes nothing, so
 * authored graphs keep their behavior offline. A KNOWN-incapable model has the
 * gated knob stripped (mirrors play's chatModelCan / rawCatItem). Wired media it
 * cannot take is refused before paying when the step is about it, else left out
 * with a warning.
 */

import { RETIRED_DECIDE_MODELS, ruleFor } from "./model-rules.mjs";

export function catItem(catalog, kind, id) {
  const wanted = String(id ?? "").trim();
  if (!catalog || !wanted) return null;
  const raw = catalog[kind];
  return (Array.isArray(raw) && raw.find((m) => m && m.id === wanted)) || null;
}

/**
 * Step type → the catalog list with its models. These are also exactly the steps that NanoGPT bills: a type that is
 * not here is a free local step, or one that no run takes, such as the `draw` of older graphs.
 */
export const MODEL_KINDS = {
  llm: "chat", vision: "chat", game: "chat", draw2d: "chat", build3d: "chat", decide: "decision", "decide-branch": "decision",
  image: "image", edit: "image", inpaint: "image",
  tvideo: "video", ivideo: "video", vedit: "video", lipsync: "video",
  music: "audio", remix: "audio", tts: "audio", transcribe: "audio", cleanvoice: "audio", splitsong: "audio", videosound: "audio",
  model3d: "model3d",
};

/** A node's model id, trimmed and otherwise verbatim. A Decide step's retired model is its successor. */
export function modelId(node) {
  const id = String(node.fields?.model ?? "").trim();
  const decides = node.type === "decide" || node.type === "decide-branch";
  return (decides && ruleFor(RETIRED_DECIDE_MODELS, id)) || id;
}

/** A node's options for its model. Only an object has any: spreading text would send each character as a key. */
export function modelOpts(node) {
  const opts = node.fields?.modelOpts;
  return opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {};
}

/**
 * True when a video model's PRICING block prices reference images even though its
 * supported_parameters never names the param (minimax-h3 ships that way). A billing
 * line for refs is the catalog stating the model takes them, so the ref gates accept
 * it as evidence; models with neither the param nor the pricing stay "no refs",
 * because an ignored-but-sent ref array is still charged.
 *
 * Also true for a billed `reference_to_video` MODE under per_second_by_mode or
 * per_second_by_mode_and_resolution (Gemini Omni Flash v1 / v1.1) — same class of
 * evidence as extra_reference_image. Exact key only; kling-o1's
 * reference_to_video_image / _video stay on the mode gate (different shape).
 */
export function pricingAdvertisesRefs(pricing) {
  if (!pricing) return false;
  if (pricing.included_reference_images != null || pricing.extra_reference_image != null) return true;
  const mm = pricing.per_second_by_mode || pricing.per_second_by_mode_and_resolution;
  return !!(mm && mm.reference_to_video != null);
}

/** Does the catalog say that this image model works from the picture alone, such as one that removes the background? */
export function takesNoPrompt(catalog, model) {
  return catItem(catalog, "image", model)?.supported_parameters?.prompt_length?.status === "not_applicable";
}

/** Permissive capability probe: false only when the catalog lists the model's capabilities without the flag. */
export function chatModelCan(catalog, model, flag) {
  const capabilities = catItem(catalog, "chat", model)?.capabilities;
  return !capabilities || !!capabilities[flag];
}

// Image→3D (Tripo) takes a photo only. Hunyuan Rapid takes text and an optional image.
// Mesh processors can be run offline from a saved graph without fetching the model list.
// mesh: null means that nobody knows. A wired mesh goes out, but none is asked for.
export const MODEL3D_IMAGE_DEFAULT = "tripo3d/v2.5";
const MODEL3D_TEXT_DEFAULT = "wavespeed-ai/hunyuan-3d-v3.1-rapid";

export function model3dInputMods(catalog, id) {
  const it = catItem(catalog, "model3d", id);
  const raw = it && (
    (Array.isArray(it.modalities) && it.modalities)
    || (it.architecture && Array.isArray(it.architecture.input_modalities) && it.architecture.input_modalities)
  );
  if (raw && raw.length) {
    const mods = raw.filter((x) => x === "image" || x === "text" || x === "3d");
    if (mods.length) return { image: mods.includes("image"), text: mods.includes("text"), mesh: mods.includes("3d") };
  }
  if (id === "hyper3d/rigging") return { image: true, text: false, mesh: true };
  if (id === "hyper3d/lowpoly") return { image: true, text: true, mesh: true };
  if (id === "tripo3d/segment") return { image: false, text: false, mesh: true };
  if (id === MODEL3D_IMAGE_DEFAULT) return { image: true, text: false, mesh: false };
  if (id === MODEL3D_TEXT_DEFAULT) return { image: true, text: true, mesh: false };
  return { image: true, text: true, mesh: null };
}

/**
 * What a 3D model returns, by its row: { returns, picture }, or {} when the catalog does not say. `picture` is the
 * port of its only picture; its description names what the pictures show.
 */
export function model3dReturns(catalog, id) {
  const row = catItem(catalog, "model3d", id), returns = row?.architecture?.output_modalities;
  if (!Array.isArray(returns)) return {};
  const ports = !returns.includes("image") ? [] : [["depth", /\bdepth\b/i], ["normals", /\bnormals\b/i], ["mask", /\b(mask|validity)\b/i]]
    .filter(([, named]) => named.test(row.description || "")).map(([port]) => port);
  return { returns, picture: ports.length === 1 ? ports[0] : undefined };
}

/** The input kinds the catalog states for a video model, or null when it says nothing about them. */
export function videoInputMods(catalog, model) {
  const a = catItem(catalog, "video", model)?.architecture || {};
  if (Array.isArray(a.input_modalities)) return a.input_modalities;
  return a.modality ? String(a.modality).split("->")[0].split("+") : null;
}

// Video-edit models that take a character/reference still AND a driver video but no text prompt
// (architecture image+video->video: Wan 2.2 Animate replace/animate, Kling / PixVerse motion
// control, P-Video Animate). Text+image+video "unified" models are excluded: for them an image
// usually switches the job to image→video and drops the source clip. Catalog miss → true.
export function vEditTakesImage(catalog, model) {
  if (!catItem(catalog, "video", model)) return true;
  const mods = videoInputMods(catalog, model) ?? [];
  return mods.includes("image") && mods.includes("video") && !mods.includes("text");
}
