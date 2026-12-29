// An imported page (or a model's first draft) can carry its own media outside
// window.art. Work on the same editable text in both Patchling and hunk repair.
// Never rewrite a page to run it and never guess the extent of an arbitrary
// program, JSON value, or other data that the edit might need in full.
const MEDIA = /data:((?:image|audio|video|model|font)\/[\w.+-]+|application\/octet-stream)(?:;[\w.+-]+=[\w.+-]+)*;base64,[A-Za-z0-9+/]+(?:[ \t]*\\?\r?\n[ \t]*[A-Za-z0-9+/]+)*={0,2}/gi;

/** Playtest messages can quote an image's src, including only its beginning. */
export const withoutMedia = (message) => message.replace(MEDIA, "[$1]");

/** Reversible view of index.html for one edit. All bytes stay in this closure. */
export function gameSource(html) {
  let prefix = "NANOODLE_MEDIA_", serial = 0;
  while (html.includes(prefix)) prefix = "NANOODLE_MEDIA_" + ++serial + "_";
  const files = new Map(), labels = [];
  const keep = (url, mime) => {
    const id = prefix + (files.size + 1) + "__";
    files.set(id, url);
    labels.push(id + " (" + mime + ")");
    return id;
  };
  const text = html.replace(MEDIA, keep);
  const note = files.size ? "\n\nInline media in index.html: " + labels.join(", ") +
    ". Each token stands for a complete data URL. Keep each one unchanged, exactly once. The host restores it before play." : "";
  return {
    text, note,
    // An added line can itself bring an image. A helper asked to fix that
    // hunk or one after it only needs to quote the token. Preserve diff lines.
    patch(diff) {
      return diff.replace(/^\+.*$/gm, (line) => line.replace(MEDIA, keep));
    },
    restore(edited) {
      if (!files.size) return edited;
      // Check the whole edit before expanding anything. A typo, deletion or
      // repeated token must not corrupt the saved game or multiply its size.
      const ids = edited.match(new RegExp(prefix + "\\d+__", "g")) || [];
      if (ids.length !== files.size || new Set(ids).size !== files.size || ids.some((id) => !files.has(id))) return null;
      return edited.replace(new RegExp(prefix + "\\d+__", "g"), (id) => files.get(id));
    },
  };
}
