/**
 * The provider's lists of models. A run asks for one only when no catalog was given that has the model of a step, and a text
 * wire goes into a setting of it, which cannot be read without the list (wired-settings.mjs), or it has a saved setting that
 * only the entry can place (saved-settings.mjs), or it is to make several pictures (picture-sets.mjs), or a long text or
 * recording goes out in parts, which the list says how long they may be, or only the entry of the model says how to ask for a job.
 */
import { NanoodleError } from "./errors.mjs";
import { answerError, fetchAtHome, retryGet, withinLimit } from "./http.mjs";

const PATHS = { image: "/api/v1/image-models", video: "/api/v1/video-models", audio: "/api/v1/audio-models", model3d: "/api/v1/3d-models" };
const LIST_TIMEOUT_MS = 30_000;

/** The error for a step that only the entry of its model can explain, when no list has it. `what`: how the website calls the list. */
export const noEntry = (what, rows, model) => new NanoodleError(rows?.length
  ? `The ${what} model list has no “${model}”, so nothing says how to ask it for this. Pick another model.`
  : `The ${what} model list is unavailable. Check your connection and try again once it loads.`, { code: "unsupported-model-input" });

/** The models of one kind. The list is public, so the key stays at home. */
const loadList = ({ fetch, baseUrl }, kind, signal) => withinLimit((limit) => retryGet(async () => {
  const response = await fetchAtHome(fetch, baseUrl + PATHS[kind], { signal: limit.signal });
  if (!response.ok) throw await answerError(response);
  // What is no JSON will be none the next time.
  const answer = await response.json().catch((e) => { if (e instanceof SyntaxError) return null; throw e; }), rows = Array.isArray(answer) ? answer : answer?.data;
  return Array.isArray(rows) ? rows : [];
}, limit.signal), { signal, ms: LIST_TIMEOUT_MS, message: "the list of models did not come in time", code: "network" });

/** The catalog with these lists behind the rows that were given. One that does not come adds nothing. */
export async function withModelLists(client, catalog, kinds, signal) {
  const lists = await Promise.all(kinds.map((kind) => loadList(client, kind, signal).catch(() => [])));
  return { ...catalog, ...Object.fromEntries(kinds.map((kind, i) => [kind, [...(catalog?.[kind] ?? []), ...lists[i]]])) };
}
