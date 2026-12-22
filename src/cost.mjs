/** What a provider answer says a request cost, and the balance left. */

/**
 * A reported cost as money, or null when it is not one. A run can only spend,
 * so a negative, NaN or infinite figure is unknown rather than a refund: added
 * to the run total it would lower what a paid server charges while the total
 * still looked exact. Blank strings and non-numbers (true, [0.1]) are not
 * figures either, although Number() turns them into one, and neither is text
 * that is not a plain decimal number ("0x10", "12abc"), of which Number() or
 * parseFloat() would read a figure the provider never wrote. The pattern has
 * one way to match each digit (the point is not optional between two digit
 * runs), so a long string that fails is rejected in linear time.
 */
const DECIMAL_RE = /^\s*\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*$/i;
function reportedUsd(v) {
  if (typeof v !== "number" && !(typeof v === "string" && DECIMAL_RE.test(v))) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Cost extraction (mirrors the app's costFromJson). USD priority:
 * j.cost (>0) → x_nanogpt_pricing.(costUsd|cost|amount) → metadata.cost → j.cost even when 0.
 * Present-but-zero = known-free (kept); absent = unknown. A figure that is not
 * a cost (see reportedUsd) counts as absent, so the next source is read.
 */
export function costFromJson(j) {
  if (!j) return { usd: null, balance: null };
  const p = j.x_nanogpt_pricing;
  const pUsd = pricedUsd(p);
  const mUsd = j.metadata ? reportedUsd(j.metadata.cost) : null;
  const jUsd = typeof j.cost === "number" ? reportedUsd(j.cost) : null;
  const usd = jUsd != null && jUsd > 0 ? jUsd
    : pUsd != null ? pUsd
    : mUsd != null ? mUsd
    : jUsd;
  const balance = Number.isFinite(j.remainingBalance) ? j.remainingBalance
    : p && Number.isFinite(p.remainingBalance) ? p.remainingBalance
    : null;
  return { usd, balance };
}

function pricedUsd(p) {
  return p ? reportedUsd(p.costUsd) ?? reportedUsd(p.cost) ?? reportedUsd(p.amount) : null;
}

/** x-nanogpt-pricing holds the same object as x_nanogpt_pricing in a body, as JSON text. */
function pricingHeaderUsd(text) {
  if (!text) return null;
  try { return pricedUsd(JSON.parse(text)); } catch { return null; }
}

/**
 * Header-borne cost/balance: x-cost, x-nano-cost, then x-nanogpt-pricing; x-remaining-balance.
 * A figure that is not a cost counts as absent, so the next header is read, as in costFromJson.
 */
export function costFromHeaders(r) {
  const g = (k) => (r && r.headers && r.headers.get ? r.headers.get(k) : null);
  const b = parseFloat(g("x-remaining-balance") || "");
  return {
    usd: reportedUsd(g("x-cost")) ?? reportedUsd(g("x-nano-cost")) ?? pricingHeaderUsd(g("x-nanogpt-pricing")),
    balance: Number.isFinite(b) ? b : null,
  };
}

/** JSON cost wins for usd; the x-remaining-balance header wins for balance. */
export function costWithHeaders(j, r) {
  const fromJson = costFromJson(j);
  const fromHeaders = costFromHeaders(r);
  return {
    usd: fromJson.usd != null ? fromJson.usd : fromHeaders.usd,
    balance: fromHeaders.balance != null ? fromHeaders.balance : fromJson.balance,
  };
}
