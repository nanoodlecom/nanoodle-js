// Whether a node setting counts as left empty. The runner (nodes.mjs,
// client.mjs) and the estimate (estimate.mjs) both ask this one question, so a
// setting the run leaves out of its request is priced exactly as an empty one:
// one rule, not two kept in step by hand.
//
// A length, size, resolution, aspect or token cap is empty when it is missing,
// false, NaN, blank, or zero: 0, -0, "0", " 0 ", "00", "0.0". No request asks
// for a zero-second clip or a zero size. The runner used to drop some of these
// (the number 0) and send others (the string "0"), and the provider then billed
// its own default length while the estimate priced the shortest one. Any other
// value ("5", "5s", "auto", "720p") is a setting and goes out as given.
//
// Only text or a number can be a setting. Anything else (a list such as [0] or
// ["5"], an object, true, an infinite number that a JSON request cannot carry)
// is empty too: the run leaves it out rather than send something whose meaning
// is up to the provider. A list used to go out as written while the estimate
// read [0] as 0 and priced the shortest length.
export function isUnset(v) {
  if (typeof v === "number") return !Number.isFinite(v) || v === 0;   // NaN, ±Infinity, 0, -0
  if (typeof v !== "string") return true;                             // missing, null, false, true, a list, an object
  const t = v.trim();
  return t === "" || Number(t) === 0;
}
