/**
 * Motion director: one chat request changes the plan of an Animate 2D step. What it asks, and how it reads the answer, is the
 * website's own code (page-assets/motion/director.mjs). docs/SPEC-motion-diff.md describes it for the ports.
 */
import { NanoodleError } from "./errors.mjs";
import { checkDirection, directMotion } from "./page-assets/motion/director.mjs";
import { readPlan } from "./page-assets/motion/plan.mjs";

function refuse(check, code) {
  try { check(); } catch (e) { throw new NanoodleError(e.message, { code }); }
}

const filled = (value) => String(value ?? "").trim() !== "";

/** Throw for what the step is sure to refuse, before it or an earlier step is paid for. `known`: is the value of this field decided? */
export function checkDirector({ target = "animate2d", plan, prompt, model }, known) {
  // A blank plan is valid for several animation types. Never buy an Animate 2D edit for another type.
  if (target !== "animate2d") {
    throw new NanoodleError("Motion director in this executor can only edit Animate 2D plans. Use the Nanoodle editor for transitions.", { code: "invalid-setting" });
  }
  if (known("plan")) refuse(() => readPlan(plan), "invalid-setting");
  if (known("prompt")) refuse(() => checkDirection(prompt ?? ""), filled(prompt) ? "invalid-input" : "missing-input");
  if (known("model")) refuse(() => checkDirection(undefined, model ?? ""), filled(model) ? "invalid-setting" : "no-model");
}

/** The new plan as text. `chat(messages, model, options)` sends the one request, and `patchling()` loads what applies the answer. */
export async function runDirector({ plan, prompt, model }, { chat, patchling, signal }) {
  let isPaid = false;
  try {
    return await directMotion({ plan, prompt, model, signal, patchling: await patchling(), chat: async (messages, id, { temperature }) => {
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
