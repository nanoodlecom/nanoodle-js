/** Small views for the maker chats. The originals live in the host or page.
 * An attachment number always refers to this request, including retries. */
import { bytesToBase64, dataUrlBytes } from "./data-url.mjs";
import { gamePage, GAME_FILES_MAX } from "./game-kit.mjs";
import { withoutMedia } from "./edit-source.mjs";
import { pictureAnimation } from "./picture-animation.mjs";
import { pngReference } from "./png-note.mjs";
import { spriteLayout } from "./sprite-kit.mjs";

const validPicture = (url) => typeof url === "string" && /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(url);
const jpeg = (url) => validPicture(url) && /^data:image\/jpeg;/i.test(url);

export function attachments(sees) {
  const urls = [];
  function attach(url) {
    if (!sees || !validPicture(url)) return "";
    const at = urls.indexOf(url);
    return "picture " + (at < 0 ? urls.push(url) : at + 1);
  }
  function present(view) {
    if (!Array.isArray(view)) return attach(view);
    return view.map(([label, url]) => {
      const at = attach(url);
      return at && at + " (" + withoutMedia(String(label)) + ")";
    }).filter(Boolean).join(", ");
  }
  return { urls, present };
}

/** Patchling accepts the same image attachments, split into MIME and data. */
export function patchPictures(urls) {
  return urls.length ? urls.map((url) => ({ media_type: url.slice(5, url.indexOf(";")), data: url.slice(url.indexOf(",") + 1) })) : null;
}

/** Read local files in a fresh page without any user or model code. A
 * missing measurement is optional. Losing the browser itself is not. */
export async function survey(play, signal, art, previews = {}, videos = {}) {
  signal?.throwIfAborted();
  let facts;
  try { facts = await play(gamePage("", { art, playtest: true, survey: true }), "survey", [previews, videos]); }
  catch (error) {
    signal?.throwIfAborted();
    if (error?.code) throw error;
  }
  signal?.throwIfAborted();
  return facts || {};
}

function pictureInfo(url, show) {
  if (!/^data:image\/(?:png|apng|gif|webp)[;,]/i.test(url)) return null;
  try {
    const { bytes } = dataUrlBytes(url);
    const info = pngReference(bytes);
    if (info) {
      const { bytes: clean, ...facts } = info;
      if (show) facts.picture = clean === bytes && /^data:image\/png;base64,/.test(url) ? url : "data:image/png;base64," + bytesToBase64(clean);
      return { format: "PNG", ...facts };
    }
    return pictureAnimation(bytes);
  } catch { /* the browser may still know how to show the file */ }
  return null;
}

// The host supplies model-ready image formats. Normalise a data URL with
// parameters or percent escapes before handing it to Patchling.
function pictureUrl(url) {
  if (!url || validPicture(url)) return url;
  if (!/^data:image\/(?:jpeg|jpg|png|webp)[;,]/i.test(url)) return;
  try {
    const { bytes, mime } = dataUrlBytes(url);
    return "data:" + mime.toLowerCase() + ";base64," + bytesToBase64(bytes);
  } catch { return; }
}

/** One local survey. A new image has a model-ready copy in images. A saved
 * image needs only dimensions and animation facts, not a fresh attachment. */
export async function pictureReferences(art, images, play, signal) {
  const files = {}, previews = {}, refs = [];
  for (const [name, file] of Object.entries(art)) {
    if (!/^image\d*$/.test(name) && !/^data:image\//i.test(file)) continue;
    const url = Object.hasOwn(images, name) ? images[name] : undefined;
    const info = pictureInfo(file, url === file);
    const picture = url && ((url === file ? info : pictureInfo(url, true))?.picture ?? pictureUrl(url));
    files[name] = file;
    if (picture && (picture.length > 64 * 1024 || info?.frames)) previews[name] = url === file ? null : picture;
    refs.push({ name, info, picture });
  }
  if (!refs.length) return [];
  const facts = {};
  // Build 3D and Animated have no limit on the combined size of reference
  // photographs. Send the browser one page at a time, within its own limit.
  let chunk = {}, views = {}, size = 0;
  const measure = async () => Object.assign(facts, await survey(play, signal, chunk, views));
  for (const [name, file] of Object.entries(files)) {
    if (file.length > GAME_FILES_MAX) continue;
    if (size && size + file.length > GAME_FILES_MAX) {
      await measure();
      chunk = {}; views = {}; size = 0;
    }
    chunk[name] = file;
    if (Object.hasOwn(previews, name)) views[name] = previews[name];
    size += file.length;
  }
  if (size) await measure();
  return refs.map(({ name, info, picture }) => {
    const { width, height, preview, alpha, bounds, coverage, palette } = facts[name] || {};
    const details = { width, height, alpha, bounds, coverage, palette };
    let description = width && height ? width + " × " + height + " px" : "a picture";
    const sprite = info?.layout && spriteLayout(info.layout, width, height);
    if (sprite) {
      details.sprite = sprite;
      const clips = sprite.clips.map((c) => JSON.stringify(withoutMedia(c.name)) + " row " + c.row + ", " + c.frames + " frames, " + c.seconds + " s, " + (c.loop ? "loop" : "once"));
      description += ". Sprite sheet, cell size " + sprite.cell.join(" × ") + ". " + clips.join(". ");
    }
    if (info?.frames) {
      details.animation = { frames: info.frames, seconds: +info.seconds.toFixed(4), plays: info.plays };
      const timing = info.seconds ? ", " + +info.seconds.toFixed(3) + " s" : "";
      const repeat = info.plays === 1 ? "once" : info.plays ? info.plays + " plays" : "loop";
      description += ". Animated " + info.format + ", " + info.frames + " frames" + timing + ", " + repeat;
    }
    if (info?.frames && info.frames === info.durations?.length) {
      const delays = info.durations;
      details.animation.durations = delays;
      if (delays.some((d) => d !== delays[0])) description += delays.length <= 8
        ? ". Frame durations " + delays.join("/") + " s"
        : ". Frame durations vary from " + Math.min(...delays) + " to " + Math.max(...delays) + " s";
    }
    if (alpha) description += bounds
      ? ". Transparent, visible bounds ~" + JSON.stringify(bounds) + " px [left,top,right,bottom], " + Math.round(coverage * 100) + "% occupied"
      : ". No visible pixels sampled";
    if (palette?.length) description += ". Main colors ~" + palette.join(" ");
    return { name, description, details, sprite, picture: jpeg(preview) && preview.length < picture?.length ? preview : picture };
  });
}
/** The same descriptions survive a repair without the original pictures.
 * Only drawings and games let the script read the image files directly. */
export function pictureNotes(references, present, inArt = false) {
  return references.map(({ name, description, picture }, i) => {
    const look = present(picture);
    return "- " + (inArt ? "art." + name : "Reference " + (i + 1)) + ": " + description + (look ? ", " + look : "");
  }).join("\n");
}

const label = (s) => JSON.stringify(withoutMedia(String(s)));

/** Keep each ordinary clip. Large Moveset libraries repeat the same action
 * with numbered takes. The full per-take timings remain available locally. */
export function describeClips(clips) {
  const families = new Map();
  if (clips.length > 40) for (const c of clips)
    if (c.moveset && !/ \d+$/.test(c.name)) families.set(c.name, []);
  const shown = clips.filter((c) => {
    const match = c.moveset && /^(.*) ([2-9]|[1-9]\d{1,3})$/.exec(c.name);
    const takes = match && families.get(match[1]);
    if (!takes) return true;
    takes.push(+match[2]);
    return false;
  });
  return shown.map((c) => {
    const poses = c.poses?.length ? " poses at " + c.poses.join("/") + " s"
      : c.keyTimes ? " keys at " + c.keyTimes.join("/") + " s" : "";
    const travel = c.travel ? ", travel " + JSON.stringify(c.travel) : "";
    const takes = c.moveset && families.get(c.name);
    const variants = takes?.length ? ", suffixes " + takes.sort((a, b) => a - b).join("/") : "";
    const mode = c.loop === false ? ", once" : c.loop || c.moveset ? ", loop" : "";
    return label(c.name) + " (" + c.seconds + " s" + mode + travel + variants + ")" + poses;
  }).join(", ") || "none";
}

export function restBounds(m) {
  return (m.min && m.max ? " Rest bounds XYZ min " + JSON.stringify(m.min) + ", max " + JSON.stringify(m.max) + "." : "") +
    (m.joints ? " " + m.joints + " joints." : "");
}

/** No model JSON, textures, editable programs, tracks or vertex weights. */
export function describeModel(name, m) {
  if (m.face) return "- art." + name + " face rig: " + JSON.stringify(m.face);
  return "- art." + name + ": " + m.size.join(" × ") + " units (width, height, depth), its lowest point at y = " +
    m.floor + ", " + m.triangles + " triangles." + restBounds(m) + " Clips: " + describeClips(m.clips) +
    ". Parts: " + (m.parts.map(label).join(", ") || "without names");
}
