/**
 * The settings that a text wire can fill, by step type. A Choice, a Text, a Decide or a chat model sets a length, a
 * shape, a voice or an option of the model that way. How the text is read: wired-settings.mjs.
 */
const PICTURE = ["size", "aspect", "variations", "seed"];
const VIDEO = ["resolution", "aspect", "size", "duration", "fps", "num_samples"];
const PIECE = ["start", "length"];
const SPOT = ["x", "y"];
const SETTING_PORTS = {
  image: PICTURE, edit: PICTURE, inpaint: PICTURE,
  tvideo: VIDEO, ivideo: VIDEO, vedit: VIDEO, lipsync: VIDEO,
  music: ["duration", "num_samples", "seed", "response_format", "instrumental"],
  remix: ["duration", "response_format", "music_mode", "strength", "repainting_start", "repainting_end"],
  tts: ["voice", "language", "speed", "response_format"], transcribe: ["language"],
  trim: PIECE, extractaudio: PIECE, trimvideo: PIECE, overlayvideo: ["scale", ...SPOT, "start"],
  lettering: SPOT, vlettering: SPOT,
  llm: ["temperature", "showThinking"], resize: ["width", "height"],
};

/** The steps that also take a wire into one option of their model, on the port modelOpts.<its key>. */
export const OPTION_STEPS = ["image", "edit", "inpaint", "tvideo", "ivideo", "vedit", "lipsync"];
const OPTION_PORT_RE = /^modelOpts\.(\w[\w-]*)$/;

/** The key of the model option that a port fills, or null. */
export const optionKey = (port) => OPTION_PORT_RE.exec(port)?.[1] ?? null;

export function isSettingPort(type, port) {
  return (Object.hasOwn(SETTING_PORTS, type) && SETTING_PORTS[type].includes(port)) || (OPTION_STEPS.includes(type) && OPTION_PORT_RE.test(port));
}
