/**
 * Motion director: one chat request edits an animation or transition plan. What it asks, and how it reads the answer, is the
 * website's own code (page-assets/motion/director.mjs). docs/SPEC-motion-diff.md describes it for the ports.
 */
import { NanoodleError } from "./errors.mjs";
import { checkDirection, directMotion } from "./page-assets/motion/director.mjs";
import { directorPlan } from "./page-assets/motion/plan.mjs";

function refuse(check, code) {
  try { check(); } catch (e) { throw new NanoodleError(e.message, { code }); }
}

const filled = (value) => String(value ?? "").trim() !== "";

// Reject e.g. ["inktransition"] before a property lookup could turn it
// into a valid plan key while the prompt still describes Animate 2D.
function targetOf(value) {
  if (value == null) return "animate2d";
  if (typeof value !== "string") throw new NanoodleError("Choose Animate 2D, Particle morph or Ink transition.", { code: "invalid-setting" });
  return value;
}

/** Throw for what the step is sure to refuse, before it or an earlier step is paid for. `known`: is the value of this field decided? */
export function checkDirector({ target, plan, prompt, model }, known) {
  refuse(() => directorPlan(targetOf(target), known("plan") ? plan : undefined), "invalid-setting");
  if (known("prompt")) refuse(() => checkDirection(prompt ?? ""), filled(prompt) ? "invalid-input" : "missing-input");
  if (known("model")) refuse(() => checkDirection(undefined, model ?? ""), filled(model) ? "invalid-setting" : "no-model");
}

/** The new plan as text. `chat(messages, model, options)` sends the one request, and `patchling()` loads what applies the answer. */
export async function runDirector({ target, plan, prompt, model }, { chat, patchling, signal }) {
  let isPaid = false;
  try {
    return await directMotion({ target: targetOf(target), plan, prompt, model, signal, patchling: await patchling(), chat: async (messages, id, { temperature }) => {
      const answer = await chat(messages, id, { temperature });
      isPaid = true;
      return answer;
    } });
  } catch (e) {
    signal?.throwIfAborted(); // Patchling has an error of its own for a stop
    if (!isPaid) throw e;
    throw new NanoodleError(e.message, { code: "empty-result", cause: e });
  }
}
