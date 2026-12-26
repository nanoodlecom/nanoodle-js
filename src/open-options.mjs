/**
 * Options of a model whose text an earlier step still has to write, on wires into modelOpts.<key> or modelOpts. What a step
 * needs can depend on them. So such a step is refused only when it would fail with the saved value and with every choice
 * there is. Its real texts are checked when its turn comes.
 */
import { modelOpts } from "./catalog.mjs";
import { settingKit } from "./setting-kit.mjs";
import { optionKey } from "./setting-ports.mjs";
import { optionValues } from "./video-jobs.mjs";
import { fillWiredSettings, optionChoices } from "./wired-settings.mjs";

/** More combinations than this are left to the turn of the step. */
const MOST_TRIES = 500;

/**
 * Do `check(options)` for the model options of a step, with each set of them that it can still get. Throws the first
 * failure when all of them fail.
 * @param {object} node a step with its fields as far as they are known
 * @param {Set<string>} pending the ports whose text is still to come
 */
export function checkEachOption(node, pending, catalog, check) {
  const ports = [...pending].filter(optionKey), kit = ports.length ? settingKit(node, catalog) : null;
  let tries = [new Map()];
  for (const port of kit ? ports : []) {
    const choices = optionChoices(port, kit);
    tries = tries.flatMap((texts) => [texts, ...choices.map((text) => new Map(texts).set(port, text))]);
    if (tries.length > MOST_TRIES) return;
  }
  passesOnce(tries, (texts) => check(modelOpts({ fields: fillWiredSettings(node.type, node.fields, texts, kit) })));
}

/** The same for a video model when all of its options are still to come. `entry`: see videoEntry. */
export function checkEachJob({ params = {} }, check) {
  const deciding = new Set(["generation_mode", "mode", "people", "task", ...Object.values(params).flatMap((d) => Object.keys(d?.showWhen ?? {}))]);
  let tries = [{}];
  for (const key of deciding) {
    const values = /^(?:switch|boolean)$/.test(params[key]?.type) ? [true, false] : optionValues(params[key]);
    tries = tries.flatMap((opts) => [opts, ...values.map((value) => ({ ...opts, [key]: value }))]);
    if (tries.length > MOST_TRIES) return;
  }
  passesOnce(tries, check);
}

function passesOnce(tries, check) {
  let first = null;
  for (const one of tries) {
    try { return check(one); } catch (e) { first ??= e; }
  }
  throw first;
}
