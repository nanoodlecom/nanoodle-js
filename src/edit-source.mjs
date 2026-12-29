// An imported program (or a model's first draft) can carry its own media outside
// window.art. Work on the same editable text in both Patchling and hunk repair.
// Never rewrite a page to run it and never guess the extent of an arbitrary
// program, JSON value, or other data that the edit might need in full.
const MEDIA = /data:((?:image|audio|video|model|font)\/[\w.+-]+|application\/octet-stream)(?:;[\w.+-]+=[\w.+-]+)*;base64,[A-Za-z0-9+/]+(?:[ \t]*\\?\r?\n[ \t]*[A-Za-z0-9+/]+)*={0,2}/gi;

/** Playtest messages can quote an image's src, including only its beginning. */
export const withoutMedia = (message) => message.replace(MEDIA, "[$1]");

/** Reversible view of a project for one edit. All bytes stay in this closure.
 * A shared set of names also lets an app move a background from HTML to CSS. */
export function editableFiles(original) {
  const mapText = (entries, fn) => Object.fromEntries(Object.entries(entries).map(([name, value]) => [name, fn(value)]));
  let prefix = "NANOODLE_MEDIA_", serial = 0;
  while (Object.values(original).some((value) => value.includes(prefix))) prefix = "NANOODLE_MEDIA_" + ++serial + "_";
  const files = new Map(), labels = [];
  const keep = (url, mime) => {
    const id = prefix + (files.size + 1) + "__";
    files.set(id, url);
    labels.push(id + " (" + mime + ")");
    return id;
  };
  const text = mapText(original, (value) => value.replace(MEDIA, keep));
  const note = files.size ? "\n\nInline media in " + Object.keys(original).join(" and ") + ": " + labels.join(", ") +
    ". Each token stands for a complete data URL. Keep each one unchanged, exactly once. The host restores it before use." : "";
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
      // repeated token must not corrupt the saved file or multiply its size.
      const token = new RegExp(prefix + "\\d+__", "g");
      const ids = Object.values(edited).flatMap((value) => value.match(token) || []);
      if (ids.length !== files.size || new Set(ids).size !== files.size || ids.some((id) => !files.has(id))) return null;
      return mapText(edited, (value) => value.replace(token, (id) => files.get(id)));
    },
  };
}

export function editableSource(original, file = "index.html") {
  const view = editableFiles({ [file]: original });
  return {
    text: view.text[file], note: view.note, patch: view.patch,
    restore: (edited) => view.restore({ [file]: edited })?.[file] ?? null,
  };
}
