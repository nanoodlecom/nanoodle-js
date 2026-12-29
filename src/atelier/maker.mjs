/** Offline makers. A palette file never crosses the host's local renderer boundary. */
import { NanoodleError } from "../errors.mjs";
import { stageKit } from "../stage-kit.mjs";
import { bytesToBase64, dataUrlBytes } from "../data-url.mjs";
import { writeNote } from "../png-note.mjs";
import { designSettings } from "./settings.mjs";
import { build, generate as breed } from "./creature/index.mjs";
import { generate as world } from "./world/index.mjs";
import { draw, generate as spell } from "./spell/index.mjs";
import { readPalette, renderModel, renderSpell } from "./render.mjs";

function creature(settings, { parentA, parentB }) {
  const { dna, report } = breed({ ...settings, parentA, parentB });
  const scratch = {};
  stageKit(scratch);
  return { bytes: build(scratch.kit3d, dna), dna: JSON.stringify(dna), report };
}

function island(settings) {
  const { model, map, report } = world(settings);
  return { bytes: model, map: JSON.stringify(map), report };
}

async function effect(play, settings) {
  const data = spell(settings);
  const { frames, duration: seconds } = settings;
  const { image, sheet: png } = await renderSpell(play, draw, data, frames);
  const layout = JSON.stringify({ cell: [256, 256], clips: { [settings.spell]: { row: 0, frames, seconds, loop: true } } });
  const sheet = "data:image/png;base64," + bytesToBase64(writeNote(dataUrlBytes(png).bytes, "nanoodle.sheet", layout));
  return { image, sheet, layout, report: data.report };
}

const badPalette = () => new NanoodleError("Connect one readable picture with visible pixels to Palette image.", { code: "invalid-input" });

export async function makeAsset(job, host) {
  host.signal?.throwIfAborted();
  const settings = designSettings(job.type, job);
  const three = job.type !== "spellforge";
  const images = job.ports.includes("image") ? [await host.file("image")].flat() : [];
  if (images.length > 1 || (job.ports.includes("image") && !/^data:image\/[\w+.-]+[;,]/i.test(images[0])))
    throw badPalette();
  const { play, close } = await host.open(three, images[0]?.length ?? 0);
  try {
    if (images.length) {
      const color = await readPalette(play, images[0]);
      if (!/^#[0-9a-f]{6}$/.test(color)) throw badPalette();
      settings.color = color;
    }
    host.signal?.throwIfAborted();
    const plan = JSON.stringify(settings, null, 2);
    host.progress("rendering the design locally…");
    if (!three) return { ...await effect(play, settings), plan };
    const isWorld = job.type === "livingworlds";
    const { bytes, ...details } = isWorld ? island(settings) : creature(settings, job);
    const model = "data:model/gltf-binary;base64," + bytesToBase64(bytes);
    const { image, sheet } = await renderModel(play, model, isWorld);
    return { model, image, sheet, ...details, plan };
  } finally { await close(); }
}
