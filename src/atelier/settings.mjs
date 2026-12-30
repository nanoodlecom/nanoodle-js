import { NanoodleError } from "../errors.mjs";
import { ASSET_STEPS, MOTION_STEPS, SETTING_SPECS } from "../io-specs.mjs";

const refuse = (message, code = "invalid-setting") => { throw new NanoodleError(message, { code }); };
export const DESIGN_STEPS = ["artdirector", ...ASSET_STEPS];
export const targetProblem = "Choose Spell Forge or Living Worlds.";
const wrongPlan = "Use a JSON design plan for the selected asset.";
const missingBrief = "Describe the design change for Art Director.";
const rawAsset = /data:[^:,\s]*,|blob:/i;

export function designTarget(value = "spellforge", nodeId) {
  const target = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!ASSET_STEPS.includes(target)) throw new NanoodleError(nodeId == null ? targetProblem : `${targetProblem} (node ${nodeId})`, { code: "invalid-setting", nodeId });
  return target;
}

export function designFields(type) {
  return SETTING_SPECS[designTarget(type)].filter(({ f }) => f !== "plan");
}

function readPlan(text, specs) {
  if (text == null || text === "") return {};
  if (typeof text !== "string" || text.length > 16384) refuse(wrongPlan);
  if (!text.trim()) return {};
  let input;
  try { input = JSON.parse(text); } catch { refuse(wrongPlan); }
  // Only flat, scalar plans are legal. None of the legal keys or values can contain
  // a colon, so the count also catches a duplicate key, including escaped spellings.
  if (!input || typeof input !== "object" || Array.isArray(input) ||
    Object.keys(input).some((key) => !specs.some(({ f }) => f === key)) ||
    (text.match(/:/g) || []).length !== Object.keys(input).length) refuse(wrongPlan);
  return input;
}

function setting(spec, value, fromPlan) {
  const { f, kind, options, min, max, def } = spec;
  if (!fromPlan && (value == null || (typeof value === "string" && !value.trim()))) value = def;
  if (kind === "number") {
    const n = !fromPlan && typeof value === "string" ? Number(value) : value;
    const whole = f !== "duration";
    if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n)))
      refuse("Set " + f + " to a " + (whole ? "whole " : "") + "number from " + min + " to " + max + ".");
    return n;
  }
  if (typeof value === "string" && !fromPlan) value = value.trim().toLowerCase();
  if (kind === "select") {
    if (!options.includes(value)) refuse("Choose " + f + " from " + options.join(", ") + ".");
    return value;
  }
  if (typeof value !== "string" || (value !== "" && !/^#[0-9a-f]{6}$/i.test(value)))
    refuse("Use an accent color such as #48c4ab or leave it blank.");
  return value.toLowerCase();
}

/** Read only known fields in preflight. Return a complete plan, without the prompt or model. */
export function designSettings(type, fields = {}, known = () => true) {
  const director = type === "artdirector";
  const specs = designFields(director ? fields.target : type);
  if (director) {
    if (known("prompt") && (typeof fields.prompt !== "string" || !fields.prompt.trim())) refuse(missingBrief, "missing-input");
    if (known("model") && (typeof fields.model !== "string" || !fields.model.trim())) refuse("Choose a chat model for Art Director.", "no-model");
    if (["prompt", "model"].some((key) => known(key) && rawAsset.test(fields[key])))
      refuse("Art Director takes a text brief and a design plan. Connect artwork to the asset.", "invalid-input");
  }
  const edits = readPlan(known("plan") ? fields.plan : undefined, specs);
  return Object.fromEntries(specs.map((spec) => {
    const key = spec.f, edited = Object.hasOwn(edits, key);
    const value = edited ? edits[key] : !director && known(key) ? fields[key] : undefined;
    return [key, setting(spec, value, edited)];
  }));
}

const targetOf = (node) => node.type === "artdirector" ? designTarget(node.fields?.target) : node.type;

/** A plan may be edited or replayed on the same kind of asset. */
export function checkDesignLink(source, from, target, to) {
  if (to === "runIf") return;
  const designFrom = DESIGN_STEPS.includes(source.type), designTo = DESIGN_STEPS.includes(target.type);
  if (to === "plan" && ((source.type === "motiondirector" && designTo) ||
    (designFrom && from === "plan" && MOTION_STEPS.includes(target.type))))
    return "Connect the design plan to a matching asset or Art Director target.";
  if (!designFrom || !designTo) return;
  if (from === "plan" && to === "plan") {
    try {
      if (targetOf(source) !== targetOf(target)) return "Connect the design plan to a matching asset or Art Director target.";
    } catch { return targetProblem; }
    return;
  }
  if (from === "plan") return "Connect the design plan to the plan input.";
  if (to === "plan") return "Connect a design plan to this input.";
}

/** Read the effective target after overrides. An inactive branch cannot veto the run. */
export function checkDesignSources(type, fields, sources) {
  for (const { f: to } of [...SETTING_SPECS[type], ...(type === "artdirector" ? [{ f: "prompt" }] : [])]) {
    for (const source of sources(to)) {
      if (source.conditional) continue;
      const issue = checkDesignLink({ type: source.type, fields: { target: source.target } }, source.port, { type, fields }, to);
      if (issue) refuse(issue, to === "plan" && (source.port === "plan" || source.type === "motiondirector") ? "invalid-setting" : "invalid-input");
    }
  }
}
