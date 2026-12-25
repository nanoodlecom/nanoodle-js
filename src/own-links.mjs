/**
 * Links to the user's own computer or network on their way to a step at the provider. NanoGPT cannot open them, so the
 * step gets the file. Whoever writes such a link chooses what is read there, so only one that the user put into an input
 * step is read, or that a custom endpoint on that network returned (engine.mjs).
 */
import { NanoodleError } from "./errors.mjs";
import { isLocalLink } from "./local-link.mjs";
import { redactUrl } from "./media.mjs";

/** The steps that take the link to a sound as a setting too, and the links that they take. */
export const LINKED_SOUND_STEPS = { transcribe: /^https:/i, cleanvoice: /^https?:/i };

export const closedLink = (link, why, instead) => new NanoodleError(`NanoGPT can't open ${redactUrl(link)}, which is on your own computer or network, and ${why}. ${instead}, or use a public link`, { code: "download", url: link });
export const writtenLink = (link) => closedLink(link, "only an input step or a custom endpoint may bring such a link", "Put the file into an input step");

/** Did the user put this link into an input step, or into the setting of a step that takes one? `steps`: [{ type, fields }] */
export function isUsersLink(link, steps) {
  const held = ({ type, fields }) => (/upload$/.test(type) ? Object.values(fields) : type in LINKED_SOUND_STEPS ? [fields.url] : []);
  return steps.some((step) => held(step).some((v) => typeof v === "string" && v.trim() === link.trim()));
}

/** Throw for a link that a text is sure to bring to a step at the provider. The step would stop, after others were paid for. */
export function checkWrittenLink(link, steps) {
  if (link && isLocalLink(link) && !isUsersLink(link, steps)) throw writtenLink(link);
}
