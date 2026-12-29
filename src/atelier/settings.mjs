/** The three local generators and Art Director speak the same small design language.
 * Files and parent DNA stay on their own wires, outside the editable JSON. */
import { NanoodleError } from "../errors.mjs";
import { ASSET_STEPS, MOTION_STEPS, SETTING_SPECS } from "../io-specs.mjs";
import { readParent } from "./creature/parent.mjs";

const refuse = (message, code = "invalid-setting") => { throw new NanoodleError(message, { code }); };
export const DESIGN_STEPS = ["artdirector", ...ASSET_STEPS];
const parents = ["parentA", "parentB"];
const nonPlan = new Set(["plan", ...parents]);
export const targetProblem = "Choose Creature Breeder, Spell Forge or Living Worlds.";
const wrongPlan = "Use a JSON design plan for the selected asset.";
const missingBrief = "Describe the design change for Art Director.";
const rawAsset = /data:[^:,\s]*,|blob:|"kind"\s*:\s*"creature"/i;

export function designTarget(value = "creaturebreeder", nodeId) {
  const target = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!ASSET_STEPS.includes(target)) throw new NanoodleError(nodeId == null ? targetProblem : `${targetProblem} (node ${nodeId})`, { code: "invalid-setting", nodeId });
  return target;
}

export function designFields(type) {
  return SETTING_SPECS[designTarget(type)].filter(({ f }) => !nonPlan.has(f));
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

/** Read only known fields in preflight. Return a complete plan, never the prompt, model or parents. */
export function designSettings(type, fields = {}, known = () => true) {
  const director = type === "artdirector";
  const specs = designFields(director ? fields.target : type);
  if (director) {
    if (known("prompt") && (typeof fields.prompt !== "string" || !fields.prompt.trim())) refuse(missingBrief, "missing-input");
    if (known("model") && (typeof fields.model !== "string" || !fields.model.trim())) refuse("Choose a chat model for Art Director.", "no-model");
    if (["prompt", "model"].some((key) => known(key) && rawAsset.test(fields[key])))
      refuse("Art Director takes a text brief and a design plan. Connect artwork and DNA to the asset.", "invalid-input");
  }
  if (type === "creaturebreeder") {
    for (const key of parents) {
      if (!known(key) || fields[key] == null || (typeof fields[key] === "string" && !fields[key].trim())) continue;
      try { readParent(fields[key]); } catch (e) { refuse(e.message); }
    }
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
  if (source.type === "creaturebreeder" && from === "dna" && target.type === "creaturebreeder" && parents.includes(to)) return;
  if (from === "plan" && to === "plan") {
    try {
      if (targetOf(source) !== targetOf(target)) return "Connect the design plan to a matching asset or Art Director target.";
    } catch { return targetProblem; }
    return;
  }
  if (from === "plan") return "Connect the design plan to the plan input.";
  if (from === "dna" || parents.includes(to)) return "Connect the DNA output of a Creature Breeder to each parent, or leave it blank.";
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
