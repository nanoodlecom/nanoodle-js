/** The picture of a Draw 2D step carries the script that drew it, so that a later step can change the drawing. */
import { dataUrlBytes } from "./data-url.mjs";
import { NanoodleError } from "./errors.mjs";
import { readNote, writeNote } from "./png-note.mjs";

/** `kept`: { code, art }, the script and the wired pictures it uses, by their names. */
export const withDrawing = (png, kept) => writeNote(png, "nanoodle", JSON.stringify(kept));

/** The same out of a data: URL. Throws for any other picture. */
export function savedDrawing(url) {
  let kept;
  try { kept = JSON.parse(readNote(dataUrlBytes(url).bytes, "nanoodle")); } catch { /* said below */ }
  if (typeof kept?.code === "string") return kept;
  throw new NanoodleError("the wired drawing holds no code to change. Wire the image of a Draw 2D step here, and any other picture into image", { code: "invalid-input" });
}
