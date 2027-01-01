import { NanoodleError } from "../errors.mjs";

const profiles = ["bright", "warm", "clear", "deep"];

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

function castList(value) {
  const people = new Map();
  for (const line of value.split(/[\r\n]/)) {
    if (!line.trim()) continue;
    const [left, right = "", extra] = line.split("=");
    const name = left.trim(), speaker = right.trim().toLowerCase();
    if (extra !== undefined || !/^[A-Za-z][A-Za-z0-9_-]{0,23}$/.test(name) || !profiles.includes(speaker))
      invalid("Write one character per line, like Pip = bright. Choose Bright, Warm, Clear or Deep.");
    const id = name.toLowerCase();
    if (people.has(id) || people.size === 4) invalid("Use up to four different names in Cast.");
    people.set(id, speaker);
  }
  return Array.from(people, ([id, speaker]) => id + " = " + speaker).join("\n");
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
  if (!profiles.includes(speaker)) invalid("Choose Bright, Warm, Clear or Deep in Voice Network.");
  if (!["natural", "upbeat", "gentle"].includes(delivery)) invalid("Choose Natural, Upbeat or Gentle in Voice Network.");
  if (!Number.isInteger(pace) || pace < 75 || pace > 125) invalid("Set Voice Network pace to a whole number from 75 to 125.");
  const pronunciations = readings(read("pronunciations", ""));
  const cast = castList(read("cast", ""));
  return { version: 1, kind: "voice", speaker, delivery, pace, ...(pronunciations && { pronunciations }), ...(cast && { cast }) };
}
