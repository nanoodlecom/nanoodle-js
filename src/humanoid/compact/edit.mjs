// The local model runs inside the same Patchling request as the hosted fit.
// Pinned values are part of the model input. Never substitute for its output.
import { createEditor } from "./engine.mjs";
import { weights } from "./weights.mjs";

const bounds = { hips: [24, 58], shoulders: [36, 84], neck: [37, 89], wrists: [14, 92], reach: [10, 70] };
const axes = ["+Z", "+X", "-Z", "-X"];
function checkPins(pins) {
  for (const [name, v] of Object.entries(pins)) {
    if (name === "facing") {
      if (!axes.includes(v)) throw Error("Choose a facing direction.");
    } else {
      const range = Object.hasOwn(bounds, name) && bounds[name];
      if (!range || !Number.isFinite(v) || v < range[0] || v > range[1] || Number(v.toFixed(2)) !== v)
        throw Error(
          "Check the value for " + name + ". Use up to two decimals" + (range ? " between " + range.join(" and ") : "") + ".",
        );
    }
  }
  if (Object.keys(pins).length >= 6) throw Error("Leave a field on Auto so Patchling can choose it.");
  if (
    pins.shoulders < pins.hips + 12 ||
    pins.neck < pins.shoulders + 1 ||
    pins.neck > pins.shoulders + 15 ||
    pins.wrists > pins.shoulders + 8
  )
    throw Error(
      "Check the pinned heights. Keep shoulders at least 12 points above hips and the neck 1–15 points above shoulders.",
    );
}

function readPins(notes) {
  const pins = {};
  for (const m of notes.matchAll(/\b(facing|hips|shoulders|neck|wrists|reach)\s*=\s*([^\s,;]*)/gi)) {
    const name = m[1].toLowerCase();
    if (!m[2]) throw Error("Give a value for " + name + ".");
    const value = m[2].replace(/[.]$/, "").replace(/%$/, "");
    if (Object.hasOwn(pins, name)) throw Error("Give one exact value for " + name + ".");
    pins[name] = name === "facing" ? value.toUpperCase() : /^\d+(?:\.\d{1,2})?$/.test(value) ? Number(value) : NaN;
  }
  return pins;
}

function request(messages) {
  const raw = messages.at(-1)?.content;
  if (
    typeof raw !== "string" ||
    !raw.startsWith("Measured candidate: ") ||
    !raw.endsWith('File: motion.json\nContent:\n{"fit":null}')
  )
    throw Error("Use this local model on a measured Skeleton input.");
  const plan = JSON.parse(raw.slice("Measured candidate: ".length).split("\n")[0]);
  const text = raw.slice(0, raw.lastIndexOf("\nUse the file headers"));
  const notes = text.includes("\nFitting notes: ")
    ? text.slice(text.indexOf("\nFitting notes: ") + "\nFitting notes: ".length)
    : "";
  return { plan, notes };
}
let predict;
export function editSkeleton(messages, signal, progress) {
  signal?.throwIfAborted();
  const { plan, notes } = request(messages);
  const pins = readPins(notes);
  checkPins(pins);
  // Exact values from the card go into the pinned segment of the context.
  const text = notes
    .replace(/\b(?:facing|hips|shoulders|neck|wrists|reach)\s*=\s*([^\s,;]+)/gi, " ")
    .replace(/^[\s,;]+|[\s,;]+$/g, "");
  progress("Patchling is fitting six landmarks locally…");
  predict ??= createEditor(weights);
  const { diff } = predict(plan, text, pins);
  signal?.throwIfAborted();
  const line = diff.trim().split("\n").at(-1);
  let reply;
  try {
    if (line.startsWith("+")) reply = JSON.parse(line.slice(1)).fit;
  } catch {}
  if (!reply) throw Error("The local model could not write a complete plan. Try a shorter correction.");
  for (const [k, value] of Object.entries(pins)) {
    if (value !== reply[k]) throw Error("The model missed the pin for " + k + ". Try fitting with just that pin.");
  }
  if (Object.keys(pins).length && !text) {
    for (const key of weights.fields) {
      if (!Object.hasOwn(pins, key) && reply[key] !== plan[key])
        throw Error("The model also changed " + key + ". Try fitting with one exact pin.");
    }
  }
  return diff;
}
