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

/* ---- games (nodes.mjs, game.mjs) ---- */

/** Repairs a Game step asks for at most, when the step sets none. It stops as soon as every check holds. */
export const GAME_ROUNDS = 3;

/** Draw 2D and Build 3D look at their own work and improve it at most this often, when the step sets no number. */
export const CRAFT_ROUNDS = 2;
/** Their reasoning effort when the step sets none. More made our four test pieces six times as expensive and only a little richer. */
export const CRAFT_EFFORT = "low";
/**
 * Models that build a whole game on their own: they plan the map, draw and animate the characters,
 * write the rules, and prove by playing that the game can be won. No catalog says so. A model gets
 * a row by doing it: `node scripts/mark-game-builders.mjs <model>` (it spends money) builds the
 * test games and prints the row. `games` counts the finished ones and `repairs` is the most that
 * one of them took. `effort` is the reasoning effort of the test, sent when the step has none: at
 * their own default some models think until the reply has no room left for a game.
 * Not marked, tested 2026-12-25: Claude Opus 5.6 and 5.5 finished one game of two each. Opus 5.6
 * sends nothing while it thinks. NanoGPT gives up on a silent attempt after about 6 minutes and
 * makes two. A small game, then a second Game step that adds one part, came through.
 * Any other chat model may be used. The step then says that nobody has seen it finish a game.
 */
export const GAME_BUILDERS = {
  "moonshotai/kimi-k3.1-pro": { games: 2, repairs: 1 },
  "google/gemini-4-helium": { games: 2, repairs: 2 },
  "openai/gpt-6.3-astra": { games: 2, repairs: 1 },
};

/* ---- images (nodes.mjs, requirements.mjs) ---- */

/**
 * Image models that take their shape as aspect_ratio beside the size, also when no catalog says so →
 * the shape sent when the step has none. For the others see listsAspectRatio (catalog.mjs): a leftover
 * fields.aspect must not go to a model that is not known to take it.
 */
export const ASPECT_RATIO_MODELS = { "bria/fibo-generate-1.5/text-to-image": "1:1" };

/**
 * Edit models that demand a FIXED, ORDERED set of input images. Nothing in the live catalog
 * declares a minimum — a full 215-model scan (2026-07-31) found no min_items/min_input_images
 * field, only free text — so the roles live here. The order IS the slot order: role 1 = the
 * `image` port, role 2 = `image2`, … (flux vto auto-detects the wearer either way, but a
 * garment-first send drifts the identity toward the garment photo's model).
 */
export const IMG_INPUT_ROLES = {
  "flux-pro/v1/vto": ["person", "garment"],
};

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

/* ---- audio (client.mjs, audio-params.mjs, nodes.mjs) ---- */

/** Native music endpoints take the text as prompt; lyrics stay separate. */
export const AUDIO_PROMPT_MODEL_RE = /(?:^|\/)(?:prompt-to-song|generate-bgm)$|(?:^|\/)mureka-ai\/[^/]+\/generate-song$|^minimax\/music-3$/i;
/** Yue2 takes it as style, beside lyrics (and audio for music-to-music). */
export const AUDIO_STYLE_MODEL_RE = /yue2-3b\/(?:text|music)-to-music$/i;
/** Keys that order more than one track. The steps keep one, so none is ever sent. */
export const SONG_COUNT_RE = /^n$|^number_of_songs$|generation_count|num_?songs|song_?count/i;
/** Covers a hosted source given as audio_url; other remix models take it as audio. */
export const AUDIO_URL_MODELS = new Set(["minimax/music-cover"]);
