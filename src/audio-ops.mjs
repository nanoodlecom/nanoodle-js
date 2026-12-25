/**
 * Sound: cutting a piece out of a clip as 16-bit WAV. Common WAV files are read here, with the
 * same slice as play.html; everything else, and the sound of a video, goes through ffmpeg.
 */
import { cleanVoiceMediaSeconds } from "./cleanvoice.mjs";
import { breather, throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { ffmpeg, ffprobe, fileSize, isFinal, openOutput, readOutput, withTemp, writeInput } from "./ffmpeg.mjs";
import { isNode } from "./http.mjs";
import { INLINE_IMAGE_BUDGET } from "./image-fit.mjs";
import { bytesToDataUrl, dataUrlBytes, mediaBytes, sniffMime } from "./media.mjs";
import { jsNumber } from "./values.mjs";

const DEFAULT_TRIM_SECONDS = 30;
const MIN_SECONDS = 0.05;
/** The bytes that a WAV header of ffmpeg can take before the sound. */
const WAV_HEADER_ROOM = 128;
/** What models that listen to speech take: mono at this rate, which is small to send. */
export const SPEECH_RATE = 16000;
/** Long enough for ten hours of sound on a slow computer. */
const CUT_MS = 10 * 60 * 1000;
/** ffmpeg begins to decode this many seconds before a cut: the first frames of an MP3 need the ones before them, and would be silent. */
const RUN_UP = 1;
/** The most characters that a cut may have as a data: URL: in a file, which has to fit into one text, and inside a request. */
const MOST_CHARS = { full: 256 * 1024 * 1024 * 4 / 3, fit: INLINE_IMAGE_BUDGET };
/** A cut for speech that is longer than this many seconds is small from the start. */
const LONG_SPEECH = 600;

/**
 * The sound a Trim or Extract audio step writes, from the types of the steps that take it: the clip's own rate with up to
 * two channels ("full"), for listening, saving and steps that work here. A request gets a smaller copy (fitted-sound.mjs).
 * "speech" is the same, but small when it is long. A game carries its sound inside it, so there it has to "fit".
 */
export function soundFor(consumers) {
  if (consumers.includes("game")) return "fit";
  return consumers.length && consumers.every((type) => /^(?:transcribe|llm|lipsync)$/.test(type)) ? "speech" : "full";
}

/** The ways to write so many seconds, the best one first: as they are, then in mono: { rate, channels, chars it takes in a request }. */
export function soundCopies(seconds, { rate, channels }) {
  const mono = [Math.min(rate, 44100), 24000, SPEECH_RATE].filter((one) => one <= rate).map((one) => ({ rate: one, channels: 1 }));
  return [{ rate, channels }, ...mono].map((one) => ({ ...one, chars: seconds * one.rate * one.channels * 2 * 4 / 3 + 100 }));
}

/** The best of them with at most this many characters, else the smallest. */
export function soundThatFits(seconds, own, room) {
  const copies = soundCopies(seconds, own);
  return copies.find(({ chars }) => chars <= room) ?? copies.at(-1);
}

/** How to write so many seconds of a clip: `sound` is a rate in Hz for mono, or a word from soundFor. */
function qualityOf(seconds, own, sound) {
  if (typeof sound === "number" || (sound === "speech" && seconds > LONG_SPEECH)) return { rate: +sound || SPEECH_RATE, channels: 1 };
  return soundThatFits(seconds, own, MOST_CHARS[sound] ?? MOST_CHARS.full);
}

const failed = (message, cause) => new NanoodleError(message, { code: "media-failed", ...(cause ? { cause } : {}) });

/** A 16-bit PCM WAV that is still silent: its bytes, and the samples in them to fill in. */
export function emptyWav(frames, channels, sampleRate) {
  const dataLen = frames * channels * 2;
  const bytes = new Uint8Array(44 + dataLen), dv = new DataView(bytes.buffer);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, "RIFF"); dv.setUint32(4, 36 + dataLen, true); ws(8, "WAVE");
  ws(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, channels, true); dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * channels * 2, true); dv.setUint16(32, channels * 2, true); dv.setUint16(34, 16, true);
  ws(36, "data"); dv.setUint32(40, dataLen, true);
  return { bytes, samples: new Int16Array(bytes.buffer, 44) };
}

/** Float32 samples, interleaved when there are more channels → PCM16 WAV bytes. A sample read from such a file comes out the same. */
export function encodeWavMono(samples, sampleRate, channels = 1) {
  const wav = emptyWav(samples.length / channels, channels, sampleRate);
  for (let i = 0; i < samples.length; i++) {
    wav.samples[i] = Math.max(-0x8000, Math.min(0x7fff, Math.round(samples[i] * 0x8000)));
  }
  return wav.bytes;
}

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
export function parseWav(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const id = (at) => String.fromCharCode(...u8.subarray(at, at + 4));
  let sampleRate = 0, channels = 0, format = null;
  for (let p = 12; p + 8 <= u8.length;) {
    const size = dv.getUint32(p + 4, true), body = p + 8;
    if (id(p) === "fmt ") {
      if (size < 16 || body + 16 > u8.length) return null;
      channels = dv.getUint16(body + 2, true);
      sampleRate = dv.getUint32(body + 4, true);
      format = SAMPLES[`${dv.getUint16(body, true)}/${dv.getUint16(body + 14, true)}`];
    } else if (id(p) === "data") {
      if (!format || !(sampleRate > 0) || !(channels > 0)) return null;
      // A header may claim more than the file holds.
      const width = format.bytes * channels;
      const sample = (i, c) => format.read(dv, body + i * width + c * format.bytes);
      return { sampleRate, channels, count: Math.floor(Math.min(size, u8.length - body) / width), sample };
    }
    p = body + size + (size & 1); // word-align
  }
  return null;
}

/**
 * Which part to take: { start, seconds }. A start before 0 is 0. Without a length above 0 it is
 * `fallback` seconds, or all the rest when that is null; `seconds` is then null while the clip's
 * duration is not known either.
 */
function slice(start, length, duration, fallback) {
  const from = Math.max(0, jsNumber(start) ?? 0);
  const known = Number.isFinite(duration);
  if (known && from >= duration) {
    throw failed(`the start point (${Math.round(from * 10) / 10}s) is past the end of this clip, which is only ${duration.toFixed(1)}s long — pick an earlier start`);
  }
  const wanted = jsNumber(length) > 0 ? jsNumber(length) : fallback;
  if (!known) return { start: from, seconds: wanted };
  const at = Math.min(from, Math.max(0, duration - MIN_SECONDS));
  return { start: at, seconds: Math.max(MIN_SECONDS, Math.min(wanted ?? Infinity, duration - at)) };
}

/** How long the cut of a Trim or Extract audio step is, from a source of `whole` seconds. */
export function cutLength(type, { start, length }, whole) {
  const asked = jsNumber(length) > 0 ? jsNumber(length) : type === "trim" ? DEFAULT_TRIM_SECONDS : Infinity;
  return Math.min(asked, Math.max(0, whole - Math.max(0, jsNumber(start) ?? 0)));
}

/** A piece of a WAV as `sound` wants it. Another rate is linear between the two nearest samples. `onReduced`: see trimAudioToWav. */
export async function cutWav({ sampleRate, channels, count, sample }, start, length, sound, fallback, { signal, onReduced } = {}) {
  const { start: at, seconds } = slice(start, length, count / sampleRate, fallback);
  const first = Math.floor(at * sampleRate);
  const last = Math.min(count, first + Math.max(1, Math.floor(seconds * sampleRate))) - 1;
  const { rate, channels: width } = qualityOf((last - first + 1) / sampleRate, { rate: sampleRate, channels }, sound);
  if (width < channels && sound === "full") onReduced?.(rate);
  const mean = (i) => {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += sample(i, c);
    return sum / channels;
  };
  const read = width === channels ? sample : mean, step = sampleRate / rate, breathe = breather(signal);
  const out = new Float32Array(Math.max(1, Math.floor((last - first + 1) / step)) * width);
  for (let i = 0; i < out.length; i++) {
    if (i % 65536 === 0) await breathe();
    const x = Math.floor(i / width) * step, before = Math.floor(x), part = x - before, left = first + before, c = i % width;
    out[i] = part ? read(left, c) * (1 - part) + read(Math.min(last, left + 1), c) * part : read(left, c);
  }
  return encodeWavMono(out, rate, width);
}

/** How long a file says it is, in seconds. NaN without ffprobe, and for one that does not say. */
async function secondsOf(file, signal) {
  try {
    const { format } = await ffprobe(["-show_entries", "format=duration"], file, { signal });
    return parseFloat(format?.duration);
  } catch (e) {
    if (isFinal(e) && e.code !== "missing-tool") throw e;
    return NaN;
  }
}

/** The rate and the channels in the header of a WAV that ffmpeg wrote. */
async function wavHead(file) {
  const handle = await openOutput(file);
  try {
    const { buffer } = await handle.read(new Uint8Array(28), 0, 28, 0), dv = new DataView(buffer.buffer);
    return { rate: dv.getUint32(24, true), channels: dv.getUint16(22, true) };
  } finally { await handle.close(); }
}

async function cutWithFfmpeg(bytes, url, start, length, sound, fallback, { signal, onReduced }) {
  return withTemp(async (dir) => {
    const file = await writeInput(dir, "sound", bytes, url);
    const duration = await secondsOf(file, signal); // unknown: ffmpeg still cuts what there is
    const { start: at, seconds } = slice(start, length, duration, fallback);
    const out = file + ".out.wav", early = Math.min(at, RUN_UP);
    const write = (quality, most = Infinity) => ffmpeg(["-ss", (at - early).toFixed(6), "-i", file, "-ss", early.toFixed(6), ...(seconds == null ? [] : ["-t", String(seconds)]),
      "-vn", ...quality, ...(most < Infinity ? ["-fs", String(most + WAV_HEADER_ROOM)] : []), "-c:a", "pcm_s16le", "-f", "wav", out], { signal, timeoutMs: CUT_MS });
    const mono = (rate, most) => write(["-ac", "1", "-ar", String(rate)], most);
    try {
      if (typeof sound === "number" || (sound === "speech" && seconds > LONG_SPEECH)) await mono(+sound || SPEECH_RATE);
      else {
        // ffmpeg stops soon after this many bytes, so a file that is not longer is complete.
        const most = Math.floor(((MOST_CHARS[sound] ?? MOST_CHARS.full) - 100) * 3 / 4), isWhole = async () => (await fileSize(out)) <= most + WAV_HEADER_ROOM;
        await write(["-af", "aformat=channel_layouts=mono|stereo"], most);
        const own = await wavHead(out), long = sound === "speech" && (await fileSize(out)) / own.rate / own.channels / 2 > LONG_SPEECH;
        const smaller = long ? [SPEECH_RATE] : soundCopies(0, own).slice(1).map(({ rate }) => rate);
        let rate = null;
        for (let i = 0; i < smaller.length && (long || !(await isWhole())); i++) await mono(rate = smaller[i], i < smaller.length - 1 ? most : Infinity);
        if (rate && sound === "full") onReduced?.(rate);
      }
    } catch (e) {
      if (isFinal(e)) throw e;
      if (/does not contain any stream|no audio|matches no streams/i.test(e.message)) {
        throw failed("this clip has no sound in it — pick one that has, or turn on audio in the step that makes the video", e);
      }
      if (/Invalid data|could not find codec/i.test(e.message)) {
        throw failed("couldn't decode that audio for trimming (unsupported format?)", e);
      }
      throw e;
    }
    const piece = await readOutput(out);
    if (piece.length <= 100) throw failed("there is no sound at the start point — pick an earlier start"); // only a header
    return piece;
  });
}

async function cut(url, start, length, sound, fallback, { fetch, ...io }) {
  const { signal } = io;
  throwIfAborted(signal);
  const bytes = await mediaBytes(url, { fetch, signal, noPage: true });
  throwIfAborted(signal);
  const wav = sniffMime(bytes) === "audio/wav" ? parseWav(bytes) : null;
  const byFfmpeg = () => cutWithFfmpeg(bytes, String(url?.url ?? url), start, length, sound, fallback, io);
  if (!wav) return bytesToDataUrl(await byFfmpeg(), "audio/wav");
  // ffmpeg knows how to mix more channels down to two. Without it they become one.
  const piece = wav.channels > 2 && typeof sound !== "number" ? await byFfmpeg().catch((e) => {
    if (e?.code !== "missing-tool") throw e;
    return cutWav(wav, start, length, SPEECH_RATE, fallback, io);
  }) : await cutWav(wav, start, length, sound, fallback, io);
  return bytesToDataUrl(piece, "audio/wav");
}

/**
 * Slice [start, start+length] of a sound as WAV. No length, or 0, means 30 seconds, as in play.html;
 * `wholeIfBlank` makes it the rest of the clip. `sound` is a rate in Hz for mono, or "full", "speech" or "fit";
 * see soundFor. `onReduced(rate)` is told when a "full" cut is too long for that and becomes mono.
 */
export function trimAudioToWav(url, start, length, sound = SPEECH_RATE, { wholeIfBlank = false, ...io } = {}) {
  return cut(url, start, length, sound || SPEECH_RATE, wholeIfBlank ? null : DEFAULT_TRIM_SECONDS, io);
}

/** The same for the sound of a video, up to its end unless a length is given. */
export function extractAudioToWav(url, start, length, sound = SPEECH_RATE, io = {}) {
  return trimAudioToWav(url, start, length, sound, { ...io, wholeIfBlank: true });
}

/** What voice models take: mono at this rate. */
const SAMPLE_RATE = 24000;
/** This much more than the limit still goes out whole. */
const SPARE_SECONDS = 0.5;

/** The length of a sound in seconds, NaN when nothing here can tell. */
export async function soundSeconds(bytes, url, signal) {
  const wav = sniffMime(bytes) === "audio/wav" ? parseWav(bytes) : null;
  if (wav) return wav.count / wav.sampleRate;
  if (!isNode()) return (await cleanVoiceMediaSeconds(url, false)) ?? NaN;
  return withTemp(async (dir) => secondsOf(await writeInput(dir, "sound", bytes, url), signal));
}

/** AAC in a bare stream starts almost like an MP3, but names no layer. */
const isMp3 = (bytes) => sniffMime(bytes) === "audio/mpeg" && (bytes[0] !== 0xff || (bytes[1] & 0x06) !== 0);

/** A piece of a sound in mono where no program can run: the page decodes it. */
export async function cutInPage(url, start, seconds, rate) {
  const { AudioContext, OfflineAudioContext } = globalThis, decoder = new AudioContext();
  const sound = await decoder.decodeAudioData(dataUrlBytes(url).bytes.slice().buffer).finally(() => decoder.close());
  const out = new OfflineAudioContext(1, Math.max(1, Math.floor(Math.min(seconds, sound.duration - start) * rate)), rate), source = out.createBufferSource();
  source.buffer = sound;
  source.connect(out.destination);
  source.start(0, start, Math.min(seconds, sound.duration));
  return bytesToDataUrl(encodeWavMono((await out.startRendering()).getChannelData(0), rate), "audio/wav");
}

/**
 * A recording as a data: URL for a model that copies its voice. An MP3 or WAV that is short enough and has at most `most`
 * characters stays as it is. Anything else becomes a mono WAV of its first `seconds`.
 * @param {{ seconds: number, most: number, onCut?: () => void, trim?: typeof trimAudioToWav }} how onCut: told when a part was left
 *   out. trim: a cutter of the host's own
 */
export async function sampleFile(url, { seconds, most, onCut, trim = isNode() ? trimAudioToWav : cutInPage, fetch, signal }) {
  const bytes = await mediaBytes(url, { fetch, signal, noPage: true }), length = await soundSeconds(bytes, url, signal);
  if (length <= seconds + SPARE_SECONDS && (isMp3(bytes) || sniffMime(bytes) === "audio/wav")) {
    const file = bytesToDataUrl(bytes);
    if (file.length <= most) return file;
  }
  const piece = await trim(bytesToDataUrl(bytes), 0, seconds, SAMPLE_RATE, { fetch, signal });
  const isFull = () => piece.length * 3 / 4 >= seconds * SAMPLE_RATE * 2;
  if (length > seconds + SPARE_SECONDS || (Number.isNaN(length) && isFull())) onCut?.();
  return piece;
}
