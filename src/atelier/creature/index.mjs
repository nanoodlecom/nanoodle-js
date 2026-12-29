import { color, tint } from "./color.mjs";
import { particle } from "./infer.mjs";
import { FAMILIES, ROWS } from "./net.mjs";
import { readParent } from "./parent.mjs";
import { playNotes } from "./motion.mjs";
import { proportions } from "./paint.mjs";
export { build } from "./sculpt.mjs";
export { readParent } from "./parent.mjs";

const names = ["Grove fawn", "Reef dragon", "Ember drake", "Frost hare", "Dusk bat-cat", "Storm fox"];

// Stable avalanche for choosing rows and distributing traits between parents.
function hash(x) {
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

// JSON writes negative zero as 0. Keep the in-memory DNA identical.
const gene = (value) => Math.round(value) + 0;

function draw(family, row) {
  const x = particle(FAMILIES.indexOf(family) * ROWS + row);
  const traits = Array.from(x.slice(2, 26), (v) => gene(10000 * Math.min(1, Math.max(-1, v / 1.5))));
  const coat = color(Math.atan2(x[1], x[0]) * 180 / Math.PI, 0.62 + 0.26 * traits[1] / 10000,
    0.83 + 0.16 * traits[2] / 10000);
  return { kind: "creature", v: 1, family, crown: family, ears: family, tail: family, color: coat, traits };
}

// Inherit continuous characteristics together. Whole motifs, like the ears or
// tail, come from a parent. A 50/50 split always takes two motifs from each.
function cross(a, b, t, seed) {
  if (t === 0) return a;
  if (t === 1) return b;
  const child = { ...a, color: tint(a.color, b.color, t) };
  child.traits = a.traits.map((v, i) => gene(v + t * (b.traits[i] - v)));
  const keys = ["family", "crown", "ears", "tail"];
  keys.sort((x, y) => hash(seed ^ x.charCodeAt(0)) - hash(seed ^ y.charCodeAt(0)));
  for (let i = 0; i < keys.length; i++) if (t >= 0.21 + 0.19 * i) child[keys[i]] = b[keys[i]];
  return child;
}

// Seeds 1..256 expose the selected rows directly with mutation off. For the
// rest of the seed range, use a second row of the same family for variation.
// The donor has its own permutation and never starts on the original row.
function birth(family, seed, donor = false) {
  const slot = (seed + 9999) % 10000;
  const row = (slot * 173 + (donor ? 235 : 0)) % ROWS;
  const first = draw(family, row);
  const pass = Math.floor(slot / ROWS);
  if (!pass) return first;
  const next = (row + 1 + (hash(row) + 31 * pass) % (ROWS - 1)) % ROWS;
  return cross(first, draw(family, next), 0.09 + pass / 180, seed);
}

/** DNA is a bounded record of the offspring's expressed traits. Even after
 * many generations, it never contains the ancestry tree or an asset URL. */
export function generate(settings = {}) {
  const family = settings.family || "grove";
  const seed = Number(settings.seed ?? 1), mutation = Number(settings.mutation ?? 20);
  const blend = Number(settings.blend ?? 50), ears = Number(settings.ears ?? 50);
  const coat = settings.color ?? "";
  const valid = (v, high) => Number.isInteger(v) && v >= 0 && v <= high;
  if (!FAMILIES.includes(family) || !valid(seed, 9999) || ![mutation, blend, ears].every((v) => valid(v, 100)) ||
    typeof coat !== "string" || (coat && !/^#[a-fA-F0-9]{6}$/.test(coat))) throw new Error("Check the Creature Breeder settings.");
  const parents = [settings.parentA, settings.parentB]
    .filter((p) => p != null && String(p).trim() !== "").map(readParent);
  let dna = parents[0] ?? birth(family, seed);
  if (parents.length === 2) dna = cross(dna, parents[1], blend / 100, seed);
  if (mutation) dna = cross(dna, birth(family, seed, true), mutation / 100, seed + 239);
  if (coat) dna.color = coat.toLowerCase();
  const delta = (ears - 50) / 50;
  dna.traits[15] = gene(dna.traits[15] * (1 - Math.abs(delta)) + 10000 * delta);
  const label = names[FAMILIES.indexOf(dna.family)];
  const source = parents.length === 2 ? "Two parents, " + blend + "% B" : parents.length === 1 ? "One parent" : "New hatchling";
  return { dna, report: [
    label + " · " + dna.color + " · " + source + " · " + mutation + "% mutation",
    "Crown " + dna.crown + " · ears " + dna.ears + " · tail " + dna.tail,
    "Idle, Run, Jump and Cast. Connect the model to Game or breed again with the DNA.",
    playNotes(proportions(dna)),
  ].join("\n") };
}
