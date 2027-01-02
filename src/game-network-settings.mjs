/** Recipes cross the graph as small strings. Never interpret them as files or source. */
import { voiceSettings } from "./voice/settings.mjs";
import { NanoodleError } from "./errors.mjs";
import { GAME_NETWORKS, SETTING_SPECS, TRAINED_MAX, TRAINED_PORT_RE } from "./io-specs.mjs";
import { readTrained } from "./trainnet/network.mjs";

const invalid = (message) => { throw new NanoodleError(message, { code: "invalid-input" }); };

/** A field that awaits a wire will be checked when the step runs. */
export function networkSettings(type, fields = {}, known = () => true) {
  const kind = Object.keys(GAME_NETWORKS).find((key) => GAME_NETWORKS[key] === type);
  if (!kind) invalid("Choose a Game network.");
  if (kind === "voice") return voiceSettings(fields, known);
  const title = kind[0].toUpperCase() + kind.slice(1) + " Network";
  const recipe = { version: 1, kind };
  for (const { f, def, options, max } of SETTING_SPECS[type]) {
    if (!known(f)) continue;
    let value = fields[f];
    if (typeof value === "string") value = value.trim();
    if (value == null || value === "") value = def;
    if (options) {
      if (!options.includes(value)) invalid(`${title}: choose ${options.slice(0, -1).join(", ")} or ${options.at(-1)}`);
    } else {
      if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
      if (!Number.isInteger(value) || value < 0 || value > max) invalid(`${title}: ${f} must be a whole number from 0 to ${max}`);
    }
    recipe[f] = value;
  }
  return recipe;
}

export function gameNetwork(type, fields) {
  return { network: JSON.stringify(networkSettings(type, fields)) };
}

/** What readNetworks gives, in two parts: the networks that ship with this package, and those that a Train Network step made. */
export function splitTrained(settings) {
  const trained = Object.fromEntries(Object.entries(settings).filter(([port]) => TRAINED_PORT_RE.test(port)));
  return { trained, own: Object.fromEntries(Object.entries(settings).filter(([port]) => !Object.hasOwn(trained, port))) };
}

/** Count occupied ports, even when the same network feeds several of them. */
export function checkTrainedCount(count) {
  if (count > TRAINED_MAX) invalid(`A game takes at most ${TRAINED_MAX} trained networks.`);
}

/** The same whitelist applies to the editor, the maker bridge and an untrusted saved page. */
export function readNetworks(recipes = {}) {
  const fail = () => invalid("Connect a valid Game network recipe to its matching input.");
  if (!recipes || typeof recipes !== "object" || Array.isArray(recipes)) fail();
  const settings = {};
  checkTrainedCount(Object.keys(recipes).filter((port) => TRAINED_PORT_RE.test(port)).length);
  for (const [port, text] of Object.entries(recipes)) {
    if (TRAINED_PORT_RE.test(port)) { settings[port] = readTrained(text); continue; } // the one kind that brings its own weights. They are only ever numbers
    if (!Object.hasOwn(GAME_NETWORKS, port) || typeof text !== "string" || text.length > (port === "voice" ? 2048 : 512)) fail();
    let data;
    try { data = JSON.parse(text); } catch { fail(); }
    if (data?.version !== 1 || data.kind !== port) fail();
    const recipe = networkSettings(GAME_NETWORKS[port], data);
    // No setting contains a colon. Check duplicates as well as extra or missing keys.
    const count = Object.keys(recipe).length;
    if (Object.keys(data).length !== count || (text.match(/:/g) || []).length !== count) fail();
    if (Object.keys(recipe).some((key) => recipe[key] !== data[key])) fail();
    settings[port] = recipe;
  }
  return settings;
}
