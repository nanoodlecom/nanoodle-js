/**
 * What page-assets/page.html makes in Chromium. With the website's own drawing modules: the words of a
 * Lettering step cut from cloth, a QR code grown from two materials, and the picture of a Texture maker recipe.
 * By itself: an SVG as pixels.
 */
import { withChromium } from "./chromium.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { NO_WORDS, TOO_MANY_LETTERS } from "./lettering.mjs";
import { b64ImageMime, bytesToBase64, bytesToDataUrl, mediaBytes } from "./media.mjs";

const PAGE = { assets: new URL("./page-assets/", import.meta.url), page: "page.html", api: "__nanoodle" };
const MAX_PICTURE_BYTES = 64 * 1024 * 1024;
const CODES = { [NO_WORDS]: "missing-input", [TOO_MANY_LETTERS]: "invalid-input" };

async function start(open, files = new Map()) {
  const evaluate = await open({ ...PAGE, files });
  return async (job, input) => {
    const { value, error } = await evaluate(`window.__nanoodle.run(${JSON.stringify(job)}, ${JSON.stringify(input)})`, { awaitPromise: true });
    if (error) throw new NanoodleError(error, { code: CODES[error] ?? "media-failed" });
    return value;
  };
}

/** Run a job of the page whose `pictures` it loads by name. */
function drawWith(job, step, fields, pictures, { fetch, signal } = {}) {
  return withChromium(step, signal, async ({ signal, open }) => {
    const input = { ...fields }, files = new Map();
    for (const [name, url] of Object.entries(pictures)) {
      if (!url) continue;
      const bytes = await mediaBytes(url, { fetch, signal, what: `the ${name} picture`, maxBytes: MAX_PICTURE_BYTES, noPage: true });
      input[name] = `/${name}`;
      // Chromium looks at the bytes of every picture but an SVG.
      files.set(input[name], { type: b64ImageMime(bytesToBase64(bytes.subarray(0, 6144))), bytes });
    }
    return (await start(open, files))(job, input);
  });
}

/** A JPEG data URL of the words in `fields`, cut from the picture `material` and sewn on `background` when they are given. */
export const drawLettering = (fields, pictures, options) => drawWith("lettering", "lettering", fields, pictures, options);

/** A JPEG data URL of the QR code for `fields`, on the picture when there is one. */
export const drawQr = (fields, picture, options) => drawWith("qr", "QR code", fields, { picture }, options);

/**
 * The JPEG data URL of a valid recipe. Steps that share `drawings` share one drawing of equal recipes.
 * It belongs to the step that asked first: when that one is stopped, a step that still waits draws it.
 */
export async function drawTexture(recipe, { signal, drawings = new Map() } = {}) {
  const key = JSON.stringify(recipe);
  for (;;) {
    let drawing = drawings.get(key);
    if (!drawing || drawing.signal?.aborted) {
      drawing = { signal, picture: withChromium("texture recipe", signal, async ({ open }) => (await start(open))("texture", recipe)) };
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

/**
 * An SVG as a data URL of `type`. With null it is a PNG when some of the picture is see-through, else a JPEG.
 * @param {(width: number, height: number) => { cw, ch, dx, dy, dw, dh }} plan gets the size a browser gives the
 *   SVG, and answers with the size of the picture and where on it the SVG goes
 */
export function drawSvg(bytes, type, plan, { signal } = {}) {
  return withChromium("SVG drawing", signal, async ({ open }) => {
    const svg = bytesToDataUrl(bytes, "image/svg+xml"), run = await start(open);
    const { cw, ch, dx, dy, dw, dh } = plan(...await run("svgSize", { svg }));
    return run("svgPicture", { svg, type, canvas: [cw, ch], place: [dx, dy, dw, dh] });
  });
}
