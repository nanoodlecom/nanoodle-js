/** Compare: yes or no without a model. Is the number in a text high enough, or is a word in it? The rules are in SPEC-engine, "Compare". */
import { NanoodleError } from "./errors.mjs";
import { MARKS, numberIn, shortText, without } from "./wired-settings.mjs";

const wayOf = ({ op }) => (["at most", "equals", "contains"].includes(op) ? op : "at least");
const needsNumbers = (way) => way.startsWith("at ");
/** Read as a setting reads one, but 85% counts as 85. */
const numberOf = (text) => numberIn(text.replaceAll("%", ""));

const flat = (text) => text.toLowerCase().replace(/\s+/g, " ");
/** "**Yes.**" is the word yes. */
const bare = (text) => without(`${MARKS} `, flat(text)) || flat(text);

const stop = (message, code) => { throw new NanoodleError(message, { code }); };

/** Throw when the value of a Compare fits no text. */
export function checkCompareValue(fields) {
  const value = String(fields.value ?? "").trim();
  if (!value) stop("Type what to compare with.", "invalid-setting");
  if (needsNumbers(wayOf(fields)) && numberOf(value) === null) stop(`“${shortText(value)}” is not one number. Type one number to compare with.`, "invalid-setting");
}

/** The result of a Compare whose value was checked: the text on the side of the answer, or the answer itself when the text is blank. */
export function compareText(fields, input) {
  const way = wayOf(fields), value = String(fields.value).trim(), text = String(input).trim();
  const byNumber = needsNumbers(way) || (way === "equals" && /^[-−–]?[\d.,]+ ?%?$/.test(value));
  const got = byNumber ? numberOf(text) : null, limit = got === null ? null : numberOf(value);
  if (got === null && needsNumbers(way)) {
    if (!text) stop("There is no text to compare.", "missing-input");
    stop(`“${shortText(text)}” is not one number, so it can’t be compared. Have the step before answer with a number only.`, "invalid-input");
  }
  const isYes = {
    "at least": () => got >= limit,
    "at most": () => got <= limit,
    contains: () => flat(text).includes(flat(value)),
    equals: () => (got !== null && got === limit) || bare(text) === bare(value),
  }[way]();
  const branch = isYes ? "yes" : "no";
  return { [branch]: text || branch, decision: { branch, bare: !text, saw: got === null ? shortText(text) : String(got) } };
}
