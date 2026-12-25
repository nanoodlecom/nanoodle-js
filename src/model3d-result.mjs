/**
 * Reading a finished 3D job. It need not return a mesh: a print check returns a report, and a relief can return
 * its height map alone. All of it was paid for, so only a job that returned nothing usable has failed.
 */
import { assetKindOf, model3dStatusUrl, parseStatusAssets } from "./job-status.mjs";

const linkOf = (v) => {
  const url = typeof v === "string" ? v : v?.url;
  return /^(?:https?:\/\/|\/(?:api|v1)\/)/i.test(url) ? url : "";
};

/** Fields of the reply that describe or name its files. They are no part of a report. */
const ABOUT_FILES = /^(?:kind|format|model|model_url|model_mesh|video|videoUrls|model3d_assets|processing_assets)$/;

/** The report in the reply: a single field by itself, several as an object, each as JSON unless it is text. */
function reportIn(reply) {
  const said = Object.entries(reply).filter(([key, value]) =>
    value != null && value !== "" && !ABOUT_FILES.test(key) && ![value].flat().some(linkOf));
  const report = said.length === 1 ? said[0][1] : said.length ? Object.fromEntries(said) : "";
  return typeof report === "string" ? report : JSON.stringify(report, null, 2);
}

/**
 * @param {object} status the last answer to a status check
 * @param {string[]} [returns] the kinds the model returns, by its catalog row ("3d", "image", "json")
 * @returns {{ url: string, assets: { label, url, kind }[], text?: string } | null} `url` is "" without a mesh
 */
export function model3dResult(status, model, returns) {
  const output = status?.data?.output || status?.output;
  const reply = output && typeof output === "object" ? output : {};
  let url = model3dStatusUrl(status, model);
  let assets = parseStatusAssets(status);
  if (!url && !assets.some(linkOf)) {
    // No list of files, so every link counts, under the name of its field.
    assets = Object.entries(reply).flatMap(([field, value]) => [value].flat().filter(linkOf).map((file) => {
      const link = linkOf(file);
      return { label: field.replaceAll("_", " "), url: link, kind: assetKindOf({ url: link, contentType: file.contentType }) };
    }));
  }
  if (url && ((returns && !returns.includes("3d")) || ["image", "text"].includes(assetKindOf({ url })))) {
    assets.unshift({ label: "result", url, kind: assetKindOf({ url }) });
    url = "";
  }
  const text = (returns ? returns.includes("json") : !url && !assets.length) ? reportIn(reply) : "";
  if (!url && !text && !assets.some((a) => linkOf(a) && !["video", "audio"].includes(a.kind))) return null;
  return { url, assets, ...(text ? { text } : {}) };
}
