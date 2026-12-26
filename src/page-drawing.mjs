/**
 * What page-assets/page.html makes in Chromium. With the website's own drawing modules: the words of a
 * Lettering step cut from cloth, a QR code grown from two materials, and the picture of a Texture maker recipe.
 * By itself: an SVG as pixels.
 */
import { withChromium } from "./chromium.mjs";
import { orAborted, throwIfAborted } from "./deadline.mjs";
import { inTurn } from "./drawing-turns.mjs";
import { NanoodleError } from "./errors.mjs";
import { NO_WORDS, TOO_MANY_LETTERS } from "./lettering.mjs";
import { b64ImageMime, bytesToBase64, bytesToDataUrl, mediaBytes } from "./media.mjs";

const PAGE = { assets: new URL("./page-assets/", import.meta.url), page: "page.html", api: "__nanoodle" };
const MAX_PICTURE_BYTES = 64 * 1024 * 1024;
const CODES = { [NO_WORDS]: "missing-input", [TOO_MANY_LETTERS]: "invalid-input" };

/** Open the page. Gives run(job, input). `files` and `post`: see withChromium. */
export async function start(open, files = new Map(), post) {
  const evaluate = await open({ ...PAGE, files, post });
  return async (job, input) => {
    const { value, error, code } = await evaluate(`window.__nanoodle.run(${JSON.stringify(job)}, ${JSON.stringify(input)})`, { awaitPromise: true });
    if (error) throw new NanoodleError(error, { code: code ?? CODES[error] ?? "media-failed" });
    return value;
  };
}

/** Put pictures among the `files` of the page. Gives the address of each that is there, by name. */
export async function picturesFor(pictures, files, { fetch, signal }) {
  const at = {};
  for (const [name, url] of Object.entries(pictures)) {
    if (!url) continue;
    const bytes = await mediaBytes(url, { fetch, signal, what: name === "picture" ? "the picture" : `the ${name} picture`, maxBytes: MAX_PICTURE_BYTES, noPage: true });
    // Chromium looks at the bytes of every picture but an SVG. From an address an SVG with HTML inside makes the drawing unreadable.
    const type = b64ImageMime(bytesToBase64(bytes.subarray(0, 6144)));
    at[name] = type === "image/svg+xml" ? bytesToDataUrl(bytes, type) : `/${name}`;
    if (at[name] === `/${name}`) files.set(at[name], { type, bytes });
  }
  return at;
}

/** Run a job of the page whose `pictures` it loads by name. */
function drawWith(job, step, fields, pictures, { fetch, signal } = {}) {
  return inTurn(signal, () => withChromium(step, signal, async ({ signal, open }) => {
    const files = new Map(), input = { ...fields, ...await picturesFor(pictures, files, { fetch, signal }) };
    return (await start(open, files))(job, input);
  }));
}

/**
 * A data URL of the words in `fields`, cut from the picture `material` and sewn on `background` when they are given. A PNG
 * when backing is transparent and there is no background, else a JPEG.
 */
export const drawLettering = (fields, pictures, options) => drawWith("lettering", "lettering", fields, pictures, options);

/**
 * The QR code for `fields`: { picture, note }, a JPEG data URL and a remark on its colors, if there is one. `material` is what the
 * code is made of, `background` what is behind it, and the code lies on `picture` when they are given.
 */
export const drawQr = (fields, pictures, options) => drawWith("qr", "QR code", fields, pictures, options);

/**
 * The JPEG data URL of a valid recipe. Steps that share `drawings` share one drawing of equal recipes.
 * It belongs to the step that asked first, which ends when its browser is gone. When it is stopped, a step that still
 * waits draws it.
 */
export async function drawTexture(recipe, { signal, drawings = new Map() } = {}) {
  const key = JSON.stringify(recipe);
  for (;;) {
    let drawing = drawings.get(key);
    const isOurs = !drawing || drawing.signal?.aborted;
    if (isOurs) {
      drawing = { signal, picture: inTurn(signal, () => withChromium("texture recipe", signal, async ({ open }) => (await start(open))("texture", recipe))) };
      drawings.set(key, drawing);
    }
    try {
      return await (isOurs || !signal ? drawing.picture : orAborted(drawing.picture, signal));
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
