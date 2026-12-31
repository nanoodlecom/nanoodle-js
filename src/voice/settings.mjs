import { NanoodleError } from "../errors.mjs";

function invalid(message) {
  throw new NanoodleError(message, { code: "invalid-setting" });
}

// Keep the wire small and readable. A pronunciation is a literal English
// respelling. It cannot introduce a regular expression, URL or script.
function readings(value) {
  const entries = new Map();
  const word = /^[A-Za-z]{1,24}$/;
  for (const raw of value.split(/[\r\n]/)) {
    if (!raw.trim()) continue;
    const [left, right = "", extra] = raw.split("=");
    const name = left.trim(), words = right.trim().split(/[ \t]+/);
    if (extra !== undefined || !word.test(name) || words.length > 4 || !words.every(part => word.test(part)))
      invalid("Write one pronunciation per line, like Nyx = nicks. Use one to four words with English letters only.");
    if (entries.size >= 8 || entries.has(name.toLowerCase()))
      invalid("Use up to eight different names in Pronunciations.");
    entries.set(name.toLowerCase(), words.join(" "));
  }
  return Array.from(entries, ([key, words]) => key + " = " + words).join("\n");
}

/** A tiny, closed description of a built-in model. No file, URL or game code on the wire. */
export function voiceSettings(fields = {}, known = () => true) {
  const read = (key, fallback) => {
    const value = fields[key];
    if (!known(key) || value == null) return fallback;
    if (typeof value !== "string" && typeof value !== "number") invalid("Check the Voice Network " + key + ".");
    return String(value).trim() || fallback;
  };
  const speaker = read("speaker", "bright"), delivery = read("delivery", "natural");
  const pace = Number(read("pace", "100"));
  if (!["bright", "warm"].includes(speaker)) invalid("Choose Bright or Warm in Voice Network.");
  if (!["natural", "upbeat", "gentle"].includes(delivery)) invalid("Choose Natural, Upbeat or Gentle in Voice Network.");
  if (!Number.isInteger(pace) || pace < 75 || pace > 125) invalid("Set Voice Network pace to a whole number from 75 to 125.");
  const pronunciations = readings(read("pronunciations", ""));
  return { version: 1, kind: "voice", speaker, delivery, pace, ...(pronunciations && { pronunciations }) };
}
