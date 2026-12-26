/**
 * Reading a finished 3D job. It need not return a mesh: a print check returns a report, and a relief can return
 * its height map alone. All of it was paid for, so only a job that returned nothing usable has failed.
 */
import { NanoodleError } from "./errors.mjs";
import { assetKindOf, model3dStatusUrl, parseStatusAssets } from "./job-status.mjs";

const linkOf = (v) => {
  const url = typeof v === "string" ? v : v?.url;
  return /^(?:(?:https?:)?\/\/|\/(?:api|v1)\/)/i.test(url) ? url : "";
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
  if (!url && !text && !assets.some((a) => linkOf(a) && isUsable(a))) return null;
  return { url, assets, ...(text ? { text } : {}) };
}

const isUsable = ({ kind }) => kind !== "video" && kind !== "audio";

/** What the label of a file says about its kind, for a file that does not tell. The first line that fits decides. */
const LABELS = [
  ["image", /\b(?:png|jpe?g|webp)\b/i],
  ["model3d", /\b(?:glb|gltf|fbx|obj|stl|ply|usdz|3mf)\b/i],
  ["text", /\b(?:json|txt)\b/i],
  ["image", /\b(?:depth|normals?|mask|map|image|picture|preview|thumbnail)\b/i],
  ["model3d", /\b(?:mesh|model|points?|splat)\b/i],
  ["text", /\breport\b/i],
];
const kindByLabel = (label) => LABELS.find(([, words]) => words.test(label.replaceAll("_", " ")))?.[0] ?? "file";

/**
 * A finished job with the kind of every file, which decides the output that it goes to. Links need not tell it: the
 * provider's own have no ending, and a reply may name no type. Those files are opened.
 * @param {{ url: string, assets: { label, url, kind }[], text?: string }} result
 * @param {(link: string, options?: object) => Promise<string>} kindOf see ResultFiles; "" or "file" when the file does not tell
 */
export async function withKinds({ url, assets = [], text }, kindOf) {
  let files = [...assets];
  // The link of a mesh is handed on as it stands, so a mesh is only looked at when it came with the link.
  if (url && assetKindOf({ url }) === "file" && (await kindOf(url, { open: false, json: false })) === "image") {
    if (!files.some((file) => file.url === url)) files.unshift({ label: "result", url, kind: "image" });
    url = "";
  }
  for (const [i, file] of files.entries()) {
    if (file.kind !== "file") continue;
    const told = file.url === url ? "model3d" : await kindOf(file.url);
    files[i] = { ...file, kind: told && told !== "file" ? told : kindByLabel(file.label) };
  }
  // Nothing tells what the rest is. The job was for a 3D file, so without one that is what it is given out as.
  if (!url && !files.some((file) => file.kind === "model3d")) {
    const i = files.findIndex((file) => file.kind === "file");
    if (i >= 0) files[i] = { ...files[i], kind: "model3d" };
  }
  if (!url && !text && !files.some(isUsable)) throw new NanoodleError("completed but no model url, other file or report", { code: "empty-result" });
  return { url, assets: files, text };
}
