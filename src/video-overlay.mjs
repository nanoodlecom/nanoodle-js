/**
 * Overlay video: one video over another, as an MP4 that is as long and as large as the one below.
 *
 * Which picture of each video shows when is worked out here, with exact times. ffmpeg only follows: it gets a clock,
 * which is a tiny film with one picture for each picture of the result, and lays on that what shows at its time.
 * The same videos and settings give the same bytes in every run, as with Trim video.
 */
import { mixVideoSounds } from "./audio-mix.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { isFinal, withTemp, writeInput, writeList } from "./ffmpeg.mjs";
import { bytesToDataUrl, dataUrlBytes, mediaBytes } from "./media.mjs";
import { MP4CAT } from "./mp4cat.mjs";
import { statedSeconds } from "./sound-length.mjs";
import { jsNumber } from "./values.mjs";
import { endOf, isWebm, noClearReader, probeClip, readPictures, SLACK, SQUARE } from "./video-ops.mjs";
import { encodedSound, encodeFilm, keptColors, keptSound, LONGEST, TICKS, trimPlan, writeMp4 } from "./video-trim.mjs";

export const NO_LOWER = "Connect the video below.";
export const NO_UPPER = "Connect the video on top.";
const UNREAD = "Couldn’t read one of the videos. Use an MP4 file.";
const TOO_LONG = "Each video can be 10 minutes long at most. Shorten it with a Trim video step.";
const TOO_LATE = "The video on top starts after the other one has ended. Set an earlier start.";
const ENCODE_MS = 60 * 60_000;
/** ffmpeg rounds the times of a WebM to a thousandth of a second. A time this far from where a picture begins is sure to find the right one. */
const SURE = 1e-3;

const failed = (message, cause) => new NanoodleError(message, { code: "media-failed", ...(cause ? { cause } : {}) });
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const micros = (seconds) => Math.round(seconds * 1e6);

/* ---------- what goes where, and when ---------- */

/** When the upper video appears, in seconds. */
export const overlayStart = (start) => Math.max(0, jsNumber(start) ?? 0);

/** Refuse a start that is sure to be too late: the lower video, when the graph holds the file, says itself how long it is. */
export function checkOverlayStart(start, below) {
  const from = overlayStart(start);
  if (from && below && from >= (statedSeconds(dataUrlBytes(below).bytes) ?? Infinity)) throw failed(TOO_LATE);
}

/**
 * Where the upper video goes on the lower one, in pixels: { x, y, w, h }. `scale` is its width in percent of the frame, so
 * a tall one may reach over the edge. `place` names one of nine spots. `x` and `y` take its place: 0 is the left or top
 * edge, 50 the middle, 100 the other edge.
 */
export function overlayPlan(below, top, { place, x, y, scale, fitInside } = {}) {
  const spot = String(place || "bottom right");
  // Multiply before dividing as in the editor. 45 × (70 / 100) falls just short of 31.5.
  const percent = (value, low, high) => clamp(jsNumber(value) ?? (low.test(spot) ? 0 : high.test(spot) ? 100 : 50), 0, 100);
  let w = Math.max(1, Math.round(below.width * clamp(jsNumber(scale) ?? 30, 1, 400) / 100)), h = Math.max(1, Math.round(w * top.height / top.width));
  if (/^(true|1)$/i.test(String(fitInside)) && (w > below.width || h > below.height)) {
    const k = Math.min(below.width / top.width, below.height / top.height);
    w = Math.max(1, Math.round(top.width * k));
    h = Math.max(1, Math.round(top.height * k));
  }
  return { x: Math.round((below.width - w) * percent(x, /left/, /right/) / 100), y: Math.round((below.height - h) * percent(y, /top/, /bottom/) / 100), w, h };
}

/** Which moment of the upper video shows at a time of the lower one, or null when it is not there. After its end the last picture stays. */
export function overlayMoment(time, { start, ending, seconds }) {
  const at = time - start;
  return at < 0 || (at >= seconds && ending === "leave") ? null : at < seconds ? at : ending === "loop" ? at % seconds : seconds;
}

/**
 * From when to when each picture of the result shows: one for every picture of the lower video, which begin at `starts`,
 * and more in between when `rate`, the higher rate of the two, asks for them.
 */
export function overlayTimes(starts, seconds, rate) {
  const at = [0, ...new Set(starts.filter((t) => t > 1e-4 && t < seconds - 1e-4))].sort((a, b) => a - b);
  return at.flatMap((from, i) => {
    const long = (at[i + 1] ?? seconds) - from, parts = Math.max(1, Math.round(long * rate));
    return Array.from({ length: parts }, (_, k) => [from + long * k / parts, from + long * (k + 1) / parts]);
  });
}

/** The number of the last time that is not after `time`, or 0. */
function lastUntil(times, time) {
  let low = 0, high = times.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (times[middle] <= time) low = middle; else high = middle - 1;
  }
  return low;
}

/**
 * The pictures of the result: [{ from, clock, on }], with the time `clock` at which ffmpeg finds the two that show,
 * and whether the upper one is `on`. No more than 60 a second.
 */
function schedule(low, high, when) {
  const parts = [], begins = high.starts.map((t) => micros(t) / 1e6);
  for (const [from, to] of overlayTimes(low.starts, low.seconds, Math.min(60, Math.max(low.fps, high.fps)))) {
    if (parts.length && from - parts.at(-1).from < 0.97 / 60 - SLACK) continue;
    // The middle: a start that is off by a thousandth of a second, as in a WebM, picks no other picture.
    const middle = (from + to) / 2, moment = overlayMoment(middle, when);
    if (moment == null) { parts.push({ from, clock: middle, on: false }); continue; }
    const passes = when.ending === "loop" ? Math.round((middle - when.start - moment) / high.seconds) : 0;
    const base = when.start + passes * micros(high.seconds) / 1e6, i = lastUntil(begins, moment);
    const first = base + (i ? begins[i] : 0) + SURE, last = i + 1 < begins.length ? base + begins[i + 1] - SURE : when.ending === "loop" ? base + high.seconds - SURE : Infinity;
    parts.push({ from, clock: Math.min(last, Math.max(first, middle)), on: true });
  }
  return parts;
}

/* ---------- reading ---------- */

/** When the pictures of an MP4 show and how long they last by its own table, which is exact, or null for another file. */
function tableOf(bytes) {
  let film;
  try { film = MP4CAT.isMp4(bytes) && MP4CAT.parseMp4(bytes).tracks.find((t) => t.kind === "video"); } catch { /* ffprobe may know more */ }
  if (!film || film.edit?.complex) return null;
  const { samples, timescale, edit } = film, zero = edit ? edit.start : samples[0].cts;
  let at = 0;
  const starts = samples.map((s) => { const t = (at + s.cts - zero) / timescale; at += s.dur; return t; });
  const total = at / timescale;
  return { starts, seconds: Math.min(total, edit ? (edit.end - edit.start) / timescale : Infinity), fps: samples.length / total };
}

/**
 * The same for any other file. A WebM counts from its first picture and ends one average step after its last one. What
 * it states itself counts only when that is over a step more: a sound can go on for a moment, and then a loop would drift.
 */
function timesOf({ start, pictures }, clip, webm) {
  if (!pictures.length) { // no picture has a time
    const count = Math.ceil(clip.duration / clip.frame);
    if (!(count > 0)) throw failed(UNREAD);
    return { starts: Array.from({ length: count }, (_, i) => i * clip.frame), seconds: clip.duration, fps: 1 / clip.frame };
  }
  const first = pictures[0].at, last = pictures.at(-1).at, step = pictures.length > 1 ? (last - first) / (pictures.length - 1) : clip.frame;
  if (webm) {
    const end = last - first + step, stated = clip.duration - start - first;
    return { starts: pictures.map((p) => p.at - first), seconds: stated > end + step ? stated : end, fps: 1 / step };
  }
  const end = endOf(pictures) || last + step;
  return { starts: pictures.map((p) => p.at), seconds: end, fps: pictures.length / (end - first) };
}

/** One of the two videos: its file and size, when its pictures begin and it ends, in seconds, its rate, and how `late` its sound begins. */
async function openFilm(dir, name, url, io) {
  const bytes = await mediaBytes(url, { ...io, noPage: true }), file = await writeInput(dir, name, bytes, String(url?.url ?? url));
  const orUnread = (work) => work.catch((e) => { throw isFinal(e) ? e : failed(UNREAD, e); });
  const clip = await orUnread(probeClip(file, io.signal));
  if (clip.duration > 2 * LONGEST) throw failed(TOO_LONG); // the list of its pictures could be too much to read
  const times = tableOf(bytes) ?? timesOf(await orUnread(readPictures(file, io.signal)), clip, isWebm(bytes));
  const starts = times.starts.sort((a, b) => a - b).filter((t) => t > -1e-4 && t < times.seconds - 1e-3);
  if (!starts.length) throw failed(UNREAD);
  const late = Math.max(0, clip.soundBegins - (isWebm(bytes) ? clip.begins : 0));
  return { bytes, file, clip, width: clip.width, height: clip.height, ...times, starts, late };
}

/* ---------- pictures ---------- */

/** An MP4 whose pictures, all the same black one, begin at these times after the first. */
function clockFile(parts) {
  const { box, fullbox, u16, u32, writeMp4: write } = MP4CAT.writer, side = 2, black = new Uint8Array(side * side * 3);
  const entry = box("raw ", new Uint8Array(6), u16(1), new Uint8Array(16), u16(side), u16(side), u32(0x480000), u32(0x480000), u32(0), u16(1), new Uint8Array(32), u16(24), u16(0xffff));
  const samples = parts.map(({ clock }, i) => ({ bufIdx: 0, offset: 0, size: black.length, dur: i + 1 < parts.length ? micros(parts[i + 1].clock) - micros(clock) : 1, cts: 0, sync: true }));
  return write([black], [{ kind: "video", width: side, height: side, timescale: 1e6, stsdRaw: fullbox("stsd", 0, 0, u32(1), entry), samples }]);
}

/**
 * What of the upper picture lies in the frame, along one side: `cut` of its own pixels from `from`, with a few more for
 * the scaler, and the place and size that they take. A picture four times as wide as the frame would take too much memory.
 */
function inFrame(at, size, own, frame) {
  const k = size / own, from = at < 0 ? Math.max(0, 2 * Math.floor(-at / k / 2) - 4) : 0;
  const to = at + size > frame ? Math.min(own, 2 * Math.ceil((frame - at) / k / 2) + 4) : own;
  return { from, cut: to - from, at: at + Math.round(from * k), size: Math.max(1, Math.round((to - from) * k)) };
}

/** The name that the scale filter has for a matrix. */
const matrixName = (matrix) => (/2020/.test(matrix) ? "bt2020" : ["bt709", "fcc", "smpte240m"].includes(matrix) ? matrix : "smpte170m");

/** The pictures of the result as H.264. */
async function layOver(dir, low, high, how, when, { onProgress, signal }) {
  const parts = schedule(low, high, when), shown = parts.filter((p) => p.on);
  const { width, height, bitrate } = trimPlan({ ...low, fps: Math.max(low.fps, high.fps), size: "keep" }), at = overlayPlan({ width, height }, high, how);
  onProgress?.(`putting the videos together: ${parts.length} pictures of ${width}×${height}…`);
  const clock = await writeInput(dir, "clock", clockFile(parts)), first = micros(parts[0].clock);

  // Every pass of a video that starts again begins at its exact time.
  const passes = when.ending === "loop" ? Math.ceil((low.seconds - when.start) / high.seconds) : 1;
  const again = passes > 1 && await writeList(dir, Array(passes).fill({ file: high.file, seconds: high.seconds }));
  const input = ({ clip, file }, list) => [...clip.clear ?? [], ...(list ? ["-f", "concat", "-i", list] : ["-i", file])];

  // The first picture counts from the start, also when it comes a moment later.
  const onTime = ({ starts }, start) => `settb=1/1000000,setpts=${micros(start)}+if(N\\,PTS-STARTPTS+${micros(starts[0])})`;
  const { scale, label } = keptColors(low.clip.colors), { colors } = high.clip;
  const recolor = `in_color_matrix=${matrixName(colors.matrix ?? colors.usual)}:out_color_matrix=${matrixName(low.clip.colors.matrix ?? low.clip.colors.usual)}:out_range=tv`;
  const across = inFrame(at.x, at.w, high.width, width), down = inFrame(at.y, at.h, high.height, height);
  const crop = across.cut < high.width || down.cut < high.height ? `crop=${across.cut}:${down.cut}:${across.from}:${down.from}:exact=1,` : "";
  // The colours in clear parts must not bleed over the edge when the picture is scaled, so they are multiplied by the opacity meanwhile.
  const { clear } = high.clip;
  // Out of the frame, at W, it is not drawn. One that starts within the last picture never shows.
  const edge = (part, by) => ((micros(part.clock) - first) / 1e6 + by).toFixed(6);
  const left = shown.length ? `if(between(t\\,${edge(shown[0], -SURE)}\\,${edge(shown.at(-1), SURE)})\\,${across.at}\\,W)` : "W";
  const graph = [
    `[0:V:0]scale=${width}:${height}:flags=neighbor,format=yuv420p,settb=1/1000000[clock]`,
    `[1:V:0]${onTime(low, -first / 1e6)},scale=${width}:${height}:${scale}[low]`,
    `[2:V:0]${onTime(high, when.start - first / 1e6)},${clear ? `scale=${recolor},format=yuva444p,premultiply=inplace=1,` : ""}${SQUARE},${crop}` +
      `scale=${across.size}:${down.size}${clear ? ",unpremultiply=inplace=1" : `:${recolor},format=yuva444p`}[high]`,
    "[clock][low]overlay=format=yuv420,format=yuv444p[both]",
    `[both][high]overlay=x=${left}:y=${down.at}:format=yuv444,setsar=1,format=yuv420p,${label}[out]`,
  ];
  const track = await encodeFilm(["-i", clock, ...input(low), ...input(high, again), "-filter_complex", graph.join(";"), "-map", "[out]", "-frames:v", String(parts.length)],
    { preset: "veryfast", bitrate, fps: parts.length / low.seconds }, "4", dir, { signal, timeoutMs: ENCODE_MS });
  if (track.samples.length !== parts.length) throw failed(UNREAD);
  const begins = [...parts.map((p) => p.from), low.seconds].map((t) => Math.round(t * TICKS));
  for (const [i, s] of track.samples.entries()) s.dur = Math.max(1, begins[i + 1] - begins[i]);
  return track;
}

/* ---------- the step ---------- */

/** The sound of the lower video as it is, or the upper one or both written again. The upper one is heard while it shows. */
async function soundOf(dir, low, high, sound, { start, ending }, signal) {
  const heard = /^(?:top|both)$/.test(sound) && high.clip.audio && high.late < high.seconds, parts = [];
  if (sound !== "top" && low.clip.audio) {
    const kept = !heard && keptSound(low.bytes, 0, low.seconds);
    if (kept) return kept.samples.length ? kept : null;
    parts.push({ ...low, starts: [0] });
  }
  if (heard) parts.push({ ...high, starts: Array.from({ length: ending === "loop" ? Math.ceil((low.seconds - start) / high.seconds) : 1 }, (_, i) => start + i * high.seconds) });
  return parts.length ? encodedSound(await mixVideoSounds(parts, low.seconds, dir, signal), 0, low.seconds, 128000, dir, signal) : null;
}

/**
 * One video over another, as an MP4 data: URL.
 * @param {{ place?: any, x?: any, y?: any, scale?: any, fitInside?: any, start?: any, ending?: any, sound?: any }} how
 *   ending: "stay", "loop" or "leave". sound: "below", "top" or "both"
 */
export async function overlayVideo(below, top, how = {}, { fetch, onProgress, signal } = {}) {
  throwIfAborted(signal);
  return withTemp(async (dir) => {
    onProgress?.("reading the videos…");
    const low = await openFilm(dir, "below", below, { fetch, signal }), high = await openFilm(dir, "top", top, { fetch, signal });
    if (low.seconds > LONGEST || high.seconds > LONGEST) throw failed(TOO_LONG);
    const when = { start: overlayStart(how.start), ending: String(how.ending || "stay"), seconds: high.seconds };
    if (when.start >= low.seconds - 0.01) throw failed(TOO_LATE);
    const heard = await soundOf(dir, low, high, String(how.sound || "below"), when, signal);
    let pictures;
    try { pictures = await layOver(dir, low, high, how, when, { onProgress, signal }); }
    catch (e) { throw noClearReader(e) ?? e; }
    return bytesToDataUrl(writeMp4(heard ? [pictures, heard] : [pictures]), "video/mp4");
  });
}
