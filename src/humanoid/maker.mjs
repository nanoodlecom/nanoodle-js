import { dataUrlBytes } from "../data-url.mjs";
import { NanoodleError } from "../errors.mjs";
import { checkFitFields, moveOptions, TAKES } from "./catalog.mjs";
import { badMesh, modelFile } from "./file.mjs";
import { editSkeleton } from "./compact/edit.mjs";
import { fitCharacter } from "./skeleton.mjs";
import { addMovesAsync } from "./motions.mjs";
import { glbURL, preview } from "./preview.mjs";

// Keep the model choice in the step type. This adapter cannot call the host's chat,
// even when an imported graph includes a model setting or the edit fails.
async function fitLocal(file, url, job, host, play) {
  const { signal } = host;
  const localHost = {
    signal,
    patchling: () => host.patchling(),
    progress: (message) => host.progress(message),
    chat(messages) {
      try {
        return editSkeleton(messages, signal, localHost.progress);
      } catch (cause) {
        signal?.throwIfAborted();
        throw new NanoodleError("Local Skeleton could not apply this fit. " + cause.message, { code: "empty-result", cause });
      }
    },
  };
  const fit = await fitCharacter(file, url, { prompt: job.prompt, model: "compact-humanoid", sees: false }, localHost, play);
  fit.report += "\nLocal Skeleton · compact model · no provider request.";
  return fit;
}

/** Both riggers use Patchling. Only Skeleton can call the provider.
 * Moveset loads the resulting GLB and runs both inference and skinning locally. */
export async function makeHumanoid(job, host) {
  const moving = job.type === "moveset";
  const options = moving ? moveOptions(job) : checkFitFields(job);
  if (!job.ports.includes("mesh")) throw new NanoodleError("Connect one GLB model.", { code: "missing-input" });
  const inputs = [await host.file("mesh")].flat();
  if (inputs.length !== 1) badMesh("Connect a single character to this node.");
  host.signal?.throwIfAborted();
  let file, bytes;
  try {
    ({ bytes } = dataUrlBytes(inputs[0]));
    file = modelFile(bytes, moving);
  } catch (cause) {
    if (cause instanceof NanoodleError) throw cause;
    throw new NanoodleError("The character must be a valid GLB file.", { code: "invalid-input", cause });
  }
  if (!moving) {
    const url = glbURL(bytes);
    const { play, close } = await host.open(true, url.length);
    try {
      const fit = job.type === "localskeleton" ? fitLocal : fitCharacter;
      return await fit(file, url, job, host, play);
    } finally {
      await close();
    }
  }
  const count = options.names.length * (options.take === 0 ? TAKES.length : 1);
  const choices = options.names.filter((name) => options.picks[name]).map((name) => name + "@" + options.picks[name]);
  const takeLabel = options.take === 0 ? "all " + TAKES.length + " takes" : (choices.length ? "default take " : "take ") + options.take;
  host.progress("generating " + count + " motions locally…");
  const added = await addMovesAsync(file, options, host.signal, (done) =>
    host.progress("generating " + done + " of " + count + " motions locally…"),
  );
  const model = glbURL(added.bytes);
  const { play, close } = await host.open(true, model.length);
  try {
    host.progress("checking the exported clips in Game’s player…");
    const pictures = await preview(play, model, { clips: added.names });
    const report = [
      "Local ParticleGAN · " + added.names.length + " clips · " + takeLabel + " · " + options.speed + "×",
      added.names.join(", "),
      choices.length ? "Selected takes · " + choices.join(", ") : "",
      added.armFit
        ? "Arm motion fitted to this body. Check close contact at the face and hips."
        : "Limited arm or body detail. Check hand placement in the preview.",
      "In place, facing +Z. Move the character in Game and play clips by name.",
      added.names.length > 8 ? "The sheet previews the first eight clips." : "",
    ]
      .filter(Boolean)
      .join("\n");
    return { model, ...pictures, report };
  } finally {
    await close();
  }
}
