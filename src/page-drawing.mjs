/**
 * What the website's own drawing modules make for a step: the words of a Lettering step cut from
 * cloth, and the picture of a Texture maker recipe. page-assets/page.html runs them in Chromium.
 */
import { withChromium } from "./chromium.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { NO_WORDS, TOO_MANY_LETTERS } from "./lettering.mjs";
import { b64ImageMime, bytesToBase64, mediaBytes } from "./media.mjs";

const PAGE = { assets: new URL("./page-assets/", import.meta.url), page: "page.html", api: "__nanoodle" };
const MAX_PICTURE_BYTES = 64 * 1024 * 1024;
const CODES = { [NO_WORDS]: "missing-input", [TOO_MANY_LETTERS]: "invalid-input" };

async function draw(open, job, input, files = new Map()) {
  const evaluate = await open({ ...PAGE, files });
  const { value, error } = await evaluate(`window.__nanoodle.run(${JSON.stringify(job)}, ${JSON.stringify(input)})`, { awaitPromise: true });
  if (error) throw new NanoodleError(error, { code: CODES[error] ?? "media-failed" });
  return value;
}

/** A JPEG data URL of the words in `fields`, cut from the picture `material` and sewn on `background` when they are given. */
export function drawLettering(fields, pictures, { fetch, signal } = {}) {
  return withChromium("lettering", signal, async ({ signal, open }) => {
    const input = { ...fields }, files = new Map();
    for (const [name, url] of Object.entries(pictures)) {
      if (!url) continue;
      const bytes = await mediaBytes(url, { fetch, signal, what: `the ${name} picture`, maxBytes: MAX_PICTURE_BYTES });
      input[name] = `/${name}`;
      // Chromium looks at the bytes of every picture but an SVG.
      files.set(input[name], { type: b64ImageMime(bytesToBase64(bytes.subarray(0, 6144))), bytes });
    }
    return draw(open, "lettering", input, files);
  });
}

/**
 * The JPEG data URL of a valid recipe. Steps that share `drawings` share one drawing of equal recipes.
 * It belongs to the step that asked first: when that one is stopped, a step that still waits draws it.
 */
export async function drawTexture(recipe, { signal, drawings = new Map() } = {}) {
  const key = JSON.stringify(recipe);
  for (;;) {
    let drawing = drawings.get(key);
    if (!drawing || drawing.signal?.aborted) {
      drawing = { signal, picture: withChromium("texture recipe", signal, ({ open }) => draw(open, "texture", recipe)) };
      drawings.set(key, drawing);
    }
    try {
      return await drawing.picture;
    } catch (error) {
      throwIfAborted(signal);
      if (!drawing.signal?.aborted) throw error;
    }
  }
}
