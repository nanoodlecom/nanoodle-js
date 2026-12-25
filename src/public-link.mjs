/** The public link that an Image, Audio or Video input can hold beside its file, and which hosts are not public. */
import { NanoodleError } from "./errors.mjs";

/** Input step → the field that holds its file. The link is in `url`. */
const FILE_FIELD = { upload: "image", aupload: "audio", vupload: "video" };

const text = (value) => String(value ?? "").trim();
const badLink = (message) => new NanoodleError(message, { code: "invalid-input" });

/** Does only the reader's own computer or network know this host? `hostname` as URL spells it, so 0x7f.1 is 127.0.0.1. */
export function isOwnHost(hostname) {
  const host = hostname.replace(/\.$/, "");
  if (host.startsWith("[")) return /^\[(?:::|f[cd]|fe[89ab])/.test(host);
  if (/^[\d.]+$/.test(host)) {
    return /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(host);
  }
  return !host.includes(".") || /\.(?:localhost|local|internal|lan|home|corp|home\.arpa)$/.test(host);
}

/** The link as a browser spells it. Refuses one that others could not open: it goes into requests as it is. */
export function checkedLink(value) {
  let link = null;
  try { link = new URL(text(value)); } catch { /* refused below */ }
  if (link?.protocol !== "https:") throw badLink("Use a full link that starts with https://.");
  if (isOwnHost(link.hostname)) throw badLink("Only your own computer or network can open this link. Use a public one.");
  return link.href;
}

/** { field, link } for an input step that holds a link and no file, else null. */
export function savedLink({ type, fields }) {
  const field = FILE_FIELD[type], link = field && text(fields.url);
  return link && text(fields[field]) === "" ? { field, link } : null;
}

/** What an input step hands on: its file, or its link once that has been checked. */
export function inputMedia(type, fields) {
  const media = fields[FILE_FIELD[type]] || "", link = text(fields.url);
  return link && text(media) === link ? checkedLink(link) : media;
}
