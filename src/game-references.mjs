/** Game's model-facing interface. Pages own the files in window.art. A chat
 * only gets the descriptions and the pictures selected for that turn.
 * A reference must say how to use the file even on a text-only repair. */
import { bytesToBase64, dataUrlBytes } from "./data-url.mjs";
import { gamePage } from "./game-kit.mjs";
import { withoutMedia } from "./game-source.mjs";
import { pictureAnimation } from "./picture-animation.mjs";
import { pngReference } from "./png-note.mjs";
import { spriteLayout } from "./sprite-kit.mjs";
import { VIDEO_KIT } from "./video-kit.mjs";

const FACE_KIT = `
FACE CONTROLS
Pass a face model to kit3d exactly like any other model. Read model.size, model.min and model.clips locally to frame it. model.face lists its supported controls and gestures. Use only these names and amounts from 0 to 1.
  { model: hero, face: { happy: .8, blinkLeft: 1 } } // a per-actor override. Omit a key to release it.
  { model: hero, clip: idleName, time: elapsed, speech: voice.currentTime } // overlay facial speech in seconds on body motion.
When art.audio and a speech clip are provided, play const voice = new Audio(art.audio) once on user input. Call voice.play().catch(()=>{}) and use its currentTime for speech. Seeking, pausing and restarting must keep the mouth with the sound. Without audio, advance speech in elapsed seconds up to model.face.seconds. Use a manual mouth only when overriding speech. Keep the face large and visible. Never include files or model internals in code, state, logs or errors.`;

const validPicture = (url) => typeof url === "string" && /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(url);
const jpeg = (url) => validPicture(url) && /^data:image\/jpeg;/i.test(url);

/** If compositing fails, keep the individual frames with their labels. These
 * are the selected stills or playtest shots, never the original movie. */
export async function previewSheet(play, tiles, signal, width = 520) {
  if (!tiles.length) return null;
  let sheet;
  try { sheet = await play(gamePage("", { playtest: true }), "sheet", [tiles, width]); }
  catch (error) {
    signal?.throwIfAborted();
    if (error?.code) throw error;
  }
  signal?.throwIfAborted();
  return jpeg(sheet) ? sheet : tiles;
}

/** Keep this list explicit. A GLB can also contain textures, an editable
 * program, keyframes, per-vertex weights and arbitrary application data. */
export function describeModel(name, m) {
  if (m.face) return "- art." + name + " face rig: " + JSON.stringify(m.face);
  const label = (s) => JSON.stringify(withoutMedia(String(s)));
  const clips = m.clips.map((c) => `${label(c.name)} (${c.seconds} s, ${c.loop === false ? "once" : "loop"})`);
  return `- art.${name}: ${m.size.join(" × ")} units (width, height, depth), its lowest point at y = ${m.floor}, ${m.triangles} triangles. Clips: ${clips.join(", ") || "none"}. Parts: ${m.parts.map(label).join(", ") || "without names"}`;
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
async function pictureReferences(art, images, play, signal) {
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
  let facts;
  try { facts = await play(gamePage("", { art: files, playtest: true }), "survey", [previews]); }
  catch (error) {
    signal?.throwIfAborted();
    if (error?.code) throw error; // the host itself failed, so a game cannot be played either
  }
  signal?.throwIfAborted();
  return refs.map(({ name, info, picture }) => {
    const { width, height, preview } = facts?.[name] || {};
    let description = width && height ? width + " × " + height + " px" : "a picture";
    const sprite = info?.layout && spriteLayout(info.layout, width, height);
    if (sprite) {
      const clips = sprite.clips.map((c) => JSON.stringify(withoutMedia(c.name)) + " row " + c.row + ", " + c.frames + " frames, " + c.seconds + " s, " + (c.loop ? "loop" : "once"));
      description += ". Sprite sheet, cell size " + sprite.cell.join(" × ") + ". " + clips.join(". ");
    }
    if (info?.frames) {
      const timing = info.seconds ? ", " + +info.seconds.toFixed(3) + " s" : "";
      const repeat = info.plays === 1 ? "once" : info.plays ? info.plays + " plays" : "loop";
      description += ". Animated " + info.format + ", " + info.frames + " frames" + timing + ", " + repeat;
    }
    return { name, description, sprite, picture: jpeg(preview) && preview.length < picture?.length ? preview : picture };
  });
}

/**
 * Prepare once per job. forCall makes a fresh attachment list
 * for each call, so an edit can't refer to a picture from an earlier chat.
 * @param {object} job
 * @param {Record<string,string>} job.art page files by stable name
 * @param {Record<string,string>} job.images new model-ready pictures by that same name
 * @param {Record<string,string|Array<[string,string]>>} job.clips contact sheets or individual stills for new videos
 * @param {{words:string,look?:string}|null} job.three surveyed model interface
 */
export async function gameReferences({ art, images, three, videos, clips, sees, play, signal, kit3d }) {
  const pictures = await pictureReferences(art, sees ? images : {}, play, signal);
  const names = Object.keys(videos);
  const sprites = Object.fromEntries(pictures.filter((p) => p.sprite).map((p) => [p.name, p.sprite]));
  const first = Object.keys(sprites)[0];
  function forCall(phase, sheet) {
    const urls = [];
    const attach = (url) => {
      if (!sees || !validPicture(url)) return "";
      const at = urls.indexOf(url);
      return "picture " + (at < 0 ? urls.push(url) : at + 1);
    };
    const present = (view) => Array.isArray(view) ? view.map(([label, url]) => {
      const at = attach(url);
      return at && at + " (" + withoutMedia(String(label)) + ")";
    }).filter(Boolean).join(", ") : attach(view);
    const playtest = present(sheet);
    const show = (view) => phase !== "repair" && present(view);
    const files = pictures.map(({ name, description, picture }) => {
      const look = show(picture);
      return "- art." + name + ": " + description + (look ? ", " + look : "");
    });
    if (art.audio) files.push(three?.speech
      ? "- art.audio: the character's voice. Play it once on user input and follow its currentTime for speech."
      : "- art.audio: a sound file. Loop it quietly as music after the first key press.");
    let text = files.length ? "\n\nFILES\nUse these data URLs from window.art. Never copy their contents into the page.\n" + files.join("\n") : "";
    if (pictures.length) text += "\nDecode the images before the first frame. Draw each as a sprite, background or texture. Remove a flat background color if needed.";
    if (first) text += "\nUse window.kitSprite for sprite sheets. Load once with const sprite = kitSprite(art." + first +
      "). Wait for sprite.ready, then sprite.draw(ctx, clipName, elapsedSeconds, x, y, width, height). It handles rows, loops and held final frames. Use the listed clip names.";
    if (names.length) {
      text += "\n\nVIDEOS\nUse every video in window.art. Each preview reads left to right, top to bottom.\n" + names.map((name) => {
        const v = videos[name], look = show(clips[name]);
        return "- art." + name + ": " + v.seconds + " s, " + v.width + " × " + v.height +
          (v.sound == null ? "" : v.sound ? ", with sound" : ", without sound") + (look ? ", " + look : "");
      }).join("\n") + "\n\n" + VIDEO_KIT;
      if (three) text += "\nFor a screen in 3D: view.draw({ ..., screens: [{ picture: clip.picture, at: [x,y,z], turn, size: [w,h] }] }). It faces +z at turn 0. Put its wall at least 0.02 behind it.";
    }
    if (three) {
      const look = show(three.look);
      text += "\n\n3D MODELS\nUse each finished model from window.art with its clips" + (look ? " (see " + look + ")" : "") + ".\n" + three.words + "\n\n" + kit3d;
      if (three.face) text += FACE_KIT;
    }
    return { text, urls, playtest };
  }
  return { sprites, forCall };
}

/** Patchling accepts the same image attachments, split into MIME and data. */
export function patchPictures(urls) {
  return urls.length ? urls.map((url) => ({ media_type: url.slice(5, url.indexOf(";")), data: url.slice(url.indexOf(",") + 1) })) : null;
}
