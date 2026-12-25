/**
 * Adding sounds up: Mix audio, and the soundtrack that keeps the video's own sound. ffmpeg decodes
 * every sound to 32-bit samples. The sums are made here, a block at a time, so a long sound costs no memory.
 */
import { emptyWav } from "./audio-ops.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { ffmpeg, isFinal, openOutput, withTemp, writeInput } from "./ffmpeg.mjs";
import { bytesToDataUrl, mediaBytes } from "./media.mjs";
import { jsNumber } from "./values.mjs";

/** Most seconds a mix can last. */
export const LONGEST_MIX = 20 * 60;
export const NO_SOUND = "Connect at least one sound.";
export const MIX_TOO_LONG = "The result would be longer than 20 minutes. Use shorter sounds.";

const MIX_RATE = 44100, VIDEO_RATE = 48000;
const BLOCK = 65536; // samples of each channel

const failed = (message, cause) => new NanoodleError(message, { code: "media-failed", ...(cause ? { cause } : {}) });

/** A volume in percent as a factor. What is no number is 100. */
export const loudness = (percent) => Math.max(0, Math.min(400, jsNumber(percent) ?? 100)) / 100;

/** When a sound of a mix starts, in seconds. */
export const startOf = (seconds) => Math.max(0, jsNumber(seconds) ?? 0);

/**
 * The first sound in a file as 32-bit samples: { channels, frames, read(first, count) }. One channel
 * stays one, more than two become two. `before` and `after` are more ffmpeg arguments and filters.
 */
async function decode(file, { rate, seconds, before = [], after = [] }, opened, signal) {
  const out = `${file}.wav`;
  await ffmpeg([...before, "-i", file, "-map", "0:a:0", "-af",
    [`aformat=sample_fmts=flt:sample_rates=${rate}:channel_layouts=mono|stereo`, ...after].join(","),
    "-t", String(seconds), "-c:a", "pcm_f32le", "-fflags", "+bitexact", "-f", "wav", out], { signal });
  const handle = await openOutput(out);
  opened.push(handle);
  const at = async (position, length) => {
    const { bytesRead, buffer } = await handle.read(new Uint8Array(length), 0, length, position);
    return new DataView(buffer.buffer, 0, bytesRead);
  };
  let channels, data = 12, chunk = await at(data, 24);
  for (;;) {
    if (chunk.byteLength < 8) throw failed("ffmpeg wrote no sound");
    if (chunk.getUint32(0) === 0x666d7420) channels = chunk.getUint16(10, true); // "fmt "
    if (chunk.getUint32(0) === 0x64617461) break; // "data"
    chunk = await at(data += 8 + chunk.getUint32(4, true), 24);
  }
  const start = data + 8, width = channels * 4;
  return {
    channels, frames: Math.floor(((await handle.stat()).size - start) / width),
    read: async (first, count) => new Float32Array((await at(start + first * width, count * width)).buffer),
  };
}

/**
 * Add sounds up to 16-bit WAV bytes. A part is { sound, from, volume } with `from` in samples of a channel.
 * A sound with one channel is as loud in both. A sum over full scale makes the whole mix quieter.
 */
async function mix(parts, { rate, channels, frames }, signal) {
  const sums = new Float64Array(BLOCK * channels);
  const eachBlock = async (use) => {
    for (let start = 0; start < frames; start += BLOCK) {
      throwIfAborted(signal);
      const end = Math.min(frames, start + BLOCK), block = sums.subarray(0, (end - start) * channels).fill(0);
      for (const { sound, from, volume } of parts) {
        const first = Math.max(start, from), last = Math.min(end, from + sound.frames);
        if (first >= last) continue;
        const samples = await sound.read(first - from, last - first);
        for (let i = 0, to = (first - start) * channels; i < samples.length; i += sound.channels) {
          for (let c = 0; c < channels; c++) block[to++] += samples[i + c % sound.channels] * volume;
        }
      }
      use(block, start * channels);
    }
  };
  let peak = 1;
  await eachBlock((block) => { for (const sum of block) if (Math.abs(sum) > peak) peak = Math.abs(sum); });
  const { bytes, samples } = emptyWav(frames, channels, rate);
  await eachBlock((block, at) => { for (let i = 0; i < block.length; i++) samples[at + i] = Math.round(block[i] * 32767 / peak); });
  return bytes;
}

/** Do work with files that decode() opens, and close them. */
async function withSounds(work) {
  const opened = [];
  try { return await work(opened); }
  finally { await Promise.all(opened.map((handle) => handle.close())); }
}

/**
 * Mix sounds into one WAV at 44.1 kHz, all at their own start or one after the other.
 * @param {{ url: any, volume: number, start: number }[]} sounds in port order, `volume` as a factor
 */
export async function mixSounds(sounds, sequence, { fetch, onProgress, signal } = {}) {
  if (!sounds.length) throw new NanoodleError(NO_SOUND, { code: "missing-input" });
  return withTemp((dir) => withSounds(async (opened) => {
    const parts = [];
    let frames = 0;
    for (const [i, { url, volume, start }] of sounds.entries()) {
      onProgress?.(`loading sound ${i + 1}/${sounds.length}…`);
      const file = await writeInput(dir, `sound${i + 1}`, await mediaBytes(url, { fetch, signal }), String(url?.url ?? url));
      let sound;
      try { sound = await decode(file, { rate: MIX_RATE, seconds: LONGEST_MIX + 1 }, opened, signal); }
      catch (e) { throw isFinal(e) ? e : failed("Couldn’t read one of the sounds. Use an MP3 or WAV file.", e); }
      const from = sequence ? frames : Math.round(start * MIX_RATE);
      frames = Math.max(frames, from + sound.frames);
      if (frames > LONGEST_MIX * MIX_RATE) throw failed(MIX_TOO_LONG);
      parts.push({ sound, from, volume });
    }
    onProgress?.("mixing…");
    const channels = Math.max(...parts.map(({ sound }) => sound.channels));
    return bytesToDataUrl(await mix(parts, { rate: MIX_RATE, channels, frames: Math.max(1, frames) }, signal), "audio/wav");
  }));
}

/**
 * A video's own sound and a new one, `seconds` long: the path of a WAV beside the two files.
 * `volumes` are factors. A video without sound gives the new one alone.
 */
export async function mixSoundtrack(video, audio, { seconds, loop, volumes }, dir, signal) {
  if (seconds > LONGEST_MIX) throw failed("This video is longer than 20 minutes. Use a shorter one to keep its own sound.");
  return withSounds(async (opened) => {
    const silent = (e) => /matches no streams/i.test(e.message);
    const parts = [];
    try {
      // The own sound may start late or have holes. Silence fills them, so that it stays with the pictures.
      const own = await decode(video, { rate: VIDEO_RATE, seconds, after: ["aresample=async=1:first_pts=0"] }, opened, signal);
      if (!own.frames) throw failed("the sound track is empty");
      parts.push({ sound: own, from: 0, volume: volumes.video });
    } catch (e) {
      if (isFinal(e)) throw e;
      if (!silent(e)) throw failed("Couldn’t read the video’s own sound. Turn off “keep the video’s own sound”, or use an MP4 file.", e);
    }
    // A repeated MP3 can have holes in its times. Counting samples closes them.
    const added = await decode(audio, { rate: VIDEO_RATE, seconds, before: loop ? ["-stream_loop", "-1"] : [], after: ["asetpts=N/SR/TB"] }, opened, signal).catch((e) => {
      throw !isFinal(e) && silent(e) ? failed("the audio input has no sound in it", e) : e;
    });
    parts.push({ sound: added, from: 0, volume: volumes.audio });
    const frames = Math.max(1, Math.round(seconds * VIDEO_RATE));
    return writeInput(dir, "mix", await mix(parts, { rate: VIDEO_RATE, channels: 2, frames }, signal));
  });
}
