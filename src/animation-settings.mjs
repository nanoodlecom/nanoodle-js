import { NanoodleError } from "./errors.mjs";

const bad = (message) => { throw new NanoodleError(message, { code: "invalid-setting" }); };
const text = (value) => String(value ?? "").trim();

/** Called both before a run and by the maker. A wire can still be deciding any one of these. */
export function animationSettings(f, known = () => true) {
  const scalarNumber = (key) => !known(key) || f[key] == null || typeof f[key] === "string" || typeof f[key] === "number";
  const clip = known("clip") && text(f.clip) || "Motion";
  const duration = known("duration") && text(f.duration) ? Number(f.duration) : 2;
  const loop = known("loop") && text(f.loop).toLowerCase() || "true";
  if (Array.from(clip).length > 64 || /[\x00-\x1f\x7f\u2028\u2029]/.test(clip)) bad("Use a single line of up to 64 characters for the clip name.");
  if (!scalarNumber("duration") || !(duration >= .25 && duration <= 30)) bad("Animated needs a length from 0.25 to 30 seconds.");
  if ((known("loop") && f.loop != null && typeof f.loop === "object") || !/^(?:true|false|yes|no|on|off|1|0)$/.test(loop)) bad("Set Loop to true or false.");
  if (!scalarNumber("rounds") || (known("rounds") && text(f.rounds) && !(Number.isInteger(+f.rounds) && +f.rounds >= 0 && +f.rounds <= 6)))
    bad("Animated takes 0 to 6 repairs.");
  for (const field of ["prompt", "model", "clip"]) if (known(field) && /data:[^:,\s]*,|blob:/i.test(text(f[field])))
    throw new NanoodleError("Animated takes text here. Connect the GLB to the mesh input.", { code: "invalid-input" });
  return { clip, duration, loop: /^(?:true|yes|on|1)$/.test(loop) };
}
