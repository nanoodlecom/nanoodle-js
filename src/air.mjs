/** Models named by an AIR (civitai:MODEL@VERSION, runware:id@rev, persona:MODEL@VERSION). */
import { modelId } from "./catalog.mjs";
import { NanoodleError } from "./errors.mjs";
import { AIR_MODEL_RE, AIR_NO_NEGATIVE_RE, CUSTOM_AIR_MODEL } from "./model-rules.mjs";

/** The AIR in what an author pastes: an AIR, a bare MODEL@VERSION, or a CivitAI page link. */
function normalizeAir(raw) {
  const s = String(raw ?? "").trim();
  if (/^civitai:\d+@\d+/i.test(s)) return s.replace(/^civitai:/i, "civitai:");
  if (/^persona:\d+@\d+/i.test(s)) return s.replace(/^persona:/i, "persona:");
  if (/^runware:[^\s@]+@[^\s@]+$/i.test(s)) return s.replace(/^runware:/i, "runware:");
  const bare = /^(\d+)@(\d+)$/.exec(s);
  if (bare) return "civitai:" + bare[1] + "@" + bare[2];
  const mid = /civitai\.com\/models\/(\d+)/i.exec(s);
  const vid = /[?&]modelVersionId=(\d+)/i.exec(s);
  if (mid && vid) return "civitai:" + mid[1] + "@" + vid[1];
  return s;
}

/** Is the model named by an AIR, on the step or in the catalog? */
export function isAirModel(n) {
  const model = modelId(n);
  return model === CUSTOM_AIR_MODEL || AIR_MODEL_RE.test(model);
}

/** The request keys of an image step whose model is an AIR: {} for any other model. Refuses an unusable AIR. */
export function airParams(n) {
  const model = modelId(n), out = {};
  if (!isAirModel(n)) return out;
  let air = model;
  if (model === CUSTOM_AIR_MODEL) {
    air = normalizeAir(n.fields.customCivitaiAir);
    if (!air) throw new NanoodleError("select a CivitAI model — pick a preset or paste an AIR (civitai:/runware:/persona:…)", { code: "invalid-setting" });
    if (!/^(?:civitai:\d+@\d+|persona:\d+@\d+|runware:[^\s@]+@[^\s@]+)$/i.test(air)) {
      throw new NanoodleError("AIR must look like civitai:MODEL@VERSION, runware:id@rev, or persona:MODEL@VERSION", { code: "invalid-setting" });
    }
    out.customCivitaiAir = air;
  }
  // snake_case only — negativePrompt (camelCase) is silently dropped by the API; a same-seed
  // probe on persona:376130@2456367 confirmed negative_prompt reaches the sampler (2026-07-18)
  const negative = String(n.fields.negativePrompt ?? "").trim();
  if (negative && !AIR_NO_NEGATIVE_RE.test(air)) out.negative_prompt = negative;
  return out;
}
