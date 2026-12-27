/** JSON whose lists and objects stand very deep inside each other. Whatever goes through it ends in a stack overflow somewhere. */

/** Far deeper than any workflow. The Rust executor reads as much. */
const DEEPEST = 512;

/** Are there more than `levels` lists and objects inside each other? */
export const isDeep = (value, levels = DEEPEST) => value !== null && typeof value === "object"
  && (levels === 0 || Object.values(value).some((item) => isDeep(item, levels - 1)));

/** JSON.parse for a text that anybody wrote. One that is too deep counts as broken. */
export function safeJson(text) {
  const value = JSON.parse(text);
  if (isDeep(value)) throw new SyntaxError(TOO_DEEP);
  return value;
}

export const TOO_DEEP = `more than ${DEEPEST} lists and objects stand inside each other`;
