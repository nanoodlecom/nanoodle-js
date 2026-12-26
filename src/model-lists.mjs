/**
 * The provider's lists of models. A run asks for one only when a text wire goes into a setting of a step and no catalog
 * was given that has its model: without the list the text cannot be read (wired-settings.mjs).
 */
import { answerError, fetchAtHome, retryGet, withinLimit } from "./http.mjs";

const PATHS = { image: "/api/v1/image-models", video: "/api/v1/video-models", audio: "/api/v1/audio-models" };
const LIST_TIMEOUT_MS = 30_000;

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
