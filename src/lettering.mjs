/** The words of a Lettering step. The website's own module draws them (page-drawing.mjs) and has the last word on them. */
import { NanoodleError } from "./errors.mjs";

export const NO_WORDS = "Type some words first.";
export const TOO_MANY_LETTERS = "That’s too many letters. Use up to 120 on at most 6 lines.";
const MAX_LETTERS = 120, MAX_LINES = 6;

// The drawing counts composed letters. Leaving out everything that can join the character before it (every second part of a
// canonical composition in Unicode 16) keeps this count from going higher. SPEC-engine.md has the same list.
const JOINING = new RegExp("[\\u0300-\\u036f\\u0653-\\u0655\\u093c\\u09be\\u09d7\\u0b3e\\u0b56\\u0b57\\u0bbe\\u0bd7\\u0c56\\u0cc2\\u0cd5\\u0cd6\\u0d3e\\u0d57\\u0dca\\u0dcf\\u0ddf"
  + "\\u102e\\u1160-\\u11ff\\u1b35\\u3099\\u309a\\u{110ba}\\u{11127}\\u{1133e}\\u{11357}\\u{113b8}\\u{113bb}\\u{113c2}\\u{113c9}\\u{114b0}\\u{114ba}\\u{114bd}"
  + "\\u{115af}\\u{11930}\\u{1611e}-\\u{16120}\\u{16129}\\u{16d67}]", "gu");

/** Throw when these words can't be drawn, as far as that is known without a browser. */
export function checkWords(text) {
  const lines = String(text ?? "").replace(/[\n\u2028\u2029]/g, "\n").split("\n")
    .map((line) => line.replace(/[\p{Cc}\s]+/gu, " ").trim()).filter(Boolean);
  if (!lines.length) throw new NanoodleError(NO_WORDS, { code: "missing-input" });
  if (lines.length > MAX_LINES || [...lines.join("").replace(JOINING, "")].length > MAX_LETTERS) {
    throw new NanoodleError(TOO_MANY_LETTERS, { code: "invalid-input" });
  }
}
