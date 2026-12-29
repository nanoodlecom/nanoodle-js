import { NanoodleError } from "../errors.mjs";
import { patchMotionFile } from "../page-assets/motion/patch.mjs";
import { designFields, designSettings, designTarget } from "./settings.mjs";

const about = {
  creaturebreeder: "Creature Breeder. The families are grove (moss fawn), reef (gilled dragon), ember (fire drake), frost (snow hare), dusk (bat cat) and storm (thunder fox). The two optional parents arrive separately. blend is the percentage of B when both are connected. mutation brings in traits from the selected family. ears selects compact to long, 50 keeps the natural length.",
  spellforge: "Spell Forge. One seamless loop on transparent pixels. blend is the percent of blendWith, 0 uses only spell. intensity sets the strength of the effect. duration is seconds per loop. frames is the number of cells on a single sheet.",
  livingworlds: "Living Worlds. A miniature island. relief adjusts the hills, forest controls tree cover, village controls settlement size and river controls the stream.",
};

// The same schema drives the editor, saved plans and a model's brief.
function brief(target) {
  const controls = designFields(target).map(({ f, options, min, max }) => {
    if (options) return f + " is one of " + options.join(", ");
    if (f === "color") return 'color is a six digit hex accent such as "#38d7ab" or "" for the automatic palette';
    return f + " is a " + (f === "duration" ? "" : "whole ") + "number from " + min + " to " + max;
  });
  return [
    "Edit design.json only. Output a unified diff with both headers --- a/design.json and +++ b/design.json.",
    "Keep all keys, their spelling and their types. Do not add keys, code or notes. Preserve unrelated controls. Only change seed when the user asks for another variation.",
    about[target], ...controls,
  ].join("\n");
}

/** One billed edit, with no model retries. The renderer only gets validated settings. */
export async function directDesign(job, host) {
  host.signal?.throwIfAborted();
  const target = designTarget(job.target);
  const original = designSettings("artdirector", job);
  const before = JSON.stringify(original, null, 2);
  const patchling = await host.patchling();
  host.progress("editing the design plan with Patchling…");
  let answered = false;
  try {
    const text = await patchMotionFile({
      step: "Art Director", design: true, prompt: job.prompt, before, instructions: brief(target),
      model: job.model, signal: host.signal, patchling, limit: 8192,
      chat: async (messages) => {
        const reply = await host.chat(messages, { repair: false, effort: "low" });
        answered = true;
        return reply;
      },
    });
    const plan = designSettings(target, { plan: text });
    const edits = JSON.parse(text);
    if (!edits || Object.keys(original).some((k) => !Object.hasOwn(edits, k)))
      throw new Error("Keep every setting in the design plan.");
    const after = JSON.stringify(plan, null, 2);
    if (after === before) throw new Error("The design did not change. Ask for a specific change.");
    return { plan: after };
  } catch (cause) {
    host.signal?.throwIfAborted();
    if (!answered) throw cause;
    throw new NanoodleError("Art Director could not apply this edit. " + cause.message, { code: "empty-result", cause });
  }
}
