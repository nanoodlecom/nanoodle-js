/** The same on-device inference in the editor, Game playtests and saved HTML. */
import { unpackGenerator } from "./atelier/particle-generator.mjs";
import { COLLISION_NET } from "./atelier/networks/collision.mjs";
import { EFFECTS_NET } from "./atelier/networks/effects.mjs";
import { STEERING_NET } from "./atelier/networks/steering.mjs";
import { voiceKit, voiceScript } from "./voice/player.mjs";
import { gameBehaviors } from "./game-behaviors.mjs";
import { readNetworks, splitTrained } from "./game-network-settings.mjs";
import { GAME_NETWORKS, SETTING_SPECS } from "./io-specs.mjs";
import { NanoodleError } from "./errors.mjs";
import { trainedKit } from "./trainnet/player.mjs";

export { gameNetwork } from "./game-network-settings.mjs";

const NETS = { collision: COLLISION_NET, effects: EFFECTS_NET, steering: STEERING_NET };

// Include only the selected model data. Never use weights or code supplied
// by the workflow, even if the Game input is a hand-edited HTML file. The
// networks of Train Network are the exception: their weights come along as
// numbers only, read with a whitelist (trainnet/network.mjs).
function modelsFor(settings) {
  return Object.fromEntries(Object.keys(settings).map((kind) => [kind, {
    net: NETS[kind], styles: SETTING_SPECS[GAME_NETWORKS[kind]][0].options,
  }]));
}

export function gameKit(recipes) {
  const { own: { voice, ...settings }, trained } = splitTrained(readNetworks(recipes));
  const kit = addTrained(gameBehaviors(settings, modelsFor(settings), unpackGenerator), trained, trainedKit);
  return voice ? voiceKit(kit, voice) : kit;
}

/** Sent to the page as text. A network counts as used once the game shows or reads a sample of it. */
function addTrained(kit, trained, trainedKit) {
  return Object.freeze({ ...kit, ...Object.fromEntries(Object.keys(trained).map((name) => [name, trainedKit(trained[name], () => kit.used.add(name))])) });
}

export const NETWORK_TAG = '<script id="nanoodle-files-networks">';
const PREFIX = NETWORK_TAG + "window.kitNetwork=(()=>{const settings=";
const SUFFIX = ";})();", TRAINED = ";const trained=";
export const hasTrainedBlock = page => page.includes(NETWORK_TAG) && page.includes(TRAINED);

export function networkScript(recipes, playtest = false) {
  // Only behavior settings can carry forward into edits. Each Game needs its own Voice wire.
  const { own: { voice, ...settings }, trained } = splitTrained(readNetworks(recipes)), learned = Object.keys(trained).length > 0;
  const behaviors = Object.keys(settings).length;
  if (!behaviors && !voice && !learned) return "";
  const text = (value) => JSON.stringify(value).replace(/</g, "\\u003c").replace(/;/g, "\\u003b");
  let kit = behaviors
    ? `(${gameBehaviors})(settings,${text(modelsFor(settings))},${unpackGenerator})`
    : "{ settings, used: new Set() }";
  if (learned) kit = `(${addTrained})(${kit},trained,${trainedKit})`;
  const code = voice ? `(${voiceScript(kit, voice, playtest)})` : kit;
  return `${PREFIX}${text(settings)};${learned ? `const trained=${text(trained)};` : ""}return ${code}${SUFFIX}</script>`;
}

/** Recover only the small, validated settings and the numbers of trained networks. The old script never enters an edit prompt. */
export function savedNetworks(script) {
  const end = script.indexOf(";", PREFIX.length);
  if (script.startsWith(PREFIX) && script.endsWith(SUFFIX) && end > 0 && end < 1024) {
    let settings;
    let trained = {};
    try {
      settings = JSON.parse(script.slice(PREFIX.length, end));
      if (script.startsWith(TRAINED, end)) trained = JSON.parse(script.slice(end + TRAINED.length, script.indexOf(";", end + TRAINED.length)));
    } catch { settings = null; /* malformed export */ }
    if (settings && typeof settings === "object" && !Array.isArray(settings) && !Object.hasOwn(settings, "voice")) {
      const recipes = Object.fromEntries(Object.entries(settings).map(([key, obj]) => [key, JSON.stringify(obj)]));
      for (const [key, net] of Object.entries(trained ?? {})) recipes[key] = JSON.stringify({ ...net, nanoodle: "trained-network", version: 1 });
      readNetworks(recipes);
      return Object.keys(recipes).length ? recipes : undefined;
    }
  }
  throw new NanoodleError("Connect the original Game page with its network settings.", { code: "invalid-input" });
}
