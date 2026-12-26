/** What an answer holds that several models or servers write in different ways. */

/** The text of a chat answer, or null when it has none. Some send it as a list of texts, or of parts with a text. */
export function replyText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  return content.map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : "")).join("");
}

/** The first of these that can be a link: a text that is not blank. A number or an object is no result that could be opened. */
export const firstLink = (...values) => values.find((value) => typeof value === "string" && value.trim() !== "");
