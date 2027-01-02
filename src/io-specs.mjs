import { MOVE_LIST, MOVE_PACKS, TAKES } from "./humanoid/catalog.mjs";
import { CRAFT_EFFORT, CRAFT_ROUNDS, GAME_ROUNDS, HARDWARE_ROUNDS } from "./model-rules.mjs";

/** Which node types contribute user inputs, and with what fields (mirrors play.html INPUT_SPECS). */
export const INPUT_SPECS = {
  text:    [{ f: "text",   label: "Text",  kind: "textarea" }],
  upload:  [{ f: "image",  label: "Image", kind: "image" }],
  aupload: [{ f: "audio",  label: "Audio", kind: "audio" }],
  vupload: [{ f: "video",  label: "Video", kind: "video" }],
  mupload: [{ f: "model",  label: "3D file", kind: "model3d" }],
  dupload: [{ f: "document", label: "Document", kind: "document" }],
  llm:     [{ f: "prompt", label: "Prompt", kind: "textarea" },
            { f: "system", label: "System prompt", kind: "textarea", optional: true, def: "You are a helpful, concise assistant." }],
  game:    [{ f: "prompt", label: "Game idea", kind: "textarea" },
            { f: "game", label: "Game to change", kind: "textarea", optional: true }],
  draw2d:  [{ f: "prompt", label: "Drawing", kind: "textarea" }],
  skeleton: [{ f: "prompt", label: "Fitting notes", kind: "textarea", optional: true }],
  localskeleton: [{ f: "prompt", label: "Fitting notes", kind: "textarea", optional: true }],
  build3d: [{ f: "prompt", label: "3D model", kind: "textarea" }],
  circuit: [{ f: "prompt", label: "What should it do?", kind: "textarea" }],
  case:    [{ f: "prompt", label: "What should the case be like?", kind: "textarea" }],
  program: [{ f: "prompt", label: "What should it do?", kind: "textarea" }],
  trainnet: [{ f: "prompt", label: "What should it learn?", kind: "textarea" }],
  artdirector: [{ f: "prompt", label: "Design brief", kind: "textarea" }],
  facerig: [{ f: "prompt", label: "Face notes", kind: "textarea", optional: true }],
  animated: [{ f: "prompt", label: "How should it move?", kind: "textarea" }],
  motiondirector: [{ f: "prompt", label: "How should it move?", kind: "textarea" }],
  image:   [{ f: "prompt", label: "Image prompt", kind: "textarea" }],
  tvideo:  [{ f: "prompt", label: "Video prompt", kind: "textarea" }],
  music:   [{ f: "prompt", label: "Style / prompt", kind: "textarea" }],
  remix:   [{ f: "prompt", label: "Style / direction", kind: "textarea" }],
  tts:     [{ f: "prompt", label: "Text to speak", kind: "textarea" }],
  videosound: [{ f: "prompt", label: "What you want to hear", kind: "textarea" }],
  // Optional: image-only 3D models run with a photo and no prompt.
  model3d: [{ f: "prompt", label: "3D prompt", kind: "textarea", optional: true }],
  endpoint:[{ f: "prompt", label: "Prompt", kind: "textarea" }],
  lettering: [{ f: "text", label: "Words", kind: "textarea" }],
  vlettering: [{ f: "text", label: "Words", kind: "textarea" }],
  qr: [{ f: "text", label: "Link or text", kind: "textarea" }],
};

// Option lists verbatim from play.html (SIZES line 897, DURATIONS line 3232).
// Sizes, aspect ratios and durations depend on the chosen model ("2k", "8"…), so
// those lists are suggestions (open: true), as are provider-defined reasoning efforts
// and endpoint modes that may carry a route. Every other select accepts only its options.
const SIZES = ["1024x1024", "1024x1536", "1536x1024", "auto"];
const DURATIONS = ["5", "10"];
// With an existing clip or sound there is no fixed aspect or duration.
// A missing override must leave the choice to the source and model.
const EDIT_DIMENSIONS = [
  { f: "size", label: "Size", kind: "select", def: "" },
  { f: "resolution", label: "Resolution", kind: "select", def: "" },
  { f: "aspect", label: "Aspect ratio", kind: "select", options: ["16:9", "9:16", "1:1", "4:3", "3:4"], open: true },
  { f: "duration", label: "Duration", kind: "select", options: DURATIONS, open: true },
  { f: "fps", label: "Frames per second", kind: "select", def: "" },
  { f: "num_samples", label: "Samples", kind: "number" },
];
export const VIDEO_TRANSITIONS = ["crossfade", "wipeleft", "wiperight", "wipeup", "wipedown"];

/** The materials of vendor/qr. "plain" is a color with no texture. */
const QR_TEXTURES = ["plain", "hedge", "grass", "moss", "snow", "ice", "sand", "slate", "blackMarble", "whiteMarble", "paving", "concrete", "brick", "terracotta", "plaster",
  "walnut", "oak", "paleWood", "cork", "velvet", "linen", "cotton", "denim", "wool", "leather", "rust"];

/** The films of vendor/motion. Their module reads the settings as they were saved, and refuses what it can't read (motion.mjs). */
export const MOTION_FILMS = ["particles", "animate2d", "transitionimage"];
export const IMAGE_TRANSITIONS = ["particlemorph", "inktransition"];
export const INK_DEFAULTS = { hold: "6", seed: "42", color: "#0a1320" };
export const MOTION_STEPS = [...MOTION_FILMS, "motiondirector"];
const SCENES = ["fireflies", "current", "stars", "aurora", "petals", "galaxy", "rain"];
const MOTION_LENGTH = { f: "duration", label: "Length (s)", kind: "number", min: 1, max: 30, def: "5" };
const MOTION_SHAPE = { f: "aspect", label: "Shape", kind: "select", options: ["16:9", "9:16", "1:1"], def: "16:9" };
function transitionSettings(hold, seed) {
  return [
    { f: "playback", label: "Playback", kind: "select", options: ["loop", "once"], def: "loop" },
    { f: "hold", label: "Hold each end (%)", kind: "number", min: 0, max: 40, def: hold },
    { ...MOTION_LENGTH, def: "8" }, MOTION_SHAPE,
    { f: "seed", label: "Pattern seed", kind: "number", min: 0, max: 9999, def: seed },
    { f: "plan", label: "Motion plan", kind: "textarea" },
  ];
}
const SCENE_SETTINGS = [
  { f: "density", label: "Density", kind: "select", options: ["light", "medium", "dense"], def: "medium" },
  { f: "cycles", label: "Particle loops", kind: "number", min: 1, max: 4, def: "1" },
  { f: "seed", label: "Pattern seed", kind: "number", min: 0, max: 9999, def: "1" },
];

// The Game input name and the one step that produces its recipe.
export const GAME_NETWORKS = { collision: "collisionnet", effects: "effectsnet", steering: "steeringnet", voice: "voicenet" };
/** A game's own networks from Train Network: trained, trained2, … */
export const TRAINED_PORT_RE = /^trained\d*$/;
export const TRAINED_MAX = 4;
export const GAME_NETWORK_STEPS = Object.values(GAME_NETWORKS);
export const ASSET_STEPS = ["spellforge", "livingworlds"];
const SEED = { f: "seed", label: "Seed", kind: "number", min: 0, max: 9999, def: "1" };
const COLOR = { f: "color", label: "Accent color", kind: "text", def: "" };
const PLAN = { f: "plan", label: "Design plan", kind: "textarea" };
const SPELLS = ["portal", "fireball", "lightning", "bloom", "frost", "nova", "void", "tide"];
const percent = (f, label, def) => ({ f, label, kind: "number", min: 0, max: 100, def: String(def) });

const gameSettings = (options) => [
  { f: "style", label: "Style", kind: "select", options, def: options[0] },
  percent("strength", "Strength (%)", 70),
  SEED,
];

const CRAFT_SETTINGS = [
  { f: "model", label: "Model", kind: "model" },
  { f: "rounds", label: "Improvements at most", kind: "number", def: String(CRAFT_ROUNDS) },
  { f: "reasoningEffort", label: "Reasoning effort", kind: "select", options: ["default", "low", "medium", "high"], open: true, def: CRAFT_EFFORT },
];

const HARDWARE_SETTINGS = [CRAFT_SETTINGS[0], { f: "rounds", label: "Repairs at most", kind: "number", def: String(HARDWARE_ROUNDS) }, CRAFT_SETTINGS[2]];

/**
 * Per-node knobs that are not part of the IO shape (mirrors play.html SETTING_SPECS).
 * `when: [field, value]`: it counts only while that field has that value. A form can hide it otherwise. `always`: with a wire into this port it counts anyway.
 * `needs`: listed only when this input port is wired.
 * `onlySet`: listed only when the workflow holds a value. `unlessSet`: not listed when each of those fields holds one or is wired.
 */
export const SETTING_SPECS = {
  llm: [
    { f: "model", label: "Model", kind: "model" },
    { f: "temperature", label: "Temperature", kind: "number", def: "0.8" },
    { f: "maxTokens", label: "Max tokens", kind: "number" },
    { f: "format", label: "Output format", kind: "select", options: ["Text", "JSON"], def: "Text" },
    { f: "reasoningEffort", label: "Reasoning effort", kind: "select", options: ["default", "low", "medium", "high"], open: true, def: "default" },
    { f: "showThinking", label: "Show thinking", kind: "boolean" },
  ],
  collisionnet: gameSettings(["rubber", "stone", "gel"]),
  effectsnet: gameSettings(["sparks", "dust", "bloom"]),
  steeringnet: gameSettings(["seek", "orbit", "evade"]),
  game: [
    { f: "model", label: "Model", kind: "model" },
    { f: "rounds", label: "Repairs at most", kind: "number", def: String(GAME_ROUNDS) },
    { f: "reasoningEffort", label: "Reasoning effort", kind: "select", options: ["default", "low", "medium", "high"], open: true, def: "default" },
  ],
  draw2d: CRAFT_SETTINGS,
  skeleton: [CRAFT_SETTINGS[0]],
  moveset: [
    { f: "moves", label: "Clips", kind: "select", open: true, options: [...Object.keys(MOVE_PACKS), ...MOVE_LIST], def: "All" },
    { f: "take", label: "Take", kind: "select", options: [...TAKES.map(String), "0"], def: "1" },
    { f: "speed", label: "Playback speed", kind: "number", min: 0.25, max: 3, def: "1" },
  ],
  build3d: CRAFT_SETTINGS,
  circuit: HARDWARE_SETTINGS,
  case: HARDWARE_SETTINGS,
  program: HARDWARE_SETTINGS,
  trainnet: [...CRAFT_SETTINGS, { f: "training", label: "Training", kind: "select", options: ["quick", "normal", "long"], def: "normal" }],
  artdirector: [
    CRAFT_SETTINGS[0],
    { f: "target", label: "Design for", kind: "select", options: ASSET_STEPS, def: "spellforge" },
    { f: "plan", label: "Starting plan", kind: "textarea" },
  ],
  spellforge: [
    { f: "spell", label: "Spell", kind: "select", options: SPELLS, def: "portal" },
    { f: "blendWith", label: "Second spell", kind: "select", options: SPELLS, def: "void" },
    percent("blend", "Second spell (%)", 0),
    percent("intensity", "Intensity (%)", 65),
    SEED,
    { f: "duration", label: "Length (s)", kind: "number", min: 0.5, max: 8, def: "2" },
    { f: "frames", label: "Frames", kind: "number", min: 4, max: 32, def: "16" },
    COLOR, PLAN,
  ],
  livingworlds: [
    { f: "biome", label: "Biome", kind: "select", options: ["meadow", "alpine", "sakura", "ember", "lagoon", "frost"], def: "meadow" },
    SEED,
    percent("relief", "Relief (%)", 55),
    percent("forest", "Forest (%)", 55),
    percent("village", "Village (%)", 55),
    percent("river", "River (%)", 55),
    COLOR, PLAN,
  ],
  facerig: [CRAFT_SETTINGS[0], CRAFT_SETTINGS[2]],
  voicenet: [
    { f: "speaker", label: "Voice", kind: "select", options: ["bright", "warm", "clear", "deep"], def: "bright" },
    { f: "delivery", label: "Delivery", kind: "select", options: ["natural", "upbeat", "gentle"], def: "natural" },
    { f: "pace", label: "Pace (%)", kind: "number", min: 75, max: 125, def: "100" },
    { f: "pronunciations", label: "Pronunciations", kind: "textarea" },
    { f: "cast", label: "Cast", kind: "textarea" },
  ],
  lipsync3d: [
    { f: "mode", label: "Speech source", kind: "select", options: ["recording", "game"], def: "recording" },
    { f: "take", label: "Gesture take", kind: "number", min: 1, max: 8, def: "1" },
    { f: "strength", label: "Speech strength", kind: "number", min: 0.25, max: 1.5, def: "1" },
    { f: "expression", label: "Expression", kind: "select", options: ["neutral", "happy", "worried", "surprised", "focused"], def: "neutral" },
    { f: "blink", label: "Blink", kind: "boolean", def: true },
    { f: "dialogue", label: "English dialogue", kind: "textarea" },
    { f: "cues", label: "Mouth cues (JSON)", kind: "textarea" },
  ],
  animated: [
    CRAFT_SETTINGS[0],
    { f: "clip", label: "Clip name", kind: "text", def: "Motion" },
    { f: "duration", label: "Length (s)", kind: "number", min: 0.25, max: 30, def: "2" },
    { f: "loop", label: "Loop", kind: "boolean", def: true },
    { f: "rounds", label: "Repairs at most", kind: "number", min: 0, max: 6, def: String(CRAFT_ROUNDS) },
    CRAFT_SETTINGS[2],
  ],
  motiondirector: [
    { f: "model", label: "Model", kind: "model" },
    { f: "target", label: "Animation", kind: "select", options: ["animate2d", ...IMAGE_TRANSITIONS], def: "animate2d" },
    { f: "plan", label: "Starting plan", kind: "textarea" },
  ],
  vision: [
    { f: "model", label: "Model", kind: "model" },
    { f: "q", label: "Question", kind: "textarea", def: "Describe this image." },
  ],
  decide: [
    { f: "model", label: "Model", kind: "model" },
    { f: "mode", label: "Decide", kind: "select", options: ["pick", "choose", "score", "yesno"], def: "pick" },
    { f: "question", label: "Question", kind: "textarea" },
    { f: "options", label: "Labels (one per line)", kind: "textarea" },
    { f: "levels", label: "Scale (worst → best, one per line)", kind: "textarea", def: "poor\nokay\ngood\ngreat" },
    { f: "gate", label: "Gate: stop downstream on no", kind: "boolean" },
  ],
  image: [
    { f: "model", label: "Model", kind: "model" },
    { f: "size", label: "Image size", kind: "select", options: SIZES, open: true, def: "1024x1024" },
    { f: "aspect", label: "Aspect ratio", kind: "select", def: "" },
    { f: "variations", label: "Variations", kind: "number", def: "1" },
    { f: "seed", label: "Seed", kind: "number" },
    { f: "negativePrompt", label: "Negative prompt", kind: "textarea" },
    { f: "steps", label: "Steps", kind: "number" },
    { f: "guidance", label: "Guidance", kind: "number" },
    { f: "promptExpansion", label: "Prompt expansion", kind: "boolean" },
  ],
  edit: [
    { f: "model", label: "Model", kind: "model" },
    { f: "prompt", label: "Edit instruction", kind: "textarea" },
    { f: "size", label: "Image size", kind: "select", options: SIZES, open: true, def: "1024x1024" },
    { f: "aspect", label: "Aspect ratio", kind: "select", def: "" },
    { f: "variations", label: "Variations", kind: "number", def: "1" },
    { f: "seed", label: "Seed", kind: "number" },
  ],
  tvideo: [
    { f: "model", label: "Model", kind: "model" },
    { f: "size", label: "Size", kind: "select", def: "" },
    { f: "resolution", label: "Resolution", kind: "select", def: "" },
    { f: "aspect", label: "Aspect ratio", kind: "select", options: ["16:9", "9:16", "1:1", "4:3", "3:4"], open: true, def: "16:9" },
    { f: "duration", label: "Duration", kind: "select", options: DURATIONS, open: true, def: "5" },
    { f: "fps", label: "Frames per second", kind: "select", def: "" },
    { f: "num_samples", label: "Samples", kind: "number" },
  ],
  ivideo: [
    { f: "model", label: "Model", kind: "model" },
    { f: "prompt", label: "Motion prompt", kind: "textarea" },
    { f: "size", label: "Size", kind: "select", def: "" },
    { f: "resolution", label: "Resolution", kind: "select", def: "" },
    { f: "aspect", label: "Aspect ratio", kind: "select", options: ["16:9", "9:16", "1:1", "4:3", "3:4"], open: true, def: "16:9" },
    { f: "duration", label: "Duration", kind: "select", options: DURATIONS, open: true, def: "5" },
    { f: "fps", label: "Frames per second", kind: "select", def: "" },
    { f: "num_samples", label: "Samples", kind: "number" },
  ],
  vedit: [
    { f: "model", label: "Model", kind: "model" },
    { f: "prompt", label: "Edit instruction", kind: "textarea" },
    ...EDIT_DIMENSIONS,
  ],
  lipsync: [
    { f: "model", label: "Model", kind: "model" },
    { f: "prompt", label: "Guidance prompt", kind: "textarea" },
    ...EDIT_DIMENSIONS,
  ],
  music: [
    { f: "model", label: "Model", kind: "model" },
    { f: "lyrics", label: "Lyrics", kind: "textarea" },
    { f: "instrumental", label: "Instrumental", kind: "boolean" },
    { f: "duration", label: "Duration (s)", kind: "number" },
    { f: "num_samples", label: "Samples", kind: "number" },
    { f: "negative_prompt", label: "Negative prompt", kind: "textarea" },
    { f: "seed", label: "Seed", kind: "number" },
  ],
  remix: [
    { f: "model", label: "Model", kind: "model" },
    { f: "lyrics", label: "Lyrics", kind: "textarea" },
    { f: "duration", label: "Duration (s)", kind: "number" },
    // Only for models that list them, and in the ranges that they list.
    { f: "music_mode", label: "What to do with the track", kind: "select", def: "" },
    { f: "strength", label: "Strength", kind: "number" },
    { f: "repainting_start", label: "Repaint or extend from (s)", kind: "number" },
    { f: "repainting_end", label: "Repaint or extend to (s)", kind: "number" },
  ],
  tts: [
    { f: "model", label: "Model", kind: "model" },
    { f: "voice", label: "Voice", kind: "text" },
    { f: "language", label: "Language", kind: "text" },
    { f: "speed", label: "Speed", kind: "number", def: "1" },
    { f: "instructions", label: "Voice instructions", kind: "textarea" },
    { f: "response_format", label: "Format", kind: "select", open: true },
  ],
  transcribe: [
    { f: "model", label: "Model", kind: "model" },
    { f: "language", label: "Language", kind: "text", def: "auto" },
    { f: "output", label: "Output", kind: "select", options: ["text", "times", "srt", "speakers"], def: "text" },
    { f: "url", label: "Public link (when nothing is wired)", kind: "text" },
  ],
  cleanvoice: [
    { f: "model", label: "Model", kind: "model" },
    { f: "url", label: "Public link (when nothing is wired)", kind: "text" },
  ],
  splitsong: [
    { f: "model", label: "Model", kind: "model" },
  ],
  videosound: [
    { f: "model", label: "Model", kind: "model" },
  ],
  model3d: [
    { f: "model", label: "Model", kind: "model" },
  ],
  endpoint: [
    { f: "url", label: "URL", kind: "text", def: "http://127.0.0.1:8787/v1/chat/completions" },
    { f: "mode", label: "Mode", kind: "select", options: ["chat", "image", "video", "audio", "json"], open: true, def: "chat" },
    { f: "model", label: "Model", kind: "text", def: "local" },
    { f: "auth", label: "Authorization (optional)", kind: "text", def: "" },
  ],
  // Its names are no setting: they are the outputs that the wires start from.
  split: [{ f: "missing", label: "If one is missing", kind: "select", options: ["stop", "empty"], def: "stop" }],
  compare: [
    { f: "op", label: "Yes, if the text", kind: "select", options: ["at least", "at most", "equals", "contains"], def: "at least" },
    { f: "value", label: "This number or word", kind: "text" },
  ],
  join: [{ f: "sep", label: "Separator (use \\n for a line break)", kind: "text", def: " " }],
  inpaint: [
    { f: "model", label: "Model", kind: "model" },
    { f: "size", label: "Image size", kind: "select", options: SIZES, open: true, def: "1024x1024" },
    { f: "aspect", label: "Aspect ratio", kind: "select", def: "" },
    { f: "variations", label: "Variations", kind: "number", def: "1" },
    { f: "seed", label: "Seed", kind: "number" },
  ],
  // local media knobs (play.html SETTING_SPECS) — shape-affecting fields for vframes/combine
  "slice-3d": [
    { f: "preset", label: "Preset", kind: "select", options: ["default", "character"], def: "default" },
    { f: "clip", label: "Animation clip", kind: "text", def: "" },
    { f: "frames", label: "Pose frames", kind: "number", min: 1, max: 64, def: "1" },
    { f: "slices", label: "Slices", kind: "number", min: 8, max: 128, def: "48" },
    { f: "resolution", label: "Tile resolution", kind: "number", min: 16, max: 128, def: "48" },
    { f: "palette", label: "Palette colors", kind: "number", min: 0, max: 64, def: "16" },
    { f: "outline", label: "Outline", kind: "boolean", def: true },
    { f: "upAxis", label: "Up axis", kind: "select", options: ["auto", "x", "y", "z"], def: "auto" },
  ],
  "sprite-stack-render": [
    { f: "yaw", label: "Yaw (degrees)", kind: "number", def: "35" },
    { f: "pitch", label: "Pitch (degrees)", kind: "number", min: 0, max: 90, def: "30" },
    { f: "spacing", label: "Layer spacing", kind: "number", min: 0, max: 4, def: "1" },
    { f: "scale", label: "Pixel scale", kind: "number", min: 1, max: 8, def: "3" },
    { f: "turntable", label: "Record turntable", kind: "boolean", def: false },
    { f: "duration", label: "Duration (s)", kind: "number", min: 0.25, max: 30, def: "3" },
    { f: "fps", label: "Frames per second", kind: "number", min: 1, max: 60, def: "24" },
    { f: "yawStart", label: "Start yaw", kind: "number", def: "0" },
    { f: "yawEnd", label: "End yaw", kind: "number", def: "360" },
  ],
  resize: [
    { f: "mode", label: "Mode", kind: "select", options: ["fit", "fill", "exact"], def: "fit" },
    { f: "width", label: "Width", kind: "number" },
    { f: "height", label: "Height", kind: "number" },
    { f: "focusX", label: "Left to right (%)", kind: "number", min: 0, max: 100, def: "50", when: ["mode", "fill"] },
    { f: "focusY", label: "Top to bottom (%)", kind: "number", min: 0, max: 100, def: "50", when: ["mode", "fill"] },
  ],
  vframes: [
    { f: "dir", label: "Start from", kind: "select", options: ["end", "start"], def: "end" },
    { f: "frames", label: "Frames", kind: "number", def: "1", min: 1, max: 48 },
    { f: "gap", label: "Gap (s)", kind: "number", def: "0.5" },
    // Unset uses gap in seconds. An explicit 1 selects consecutive frames.
    { f: "stride", label: "Stride (every Nth frame)", kind: "number", min: 1 },
    { f: "startSec", label: "Range start (s)", kind: "number" },
    { f: "endSec", label: "Range end (s)", kind: "number" },
  ],
  render3d: [
    { f: "mode", label: "Output", kind: "select", options: ["image", "video"], def: "image" },
    { f: "azimuth", label: "Azimuth (deg)", kind: "number", def: "35" },
    { f: "elevation", label: "Elevation (deg)", kind: "number", def: "18" },
    { f: "distance", label: "Distance (× size)", kind: "number", def: "1.9" },
    { f: "width", label: "Width", kind: "number", def: "800" },
    { f: "height", label: "Height", kind: "number", def: "600" },
    { f: "background", label: "Background", kind: "select", options: ["dark", "light", "transparent"], def: "dark" },
    { f: "clipAxis", label: "Slice axis", kind: "select", options: ["none", "x", "y", "z"], def: "none" },
    { f: "clipPos", label: "Slice position (-1..1)", kind: "number", def: "0" },
    { f: "clipSweep", label: "Video: sweep the slice", kind: "boolean" },
    { f: "explode", label: "Explode parts (0..1)", kind: "number", def: "0" },
    { f: "isolate", label: "Isolate part (index, name, or largest)", kind: "text" },
    { f: "animClip", label: "Animation clip (name or index)", kind: "text" },
    { f: "animTime", label: "Animation time (s)", kind: "number", def: "0" },
    { f: "turntable", label: "Video: turntable (deg)", kind: "number", def: "360" },
    { f: "duration", label: "Video: duration (s)", kind: "number", def: "2" },
    { f: "fps", label: "Video: fps", kind: "number", def: "24" },
  ],
  combine: [
    { f: "dedup", label: "Trim duplicate seam frame", kind: "boolean", def: true },
  ],
  composite: [
    { f: "layout", label: "Layout", kind: "select", options: ["layer", "over", "row", "grid"], def: "over" },
    // Out of range is moved into it, so there are no limits to refuse by.
    { f: "scale", label: "Size (%)", kind: "number", def: "50", when: ["layout", "layer"] },
    { f: "x", label: "Left to right (%)", kind: "number", def: "50", when: ["layout", "layer"] },
    { f: "y", label: "Top to bottom (%)", kind: "number", def: "50", when: ["layout", "layer"] },
    { f: "gap", label: "Gap (px)", kind: "number", def: "0" },
    { f: "background", label: "Background", kind: "select", options: ["transparent", "dark", "light"], def: "transparent" },
  ],
  mask: [
    { f: "from", label: "White is", kind: "select", options: ["transparency", "brightness"], def: "transparency" },
    { f: "level", label: "Cut-off (%)", kind: "number", def: "50" },
    { f: "grow", label: "Grow the white (px)", kind: "number", def: "0" },
    { f: "invert", label: "Swap black and white", kind: "boolean", def: false },
  ],
  qr: [
    { f: "look", label: "Look", kind: "select", options: ["snow", "lawn", "marble", "walnut", "velvet", "cotton", "plain"], def: "snow" },
    { f: "codeTexture", label: "Code texture (instead of the look’s, when no material is wired)", kind: "select", options: QR_TEXTURES, def: "" },
    { f: "codeColor", label: "Code color (instead of the texture’s, when no material is wired)", kind: "color", def: "" },
    { f: "backTexture", label: "Background texture (instead of the look’s, when no background is wired)", kind: "select", options: QR_TEXTURES, def: "" },
    { f: "backColor", label: "Background color (instead of the texture’s, when no background is wired)", kind: "color", def: "" },
    { f: "place", label: "Place on the picture", kind: "select", options: ["bottom right", "bottom left", "top right", "top left", "center"], def: "bottom right" },
  ],
  lettering: [
    { f: "font", label: "Font", kind: "select", options: ["rounded", "varsity", "slab", "serif", "script", "western", "blackletter", "retro"], def: "rounded" },
    { f: "finish", label: "Finish", kind: "select", options: ["patch", "thread", "inlay"], def: "patch" },
    // The middle of the words. Out of range is moved into it, so there are no limits to refuse by. A see-through picture is cut to its words.
    { f: "x", label: "Left to right (%)", kind: "number", def: "50", when: ["backing", "color"], always: "background" },
    { f: "y", label: "Top to bottom (%)", kind: "number", def: "50", when: ["backing", "color"], always: "background" },
    { f: "color", label: "Letter color (when no material is wired)", kind: "color", def: "#efe6d2" },
    { f: "backing", label: "Background (when none is wired)", kind: "select", options: ["color", "transparent"], def: "color" },
    { f: "backgroundColor", label: "Background color (when no background is wired)", kind: "color", def: "#27456b", when: ["backing", "color"] },
    { f: "shape", label: "Shape (when a background is wired)", kind: "select", options: ["background", "square"], def: "square" },
  ],
  // A scene may be written as on the card, such as "Neon rain".
  particles: [{ f: "effect", label: "Particles", kind: "select", open: true, options: SCENES, def: "fireflies" }, ...SCENE_SETTINGS, MOTION_SHAPE, MOTION_LENGTH],
  transitionimage: [
    { f: "effect", label: "Effect", kind: "select", options: IMAGE_TRANSITIONS, def: "particlemorph" },
    { f: "mode", label: "Action", kind: "select", options: ["morph", "scatter", "gather"], def: "morph", when: ["effect", "particlemorph"] },
    { f: "morphFit", label: "Picture fit (Morph with an end image)", kind: "select", options: ["auto", "original"], def: "original", needs: "image2", when: ["effect", "particlemorph"] },
    { f: "word", label: "End word (Morph without an end image)", kind: "text", def: "BLOOM", when: ["effect", "particlemorph"] },
    { f: "scatter", label: "Scatter (%)", kind: "number", min: 0, max: 150, def: "83", when: ["effect", "particlemorph"] },
    { f: "backdrop", label: "Background", kind: "select", options: ["night", "solid"], def: "night", when: ["effect", "particlemorph"] },
    { f: "direction", label: "Ink direction", kind: "select", options: ["right", "left", "up", "down", "center"], def: "right", when: ["effect", "inktransition"] },
    { f: "detail", label: "Edge detail (%)", kind: "number", min: 0, max: 150, def: "74", when: ["effect", "inktransition"] },
    { f: "fit", label: "Picture fit", kind: "select", options: ["cover", "contain"], def: "cover", when: ["effect", "inktransition"] },
    { f: "color", label: "Background color", kind: "color", def: "#101522" },
    ...transitionSettings("10", "1"),
  ],
  animate2d: [
    { f: "path", label: "Path", kind: "select", options: ["drift", "orbit", "figure8", "bounce", "still"], def: "drift" },
    { f: "size", label: "Size (%)", kind: "number", min: 1, max: 100, def: "42" },
    { f: "travel", label: "Travel (%)", kind: "number", min: 0, max: 45, def: "18" },
    MOTION_LENGTH, MOTION_SHAPE,
    { f: "backdrop", label: "Background (when none is wired)", kind: "select", options: ["auto", "sea", "solid"], def: "auto" },
    { f: "color", label: "Background color (when nothing else is behind the picture)", kind: "color", def: "#101522" },
    { f: "effect", label: "Particles", kind: "select", open: true, options: ["plan", "none", ...SCENES], def: "plan" },
    ...SCENE_SETTINGS,
  ],
  vlettering: [
    // People may write a finish as they read it, such as "Candy cane". Others are refused before the run (lettering.mjs).
    { f: "finish", label: "Finish", kind: "select", open: true, options: ["patch", "thread", "inlay", "neon", "marquee", "lightpen", "fireflies", "fire", "fireworks",
      "stardust", "aurora", "cloud", "snow", "koi", "petals", "train", "candycane", "swings", "tiles", "chrome", "gold", "glitch"], def: "patch" },
    { f: "font", label: "Font", kind: "select", options: ["rounded", "varsity", "slab", "serif", "script", "western", "blackletter", "retro"], def: "" },
    { f: "place", label: "Place", kind: "select", options: ["top", "middle", "bottom"], def: "middle", unlessSet: ["y"] },
    { f: "ending", label: "At the end", kind: "select", options: ["leave", "stay", "loop"], def: "leave" },
    { f: "size", label: "Letter size", kind: "select", options: ["large", "medium", "small"], def: "medium" },
    { f: "start", label: "Start", kind: "select", options: ["arrive", "there"], def: "arrive" },
    { f: "x", label: "Left to right (%)", kind: "number", def: "50" },
    { f: "y", label: "Top to bottom (%)", kind: "number" }, // takes over from the place
    { f: "aspect", label: "Shape", kind: "select", options: ["16:9", "9:16", "1:1", "4:5"], def: "" },
    { f: "duration", label: "Length (s, when no video is wired)", kind: "number" },
    { f: "color", label: "Letter color (cloth finishes, when no material is wired)", kind: "color", def: "#efe6d2" },
    { f: "backgroundColor", label: "Background color (when no video or background is wired)", kind: "color", def: "#101522" },
  ],
  soundtrack: [
    { f: "loop", label: "Loop audio to fill video", kind: "boolean", def: false },
    { f: "keepSound", label: "Keep the video’s own sound", kind: "boolean", def: false },
    { f: "videoVolume", label: "Video volume (%)", kind: "number", def: "100", when: ["keepSound", true] },
    { f: "audioVolume", label: "New audio volume (%)", kind: "number", def: "100", when: ["keepSound", true] },
  ],
  depthshift: [
    { f: "shiftX", label: "Horizontal shift (px at nearest depth)", kind: "number", def: "24" },
    { f: "shiftY", label: "Vertical shift (px at nearest depth)", kind: "number", def: "0" },
    { f: "frames", label: "Frames (one seamless loop)", kind: "number", def: "24" },
    { f: "fps", label: "FPS", kind: "number", def: "24" },
  ],
  mixaudio: [ // the volumes and starts of its sounds are listed by mixSettings below
    { f: "mode", label: "Play them", kind: "select", options: ["together", "sequence"], def: "together" },
  ],
  trimvideo: [
    { f: "start", label: "Start (s)", kind: "number", def: "0" },
    { f: "length", label: "Length (s)", kind: "number" },
    { f: "size", label: "Size", kind: "select", options: ["send", "keep", "1920", "1280", "854", "640"], def: "send" },
  ],
  transitionvideo: [
    { f: "effect", label: "Effect", kind: "select", options: VIDEO_TRANSITIONS, def: "crossfade" },
    { f: "duration", label: "Overlap (s)", kind: "number", min: 0.1, max: 10, def: "1" },
  ],
  overlayvideo: [
    // An exact position takes over from the place. Out of range is moved into it, so there are no limits to refuse by.
    { f: "place", label: "Place", kind: "select", options: ["top left", "top", "top right", "left", "middle", "right", "bottom left", "bottom", "bottom right"], def: "bottom right", unlessSet: ["x", "y"] },
    { f: "x", label: "Left to right (%)", kind: "number", onlySet: true },
    { f: "y", label: "Top to bottom (%)", kind: "number", onlySet: true },
    { f: "scale", label: "Size (%)", kind: "number", def: "30" },
    { f: "fitInside", label: "Fit inside", kind: "boolean", def: false },
    { f: "start", label: "Start (s)", kind: "number", def: "0" },
    { f: "ending", label: "When it ends", kind: "select", options: ["stay", "loop", "leave"], def: "stay" },
    { f: "sound", label: "Sound", kind: "select", options: ["below", "top", "both"], def: "below" },
  ],
  trim: [
    { f: "start", label: "Start (s)", kind: "number", def: "0" },
    { f: "length", label: "Length (s)", kind: "number", def: "30" },
  ],
  extractaudio: [
    { f: "start", label: "Start (s)", kind: "number", def: "0" },
    { f: "length", label: "Length (s)", kind: "number" },
  ],
};

/** The time of a keyframe of a Video edit step. The first one starts at 0, the others need one. */
export function keyframeSetting(port) {
  const i = +port.slice("keyframe".length), n = i > 1 ? i : "";
  return { f: `keyframeTime${n}`, label: `Keyframe ${n || 1} at (s)`, kind: "number", ...(n ? {} : { def: "0" }) };
}

/** The settings of a Mix audio step for the sound on one port. The number of the port is in their names. */
export function mixSettings(port) {
  const n = port.slice("audio".length);
  return [
    { f: `volume${n}`, label: `Volume ${n || 1} (%)`, kind: "number", def: "100" },
    { f: `start${n}`, label: `Start ${n || 1} (s)`, kind: "number", def: "0", when: ["mode", "together"] },
  ];
}
