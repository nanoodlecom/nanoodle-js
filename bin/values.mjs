/** --input and --set values: plain text, @path for a file, @@text for text that starts with @. */
import { readFile } from "node:fs/promises";
import { inputLookup, resolveInputKey, resolveSettingKey, settingLookup } from "../src/io.mjs";
import { MEDIA_INPUT_KINDS } from "../src/values.mjs";
import { NanoodleError, mediaFromFile } from "../src/index.mjs";
import { unreadable } from "./load.mjs";

async function textFile(path, what, nodeId, code) {
  const bytes = await readFile(path);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (cause) {
    throw new NanoodleError(`${what}: ${path} is not UTF-8 text (node ${nodeId})`, { code, nodeId, cause });
  }
}

/**
 * Turn [key, value] pairs into the object that run() takes. What a file holds follows from the
 * input it is for, not from its name, so the key is looked up first.
 */
async function readValues(pairs, flag, find, code) {
  const values = Object.create(null);
  for (const [key, value] of pairs) {
    if (!value.startsWith("@")) { values[key] = value; continue; }
    if (value.startsWith("@@")) { values[key] = value.slice(1); continue; }
    const path = value.slice(1), what = `${flag} "${key}"`;
    const { nodeId, kind } = find(key);
    try {
      values[key] = MEDIA_INPUT_KINDS.has(kind) ? await mediaFromFile(path) : await textFile(path, what, nodeId, code);
    } catch (e) {
      throw e instanceof NanoodleError ? e : unreadable(what, path, e);
    }
  }
  return values;
}

export function readInputs(wf, pairs) {
  const lookup = inputLookup(wf.graph, wf.inputs, wf.catalog);
  return readValues(pairs, "--input", (key) => resolveInputKey(wf.graph, wf.inputs, key, lookup), "invalid-input");
}

export function readSettings(wf, pairs) {
  const lookup = settingLookup(wf.graph, wf.settings);
  return readValues(pairs, "--set", (key) => resolveSettingKey(wf.graph, wf.settings, key, lookup), "invalid-setting");
}
