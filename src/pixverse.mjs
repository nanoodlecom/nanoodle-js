import { isInputPort } from "./graph.mjs";

/** PixVerse V7 lists one provider with a smaller set of inputs than the model as a whole. */
export const PIXVERSE_V7 = "pixverse-v7";
const word = (value) => typeof value === "string" ? value.trim().toLowerCase() : value;
export const pixverseFal = (id, opts) => id === PIXVERSE_V7 && word(opts?.provider) === "fal";

const starts = ["imageUrl", "image", "image_url", "imageDataUrl"];
const extras = [
  "reference_images", "images", "referenceImages", "image_urls",
  "reference_videos", "videos", "referenceVideos", "video_urls", "videoUrl", "videoDataUrl",
  "reference_audios", "audios", "referenceAudios", "audio_urls", "audioUrl", "audioDataUrl", "last_image",
];
const present = (v) => v != null && v !== "" && !(Array.isArray(v) && !v.length);

/** The wire replaces every name of the start frame. A saved copy of the model or prompt cannot bypass the checks. */
export function falOptions(type, opts) {
  const { model, prompt, ...out } = opts;
  out.provider = "fal";
  for (const key of ["task", "mode"]) {
    const value = word(opts[key]);
    if (value == null || value === "") delete out[key];
    else out[key] = value;
  }
  for (const key of starts) if (type === "ivideo" || !present(out[key]) || (typeof out[key] === "string" && !out[key].trim())) delete out[key];
  return out;
}

/** Validate the job before generic video routing could drop an incompatible task or replace its mode. */
export function falProblem(type, opts, wired, prompt) {
  const sent = falOptions(type, opts), saved = starts.filter((key) => present(sent[key]));
  const image = type === "ivideo" || saved.length === 1, mode = image ? "image-to-video" : "text-to-video";
  const extraPort = wired.some((port) => port !== "image" && isInputPort({ type }, port));
  if ((type !== "tvideo" && type !== "ivideo") || (sent.task != null && sent.task !== "generate")
      || (sent.mode != null && sent.mode !== "auto" && sent.mode !== mode)
      || saved.length > 1 || saved.some((key) => typeof sent[key] !== "string")
      || extraPort || extras.some((key) => present(sent[key]))) {
    return "PixVerse V7 on fal takes text or one starting image. Choose auto for references.";
  }
  const text = String(prompt ?? "").trim();
  if (text.length > 2048 || new TextEncoder().encode(text).length > 2048) {
    return "PixVerse V7 on fal takes prompts up to 2048 UTF-8 bytes. Shorten the prompt or choose auto.";
  }
  return null;
}
