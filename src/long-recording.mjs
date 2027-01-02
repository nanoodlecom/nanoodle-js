/**
 * A recording that cannot go to a Transcribe model in one request goes in parts, cut where it is quiet, one paid request
 * each: 15 minutes of Opus in an OGG file for the models that read it, else under two minutes of 16 kHz WAV.
 */
import { cutWav, emptyWav, soundSeconds, SPEECH_RATE } from "./audio-ops.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { ffmpeg, findProgram, isFinal, openOutput, readOutput, withTemp, writeInput } from "./ffmpeg.mjs";
import { isNode } from "./http.mjs";
import { dataUrlBytes, isDataUrl, sniffMime, TRANSCRIBE_MAX_BYTES } from "./media.mjs";
import { mark, MOST_PARTS } from "./paid-parts.mjs";
import { parseWav, statedSeconds } from "./sound-length.mjs";
import { QWEN_ASR } from "./transcript.mjs";

/** Models that were tried with Opus in an OGG file and read it. */
const READS_OGG = /^(?:nvidia\/parakeet-tdt|gemini-transcribe-1$|voxtral-mini-transcribe|qwen\/qwen3-asr-|elevenlabs\/scribe-v3$|Whisper-Large-V3$|whisper-1$|microsoft\/mai-transcribe-2\.5$)/;
/** These refuse a kind of file that their catalog row does not list. */
const ONLY_LISTED = /^(?:meta\/muse-voice-transcribe|qwen\/qwen3-asr-|voxtral-)/;
/** The usual threshold for probing duration. Qwen Audio 4 ASR checks even short files. */
const MEASURED_BYTES = 400000;
const OGG_SECONDS = 15 * 60, WAV_SECONDS = 110;
/** The most time that a cut may move to where it is quiet, half of it to either side. */
const GIVE_SECONDS = 20;
/** Long enough for ten hours of sound on a slow computer. */
const DECODE_MS = 10 * 60 * 1000;
const TRY_MS = 20_000;

const KINDS = { mpeg: "MP3", mp4: "M4A", opus: "OGG" };
/** What kind of sound file a media type names, as the catalog spells it, or "". */
function kindOf(type) {
  const [found] = /wav|mpeg|mp3|ogg|opus|flac|webm|aac|m4a|mp4/.exec(type ?? "") ?? [""];
  return KINDS[found] ?? found.toUpperCase();
}

/** The media type of a sound to send: the one it comes with, or else what its first bytes show. "" when neither tells. */
export function soundType(bytes, type = "") {
  const both = [type, sniffMime(bytes)];
  return both.find(kindOf) ?? both.find((one) => /^(?:audio|video)\/./.test(one)) ?? "";
}

const longest = (row) => +row?.supported_parameters?.max_duration_seconds || Infinity;

// The ASR upload has a fixed model, language, file name and optional JSON format.
// 1 KiB covers those fields and the multipart boundaries. The normal 3.5 MiB
// file limit also leaves room below the provider's 4 MiB request limit.
function qwenLimits(row) {
  const sp = row?.supported_parameters ?? {};
  const mib = (value) => value > 0 ? Math.floor(value * 1024 * 1024) : Infinity;
  const bytes = Math.min(TRANSCRIBE_MAX_BYTES, mib(sp.max_file_size_mb), mib(sp.max_request_body_mb) - 1024);
  const min = Math.max(1, +sp.min_duration_seconds || 0), max = Math.min(300, longest(row));
  const part = Math.min(max, WAV_SECONDS, Math.floor((bytes - 44) / 2) / SPEECH_RATE);
  return { min, max, bytes, part };
}

/** Check both a planned split and the actual WAV made by the decoder. */
function checkQwenDuration(row, seconds, partSeconds) {
  const { min, part } = qwenLimits(row);
  if (seconds < min) {
    const message = `Qwen Audio 4 ASR needs at least ${min} second${min === 1 ? "" : "s"} of audio.`;
    throw new NanoodleError(message, { code: "unsupported-model-input" });
  }
  if (partSeconds != null && (partSeconds < min || partSeconds > part)) {
    throw new NanoodleError("Qwen Audio 4 ASR cannot fit this recording into its upload limits. Trim the audio or choose another model.", { code: "unsupported-model-input" });
  }
}

/** How a recording of so many seconds goes out: { count, length of each, give, ogg }. */
export function partsOf(seconds, { model, row, ogg }) {
  ogg &&= READS_OGG.test(model);
  const limits = model === QWEN_ASR && qwenLimits(row);
  const most = limits ? limits.part : Math.min(ogg ? OGG_SECONDS : WAV_SECONDS, longest(row));
  let give = seconds > most && most > 0 ? Math.min(GIVE_SECONDS, most / 10) : 0;
  let count = give ? Math.ceil(seconds / (most - give) - 1e-9) : 1;
  // A short final part would be refused. Keep both sides of each cut in range.
  if (limits) count = Math.max(1, Math.min(count, Math.floor(seconds / limits.min)));
  const length = seconds / count;
  if (limits) give = Math.max(0, Math.min(give, most - length, length - limits.min));
  return { count, length, give, ogg };
}

/** Can this file not go out as it is? `seconds` is null when nobody knows it. */
export function goesInParts({ model, row, type, bytes, seconds, data }) {
  if (model === QWEN_ASR) {
    const limits = qwenLimits(row);
    // Even a small file can be long. Trust the WAV codec in the bytes over a file name or MIME type.
    return bytes > limits.bytes || seconds > limits.max || (!!data && !(sniffMime(data) === "audio/wav" && parseWav(data, { pcmOnly: true })));
  }
  const kind = kindOf(type), listed = row?.supported_parameters?.supported_formats;
  const unread = kind && ONLY_LISTED.test(model) && listed?.length > 0 && !listed.includes(kind);
  return bytes > TRANSCRIBE_MAX_BYTES || seconds > longest(row) || !!unread;
}

/** Does it matter for a file of this size what the catalog says about the model? */
export const limitsMatter = (model, bytes) => bytes > MEASURED_BYTES || ONLY_LISTED.test(model);

/** Refuse a recording that would take too many requests. */
export function checkCount({ count }, seconds) {
  if (count <= MOST_PARTS) return;
  throw new NanoodleError(`This recording is too long for this model: ${Math.ceil(seconds / 60)} minutes, and at most ${Math.floor(MOST_PARTS * seconds / count / 60)} go in one run. Shorten it with Trim audio, or choose another model.`,
    { code: "unsupported-model-input" });
}

/** How the held sound goes out, also used to estimate the number of requests. */
export function recordingPlan(file) {
  const { seconds, model, row } = file;
  const plan = goesInParts(file) ? partsOf(seconds, { model, row, ogg: true }) : null;
  if (model === QWEN_ASR) checkQwenDuration(row, seconds, plan?.length);
  return plan;
}

/** Refuse an impossible split before the first paid step. */
export function checkHeldRecording(url, { model, row, seconds }) {
  if (!isDataUrl(url) || (model !== QWEN_ASR && url.length <= TRANSCRIBE_MAX_BYTES)) return;
  const { bytes } = dataUrlBytes(url);
  seconds ||= statedSeconds(bytes);
  if (seconds == null) return; // the decoder checks before the first request
  const plan = recordingPlan({ model, row, bytes: bytes.length, seconds, data: bytes });
  if (plan) checkCount(plan, seconds);
}

/** The middle of the quietest third of a second. Of several that are as quiet, the one nearest to the middle of the samples. */
function quietPlace(samples, rate) {
  const step = Math.round(rate / 20), loud = [];
  for (let at = 0; at + step <= samples.length; at += step) {
    let sum = 0;
    for (let i = at; i < at + step; i++) sum += (samples[i] / 0x8000) ** 2;
    loud.push(sum / step);
  }
  let best = Math.floor(samples.length / 2), least = Infinity, far = Infinity;
  for (let i = 0; i + 6 <= loud.length; i++) {
    const sum = Math.max(1e-7, loud.slice(i, i + 6).reduce((a, b) => a + b, 0)), off = Math.abs(i + 3 - loud.length / 2); // below that everything counts as silence
    if (sum < least || (sum === least && off < far)) { least = sum; far = off; best = (i + 3) * step; }
  }
  return best;
}

const samplesOf = (bytes) => new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);

/** A recording as ffmpeg decodes it, once and into a file, so that an hour of it takes no memory. */
async function decodedByFfmpeg(bytes, url, dir, signal) {
  const file = await writeInput(dir, "sound", bytes, url), raw = `${file}.raw`;
  try { await ffmpeg(["-i", file, "-map", "0:a:0", "-ac", "1", "-ar", String(SPEECH_RATE), "-c:a", "pcm_s16le", "-f", "s16le", raw], { signal, timeoutMs: DECODE_MS }); }
  catch (e) { throw isFinal(e) ? e : unread(e); }
  const handle = await openOutput(raw), { size } = await handle.stat();
  return {
    seconds: Math.min(size / 2 / SPEECH_RATE, statedSeconds(bytes, { onlySound: true }) ?? Infinity), // without the silence that fills the last packet
    async read(from, count) {
      const { bytesRead, buffer } = await handle.read(new Uint8Array(count * 2), 0, count * 2, from * 2);
      return new Int16Array(buffer.buffer, 0, bytesRead >> 1);
    },
    close: () => handle.close(),
  };
}

async function decodedInPage(bytes) {
  const context = new globalThis.OfflineAudioContext(1, 1, SPEECH_RATE);
  const sound = await context.decodeAudioData(bytes.slice().buffer).catch((e) => { throw unread(e); });
  const all = Array.from({ length: sound.numberOfChannels }, (_, c) => sound.getChannelData(c));
  return {
    seconds: sound.length / SPEECH_RATE,
    read: async (from, count) => Int16Array.from({ length: Math.min(count, sound.length - from) },
      (_, i) => Math.max(-0x8000, Math.min(0x7fff, Math.round(all.reduce((sum, own) => sum + own[from + i], 0) / all.length * 0x8000)))),
    close() {},
  };
}

/** A WAV without ffmpeg. */
const readHere = (wav, signal) => ({
  seconds: wav.count / wav.sampleRate,
  read: async (from, count) => samplesOf(await cutWav(wav, from / SPEECH_RATE, count / SPEECH_RATE, SPEECH_RATE, null, { signal })).subarray(22), // behind the header
  close() {},
});

const unread = (cause) => new NanoodleError("Couldn’t read this sound. Use an MP3 or WAV file.", { code: "media-failed", cause });

/** Any recording as mono at 16 kHz: { seconds, read(first sample, count), close() }. */
async function openRecording(bytes, url, dir, signal) {
  const wav = sniffMime(bytes) === "audio/wav" ? parseWav(bytes) : null;
  if (!isNode()) return wav ? readHere(wav, signal) : decodedInPage(bytes);
  if (wav && !(await findProgram("ffmpeg"))) return readHere(wav, signal);
  return decodedByFfmpeg(bytes, url, dir, signal);
}

const toOgg = (from, to, options) => ffmpeg([...from, "-c:a", "libopus", "-b:a", "24k", "-vbr", "constrained", "-frame_duration", "20", "-map_metadata", "-1", "-f", "ogg", to], options);

/** Can this computer write Opus? */
async function writesOgg(dir, signal) {
  if (!isNode()) return false;
  try {
    await toOgg(["-f", "lavfi", "-i", `anullsrc=r=${SPEECH_RATE}:cl=mono`, "-t", "0.1"], `${dir}/try.ogg`, { signal, timeoutMs: TRY_MS });
    return true;
  } catch {
    throwIfAborted(signal);
    return false;
  }
}

/** Give work(dir) a folder. A page has none, and needs none. */
const withFolder = (work) => (isNode() ? withTemp(work) : work(null));

/**
 * Send a file that a Transcribe model does not take as it is, in parts.
 * @param {{ bytes: Uint8Array, type: string, url?: string }} file
 * @param {object} how
 * @param {string} how.model @param {object} [how.row] its catalog row
 * @param {object} how.fields what else the request says
 * @param {(file: { bytes: Uint8Array, type: string }, part: object) => Promise<object>} how.ask buys the transcript of one part, or waits
 *   for the job that it became (part.resume), which needs no file
 * @param {typeof import("./paid-parts.mjs").inParts} how.run
 * @returns {Promise<{ start: number, reply: object }[] | null>} null when it goes as it is
 */
export async function transcribeInParts({ bytes, type, url = "" }, { model, row, fields, ask, run, progress, signal }) {
  const measured = bytes.length > TRANSCRIBE_MAX_BYTES || (bytes.length > MEASURED_BYTES && longest(row) < Infinity);
  const seconds = model === QWEN_ASR ? statedSeconds(bytes) : measured ? await soundSeconds(bytes, url, signal) : null;
  if (model === QWEN_ASR && seconds != null) checkQwenDuration(row, seconds);
  if (!goesInParts({ model, row, type, bytes: bytes.length, seconds, data: bytes })) return null;
  return withFolder(async (dir) => {
    const sound = await openRecording(bytes, url, dir, signal);
    try {
      const plan = partsOf(sound.seconds, { model, row, ogg: READS_OGG.test(model) && await writesOgg(dir, signal) });
      if (model === QWEN_ASR) checkQwenDuration(row, sound.seconds, plan.length);
      checkCount(plan, sound.seconds);
      const all = Math.round(sound.seconds * SPEECH_RATE);
      // Always the same place, so a part can be made again.
      const cut = async (i) => {
        if (i <= 0 || i >= plan.count) return i <= 0 ? 0 : all;
        const from = Math.round((i * plan.length - plan.give / 2) * SPEECH_RATE);
        if (!plan.give) return from;
        return from + quietPlace(await sound.read(from, Math.round(plan.give * SPEECH_RATE)), SPEECH_RATE);
      };
      const make = async (i, start, end) => {
        const samples = await sound.read(start, end - start), wav = emptyWav(samples.length, 1, SPEECH_RATE);
        if (model === QWEN_ASR) {
          const length = samples.length / SPEECH_RATE;
          checkQwenDuration(row, length, length);
        }
        wav.samples.set(samples);
        if (!plan.ogg) return { bytes: wav.bytes, type: "audio/wav" };
        const part = await writeInput(dir, `part${i + 1}`, wav.bytes), out = `${part}.ogg`;
        await toOgg(["-i", part], out, { signal, timeoutMs: DECODE_MS });
        return { bytes: new Uint8Array(await readOutput(out)), type: "audio/ogg" };
      };
      return await run({
        name: `transcribe ${mark(bytes)} ${JSON.stringify([model, fields, plan])}`, shared: true, count: plan.count, signal,
        step: (i) => plan.count > 1 && progress?.(`transcribing part ${i + 1}/${plan.count}…`),
        async send(i, part) {
          const start = await cut(i), made = part.resume ? null : await make(i, start, await cut(i + 1));
          throwIfAborted(signal);
          return { start: start / SPEECH_RATE, reply: await ask(made, part) };
        },
        finish: async (parts) => parts,
      });
    } finally { await sound.close(); }
  });
}
