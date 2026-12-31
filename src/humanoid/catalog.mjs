import { NanoodleError } from "../errors.mjs";

// The Game model sees these same, stable, case-sensitive animation names.
// All clips have one normalized timeline. Times here are in game seconds.
const travel = { Idle: 2.6, Walk: 1.08, Run: 0.71, Sneak: 1.27, Backpedal: 0.85, Sidestep: 0.78, Limp: 1.02, Look: 2.9 };
const action = {
  Jump: 1.15,
  Punch: 0.63,
  Jab: 0.44,
  Kick: 0.94,
  Slash: 0.97,
  Block: 0.79,
  Dodge: 0.76,
  Duck: 1.48,
  Flinch: 0.6,
  Wave: 1.8,
};
const gesture = { Recoil: 0.47, Stagger: 1.15, Throw: 0.86, Taunt: 1.48, Laugh: 1.94, Bow: 2.08 };
export const TAKES = [1, 2, 3, 4, 5, 6, 7, 8];
export const MOVE_LIST = [
  "Idle",
  "Walk",
  "Run",
  "Jump",
  "Punch",
  "Kick",
  "Slash",
  "Block",
  "Dodge",
  "Flinch",
  "Jab",
  "Duck",
  "Sneak",
  "Limp",
  "Backpedal",
  "Sidestep",
  "Look",
  "Wave",
  ...Object.keys(gesture),
];
export const MOVE_PACKS = {
  All: MOVE_LIST,
  Starter: MOVE_LIST.slice(0, 10),
  Travel: Object.keys(travel),
  Combat: ["Punch", "Jab", "Kick", "Slash", "Block", "Dodge", "Duck", "Flinch", "Throw"],
  Reactions: ["Block", "Dodge", "Duck", "Flinch", "Limp", "Recoil", "Stagger"],
  Gestures: ["Look", "Wave", "Taunt", "Laugh", "Bow"],
};

export function clipSpec(name) {
  if (Object.hasOwn(gesture, name)) return { group: "gesture", seconds: gesture[name], loop: false };
  const loop = Object.hasOwn(travel, name);
  return { group: loop ? "travel" : "action", seconds: loop ? travel[name] : action[name], loop };
}

function invalid(message) {
  throw new NanoodleError(message, { code: "invalid-setting" });
}
export function moveOptions(fields, known = () => true) {
  for (const key of ["moves", "take", "speed"]) {
    const v = fields[key];
    if (known(key) && v != null && typeof v !== "string" && (key === "moves" || typeof v !== "number"))
      invalid("Use clip names for Moveset and numbers for take and speed.");
  }
  const value = (key, otherwise) => (known(key) && String(fields[key] ?? "").trim()) || otherwise;
  const selection = value("moves", "All"),
    take = +value("take", "1"),
    speed = +value("speed", "1");
  const labels = [...Object.keys(MOVE_PACKS), ...MOVE_LIST];
  const names = new Set(), picks = {};
  for (const input of selection.split(",")) {
    const part = input.trim().toLowerCase();
    const pin = part.match(/^([a-z]+)@([1-8])$/);
    const label = labels.find((s) => s.toLowerCase() === (pin ? pin[1] : part));
    if (!label) invalid("Select a Moveset pack or use comma-separated clip names from the catalog.");
    if (pin) {
      if (!MOVE_LIST.includes(label)) invalid("Choose a take for a single clip, such as Walk@3.");
      if (take === 0) invalid("Use a default take from 1 to 8 when choosing individual takes.");
      const n = Number(pin[2]);
      if (picks[label] && picks[label] !== n) invalid("Choose just one take for " + label + ".");
      picks[label] = n;
    }
    for (const name of MOVE_PACKS[label] ?? [label]) names.add(name);
  }
  if (!Number.isInteger(take) || take < 0 || take > TAKES.length) invalid("Choose take 1 to 8 or use 0 for all takes.");
  if (!(speed >= 0.25 && speed <= 3)) invalid("Choose a Moveset speed from 0.25 to 3.");
  return { names: [...names], speed, take, picks };
}

/** Neither an image nor the mesh belongs in a text field sent to the fit model. */
export function checkFitFields(fields, known = () => true) {
  for (const key of ["model", "prompt"]) {
    const x = fields[key];
    if (known(key) && x != null && (typeof x !== "string" || /\b(?:data:[^\s,]*,|blob:)|^\s*data:/i.test(x)))
      invalid("Use text for Skeleton’s model and fitting notes.");
  }
}
