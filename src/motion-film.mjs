/** Animations and transitions, drawn by the website's own modules (page-assets/motion.mjs). */
import { picturesFor } from "./page-drawing.mjs";
import { filmOf } from "./page-film.mjs";

/**
 * A silent MP4 as a data: URL.
 * @param {"particles"|"animate2d"|"particlemorph"|"inktransition"} type
 * @param {object} fields the settings of the step, which motion.mjs has checked
 * @param {{ image?: any, image2?: any, background?: any }} pictures
 */
export const drawMotion = (type, fields, { image, image2, background }, options = {}) =>
  filmOf(type, "motion", options, async ({ files, io }) => ({ input: { type, fields, ...await picturesFor({ image, image2, background }, files, io) } }));
