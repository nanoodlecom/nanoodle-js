/**
 * Sound files as they are on disk: the samples of a WAV and the frames of an MP3, and several files as one, without
 * another round of compression where they are alike.
 */
import { emptyWav, parseWav, soundCopies, SPEECH_RATE } from "./audio-ops.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { ffmpeg, readOutput, withTemp, writeInput } from "./ffmpeg.mjs";
import { isNode } from "./http.mjs";
import { INLINE_IMAGE_BUDGET } from "./image-fit.mjs";
import { dataUrlBytes, isDataUrl, sniffMime } from "./media.mjs";
import { MP4CAT } from "./mp4cat.mjs";

const JOIN_RATE = 48000;
const MP3_KBPS = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];
/** How far to look for the first frame, and past something that is none. */
const MP3_SEARCH = 65536;

const textAt = (u8, at, length = 4) => String.fromCharCode(...u8.subarray(at, at + length));
const total = (chunks) => chunks.reduce((sum, chunk) => sum + chunk.length, 0);

function joined(chunks) {
  const out = new Uint8Array(total(chunks));
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

/** What an MP3 frame says about itself, or null when none begins here. `first`: MPEG 1, whose frames are twice as long. */
function mp3Frame(u8, at) {
  if (at + 4 > u8.length || u8[at] !== 0xff || (u8[at + 1] & 0xe6) !== 0xe2) return null; // the marker of an MPEG frame, Layer III
  const version = (u8[at + 1] >> 3) & 3, first = version === 3;
  const kbps = MP3_KBPS[first ? 0 : 1][u8[at + 2] >> 4], hz = [44100, 48000, 32000][(u8[at + 2] >> 2) & 3];
  if (version === 1 || !kbps || !hz) return null;
  const rate = first ? hz : version === 2 ? hz / 2 : hz / 4, samples = first ? 1152 : 576;
  return { rate, samples, first, mono: u8[at + 3] >> 6 === 3, size: Math.floor((samples / 8) * kbps * 1000 / rate) + ((u8[at + 2] >> 1) & 1) };
}

/** Where the frame that describes a file has its mark. */
const tagPlace = ({ first, mono }) => 4 + (first ? (mono ? 17 : 32) : mono ? 9 : 17);

/** The samples that an encoder put around the sound, as the frame that describes the file has them behind its own fields. */
function mp3Silence(u8, mark) {
  const flags = u8[mark + 7], own = mark + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
  if (!/^L[Aa]/.test(textAt(u8, own))) return 0; // LAME, or Lavf and Lavc of ffmpeg
  const [a, b, c] = u8.subarray(own + 21, own + 24);
  return ((a << 4) | (b >> 4)) + (((b & 15) << 8) | c);
}

/** The frames of an MP3: { rate, samples (in each), silence (samples around the sound), first, mono, frames }, or null. A first frame that only describes the file is left out. */
export function mp3Frames(u8) {
  let at = textAt(u8, 0, 3) === "ID3" ? 10 + ((u8[6] << 21) | (u8[7] << 14) | (u8[8] << 7) | u8[9]) + (u8[5] & 16 ? 10 : 0) : 0;
  const same = (a, b) => a && b && a.rate === b.rate && a.first === b.first, end = Math.min(u8.length, at + MP3_SEARCH);
  let head = null;
  for (; at < end && !head; at += head ? 0 : 1) {
    const found = mp3Frame(u8, at);
    if (found && same(found, mp3Frame(u8, at + found.size))) head = found;
  }
  if (!head) return null;
  const mark = at + tagPlace(head), isTagged = /^(?:Xing|Info)$/.test(textAt(u8, mark)), silence = isTagged ? mp3Silence(u8, mark) : 0;
  if (isTagged || textAt(u8, at + 36) === "VBRI") at += head.size;
  const frames = [];
  for (let lost = 0; at < u8.length && lost < MP3_SEARCH;) {
    const frame = mp3Frame(u8, at);
    if (!same(head, frame) || at + frame.size > u8.length) { at++; lost++; continue; }
    frames.push(u8.subarray(at, at += frame.size));
    lost = 0;
  }
  const { rate, samples, first, mono } = head;
  return frames.length ? { rate, samples, silence, first, mono, frames } : null;
}

/** How long a track of an MP4 plays. Its edit list leaves out what the encoder put in front of the sound. */
function playedSeconds({ samples, timescale, edit }) {
  const all = samples.reduce((sum, { dur }) => sum + dur, 0), { start = 0, end = all } = edit ?? {};
  return (Math.min(all, end) - start) / timescale;
}

/** How long an OGG file with Opus or Vorbis plays: its last page counts the samples. */
function oggSeconds(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), at = 27 + u8[26]; // the first packet, behind the header of its page
  const isOpus = textAt(u8, at, 8) === "OpusHead";
  if (at + 19 > u8.length || (!isOpus && textAt(u8, at + 1, 6) !== "vorbis")) return null;
  let last = u8.length - 27;
  while (last > 0 && textAt(u8, last) !== "OggS") last--;
  const samples = Number(dv.getBigInt64(last + 6, true)) - (isOpus ? dv.getUint16(at + 10, true) : 0);
  return samples > 0 ? samples / (isOpus ? 48000 : dv.getUint32(at + 12, true)) || null : null;
}

/** How long a WAV, an MP3, an MP4, a FLAC or an OGG plays, as its own bytes say. null when they do not, and for any other file. */
export function statedSeconds(u8) {
  const kind = sniffMime(u8);
  if (kind === "audio/wav") {
    const wav = parseWav(u8);
    return wav && wav.count / wav.sampleRate;
  }
  if (MP4CAT.isMp4(u8)) {
    try { return Math.max(...MP4CAT.parseMp4(u8).tracks.map(playedSeconds)); }
    catch { return null; }
  }
  if (kind === "audio/flac" && u8.length >= 26) {
    const dv = new DataView(u8.buffer, u8.byteOffset, 26), rate = dv.getUint32(18) >>> 12;
    return rate ? ((dv.getUint8(21) & 15) * 2 ** 32 + dv.getUint32(22)) / rate || null : null;
  }
  if (textAt(u8, 0) === "OggS") return oggSeconds(u8);
  const mp3 = mp3Frames(u8);
  return mp3 && Math.max(1, mp3.frames.length * mp3.samples - mp3.silence) / mp3.rate;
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
