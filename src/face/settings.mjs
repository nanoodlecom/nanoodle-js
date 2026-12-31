import { NanoodleError } from "../errors.mjs";
import { MOODS, MOUTHS } from "./fit.mjs";

const bad = (m) => {
  throw new NanoodleError(m, { code: "invalid-setting" });
};
const shape = { A: "mbp", B: "ss", C: "ee", D: "aa", E: "oh", F: "ou", G: "fv", H: "l", X: "rest" };

export function cueList(text, duration) {
  if (typeof text !== "string" || text.length > 250000) bad("Use up to 250,000 characters of mouth cue JSON.");
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    bad("Use a JSON object with a mouthCues array.");
  }
  const stated = body?.duration ?? body?.metadata?.duration;
  if (
    stated != null &&
    (!Number.isFinite(stated) ||
      stated <= 0 ||
      stated > 60.05 ||
      (duration != null && Math.abs(stated - duration) > 0.075))
  )
    bad("Match the cue duration to the voice in seconds.");
  const limit = duration ?? stated ?? 60;
  function track(rows, kind, names, max) {
    if (!Array.isArray(rows) || rows.length > max) bad("Use an array of up to " + max + " " + kind + ".");
    let prev = 0;
    return rows.map((r, i) => {
      const start = r?.start,
        end = r?.end,
        v = r?.value;
      const value = kind === "mouthCues" && typeof v === "string" && Object.hasOwn(shape, v) ? shape[v] : v;
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        start < prev - 1e-7 ||
        start >= limit ||
        end > limit + 0.025 ||
        end - start < 0.00001 ||
        !names.includes(value)
      )
        bad(
          "Check " +
            kind +
            " item " +
            (i + 1) +
            ". Use ordered, non-overlapping start and end seconds within the voice and a valid value.",
        );
      prev = end;
      return { start, end: Math.min(end, limit), value };
    });
  }
  return {
    mouthCues: track(body?.mouthCues, "mouthCues", ["rest", ...MOUTHS], 6000),
    expressions: track(body.expressions ?? [], "expressions", MOODS, 256),
  };
}

export function lipSettings(f, known = () => true) {
  const pick = (k, fallback) => {
    if (!known(k) || f[k] == null) return fallback;
    if (!["string", "number", "boolean"].includes(typeof f[k])) bad("Check Lip Sync 3D's " + k + " setting.");
    return String(f[k]).trim() || fallback;
  };
  const mode = pick("mode", "recording"),
    take = Number(pick("take", 1)),
    strength = Number(pick("strength", 1)),
    expression = pick("expression", "neutral");
  const blink = String(pick("blink", "true")).toLowerCase();
  if (mode !== "game" && mode !== "recording") bad("Choose Recording or Game dialogue in Lip Sync 3D.");
  if (!Number.isInteger(take) || take < 1 || take > 8) bad("Pick a gesture take from 1 to 8.");
  if (!(strength >= 0.25 && strength <= 1.5)) bad("Set speech strength from 0.25 to 1.5.");
  if (!["neutral", ...MOODS.slice(0, 4)].includes(expression)) bad("Use neutral, happy, worried, surprised or focused.");
  if (!/^(?:true|false|1|0|yes|no|on|off)$/.test(blink)) bad("Set Blink to true or false.");
  const recording = known("mode") && mode === "recording";
  const cues = recording ? pick("cues", "") : "",
    dialogue = recording && !cues ? pick("dialogue", "") : "";
  if (dialogue && (dialogue.length > 2000 || !/[a-z]/i.test(dialogue) || /[0-9]/.test(dialogue)))
    bad("Use up to 2,000 characters of English dialogue. Spell out numbers.");
  if (cues) cueList(cues);
  return { mode, take, strength, expression, blink: /^(?:true|1|yes|on)$/.test(blink), cues, dialogue };
}

export function checkGameWires(voice, taken) {
  if (voice || taken?.has("audio") || taken?.has("cues"))
    bad("Game dialogue takes only a fitted face. Connect Voice Network to Game for speech or choose Recording here.");
}

export function faceSettings(f, known = () => true) {
  for (const field of ["prompt", "model"])
    if (known(field) && /data:[^:,\s]*,|blob:/i.test(String(f[field] ?? "")))
      throw new NanoodleError("Face Rig takes text here. Connect the GLB to the mesh input.", { code: "invalid-input" });
}
