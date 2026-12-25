/**
 * What single models need that no catalog says. Data only: how it is used is in the module named
 * at each table. The Python and Rust executors carry the same tables under the same names; keep
 * the order, so they can be compared line by line. (Prompt lengths: prompt-caps.mjs.)
 */

/**
 * The row of a table for a word out of a graph. "constructor" and "__proto__" are words too, and
 * looked up directly they would find what every object inherits.
 */
export function ruleFor(table, word) {
  return Object.hasOwn(table, word) ? table[word] : undefined;
}

/* ---- chat (client.mjs) ---- */

/** Chat models without sampling or thinking controls: temperature and reasoning_effort are left out. */
export const FIXED_SAMPLING_MODELS = new Set(["google/gemini-4-carbon"]);

/* ---- Decide (catalog.mjs) ---- */

/** Decision models NanoGPT took away → the one that took over. */
export const RETIRED_DECIDE_MODELS = { "perplexity/pplx-decider-v1.1-27b": "perplexity/pplx-decider-v1.2" };

/* ---- images (model-settings.mjs, requirements.mjs, tools.mjs) ---- */

/**
 * Image models that take their shape as aspect_ratio beside a size in megapixels → the shape sent
 * when the step has none. Only for a run without a catalog row, and only these: a leftover
 * fields.aspect must not go to any other model.
 */
export const ASPECT_RATIO_MODELS = { "bria/fibo-generate-1.5/text-to-image": "1:1" };

/** Sizes that a picture model takes beside the resolutions in its catalog row. */
export const EXTRA_IMAGE_SIZES = { "gpt-image-2.6-flare": ["960x960"], "gpt-image-2.6-sunburst": ["960x960"] };

/**
 * Edit models that demand a FIXED, ORDERED set of input images. Nothing in the live catalog
 * declares a minimum — a full 215-model scan (2026-07-31) found no min_items/min_input_images
 * field, only free text — so the roles live here. The order IS the slot order: role 1 = the
 * `image` port, role 2 = `image2`, … (flux vto auto-detects the wearer either way, but a
 * garment-first send drifts the identity toward the garment photo's model).
 */
export const IMG_INPUT_ROLES = {
  "flux-pro/v1/vto": ["person", "garment"],
  "google/virtual-try-on": ["person", "garment"],
  "bria/virtual-try-on": ["person", "garment"],
  "bria/product-holding": ["person", "product"],
};

/** The longest long and short side of a picture, for models that say so in their description only (picture-size.mjs). */
export const PICTURE_SIDES = { "bytedance/dreamactor-v2": [1920, 1080] };

/** Models whose listed price is for each started block of this many megapixels, which they say in their description only (area-pricing.mjs). */
export const PICTURE_BLOCKS = { "topaz/restore/image": 4 };

/** Models whose pictures are always SVG. */
export const SVG_MODELS = new Set(["ideogram/vector", "recraft-ai/recraft-vectorize/image-to-vector"]);

/* ---- 3D models (nodes.mjs, requirements.mjs) ---- */

/** Mesh models that also build from scratch. A wired mesh goes with input_mode "mesh", and only that mode needs one. */
export const MESH_MODE_MODELS = new Set(["hyper3d/lowpoly"]);

/* ---- LoRA (lora.mjs) ---- */

/** Words that must all be in a model id → the way it takes LoRAs, null for none. The first row that fits decides. */
export const LORA_FAMILIES = [
  [["spicy"], null],
  [["p-h3-image"], "ph3"],
  [["p-image"], "pimage"],
  [["klein"], "flux2klein"],
  [["flux-2"], "flux2dev"],
  [["z-image"], "zimage"],
  [["ltx"], "ltx"],
  [["minimax-h3"], "h3"],
  [["anima", "lora"], "anima"],
  [["qwen-image-2.1", "lora"], "qwen21"],
  [["lora", "krea"], "krea"],
  [["lora"], "flux"],
];
/** Families that take several, as lora_url_1, lora_scale_1, … The others take one. */
export const LORA_SLOTS = { flux2dev: 4, flux2klein: 3, zimage: 3, ltx: 3, krea: 3, h3: 3, anima: 3, qwen21: 3, ph3: 3 };
/**
 * A video model of a known family takes LoRAs. An image model must also be one of these: some of a
 * family's edit and base models refuse the parameters.
 */
export const IMAGE_LORA_RE = /flux-2-klein|flux-3\/klein\/(?:base\/)?text-to-image|minimax-h3\/(?:text-to-image|image-edit)|p-h3-image|(?:^|[-/])lora(?:$|[-/])/i;
export const IMAGE_NO_LORA_RE = /inpaint/i;

/* ---- AIR ids: custom-civitai, and catalog models named by their AIR (air.mjs) ---- */

export const CUSTOM_AIR_MODEL = "custom-civitai";
export const AIR_MODEL_RE = /^(?:persona|civitai|runware):/i;
/**
 * FLUX-family models are guidance-distilled (CFG=1), so a negative prompt has no effect and is left
 * out: 100/101 FLUX.1, 103/104 depth and canny, 106 kontext, 107 krea, 111 SRPO, 160 Flex.1,
 * 400 FLUX.2 and klein.
 */
export const AIR_NO_NEGATIVE_RE = /^runware:(?:100|101|103|104|106|107|111|160|400)@/i;

/* ---- video and music (model-settings.mjs) ---- */

/** Models that bill every sample they make → the key of the number of samples, its limits and its default, for a run without a catalog row. */
export const SAMPLE_COUNT_MODELS = [
  [/^mirelo-ai\/sfx2/i, { key: "num_samples", min: 1, max: 4, def: 2 }],
];

/* ---- audio (client.mjs, audio-params.mjs, nodes.mjs) ---- */

/** Native music endpoints take the text as prompt; lyrics stay separate. */
export const AUDIO_PROMPT_MODEL_RE = /(?:^|\/)(?:prompt-to-song|generate-bgm)$|(?:^|\/)mureka-ai\/[^/]+\/generate-song$|^minimax\/music-3$/i;
/** Yue2 takes it as style, beside lyrics (and audio for music-to-music). */
export const AUDIO_STYLE_MODEL_RE = /yue2-3b\/(?:text|music)-to-music$/i;
/** Song models that refuse a request without lyrics. */
export const AUDIO_LYRICS_MODEL_RE = /\/generate-song$|yue2-3b\/(?:text|music)-to-music$/i;
/** Sound effect models, told by their id or their name in the catalog. Nothing is sung there: lyrics and instrumental are left out. */
export const SOUND_EFFECT_RE = /(^|[\/\s._-])sfx|sound[\s_-]?effects?/i;
/** Models with their own key for the file type → that key, the types they take and the one they make without it. For a run without a catalog row. */
export const AUDIO_FORMAT_MODELS = [
  [/^mirelo-ai\/sfx2/i, { key: "upload_audio_format", values: ["wav", "mp3", "aac", "flac"], def: "wav" }],
];
/** Speech models that take a language. For a run without a catalog row. */
export const AUDIO_LANGUAGE_RE = /qwen[^/]*tts|seed-(?:speech-)?tts|^async\/tts-pro|^heygen\/heygen-voice/i;
/** Of those → the language that the editor used to fill in by itself. The others have a default, which is "Auto" or blank. */
export const FILLED_IN_LANGUAGES = [[/^heygen\/heygen-voice/i, "ar"]];
/** Keys that order more than one track. The steps keep one, so none is ever sent. */
export const SONG_COUNT_RE = /^n$|^number_of_songs$|generation_count|num_?songs|song_?count/i;
/** Covers a hosted source given as audio_url; other remix models take it as audio. */
export const AUDIO_URL_MODELS = new Set(["minimax/music-cover"]);
