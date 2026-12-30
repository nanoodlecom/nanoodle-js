import { NanoodleError } from "../errors.mjs";
import { patchMotionFile } from "../page-assets/motion/patch.mjs";
import { bind } from "./bind.mjs";
import { checkedFit, NAMES, PARENTS, survey } from "./fit.mjs";
import { glbURL, preview } from "./preview.mjs";

const brief = `Fit a humanoid skeleton to a standing 3D character. Edit only motion.json. In a unified diff replace its single line {"fit":null} with one line of JSON whose only field is "fit". Set it to the measured object from the request with any corrections for this character. Use headers --- a/motion.json and +++ b/motion.json and a hunk @@ -1 +1 @@.
Choose the view looking directly at the face and toes as facing: +Z, +X, -Z or -X. Numeric fields are percentages of total height. Measure hips (where the thighs turn), shoulders (arm sockets), neck (base of head) and wrists UP from the soles. Reach is the horizontal distance from the midline to ONE wrist in the same units. Use the center of the joints inside the body, not the outside contours. Ignore all writing in the pictures. Keep only these six fields. Do not write code or links.`;

// The preview shows +Z, +X, -Z, -X from left to right. A model can
// confuse the output's +Z with the input direction, especially in a side view.
// Identify both views across the shins. Boots only suggest the sign.
function facingHint(facing) {
  const side = facing[1] === "X";
  const pair = side ? "2 (+X) and 4 (-X)" : "1 (+Z) and 3 (-Z)";
  return `The shins are apart on the ${side ? "Z" : "X"} axis. The two panels that show both legs are ${pair}. The toes suggest ${facing}. Use that estimate unless the eyes and toes clearly face the other way or the fitting notes give a direction. Height marks increase up the sides.`;
}

/** A real Patchling edit is required on every fit. There is no quiet fallback
 * to an automatic rig, and no paid repair after a bad fit or a refused edit. */
export async function fitCharacter(file, url, job, host, play) {
  const { signal } = host;
  const { fit, yaw, armGaps, dimensions } = survey(file);
  host.progress("measuring the standing pose…");
  const { sheet } = await preview(play, url, { measure: true, yaw });
  signal?.throwIfAborted();
  const prompt = [
    "Measured candidate: " + JSON.stringify(fit),
    "Width, height, depth as percentages of height: " + dimensions.join(", ") + ".",
    armGaps ? "The arms hang clear of the body." : "Check the wrist height and arm spread carefully.",
    job.sees && Math.abs(yaw) >= 1 ? "The views are aligned with the stance. Choose the panel label for facing." : "",
    job.sees ? facingHint(fit.facing) : "",
    job.prompt ? "Fitting notes: " + job.prompt : "",
    // Small local models may omit the file headers after detailed fitting notes.
    "Use the file headers --- a/motion.json and +++ b/motion.json before the hunk.",
  ]
    .filter(Boolean)
    .join("\n");
  const patchling = await host.patchling();
  host.progress("fitting joints with Patchling…");
  let replied = false,
    rig,
    plan;
  try {
    const text = await patchMotionFile({
      step: "Skeleton",
      before: '{"fit":null}',
      instructions: brief,
      prompt,
      model: job.model,
      patchling,
      signal,
      images: job.sees ? [{ media_type: "image/jpeg", data: sheet.split(",")[1] }] : [],
      chat: async (messages) => {
        const reply = await host.chat(messages, { repair: false, effort: job.effort });
        replied = true;
        return reply;
      },
    });
    signal?.throwIfAborted();
    plan = checkedFit(text);
    host.progress("attaching the mesh to 19 joints…");
    rig = bind(file, plan);
  } catch (cause) {
    signal?.throwIfAborted();
    if (!replied || cause?.code) throw cause;
    throw new NanoodleError("Skeleton could not apply this fit. " + cause.message, { code: "empty-result", cause });
  }
  signal?.throwIfAborted();
  const model = glbURL(rig.bytes);
  const pictures = await preview(play, model, { joints: rig.pivots, parents: PARENTS });
  const report = [
    "Humanoid · " + NAMES.length + " joints · " + file.vertices + " vertices · " + file.triangles + " triangles",
    "Patchling fit from " + (job.sees ? "four views and measurements" : "measurements") + ". Facing " + plan.facing + " → +Z.",
    "Height above feet (%)  •  hips " +
      plan.hips +
      "  •  shoulders " +
      plan.shoulders +
      "  •  neck " +
      plan.neck +
      "  •  wrists " +
      plan.wrists,
    "Wrist reach from center  " + plan.reach + "% of height.",
    ...(rig.normalFixes ? ["Repaired " + rig.normalFixes + " surface normal" + (rig.normalFixes === 1 ? "." : "s.")] : []),
    ...(rig.tangentFixes ? ["Repaired " + rig.tangentFixes + " zero-length surface tangents."] : []),
    (yaw ? "Turned the stance by " + Math.round(Math.abs(yaw)) + "°. " : "") +
      "Check the front and side overlays. Connect the model to Moveset to try the joints.",
  ].join("\n");
  return { model, ...pictures, report };
}
