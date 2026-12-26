/**
 * Trim video: a part of a clip as an MP4, small enough for a request or at a chosen size.
 *
 * A paid step after this one finds a job it already paid for by exactly what it sent. So the same part of
 * the same clip has the same bytes in every run: ffmpeg always encodes with the same number of threads, and
 * the file is written here, without a date or the name of a program.
 */
import { soundTrack } from "./audio-mix.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { ffmpeg, h264Args, isFinal, readOutput, seekTo, withTemp, writeInput } from "./ffmpeg.mjs";
import { bytesToDataUrl, mediaBytes } from "./media.mjs";
import { MP4CAT } from "./mp4cat.mjs";
import { jsNumber } from "./values.mjs";
import { endOf, probeClip, readPictures, SLACK } from "./video-ops.mjs";

/** A request holds about 4.4 MB of text, and a file grows by a third in it. This leaves room for pictures and a prompt. */
const SEND_BYTES = 3_000_000;
const SIDES = [1920, 1280, 1024, 854, 640, 480, 360];
export const LONGEST = 10 * 60;
const TOO_LONG = "This part is too long to fit in 3 MB. Choose a shorter length, or another size.";
export const TICKS = 90000; // a second in the result
const ENCODE_MS = 15 * 60_000;

const failed = (message, cause) => new NanoodleError(message, { code: "media-failed", ...(cause ? { cause } : {}) });
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const even = (v) => Math.max(2, 2 * Math.round(v / 2));

/** "send", "keep" or the longest side in pixels. */
function readSize(size) {
  const word = String(size ?? "").trim().toLowerCase() || "send";
  return word === "send" || word === "keep" ? word : jsNumber(word) > 0 ? jsNumber(word) : 1280;
}

/**
 * The size, the most pictures a second and the bits per second of a result.
 * `fps`: pictures a second in the clip. `sound`: the bytes its sound takes. `room`: the bytes there are for "send".
 */
export function trimPlan({ width, height, fps = 30, seconds, size = "send", sound = 0, room = SEND_BYTES }) {
  const fit = (side) => {
    const k = Math.min(1, side / Math.max(width, height));
    return { width: even(width * k), height: even(height * k) };
  };
  const good = (at, rate, share) => clamp(at.width * at.height * rate * share, 2e5, 4e7);
  if (size !== "send") {
    const at = fit(size === "keep" ? 4096 : size);
    return { ...at, most: 60, bitrate: Math.round(good(at, Math.min(60, fps), 0.2)) };
  }
  // The largest picture that still looks right with the bits there are.
  const rate = Math.min(30, fps), bits = (room * 0.92 - sound) * 8 / seconds;
  for (const side of SIDES) {
    const at = fit(side), need = at.width * at.height * rate * (side === SIDES.at(-1) ? 0.03 : 0.07);
    if (bits >= need) return { ...at, most: 30, bitrate: Math.round(Math.min(bits, good(at, rate, 0.5))) };
  }
  throw failed(TOO_LONG);
}

/** Size, pictures, end and rate of a clip, in seconds since the start of the file. */
async function readClip(file, signal) {
  const { duration, frame, ...clip } = await probeClip(file, signal);
  let pictures = [];
  try { ({ pictures } = await readPictures(file, signal)); }
  catch (e) { if (isFinal(e)) throw e; } // more pictures than fit in the answer: go by what the file states
  const end = endOf(pictures) || (pictures.at(-1)?.at ?? 0) + (duration || frame);
  return { ...clip, pictures, end, fps: pictures.length ? pictures.length / (end - pictures[0].at) : 1 / frame };
}

/* ---------- sound ---------- */

/** The bytes a track takes in the file, with its share of the tables. */
const weight = (track) => (track ? track.samples.reduce((sum, s) => sum + s.size + 16, 0) : 0);

/**
 * The AAC packets that are heard between two times, unchanged, or null when they have to be encoded. The
 * track says how far into the first one it begins. `samples` is empty when the sound ends before the part.
 */
export function keptSound(bytes, from, to) {
  const track = soundTrack(bytes);
  if (!track?.codecCfg || track.edit?.complex) return null;
  const box = String.fromCharCode(...track.codecCfg.subarray(4, 8));
  if (box !== "esds") return null;
  const { timescale, stsdRaw } = track;
  if (stsdRaw[32] || stsdRaw[33]) return null; // a QuickTime entry of another version
  const zero = track.edit?.start || 0, first = from * timescale + zero, last = Math.min(to * timescale + zero, track.edit?.end ?? Infinity);
  const samples = [];
  let at = 0, begins = 0;
  for (const [i, s] of track.samples.entries()) {
    // One packet more in front: a decoder needs it to get the next one right.
    if (at + s.dur + (track.samples[i + 1]?.dur ?? 0) > first && at < last) {
      if (!samples.length) begins = at;
      samples.push({ ...s, cts: 0, sync: true });
    }
    at += s.dur;
  }
  if (samples.length && begins > first) return null; // it starts later than the part
  return { kind: "audio", timescale, stsdRaw, samples, start: Math.round(first - begins), bytes };
}

/** The sound between two times as AAC, or null when there is none left. A sound that begins late has silence in front. */
export async function encodedSound(file, from, seconds, bitrate, dir, signal) {
  const out = `${dir}/sound.m4a`;
  await ffmpeg([...seekTo(from), "-t", seconds.toFixed(6), "-i", file, "-map", "0:a:0",
    "-af", `aresample=48000:async=1:first_pts=0,aformat=channel_layouts=${bitrate < 48000 ? "mono" : "mono|stereo"}`,
    "-c:a", "aac", "-b:a", String(bitrate), "-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact", out], { signal, timeoutMs: ENCODE_MS });
  const bytes = await readOutput(out), track = soundTrack(bytes);
  return track && { ...track, start: Math.max(0, track.edit?.start || 0), bytes };
}

/** The sound of the part: its packets as they are, or encoded again when they would take more than `most` bytes. */
async function partOfSound({ bytes, file, clip }, { from, to }, most, dir, signal) {
  if (!clip.audio) return null;
  const kept = keptSound(bytes, from, to);
  if (kept && weight(kept) <= most) return kept.samples.length ? kept : null;
  try {
    return await encodedSound(file, from, to - from, Math.round(clamp(most * 8 / (to - from), 24000, 128000)), dir, signal);
  } catch (e) {
    if (isFinal(e)) throw e;
    if (!kept) throw failed("Couldn’t read this video’s sound. Save it as an MP4 file and try again.", e);
    return kept;
  }
}

/* ---------- pictures ---------- */

/**
 * How the scale filter keeps the colours of a clip, and the filter that names them all in the result: at another height a
 * browser would take it for something else. The scale filter also drops the name of the matrix when it changes a full range.
 */
export function keptColors({ usual, matrix, primaries, transfer }) {
  return {
    scale: `out_range=tv${matrix ? "" : `:in_color_matrix=${usual}:out_color_matrix=${usual}`}`,
    label: `setparams=colorspace=${matrix ?? usual}${primaries ? "" : `:color_primaries=${usual}`}${transfer ? "" : `:color_trc=${usual}`}`,
  };
}

/**
 * Pictures as H.264 in an MP4 track of their own, at most 60 from one that can be shown by itself to the next.
 * `given`: the inputs, filters and maps for ffmpeg. `rate`: as for h264Args.
 */
export async function encodeFilm(given, rate, threads, dir, { signal, timeoutMs = ENCODE_MS }) {
  const out = `${dir}/pictures.mp4`, encoder = await h264Args(rate, { signal });
  await ffmpeg([...given, "-fps_mode", "passthrough", "-enc_time_base", `1/${TICKS}`, ...encoder, "-g", "60", "-threads", threads,
    // The messages (SEI) in the stream hold the name and the settings of libx264.
    "-bsf:v", "filter_units=remove_types=6", "-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact",
    "-video_track_timescale", String(TICKS), out], { signal, timeoutMs });
  const bytes = await readOutput(out);
  let track;
  try { [track] = MP4CAT.parseMp4(bytes).tracks; }
  catch (e) { throw failed("Couldn’t read this video.", e); }
  if (!track?.samples.length) throw failed("Couldn’t read this video.");
  track.stsdRaw.fill(0, 66, 98); // the name of the encoder
  return { ...track, start: track.edit?.start || 0, bytes };
}

/** The pictures of the part as H.264 in an MP4 track of their own. */
async function encodePictures({ file, clip }, { from, to }, { width, height, most, bitrate }, send, dir, signal) {
  const seconds = to - from;
  // The picture that is on screen at the start is the first one, also when it began earlier.
  const shown = (clip.pictures.findLast((p) => p.at <= from + 0.001) ?? clip.pictures[0])?.at ?? from;
  if (Math.max(shown, from) >= to - 0.001) throw failed("There is no picture in this part of the video. Choose another start or a longer part.");
  const seek = Math.max(0, shown - SLACK), begins = Math.max(0, from - seek).toFixed(6);
  // At 60 pictures a second, times in whole milliseconds are 16 or 17 ms apart.
  const apart = (0.97 / most - SLACK).toFixed(6);
  // Under a limit, libx264 with several threads gives other bytes every time. What fits in a request is soon done with one.
  const [preset, threads] = send ? ["medium", "1"] : ["veryfast", "4"];
  const { scale, label } = keptColors(clip.colors);
  const track = await encodeFilm(["-ss", seek.toFixed(6), "-t", (to - 0.001 - seek).toFixed(6), "-i", file, "-map", "0:V:0",
    "-vf", `select=isnan(prev_selected_t)+gte(t-max(prev_selected_t\\,${begins})\\,${apart}),scale=${width}:${height}:${scale},setsar=1,format=yuv420p,${label}`,
  ], { preset, bitrate, fps: Math.min(most, clip.fps), ...(send ? { seconds } : {}) }, threads, dir, { signal });
  const { samples } = track, last = samples.at(-1);
  // The first picture counts from the start of the part, and the last one stays until its end.
  samples[0].dur = Math.max(1, samples[0].dur - Math.round((from - shown) * TICKS));
  last.dur = Math.max(TICKS / 1000, Math.round(seconds * TICKS) - samples.reduce((sum, s) => sum + s.dur, -last.dur));
  return track;
}

/** Write tracks whose packets lie in files of their own into one MP4. */
export function writeMp4(tracks) {
  return MP4CAT.writer.writeMp4(tracks.map((t) => t.bytes),
    tracks.map((t, i) => ({ ...t, samples: t.samples.map((s) => ({ ...s, bufIdx: i })) })), true);
}

/* ---------- the step ---------- */

/**
 * Seconds [start, start + length) of a clip as an MP4 data: URL. No length, or 0, means up to the end.
 * An MP4 of which nothing is cut and that already fits comes back as it was given.
 * @param {{ start?: any, length?: any, size?: any }} asked size: "send", "keep" or the longest side in pixels
 */
export async function trimVideo(url, { start, length, size: asked } = {}, { fetch, onProgress, signal } = {}) {
  throwIfAborted(signal);
  const address = String(url?.url ?? url), size = readSize(asked), send = size === "send";
  const bytes = await mediaBytes(url, { fetch, signal, noPage: true });
  return withTemp(async (dir) => {
    const file = await writeInput(dir, "video", bytes, address);
    onProgress?.("reading the video…");
    const clip = await readClip(file, signal), source = { bytes, file, clip };
    const from = Math.max(0, jsNumber(start) ?? 0), wanted = jsNumber(length) ?? 0;
    if (from >= clip.end - 0.01) throw failed("The start is after the end of this video.");
    const to = wanted > 0 ? Math.min(clip.end, from + wanted) : clip.end, seconds = to - from, part = { from, to };
    const uncut = from < 0.01 && to > clip.end - 0.01;
    const fits = size === "keep" || (send ? bytes.length <= SEND_BYTES : Math.max(clip.width, clip.height) <= size);
    if (uncut && fits && MP4CAT.isMp4(bytes)) return address;
    if (seconds > LONGEST) throw failed("The result would be longer than 10 minutes. Choose a shorter length.");

    const sound = await partOfSound(source, part, send ? SEND_BYTES / 4 : Infinity, dir, signal);
    for (let room = SEND_BYTES, tries = 1; ; tries++) {
      const plan = trimPlan({ ...clip, seconds, size, sound: weight(sound), room });
      onProgress?.(`trimming to ${plan.width}×${plan.height}…`);
      const pictures = await encodePictures(source, part, plan, send, dir, signal);
      const out = writeMp4(sound ? [pictures, sound] : [pictures]);
      if (!send || out.length <= SEND_BYTES) return bytesToDataUrl(out, "video/mp4");
      if (tries > 3) throw failed(TOO_LONG);
      room *= 0.92 * SEND_BYTES / out.length;
    }
  });
}
