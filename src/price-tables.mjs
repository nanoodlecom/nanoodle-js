/**
 * Reading the price tables of a catalog, and the notes on where that took a guess.
 */

/** A finite number, or null. Neither yes/no nor a list is one. */
export const _num = (x) => (["number", "string"].includes(typeof x) && isFinite(+x)) ? +x : null;

// Why the node being priced is a guess. probed starts a list for each node;
// the helpers below add a reason whenever they have to fall back.
// Pricing is synchronous, so one list at a time is enough.
let guesses = null;
export function guess(why) { if (guesses && !guesses.includes(why)) guesses.push(why); }

/** Run fn without recording guesses (a probe price, not the node's price). */
export function quietly(fn) {
  const saved = guesses;
  guesses = null;
  try { return fn(); } finally { guesses = saved; }
}
/** Run fn and return its value with the guesses it made: { v, why }. */
export function probed(fn) {
  const saved = guesses;
  guesses = [];
  try { return { v: fn(), why: guesses }; } finally { guesses = saved; }
}

/** The entry of a tier map for `tier`: the exact key, else the same key in another case. */
export function tierEntry(map, tier) {
  if (tier == null || tier === "") return undefined;
  if (Object.hasOwn(map, tier)) return map[tier];
  const lower = String(tier).toLowerCase();
  const key = Object.keys(map).find((k) => k.toLowerCase() === lower);
  return key === undefined ? undefined : map[key];
}

// The price for the tier the run requests (reqRes; defRes only when the run
// requests none). A tier the map does not list is not priced from another
// tier: the dearest entry is used and the node becomes a guess. A map with one
// price for every tier needs no tier.
export function pickByRes(map, reqRes, defRes) {
  if (!map || typeof map !== "object") return null;
  const want = reqRes != null && reqRes !== "" ? reqRes : defRes;
  const hit = _num(tierEntry(map, want));
  if (hit != null) return hit;
  const vals = Object.values(map).map(_num).filter((v) => v != null);
  if (!vals.length) return null;
  const top = Math.max(...vals);
  if (vals.some((v) => v !== top)) {
    guess(want != null && want !== "" ? `the catalog lists no price for "${want}"` : "the catalog price depends on a tier the run does not choose");
  }
  return top;
}
export function pickObjByRes(map, reqRes, defRes) {
  if (!map || typeof map !== "object") return null;
  const want = reqRes != null && reqRes !== "" ? reqRes : defRes;
  const hit = tierEntry(map, want);
  if (hit && typeof hit === "object") return hit;
  const objs = Object.values(map).filter((v) => v && typeof v === "object");
  if (!objs.length) return null;
  if (objs.length > 1) {
    guess(want != null && want !== "" ? `the catalog lists no price for "${want}"` : "the catalog price depends on a tier the run does not choose");
  }
  // The table with the dearest entry stands in for the one the catalog does not name.
  const dearest = (o) => Math.max(-Infinity, ...Object.values(o).map(_num).filter((v) => v != null));
  return objs.reduce((a, b) => (dearest(b) > dearest(a) ? b : a));
}

// A LoRA row counts only once it carries a URL. loraParams sends nothing for a
// blank row, so a blank row must not flip the estimate onto the LoRA tier.
// pricedNode has taken the rows away where the model takes none.
export function videoLoraOn(fields) {
  const f = fields || {};
  const rows = Array.isArray(f.loras) ? f.loras : (String(f.loraUrl || "").trim() ? [{ url: f.loraUrl }] : []);
  return rows.some((r) => r && String(r.url || "").trim() !== "");
}
