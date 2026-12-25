/** Opening a 3D file in a step that works here. When it cannot, the error names what the file is and what the step opens. */
import { NanoodleError } from "./errors.mjs";

/** The first bytes of each kind of 3D file. A zip is told apart by the names of the files in it. */
const STARTS = [
  ["glb", /^glTF/], ["fbx", /^(Kaydara FBX|; FBX)/], ["ply", /^ply\s/], ["blend", /^BLENDER/],
  ["usdz", /^PK\x03\x04[^]*\.usd/], ["3mf", /^PK\x03\x04[^]*(\[Content_Types\]|3D\/)/], ["zip", /^PK\x03\x04/],
  ["gltf", /^\s*\{/], ["stl", /^solid\s/], ["obj", /^(?:#[^\n]*\n\s*)*(mtllib|o|g|v)\s/],
];
const HEAD = 400;

/** "glb", "fbx" … by what is in the file, or "" when that does not tell. */
export function meshFormat(bytes) {
  const head = String.fromCharCode(...bytes.subarray(0, HEAD));
  const known = STARTS.find(([, start]) => start.test(head));
  if (known) return known[0];
  // A binary STL has no mark, but its size follows from its number of triangles.
  if (bytes.length < 84) return "";
  const triangles = new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true);
  return bytes.length === 84 + 50 * triangles ? "stl" : "";
}

const formatOfLink = (url) =>
  /\.(glb|gltf|fbx|obj|stl|ply|usdz?|3mf|blend|zip)$/i.exec(String(url).split(/[?#]/)[0])?.[1].toLowerCase() ?? "";
const written = (format) => (format === "gltf" ? "glTF" : format.toUpperCase());

function wrongFormat(format, opens, cause) {
  return new NanoodleError(`this 3D file is ${written(format)}, and this step opens ${opens.map(written).join(", ")} — `
    + "use a GLB file, or set the step that made it to export GLB", { code: "media-failed", ...(cause ? { cause } : {}) });
}

/**
 * @param {string} source a data: URL or a link
 * @param {string[]} opens the formats that `work` can read
 * @param {(source: string) => Promise<Uint8Array>} read
 * @param {(bytes: Uint8Array) => Promise} work
 */
export async function openMesh(source, opens, read, work) {
  let bytes;
  try { bytes = await read(source); }
  catch (e) {
    if (e?.code !== "download") throw e;
    throw new NanoodleError(`the 3D file behind this link cannot be read${e.status ? ` (${e.status})` : ""} — save the file, then upload it in a 3D input`,
      { code: "download", url: String(source), status: e.status, cause: e });
  }
  const format = meshFormat(bytes);
  if (format && !opens.includes(format)) throw wrongFormat(format, opens);
  try { return await work(bytes); }
  catch (e) {
    const named = format ? "" : formatOfLink(source);
    if (named && !opens.includes(named) && e?.name !== "AbortError") throw wrongFormat(named, opens, e);
    throw e;
  }
}
