/**
 * Sound files as they are on disk: the samples of a WAV and the frames of an MP3, and several files as one, without
 * another round of compression where they are alike.
 */
import { emptyWav, soundCopies, SPEECH_RATE } from "./audio-ops.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { ffmpeg, readOutput, withTemp, writeInput } from "./ffmpeg.mjs";
import { isNode } from "./http.mjs";
import { INLINE_IMAGE_BUDGET } from "./image-fit.mjs";
import { dataUrlBytes, isDataUrl } from "./media.mjs";
import { mp3Frame, openMp3, statedSeconds, tagPlace } from "./sound-length.mjs";

const JOIN_RATE = 48000;

const textAt = (u8, at, length = 4) => String.fromCharCode(...u8.subarray(at, at + length));
const total = (chunks) => chunks.reduce((sum, chunk) => sum + chunk.length, 0);

function joined(chunks) {
  const out = new Uint8Array(total(chunks));
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

/** An MP3 as openMp3 gives it, with the bytes of each of its frames, or null. */
export function mp3Frames(u8) {
  const mp3 = openMp3(u8), frames = mp3 ? Array.from(mp3.frames(), ([from, to]) => u8.subarray(from, to)) : [];
  return frames.length ? { ...mp3, frames } : null;
}

/** The longest sound that fits into a request at all. */
export const LONGEST_SOUND = INLINE_IMAGE_BUDGET / (SPEECH_RATE * 2 * 4 / 3);
export const fitsAlone = (seconds) => seconds > 0 && seconds <= LONGEST_SOUND;

/** The fewest characters that this sound can go out in. When its bytes do not say how long it is, it counts as small: it is measured before the run. */
export function leastSound(url, seconds) {
  if (!isDataUrl(url) || !url.slice(url.indexOf(",") + 1)) return 0;
  seconds ??= statedSeconds(dataUrlBytes(url).bytes);
  return seconds == null ? 0 : fitsAlone(seconds) ? Math.min(url.length, soundCopies(seconds, { rate: SPEECH_RATE, channels: 1 }).at(-1).chars) : url.length;
}

/** The format and the samples of a WAV: { head: its fmt chunk, channels, rate, data }, or null. A header may claim more than there is. */
function wavParts(u8) {
  if (textAt(u8, 0) !== "RIFF" || textAt(u8, 8) !== "WAVE") return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let head = null;
  for (let at = 12; at + 8 <= u8.length;) {
    const size = dv.getUint32(at + 4, true), name = textAt(u8, at);
    if (name === "fmt " && size >= 16) head = u8.slice(at, at + 8 + size);
    if (name === "data") {
      if (!head) return null;
      const fmt = new DataView(head.buffer), data = u8.subarray(at + 8, size ? Math.min(u8.length, at + 8 + size) : u8.length); // a streamed WAV may state no size
      return { head, channels: fmt.getUint16(10, true), rate: fmt.getUint32(12, true), data };
    }
    at += 8 + size + (size & 1);
  }
  return null;
}

/** A WAV file from its fmt chunk and its samples. */
function wavFile(head, data) {
  const size = total(data), top = new Uint8Array(20 + head.length), dv = new DataView(top.buffer), text = (at, s) => { for (let i = 0; i < s.length; i++) top[at + i] = s.charCodeAt(i); };
  text(0, "RIFF"); dv.setUint32(4, 12 + head.length + size, true); text(8, "WAVE");
  top.set(head, 12);
  text(12 + head.length, "data"); dv.setUint32(16 + head.length, size, true);
  return joined([top, ...data]);
}

/** The frames of several MP3s, with a first one that tells players how long it all is and where to find a place in it. */
function mp3File(list) {
  const frames = list.flatMap((sound) => sound.frames), mark = tagPlace(list[0]), head = frames[0].slice(0, 4);
  head[1] |= 1; // no checksum
  for (let kbps = 1; kbps < 15; kbps++) {
    head[2] = (kbps << 4) | (head[2] & 12);
    if (mp3Frame(head, 0).size >= mark + 116) break;
  }
  const top = new Uint8Array(mp3Frame(head, 0).size), dv = new DataView(top.buffer), bytes = top.length + total(frames);
  top.set(head);
  top.set([73, 110, 102, 111, 0, 0, 0, 7], mark); // "Info", then: frames, bytes and places follow
  dv.setUint32(mark + 8, frames.length);
  dv.setUint32(mark + 12, bytes);
  for (let i = 0, n = 0, at = top.length; i < 100; i++) {
    for (; n < Math.floor(i * frames.length / 100); n++) at += frames[n].length;
    top[mark + 16 + i] = Math.min(255, Math.floor(at * 256 / bytes));
  }
  return joined([top, ...frames]);
}

/** Any sound as 16-bit samples: { channels, samples }, one channel or two. */
async function decodedByFfmpeg(bytes, signal) {
  return withTemp(async (dir) => {
    const file = await writeInput(dir, "sound", bytes), out = `${file}.out.wav`;
    await ffmpeg(["-i", file, "-map", "0:a:0", "-af", `aformat=sample_fmts=s16:sample_rates=${JOIN_RATE}:channel_layouts=mono|stereo`, "-c:a", "pcm_s16le", "-fflags", "+bitexact", "-f", "wav", out], { signal });
    const { channels, data } = wavParts(new Uint8Array(await readOutput(out)));
    return { channels, samples: new Int16Array(data.slice(0, data.length & ~1).buffer) };
  });
}

async function decodedInPage(bytes) {
  const { AudioContext } = globalThis, context = new AudioContext({ sampleRate: JOIN_RATE });
  const sound = await context.decodeAudioData(bytes.slice().buffer).finally(() => context.close());
  const channels = Math.min(2, sound.numberOfChannels), samples = new Int16Array(sound.length * channels);
  for (let c = 0; c < channels; c++) {
    const from = sound.getChannelData(c);
    for (let i = 0; i < from.length; i++) samples[i * channels + c] = Math.max(-0x8000, Math.min(0x7fff, Math.round(from[i] * 0x8000)));
  }
  return { channels, samples };
}

/** Sounds of different kinds as one WAV. A sound with one channel is as loud in both. */
async function decodedTogether(files, signal) {
  const sounds = [];
  for (const { bytes } of files) sounds.push(await (isNode() ? decodedByFfmpeg(bytes, signal) : decodedInPage(bytes)));
  const channels = Math.max(...sounds.map((sound) => sound.channels)), frames = sounds.reduce((sum, sound) => sum + sound.samples.length / sound.channels, 0);
  const wav = emptyWav(frames, channels, JOIN_RATE);
  let at = 0;
  for (const sound of sounds) {
    if (sound.channels === channels) wav.samples.set(sound.samples, at);
    else for (let i = 0; i < sound.samples.length; i++) wav.samples.fill(sound.samples[i], at + 2 * i, at + 2 * i + 2);
    at += sound.samples.length / sound.channels * channels;
  }
  return wav.bytes;
}

/**
 * Sounds one after another as one file: { bytes, type }. MP3s and WAVs that match are put together as they are. Others are
 * decoded and become a WAV. What nothing here can read is still all handed on, one file behind the other.
 * @param {{ bytes: Uint8Array, type: string }[]} files
 */
export async function joinSounds(files, { signal } = {}) {
  if (files.length === 1) return files[0];
  const alike = (list, ...keys) => list.every((one) => one && keys.every((key) => String(one[key]) === String(list[0][key])));
  const wavs = files.map(({ bytes }) => wavParts(bytes));
  if (alike(wavs, "head")) return { bytes: wavFile(wavs[0].head, wavs.map((wav) => wav.data)), type: "audio/wav" };
  const mp3s = files.map(({ bytes }, i) => (wavs[i] ? null : mp3Frames(bytes)));
  if (alike(mp3s, "rate", "first", "mono")) return { bytes: mp3File(mp3s), type: "audio/mpeg" };
  try { return { bytes: await decodedTogether(files, signal), type: "audio/wav" }; }
  catch {
    throwIfAborted(signal);
    return { bytes: joined(files.map(({ bytes }) => bytes)), type: files[0].type };
  }
}
