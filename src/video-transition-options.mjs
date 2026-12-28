import { NanoodleError } from "./errors.mjs";
import { VIDEO_TRANSITIONS } from "./io-specs.mjs";
import { jsNumber } from "./values.mjs";

/** Only names from the closed list can enter the filter graph. */
export function videoTransitionEffect(effect) {
  if (effect == null || effect === "") return "fade";
  if (!VIDEO_TRANSITIONS.includes(effect)) throw new NanoodleError("Choose Crossfade or a wipe direction.", { code: "invalid-setting" });
  return effect === "crossfade" ? "fade" : effect;
}

export function videoOverlap(duration) {
  if (duration == null || duration === "") return 1;
  const seconds = jsNumber(duration);
  if (seconds == null || seconds < 0.1 || seconds > 10) throw new NanoodleError("duration must be between 0.1 and 10", { code: "invalid-setting" });
  return seconds;
}
