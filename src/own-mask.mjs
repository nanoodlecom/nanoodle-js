/**
 * Picture models that take the mask of an Inpaint step under a name of their own. The picture that comes back has the
 * size of the source, so no size and no shape goes out with one. The website tried all three with a paid mask.
 */

/** Model → black: black marks what to change, not white. without: settings that do not go with a mask. also: what goes out beside it. */
const OWN_MASK = {
  "ideogram/v4.5/edit": { black: true, without: [] },
  "ideogram/v4.6": { black: true, without: ["background"] },
  "bria/fibo-2": { without: ["fibo2_mode"], also: { fibo2_mode: "edit", fibo2_masked_edit: true } },
};

/** How this model takes a mask, or null for one that reads it as all others do. */
export const ownMask = (model) => (Object.hasOwn(OWN_MASK, model) ? OWN_MASK[model] : null);

/** The entries of notSent (model-settings.mjs) for the options of a step that give way to its mask. */
export function lostToMask({ without, also }, opts) {
  return ["aspect_ratio", ...without].filter((key) => opts[key] != null && opts[key] !== "" && opts[key] !== also?.[key])
    .map((key) => ({ field: key, value: opts[key], used: also?.[key] ?? null }));
}

/** The body of a picture request with its mask under the name that the model reads. */
export function nameMask({ maskDataUrl, ...body }) {
  const { without, also } = ownMask(body.model);
  for (const key of ["aspect_ratio", ...without]) delete body[key];
  return { ...body, ...also, size: "auto", mask_url: maskDataUrl };
}
