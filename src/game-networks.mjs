/** The same on-device inference in the editor, Game playtests and saved HTML. */
import { unpackGenerator } from "./atelier/particle-generator.mjs";
import { COLLISION_NET } from "./atelier/networks/collision.mjs";
import { EFFECTS_NET } from "./atelier/networks/effects.mjs";
import { STEERING_NET } from "./atelier/networks/steering.mjs";
import { voiceKit, voiceScript } from "./voice/player.mjs";
import { gameBehaviors } from "./game-behaviors.mjs";
import { readNetworks } from "./game-network-settings.mjs";
import { GAME_NETWORKS, SETTING_SPECS } from "./io-specs.mjs";
import { NanoodleError } from "./errors.mjs";

export { gameNetwork } from "./game-network-settings.mjs";

const NETS = { collision: COLLISION_NET, effects: EFFECTS_NET, steering: STEERING_NET };

// Include only the selected model data. Never use weights or code supplied
// by the workflow, even if the Game input is a hand-edited HTML file.
function modelsFor(settings) {
  return Object.fromEntries(Object.keys(settings).map((kind) => [kind, {
    net: NETS[kind], styles: SETTING_SPECS[GAME_NETWORKS[kind]][0].options,
  }]));
}

export function gameKit(recipes) {
  const { voice, ...settings } = readNetworks(recipes);
  const kit = gameBehaviors(settings, modelsFor(settings), unpackGenerator);
  return voice ? voiceKit(kit, voice) : kit;
}

export const NETWORK_TAG = '<script id="nanoodle-files-networks">';
const PREFIX = NETWORK_TAG + "window.kitNetwork=(()=>{const settings=";
const SUFFIX = ";})();";

export function networkScript(recipes, playtest = false) {
  // Only behavior settings can carry forward into edits. Each Game needs its own Voice wire.
  const { voice, ...settings } = readNetworks(recipes);
  const behaviors = Object.keys(settings).length;
  if (!behaviors && !voice) return "";
  const text = (value) => JSON.stringify(value).replace(/</g, "\\u003c");
  const kit = behaviors
    ? `(${gameBehaviors})(settings,${text(modelsFor(settings))},${unpackGenerator})`
    : "{ settings, used: new Set() }";
  const code = voice ? `(${voiceScript(kit, voice, playtest)})` : kit;
  return `${PREFIX}${text(settings)};return ${code}${SUFFIX}</script>`;
}

/** Recover only the small, validated settings. The old script never enters an edit prompt. */
export function savedNetworks(script) {
  const end = script.indexOf(";", PREFIX.length);
  if (script.startsWith(PREFIX) && script.endsWith(SUFFIX) && end > 0 && end < 1024) {
    let settings;
    try { settings = JSON.parse(script.slice(PREFIX.length, end)); } catch { /* malformed export */ }
    if (settings && typeof settings === "object" && !Array.isArray(settings) && !Object.hasOwn(settings, "voice")) {
      const recipes = Object.fromEntries(Object.entries(settings).map(([key, obj]) => [key, JSON.stringify(obj)]));
      readNetworks(recipes);
      return Object.keys(recipes).length ? recipes : undefined;
    }
  }
  throw new NanoodleError("Connect the original Game page with its network settings.", { code: "invalid-input" });
}
