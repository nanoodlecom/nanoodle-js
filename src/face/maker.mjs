import { bytesToBase64, dataUrlBytes } from "../data-url.mjs";
import { NanoodleError } from "../errors.mjs";
import { CRAFT_EFFORT } from "../model-rules.mjs";
import { samplesOf, voiceFile } from "./audio.mjs";
import { faceFile, invalid } from "./file.mjs";
import { fitFace, proposal } from "./fit.mjs";
import { generate, retarget } from "./generate.mjs";
import { preview } from "./preview.mjs";
import { readRig, rigFace } from "./rig.mjs";
import { checkGameWires, faceSettings, lipSettings } from "./settings.mjs";
import { bakeSpeech, faceInterface, moments } from "./sync.mjs";
import { performanceOf } from "./timing.mjs";

async function one(job, host, port) {
  if (!job.ports.includes(port))
    throw new NanoodleError(port === "audio" ? "Connect a voice to Lip Sync 3D." : "Connect a face GLB.", {
      code: "missing-input",
    });
  const files = [await host.file(port)].flat();
  if (files.length !== 1) invalid("Connect a single file to " + port + ".");
  return files[0];
}

function expressions(rig) {
  const poses = [{ label: "Rest" }];
  for (const name of ["aa", "ou", "ih", "mbp", "fv", "l", "happy", "blink", "wink", "surprised", "worried"])
    if (rig.poses[name]) poses.push({ label: name.toUpperCase(), face: rig.poses[name] });
  return poses;
}

const modelUrl = (bytes) => "data:model/gltf-binary;base64," + bytesToBase64(bytes);
export async function makeFace(job, host) {
  const lip = job.type === "lipsync3d";
  const settings = lip ? lipSettings(job) : faceSettings(job);
  const dialogue = settings?.mode === "game";
  if (dialogue) checkGameWires(job.ports.some((p) => ["audio", "dialogue", "cues"].includes(p)));
  const mesh = await one(job, host, "mesh"),
    file = faceFile(dataUrlBytes(mesh).bytes);
  const source = lip ? readRig(file) : proposal(file);
  const audio = lip && !dialogue ? voiceFile(await one(job, host, "audio")) : null;
  const { play, close } = await host.open(true, Math.max(mesh.length, audio?.url.length ?? 0));
  try {
    host.signal?.throwIfAborted();
    let result, poses, report;
    const extra = {};
    if (dialogue) {
      host.progress("preparing the face for Game dialogue…");
      const { take, strength, expression, blink } = settings;
      // Keep every authored animation, but don't designate an older recording
      // as the voice of this actor (Game's sound input may be music).
      delete source.clip;
      delete source.seconds;
      source.poses = retarget(source, generate(take));
      source.dialogue = { strength, expression, blink };
      result = { bytes: file.finish(), rig: source };
      poses = expressions(source);
      report = [
        "Game dialogue · take " + take,
        "Wire model to Game for the face. Connect Voice Network to Game for spoken lines. Leave audio free for other sounds.",
      ];
    } else if (lip) {
      host.progress(
        settings.cues
          ? "checking the voice and cues…"
          : settings.dialogue
            ? "matching dialogue to speech…"
            : "listening for mouth shapes…",
      );
      const samples = await samplesOf(play, audio.encoded);
      host.progress("animating the face with ParticleGAN…");
      const line = performanceOf(source, samples, settings, host.signal);
      result = bakeSpeech(file, source, line, host.signal);
      const { mouthCues, duration } = line.performance;
      poses = moments(mouthCues).map(({ time, value }) => ({
        label: time.toFixed(2) + " s  " + value.toUpperCase(),
        time,
        clip: result.rig.clip,
      }));
      if (!poses.length) poses.push({ label: "Rest" });
      extra.audio = audio.url;
      extra.cues = JSON.stringify(line.performance);
      report = [
        "Speech clip “" + result.rig.clip + "” · " + duration.toFixed(2) + " s · take " + settings.take,
        (settings.cues ? "Edited" : settings.dialogue ? "Dialogue-guided English" : "Automatic English") +
          " timing · " +
          mouthCues.filter((c) => c.value !== "rest").length +
          " mouth cues",
        "Use the audio clock for speech. Edit mouthCues to adjust a word.",
      ];
    } else {
      host.progress("looking for the face…");
      const sheet = job.sees ? (await preview(play, mesh, { survey: true })).sheet : null;
      const effort = job.effort === "default" ? "" : job.effort || CRAFT_EFFORT;
      host.progress("fitting the face with Patchling…");
      const fit = await fitFace(file, { ...job, effort }, host, sheet);
      host.signal?.throwIfAborted();
      result = rigFace(file, fit);
      poses = expressions(result.rig);
      report = [
        fit.keys.length
          ? "Bound existing shape keys."
          : fit.anchor
            ? file.nodes.get(fit.parts.head)?.node.skin != null
              ? "Attached the mouth to the Head joint. Check it during body motion."
              : "Added a projected mouth. Check its placement from the front and side."
            : Array.isArray(fit.parts.mouth)
              ? "Isolated the smile on a shared mesh."
              : "Fitted the separate facial parts.",
        "Face points along " + fit.front + ". Connect the model to Lip Sync 3D for Game dialogue or a recording.",
      ];
    }
    const { bytes, rig } = result,
      model = modelUrl(bytes),
      controls = faceInterface(rig);
    report.push(controls.controls.length + " controls · " + controls.gestures.length + " gestures");
    if (!controls.gestures.includes("blink")) report.push("No independent blink controls on this face.");
    host.progress("checking the poses in Game…");
    const pictures = await preview(play, model, { front: rig.front, poses });
    return { model, ...pictures, controls: JSON.stringify(controls), report: report.join("\n"), ...extra };
  } finally {
    await close();
  }
}
