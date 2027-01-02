/**
 * How long a sound file plays, by its own bytes: without what an encoder put in front of it and behind it, which
 * ffprobe counts and a player does not play. The files come from anybody, so nothing here makes a list of their parts.
 */
import { sniffMime } from "./media.mjs";
import { MP4CAT } from "./mp4cat.mjs";

const MP3_KBPS = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];
const AAC_HZ = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
/** How far to look for the first frame of an MP3, and past something that is none. */
const MP3_SEARCH = 65536;
/** The most bytes that a page of an OGG file has. */
const OGG_PAGE = 27 + 255 + 255 * 255;

const textAt = (u8, at, length = 4) => String.fromCharCode(...u8.subarray(at, at + length));
/** Four letters as the number that a DataView reads. */
const name = (letters) => [...letters].reduce((sum, letter) => sum * 256 + letter.charCodeAt(0), 0);
const FMT = name("fmt "), DATA = name("data"), OGGS = name("OggS");
const viewOf = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);

/** Sample readers by "format/bits": 1 is integer PCM, 3 is floating point. */
const SAMPLES = {
  "1/8": { bytes: 1, read: (dv, at) => (dv.getUint8(at) - 128) / 128 },
  "1/16": { bytes: 2, read: (dv, at) => dv.getInt16(at, true) / 0x8000 },
  "1/32": { bytes: 4, read: (dv, at) => dv.getInt32(at, true) / 0x80000000 },
  "3/32": { bytes: 4, read: (dv, at) => dv.getFloat32(at, true) },
  "3/64": { bytes: 8, read: (dv, at) => dv.getFloat64(at, true) },
};

/**
 * Find the sound in a WAV → { sampleRate, channels, count, sample(i, c): sample i of channel c }, or null
 * when ffmpeg must read it. Samples are read when they are asked for, so a long file costs nothing extra.
 */
export function parseWav(u8, { pcmOnly = false } = {}) {
  const dv = viewOf(u8);
  let sampleRate = 0, channels = 0, format = null;
  for (let p = 12; p + 8 <= u8.length;) {
    const id = dv.getUint32(p), size = dv.getUint32(p + 4, true), body = p + 8;
    if (id === FMT) {
      if (size < 16 || body + 16 > u8.length) return null;
      if (pcmOnly && dv.getUint16(body, true) !== 1) return null;
      channels = dv.getUint16(body + 2, true);
      sampleRate = dv.getUint32(body + 4, true);
      format = SAMPLES[`${dv.getUint16(body, true)}/${dv.getUint16(body + 14, true)}`];
    } else if (id === DATA) {
      if (!format || !(sampleRate > 0) || !(channels > 0)) return null;
      // A header may claim more than the file holds, and one that was streamed says 0.
      const width = format.bytes * channels;
      const sample = (i, c) => format.read(dv, body + i * width + c * format.bytes);
      return { sampleRate, channels, count: Math.floor(Math.min(size || Infinity, u8.length - body) / width), sample };
    }
    p = body + size + (size & 1); // word-align
  }
  return null;
}

/** What an MP3 frame says about itself, or null when none begins here. `first`: MPEG 1, whose frames are twice as long. */
export function mp3Frame(u8, at) {
  if (at + 4 > u8.length || u8[at] !== 0xff || (u8[at + 1] & 0xe6) !== 0xe2) return null; // the marker of an MPEG frame, Layer III
  const version = (u8[at + 1] >> 3) & 3, first = version === 3;
  const kbps = MP3_KBPS[first ? 0 : 1][u8[at + 2] >> 4], hz = [44100, 48000, 32000][(u8[at + 2] >> 2) & 3];
  if (version === 1 || !kbps || !hz) return null;
  const rate = first ? hz : version === 2 ? hz / 2 : hz / 4, samples = first ? 1152 : 576;
  return { rate, samples, first, mono: u8[at + 3] >> 6 === 3, size: Math.floor((samples / 8) * kbps * 1000 / rate) + ((u8[at + 2] >> 1) & 1) };
}

/** Where the frame that describes a file has its mark. */
export const tagPlace = ({ first, mono }) => 4 + (first ? (mono ? 17 : 32) : mono ? 9 : 17);

/** The samples that an encoder put around the sound, as the frame that describes the file has them behind its own fields. */
function mp3Silence(u8, mark) {
  const flags = u8[mark + 7], own = mark + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
  if (!/^(?:LAME|Lav[cf])$/.test(textAt(u8, own))) return 0;
  const [a, b, c] = u8.subarray(own + 21, own + 24);
  return ((a << 4) | (b >> 4)) + (((b & 15) << 8) | c);
}

/** Where the sound begins behind a tag with the title and the pictures. */
const behindTag = (u8) => (textAt(u8, 0, 3) === "ID3" ? 10 + ((u8[6] << 21) | (u8[7] << 14) | (u8[8] << 7) | u8[9]) + (u8[5] & 16 ? 10 : 0) : 0);

/**
 * An MP3: { rate, samples (in each frame), silence (samples around the sound), first, mono, frames() }, or null. A first
 * frame that only describes the file is left out. frames() gives [from, to] of one after another.
 */
export function openMp3(u8) {
  let at = behindTag(u8);
  const same = (a, b) => a && b && a.rate === b.rate && a.first === b.first, end = Math.min(u8.length, at + MP3_SEARCH);
  let head = null;
  for (; at < end && !head; at += head ? 0 : 1) {
    const found = mp3Frame(u8, at);
    if (found && same(found, mp3Frame(u8, at + found.size))) head = found;
  }
  if (!head) return null;
  const mark = at + tagPlace(head), isTagged = /^(?:Xing|Info)$/.test(textAt(u8, mark)), silence = isTagged ? mp3Silence(u8, mark) : 0;
  if (isTagged || textAt(u8, at + 36) === "VBRI") at += head.size;
  const { rate, samples, first, mono } = head;
  return {
    rate, samples, silence, first, mono,
    * frames() {
      for (let from = at, lost = 0; from < u8.length && lost < MP3_SEARCH;) {
        const frame = mp3Frame(u8, from);
        if (!same(head, frame) || from + frame.size > u8.length) { from++; lost++; continue; }
        yield [from, from += frame.size];
        lost = 0;
      }
    },
  };
}

/** null for a file with something long behind the last frame, which can hold more sound. */
function mp3Seconds(u8) {
  const mp3 = openMp3(u8);
  let count = 0, end = 0;
  if (mp3) for (const [, to] of mp3.frames()) { count++; end = to; }
  return end && u8.length - end < MP3_SEARCH ? Math.max(1, count * mp3.samples - mp3.silence) / mp3.rate : null;
}

/** AAC in a bare stream: each of its frames says how many samples it has. null when something else is among them. */
function aacSeconds(u8) {
  let at = behindTag(u8), blocks = 0;
  const hz = AAC_HZ[(u8[at + 2] >> 2) & 15];
  while (at + 7 <= u8.length) {
    const size = ((u8[at + 3] & 3) << 11) | (u8[at + 4] << 3) | (u8[at + 5] >> 5);
    if (u8[at] !== 0xff || (u8[at + 1] & 0xf6) !== 0xf0 || AAC_HZ[(u8[at + 2] >> 2) & 15] !== hz || size < 7) return null;
    if ((at += size) <= u8.length) blocks += (u8[at - size + 6] & 3) + 1;
  }
  return blocks * 1024 / hz || null;
}

/** The boxes in a part of an MP4. */
function* boxes(dv, { body: at, end }) {
  while (at + 8 <= end) {
    const long = dv.getUint32(at) === 1, body = at + (long ? 16 : 8), size = long ? Number(dv.getBigUint64(at + 8)) : dv.getUint32(at) || end - at;
    if (size < body - at || at + size > end) return;
    yield { type: dv.getUint32(at + 4), body, end: at + size };
    at += size;
  }
}

function boxIn(dv, parent, ...path) {
  for (const letters of path) {
    const type = name(letters);
    let found;
    for (const box of boxes(dv, parent)) if (box.type === type) { found = box; break; }
    if (!found) return undefined;
    parent = found;
  }
  return parent;
}

/** How long a track plays. Its edit list leaves out what the encoder put in front of the sound and behind it. */
function trackSeconds(dv, trak, movie, video) {
  const media = boxIn(dv, trak, "mdia"), head = boxIn(dv, media, "mdhd"), times = boxIn(dv, media, "minf", "stbl", "stts");
  const scale = dv.getUint32(head.body + (dv.getUint8(head.body) === 1 ? 20 : 12)), last = Math.min(times.end - 8, times.body + dv.getUint32(times.body + 4) * 8);
  let all = 0;
  for (let at = times.body + 8; at <= last; at += 8) all += dv.getUint32(at) * dv.getUint32(at + 4);
  const { start = 0, end = all } = MP4CAT.readEdit(dv, boxIn(dv, trak, "edts", "elst"), movie, scale) ?? {};
  // With reordered frames the edit offsets presentation, while stts counts
  // decode time. The edit length already excludes that delay.
  if (video && start > 0 && Number.isFinite(end) && boxIn(dv, media, "minf", "stbl", "ctts")) {
    return Math.min(all, end - start) / scale;
  }
  return (Math.min(all, end) - start) / scale;
}

// The last two 16.16 fields of a complete track header are the display size.
function trackSize(dv, trak) {
  const head = boxIn(dv, trak, "tkhd");
  if (!head || head.body >= head.end) return null;
  const version = dv.getUint8(head.body);
  if (version > 1 || head.end - head.body !== (version ? 96 : 84)) return null;
  const width = dv.getUint32(head.end - 8) / 65536, height = dv.getUint32(head.end - 4) / 65536;
  return width && height && Number.isInteger(width) && Number.isInteger(height) ? { width, height } : null;
}

function mp4Seconds(u8, onlySound, videoInfo) {
  const dv = viewOf(u8);
  let movie = null, longest = 0;
  for (const box of boxes(dv, { body: 0, end: u8.length })) {
    if (box.type === name("moof")) return null; // its times stand in many places
    if (box.type === name("moov")) movie ??= box;
  }
  const clock = boxIn(dv, movie, "mvhd");
  let picture, pictures = 0;
  for (const trak of boxes(dv, movie)) {
    if (trak.type !== name("trak")) continue;
    const handler = boxIn(dv, trak, "mdia", "hdlr"), kind = handler && dv.getUint32(handler.body + 8);
    if (!handler || (onlySound && kind !== name("soun"))) continue;
    if (videoInfo && kind === name("vide")) {
      pictures++;
      picture = trak;
    }
    longest = Math.max(longest, trackSeconds(dv, trak, clock, kind === name("vide")));
    if (onlySound) break;
  }
  if (pictures === 1 && longest > 0) videoInfo.size = trackSize(dv, picture);
  return longest || null;
}

/** How long an OGG file with Opus or Vorbis plays: its last page counts the samples. */
function oggSeconds(u8) {
  const dv = viewOf(u8), at = 27 + u8[26]; // the first packet, behind the header of its page
  const isOpus = textAt(u8, at, 8) === "OpusHead";
  if (at + 19 > u8.length || (!isOpus && textAt(u8, at + 1, 6) !== "vorbis")) return null;
  let last = u8.length - 27;
  for (const first = Math.max(0, u8.length - OGG_PAGE); dv.getUint32(last) !== OGGS || dv.getUint8(last + 4);) if (--last < first) return null;
  const samples = Number(dv.getBigInt64(last + 6, true)) - (isOpus ? dv.getUint16(at + 10, true) : 0);
  return samples > 0 ? samples / (isOpus ? 48000 : dv.getUint32(at + 12, true)) || null : null;
}

function flacSeconds(u8) {
  if (u8.length < 26) return null;
  const dv = viewOf(u8), rate = dv.getUint32(18) >>> 12;
  return rate ? ((dv.getUint8(21) & 15) * 2 ** 32 + dv.getUint32(22)) / rate || null : null;
}

/**
 * How long a WAV, an MP3, an MP4, a FLAC, an OGG or a bare AAC plays, as its own bytes say. null when they do not, and for
 * any other file. An MP4 plays as long as its longest track; `onlySound`: its first sound, however long the picture is.
 */
export function statedSeconds(u8, { onlySound = false, videoInfo } = {}) {
  const seconds = countedSeconds(u8, onlySound, videoInfo);
  return Number.isFinite(seconds) ? seconds : null; // a broken file can name a rate of 0
}

function countedSeconds(u8, onlySound, videoInfo) {
  const kind = sniffMime(u8);
  try {
    if (MP4CAT.isMp4(u8)) return mp4Seconds(u8, onlySound, videoInfo);
    if (kind === "audio/flac") return flacSeconds(u8);
    if (kind === "audio/ogg") return oggSeconds(u8);
    if (kind === "audio/mpeg" || kind === "application/octet-stream") return mp3Seconds(u8) ?? aacSeconds(u8); // a few other bytes can come first
    const wav = kind === "audio/wav" ? parseWav(u8) : null;
    return wav && wav.count / wav.sampleRate;
  } catch { return null; } // it ends in the middle of what it says
}
