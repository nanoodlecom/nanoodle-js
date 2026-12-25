/** Reading the status answers of the job queue (video, 3D and audio). */

const DONE = new Set(["COMPLETED", "SUCCEEDED"]);
const FAILED = new Set(["FAILED", "ERROR", "CANCELED", "CANCELLED", "CONTENT_POLICY_VIOLATION"]);
/** Stages of a job that is still on its way. Any other word is waited for too, but not forever. */
const PENDING = new Set([
  "PENDING", "QUEUED", "IN_QUEUE", "WAITING", "SCHEDULED", "SUBMITTED", "CREATED", "ACCEPTED", "NOT_STARTED",
  "STARTING", "STARTED", "INITIALIZING", "PREPARING", "PROCESSING", "IN_PROGRESS", "RUNNING", "ACTIVE",
  "GENERATING", "RENDERING", "UPLOADING", "FINALIZING",
]);

const filledText = (value) => (typeof value === "string" && value.trim() ? value : "");

/** The status word of an answer, in capitals; "" when it has none. */
export function statusOf(s) {
  return String(s.data?.status || s.status || "").trim().toUpperCase();
}

/** "done", "failed", "pending" or "unknown". */
export function jobStage(status) {
  return DONE.has(status) ? "done" : FAILED.has(status) ? "failed" : PENDING.has(status) ? "pending" : "unknown";
}

/** The longest pause, in ms, that an answer can ask for. */
const MAX_PAUSE_MS = 60 * 1000;

/** The ms until the next status check: as many seconds as the answer asks for, but at least `every` ms. */
export function askedPause(response, every) {
  const seconds = parseFloat(response.headers?.get?.("retry-after") || response.headers?.get?.("x-poll-after")) || 0;
  return Math.max(every, Math.min(MAX_PAUSE_MS, seconds * 1000));
}

/** Why a job failed, in the provider's words; "" when it does not say. */
export function failureReason(s) {
  const from = (error) => filledText(error) || filledText(error?.message);
  return from(s.data?.error) || from(s.error) || filledText(s.message);
}

/**
 * Model URL from a 3D status poll. A completed payload is 3D only when
 * output.kind is "3d" or output.format is "glb" — a bare video url is not a model.
 * Idol's model_url is only a point-cloud preview: its real Gaussian splat is
 * model_mesh.url. Other models retain model_url, model.url, video.url, videoUrls[0].
 */
export function model3dStatusUrl(s, model) {
  const out = (s && s.data && s.data.output) || (s && s.output) || {};
  const kind = String(out.kind || "").toLowerCase();
  const format = String(out.format || "").toLowerCase();
  if (kind !== "3d" && format !== "glb") return "";
  if (model === "speridlabs/idol") return (out.model_mesh && out.model_mesh.url) || "";
  const list = Array.isArray(out.videoUrls) ? out.videoUrls : [];
  const first = list.length ? list[0] : null;
  const fromList = typeof first === "string" ? first : (first && first.url) || "";
  return out.model_url || (out.model && out.model.url) || (out.video && out.video.url) || fromList || "";
}

/**
 * Labeled companion assets from a completed job's status payload (Edge Styles
 * S1). Providers return more than the primary output: MoGe-3 ships a depth map,
 * normals, a validity mask and a point cloud next to its GLB; LTX AlphaGen
 * ships an alpha matte and a ProRes cutout next to its video. They arrive as
 * `output.model3d_assets[]` / `output.processing_assets[]` — arrays of
 * {label, url, filename?, contentType?}. Until now every executor reduced the
 * payload to the primary URL and dropped the rest. Returns a normalized
 * [{label, url, kind}] list (kind: model3d | image | video | audio | text | file),
 * or [] when the payload carries no assets array.
 */
export function parseStatusAssets(s) {
  const out = (s && s.data && s.data.output) || (s && s.output) || {};
  const raw = [];
  if (Array.isArray(out.model3d_assets)) raw.push(...out.model3d_assets);
  if (Array.isArray(out.processing_assets)) raw.push(...out.processing_assets);
  const assets = [];
  for (const a of raw) {
    if (!a || typeof a.url !== "string" || !a.url) continue;
    assets.push({ label: String(a.label || a.filename || ""), url: a.url, kind: assetKindOf(a) });
  }
  return assets;
}

/** What kind of file an asset is, by its type, else by the end of its link. */
export function assetKindOf(a) {
  const ct = String(a.contentType || "").toLowerCase();
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("video/")) return "video";
  if (ct.startsWith("audio/")) return "audio";
  if (ct.includes("gltf") || ct.includes("model/")) return "model3d";
  const path = String(a.url || "").split(/[?#]/)[0].toLowerCase();
  if (/\.(glb|gltf|fbx|obj|stl|ply|usdz|3mf)$/.test(path)) return "model3d";
  if (/\.(png|jpe?g|webp|gif|avif)$/.test(path)) return "image";
  if (/\.(mp4|mov|webm|mkv)$/.test(path)) return "video";
  if (/\.(mp3|wav|ogg|flac|m4a)$/.test(path)) return "audio";
  if (/\bjson\b|^text\//.test(ct) || /\.(json|txt)$/.test(path)) return "text";
  return "file";
}

/**
 * Role outputs for a node's companion assets (Edge Styles S1). The `assets`
 * port always carries the full normalized list as JSON, so nothing is ever
 * dropped; canonical roles additionally surface as typed ports a graph can
 * wire directly. First match wins per role; the primary URL never reappears
 * as an extra model port. Returns {} when there are no assets.
 * mediaKind "model3d": depth / normals / mask (image), points (model3d),
 *   model2..N for further 3D assets beyond the primary. Without a primary the first of them is `model`,
 *   and a file with a report is `text`, as { url }. `picture` is the port for a picture without such a name,
 *   from a model that returns one; `report` says that the model writes reports. withKinds in model3d-result.mjs
 *   has looked into the files that `kind` calls "file".
 * mediaKind "video": matte / cutout (video).
 */
export function assetOutputs(assets, primaryUrl, mediaKind, { picture, report } = {}) {
  if (!assets || !assets.length) return {};
  const out = { assets: JSON.stringify(assets) };
  const taken = new Set();
  const claim = (role, test) => {
    const hit = assets.find((a) => !taken.has(a) && test(a));
    if (hit) { taken.add(hit); out[role] = hit.url; }
  };
  const labelHas = (a, word) => a.label.toLowerCase().includes(word);
  if (mediaKind === "model3d") {
    claim("depth", (a) => a.kind === "image" && labelHas(a, "depth"));
    claim("normals", (a) => a.kind === "image" && labelHas(a, "normal"));
    claim("mask", (a) => a.kind === "image" && labelHas(a, "mask"));
    if (picture && !out[picture]) claim(picture, (a) => a.kind === "image" && !/thumb|preview/i.test(a.label));
    claim("points", (a) => a.kind === "model3d" && (labelHas(a, "point") || /\.ply$/i.test(a.url.split(/[?#]/)[0])));
    let n = primaryUrl ? 2 : 1;
    for (const a of assets) {
      if (a.kind !== "model3d" || taken.has(a) || a.url === primaryUrl) continue;
      taken.add(a);
      out[n > 1 ? "model" + n : "model"] = a.url;
      n++;
    }
    const file = (!primaryUrl || report) && assets.find((a) => a.kind === "text");
    if (file) out.text = { url: file.url };
  } else if (mediaKind === "video") {
    claim("matte", (a) => a.kind === "video" && labelHas(a, "matte"));
    claim("cutout", (a) => a.kind === "video" && a.url !== primaryUrl && (labelHas(a, "cutout") || labelHas(a, "alpha")));
  }
  return out;
}
