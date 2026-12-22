/**
 * Sound: cutting a piece out of a clip as mono 16-bit WAV. Common WAV files are read here, with the
 * same slice as play.html; everything else, and the sound of a video, goes through ffmpeg.
 */
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { ffmpeg, ffprobe, isFinal, readOutput, withTemp, writeInput } from "./ffmpeg.mjs";
import { bytesToDataUrl, mediaBytes, sniffMime } from "./media.mjs";
import { jsNumber } from "./values.mjs";

/** Refuse a WAV above this many interleaved samples (~17 min mono @ 48 kHz). */
const MAX_WAV_SAMPLES = 50_000_000;
const DEFAULT_TRIM_SECONDS = 30;
const MIN_SECONDS = 0.05;

const failed = (message, cause) => new NanoodleError(message, { code: "media-failed", ...(cause ? { cause } : {}) });

/** encodeWavMono from play.html — Float32 mono samples → PCM16 WAV bytes. */
export function encodeWavMono(samples, sampleRate) {
  const n = samples.length, dataLen = n * 2;
  const ab = new ArrayBuffer(44 + dataLen);
  const dv = new DataView(ab);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, "RIFF"); dv.setUint32(4, 36 + dataLen, true); ws(8, "WAVE");
  ws(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true); dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  ws(36, "data"); dv.setUint32(40, dataLen, true);
  let off = 44;
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    dv.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    off += 2;
  }
  return new Uint8Array(ab);
}

/** Sample readers by "format/bits": 1 is integer PCM, 3 is floating point. */
const SAMPLES = {
  "1/8": { bytes: 1, read: (dv, at) => (dv.getUint8(at) - 128) / 128 },
  "1/16": { bytes: 2, read: (dv, at) => dv.getInt16(at, true) / 0x8000 },
  "1/32": { bytes: 4, read: (dv, at) => dv.getInt32(at, true) / 0x80000000 },
  "3/32": { bytes: 4, read: (dv, at) => dv.getFloat32(at, true) },
  "3/64": { bytes: 8, read: (dv, at) => dv.getFloat64(at, true) },
};

/** Parse a WAV → { sampleRate, channels, samples: interleaved Float32Array }, or null when ffmpeg must read it. */
function parseWav(u8) {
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
      const n = Math.floor(Math.min(size, u8.length - body) / format.bytes);
      if (n > MAX_WAV_SAMPLES) throw failed("audio is too long to trim in-process — use a shorter clip");
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i++) samples[i] = format.read(dv, body + i * format.bytes);
      return { sampleRate, channels, samples };
    }
    p = body + size + (size & 1); // word-align
  }
  return null;
}

function downmixMono(samples, channels) {
  if (channels === 1) return samples;
  const frames = Math.floor(samples.length / channels);
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) s += samples[i * channels + c];
    out[i] = s / channels;
  }
  return out;
}

/** Linear resample mono Float32 to target rate (OfflineAudioContext stand-in). */
function resampleMono(samples, fromRate, toRate) {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const n = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const f = x - i0;
    out[i] = samples[i0] * (1 - f) + samples[i1] * f;
  }
  return out;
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

function cutWav({ sampleRate, channels, samples }, start, length, rate, fallback) {
  const mono = downmixMono(samples, channels);
  const { start: at, seconds } = slice(start, length, mono.length / sampleRate, fallback);
  const first = Math.floor(at * sampleRate), count = Math.max(1, Math.floor(seconds * sampleRate));
  return encodeWavMono(resampleMono(mono.subarray(first, first + count), sampleRate, rate), rate);
}

async function cutWithFfmpeg(bytes, url, start, length, rate, fallback, signal) {
  return withTemp(async (dir) => {
    const file = await writeInput(dir, "sound", bytes, url);
    let duration = NaN;
    try {
      const { format } = await ffprobe(["-show_entries", "format=duration"], file, { signal });
      duration = parseFloat(format?.duration);
    } catch (e) {
      // Without ffprobe, or for a file that does not say, ffmpeg still cuts what there is.
      if (isFinal(e) && e.code !== "missing-tool") throw e;
    }
    const { start: at, seconds } = slice(start, length, duration, fallback);
    const out = file + ".out.wav";
    try {
      await ffmpeg(["-ss", String(at), "-i", file, ...(seconds == null ? [] : ["-t", String(seconds)]),
        "-vn", "-ac", "1", "-ar", String(rate), "-f", "wav", out], { signal });
    } catch (e) {
      if (isFinal(e)) throw e;
      if (/does not contain any stream|no audio|matches no streams/i.test(e.message)) {
        throw failed("this video is silent — generated videos usually have no audio track to extract", e);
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

async function cut(url, start, length, rate, fallback, { fetch, signal }) {
  throwIfAborted(signal);
  const bytes = await mediaBytes(url, { fetch, signal });
  throwIfAborted(signal);
  const wav = sniffMime(bytes) === "audio/wav" ? parseWav(bytes) : null;
  const piece = wav ? cutWav(wav, start, length, rate, fallback)
    : await cutWithFfmpeg(bytes, String(url?.url ?? url), start, length, rate, fallback, signal);
  return bytesToDataUrl(piece, "audio/wav");
}

/**
 * Slice [start, start+length] of a sound as mono WAV at `rate` Hz. No length, or 0, means 30
 * seconds, as in play.html; `wholeIfBlank` makes it the rest of the clip.
 */
export function trimAudioToWav(url, start, length, rate = 16000, { wholeIfBlank = false, ...io } = {}) {
  return cut(url, start, length, rate || 16000, wholeIfBlank ? null : DEFAULT_TRIM_SECONDS, io);
}

/** The same for the sound of a video, up to its end unless a length is given. */
export function extractAudioToWav(url, start, length, rate = 16000, io = {}) {
  return trimAudioToWav(url, start, length, rate, { ...io, wholeIfBlank: true });
}
