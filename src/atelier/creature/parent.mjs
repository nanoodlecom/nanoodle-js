/** The wire carries a bounded phenotype, never a model, prompt or scene graph.
 * Keep this reader independent of the weights so preflight can use it. */
export const FAMILIES = ["grove", "reef", "ember", "frost", "dusk", "storm"];

export function readParent(text) {
  const fail = () => {
    throw new Error("Connect the DNA output of a Creature Breeder to each parent, or leave it blank.");
  };
  if (typeof text !== "string" || text.length > 2048) fail();
  let p;
  try {
    p = JSON.parse(text);
  } catch {
    fail();
  }
  if (
    p?.kind !== "creature" || p.v !== 1 || Object.keys(p).length !== 8 || (text.match(/:/g) ?? []).length !== 8 ||
    ![p.family, p.crown, p.ears, p.tail].every((name) => FAMILIES.includes(name)) ||
    typeof p.color !== "string" || !/^#[a-fA-F0-9]{6}$/.test(p.color) ||
    !Array.isArray(p.traits) || p.traits.length !== 24 ||
    p.traits.some((v) => !Number.isInteger(v) || Math.abs(v) > 10000)
  ) fail();
  const { family, crown, ears, tail, traits } = p;
  return { kind: "creature", v: 1, family, crown, ears, tail, color: p.color.toLowerCase(), traits: traits.map((v) => v + 0) };
}
