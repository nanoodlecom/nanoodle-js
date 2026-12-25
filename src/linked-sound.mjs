/**
 * Split song and Sound for video. The provider opens the song or the video itself, so only a public link will do, and it
 * bills the whole seconds that it is told, so the length has to be known.
 */
import { extractAudioToWav, soundSeconds } from "./audio-ops.mjs";
import { cleanVoiceError, cleanVoiceMediaSeconds } from "./cleanvoice.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { isNode } from "./http.mjs";
import { bytesToDataUrl, dataUrlBytes, downloadMedia, isDataUrl } from "./media.mjs";
import { statedSeconds } from "./sound-files.mjs";

/** The other model that takes a song apart gives a ZIP. */
export const SONG_SPLITTER = "demucs";
/** The others that take a video refuse a link from elsewhere. */
export const VIDEO_SOUND_MODEL = "mmaudio-v2";
export const SONG_PARTS = ["vocals", "drums", "bass", "guitar", "piano", "other"];
export const NO_SONG = "Connect a song to split.", NO_CLIP = "Connect a video first.", NO_WISH = "Type what you want to hear.";
const SONG_SECONDS = 60 * 60, CLIP_SECONDS = 30;

const refused = (message, props) => new NanoodleError(message, { code: "invalid-input", ...props });

/** Refuse a file for a step that needs a link. `held` is what the wire brings, where that is known. */
export function checkPublicLink(type, held) {
  if (!held || /^https?:/i.test(held)) return;
  throw refused(type === "splitsong"
    ? "Split song needs a public link to the song. A file from your device has none, and neither has a sound that was cut or mixed here. Paste a link into the Audio input, or connect a Music step."
    : "Sound for video needs a public link to the video. A file from your device has none, and neither has a video that was cut or joined here. Paste a link into the Video input, or connect a step that makes a video.");
}

/** The seconds that a video is billed for. It gives back up to 0.08 s more than it is told, and cuts the rest off. */
export const videoSoundSeconds = (seconds) => Math.min(CLIP_SECONDS, Math.max(1, Math.ceil(seconds - 0.08)));
export const songSeconds = (seconds) => Math.max(1, Math.ceil(seconds));

/** The length of what a link leads to. Throws `message` when nobody can tell. */
export async function linkedSeconds(url, isVideo, message, { fetch, signal }) {
  let seconds, cause;
  if (!isNode()) seconds = await cleanVoiceMediaSeconds(url, isVideo);
  else try {
    const { bytes } = await downloadMedia(url, { fetch, signal, what: isVideo ? "the video" : "the song", noPage: true });
    seconds = statedSeconds(bytes) || await soundSeconds(bytes, url, signal);
  } catch (e) { cause = e; }
  throwIfAborted(signal);
  if (!(seconds > 0)) throw refused(message, cause && { code: "download", url, cause });
  return seconds;
}

/**
 * One sound for each part of a song.
 * @param {(extra: object) => Promise<{ url?: string, files?: { stem: string, url: string }[] }>} send buys it
 */
export async function splitSong(url, send, io) {
  checkPublicLink("splitsong", url);
  const seconds = await linkedSeconds(url, false, "The length of this song can’t be read. Check that its link opens in a new tab, or use a link to an MP3 or WAV file.", io);
  if (seconds > SONG_SECONDS) throw refused("This recording is too long. Split song takes up to 60 minutes.");
  const { url: first, files } = await send({ audio: url, duration: songSeconds(seconds) }).catch((e) => { throw cleanVoiceError(e); });
  const out = {};
  for (const part of SONG_PARTS) {
    const link = (Array.isArray(files) ? files : []).find((file) => file?.stem === part)?.url;
    if (link && typeof link === "string") out[part] = link;
  }
  return Object.keys(out).length ? out : { vocals: first }; // the job's own link is the voice
}

/**
 * A video with sound that fits it, and that sound alone.
 * @param {(extra: object) => Promise<string>} send buys it
 * @param {(link: string) => Promise<string|null>} open the file behind the answer, null when it cannot be read here
 * @param {(message: string) => void} note told when the sound alone cannot be cut out of it
 */
export async function videoSound(url, send, { open, note, ...io }) {
  checkPublicLink("videosound", url);
  const seconds = await linkedSeconds(url, true, "The length of this video can’t be read. Check that its link opens in a new tab, or use a link to an MP4 file.", io);
  const told = videoSoundSeconds(seconds);
  if (told < seconds - 0.5) throw refused(`This video is ${Math.ceil(seconds)} s long. Sound for video takes up to ${CLIP_SECONDS} s.`);
  const made = await send({ video_url: url, duration: told });
  const file = await open(made);
  if (!file) return { video: made }; // a link that cannot be read here still plays
  const { bytes } = dataUrlBytes(file);
  if (new TextDecoder().decode(bytes.subarray(4, 8)) !== "ftyp") return { audio: isDataUrl(made) ? made : file }; // the sound alone
  const video = bytesToDataUrl(bytes, "video/mp4");
  try { return { video, audio: await extractAudioToWav(video, 0, 0, "full", io) }; }
  catch (e) {
    throwIfAborted(io.signal);
    note(`the sound alone could not be cut out of the video (${e?.message ?? e})`);
    return { video };
  }
}
