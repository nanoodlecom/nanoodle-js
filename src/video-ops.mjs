/**
 * Video: taking frames out, joining clips, replacing the sound, and the depth-shift loop. Matching
 * MP4 files are joined here; everything else needs ffmpeg.
 */
import { mixSoundtrack } from "./audio-mix.mjs";
import { breather, throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { ffmpeg, ffprobe, h264Args, isFinal, isMissingAudioStream, readOutput, withTemp, writeInput } from "./ffmpeg.mjs";
import { CLIP_PORT_RE, MAX_FRAMES, VID_PORT_RE, portIdx } from "./graph.mjs";
import { decodePng, encodePngRgba, loadPixels, seeThrough, WITH_ALPHA } from "./image-ops.mjs";
import { bytesToDataUrl, mediaBytes } from "./media.mjs";
import { MP4CAT } from "./mp4cat.mjs";
import { jsNumber, wholeNumber } from "./values.mjs";

const JPEG = "image/jpeg", PNG = "image/png", MP4 = "video/mp4";
const failed = (message) => new NanoodleError(message, { code: "media-failed" });
const badSetting = (message) => new NanoodleError(message, { code: "invalid-setting" });
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));

const linkOf = (value) => String(value?.url ?? value);
const inputFile = async (dir, name, url, io) => writeInput(dir, name, await mediaBytes(url, { ...io, noPage: true }), linkOf(url));
const outputUrl = async (file, mime) => bytesToDataUrl(await readOutput(file), mime);

/* ---------- reading a clip ---------- */

/** Half a millisecond. Times in files are rounded, in WebM to whole milliseconds. */
export const SLACK = 0.0005;

/** Filter that makes the pixels square, as a browser shows them: the shorter side grows. */
export const SQUARE = "scale=round(iw*max(sar\\,1)):round(ih/min(sar\\,1)),setsar=1";

/**
 * What a file says about its picture: the size it is shown at, how many seconds it lasts (NaN when it
 * does not say) and how far apart the pictures are. `even`: they are all that far apart, for sure.
 * `begins`: seconds from the start of the file to the first picture. `colors`: how they are stored, null for
 * what the file does not name. A browser then takes it as `usual`, which goes by the height it is stored with, but not for VP9.
 * `soundBegins`: the same for its first sound, NaN without one.
 * `mono`: whether its first sound has one channel.
 * `clear`: null when no part of a picture can be see-through, else what ffmpeg needs before the file to read those parts.
 */
export async function probeClip(file, signal) {
  const { streams = [], format } = await ffprobe(["-show_entries",
    "stream=codec_type,codec_name,pix_fmt,width,height,sample_aspect_ratio,color_space,color_primaries,color_transfer,start_time,duration,avg_frame_rate,r_frame_rate,channels:stream_disposition=attached_pic:" +
    "stream_tags:stream_side_data_list:format=start_time,duration", // before 5.1 "stream_side_data=rotation" is an error
  ], file, { signal });
  const v = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic), sound = streams.find((s) => s.codec_type === "audio");
  if (!v?.width || !v.height) throw failed("clip has no video track");
  const [across, down] = String(v.sample_aspect_ratio).split(":").map(Number);
  const shape = across > 0 && down > 0 ? across / down : 1;
  const size = [Math.round(v.width * Math.max(shape, 1)), Math.round(v.height / Math.min(shape, 1))];
  if (v.side_data_list?.some((s) => Math.abs(s.rotation) % 180 === 90)) size.reverse();
  const [n, d] = String(v.avg_frame_rate).split("/").map(Number);
  // The readers that ffmpeg takes for VP8 and VP9 leave the see-through parts out.
  const says = Object.entries(v.tags ?? {}).some(([name, value]) => /^alpha_mode$/i.test(name) && value === "1");
  const reader = says && { vp8: "libvpx", vp9: "libvpx-vp9" }[v.codec_name];
  const named = (value) => (/^(unknown|reserved|gbr)?$/.test(value ?? "") ? null : value);
  return {
    width: size[0], height: size[1],
    duration: Number(v.duration) || Number(format?.duration),
    presentation: Number(format?.duration) || 0,
    frame: n > 0 && d > 0 ? d / n : 1 / 30,
    // Matroska can state one rate for uneven pictures. It never states the length of a stream.
    even: v.duration > 0 && v.avg_frame_rate === v.r_frame_rate,
    begins: Number(v.start_time) - Number(format?.start_time) || 0,
    soundBegins: Number(sound?.start_time) - Number(format?.start_time),
    clear: reader ? ["-c:v", reader] : WITH_ALPHA.test(v.pix_fmt) ? [] : null,
    colors: {
      usual: v.height < 720 || v.codec_name === "vp9" ? "smpte170m" : "bt709",
      matrix: named(v.color_space), primaries: named(v.color_primaries), transfer: named(v.color_transfer),
    },
    audio: !!sound, mono: sound?.channels === 1,
  };
}

/**
 * When each picture appears and how long it stays, in seconds from the start of the file, in order.
 * `start` is where the file's own clock starts. Nothing is decoded. There are no pictures in the answer
 * when one of them has no time, as in AVI files with B-frames.
 */
export async function readPictures(file, signal) {
  const { packets = [], format } = await ffprobe(["-select_streams", "V:0",
    "-show_entries", "packet=pts_time,duration_time,flags:format=start_time"], file, { signal });
  const start = parseFloat(format?.start_time) || 0;
  const pictures = packets.filter((p) => !p.flags?.includes("D")) // left out by the file's edit list
    .map((p) => ({ at: parseFloat(p.pts_time) - start, length: parseFloat(p.duration_time) }));
  return { start, pictures: pictures.every((p) => Number.isFinite(p.at)) ? pictures.sort((a, b) => a.at - b.at) : [] };
}

/**
 * When the last of these pictures ends, or NaN when that is not known. A stated length of 1 ms is only
 * the tick of a recording's clock. Without a real one the last picture stays as long as the one before.
 */
export function endOf(pictures) {
  const last = pictures.at(-1);
  return last?.at + (last?.length > 0.001 ? last.length : last?.at - pictures.at(-2)?.at);
}

/* ---------- vframes ---------- */

const DEFAULT_GAP = 0.5;
/** Up to this many frames, jumping to each one is cheaper than reading the whole clip. */
const SEEK_FRAMES = 2;
const NO_FRAMES = "No video frames in the requested range";
/** Characters that pictures with see-through parts can take together. */
const MOST_CLEAR = 64 * 1024 * 1024;

/** What a frame step asks for, checked. stride, start and end are undefined when not set. */
export function frameRequest({ count, gap, dir, stride, startSec, endSec } = {}) {
  const seconds = (value, name) => {
    if (value == null || String(value).trim() === "") return undefined;
    const n = jsNumber(value);
    if (n == null || n < 0) throw badSetting(`${name} must be a non-negative time in seconds`);
    return n;
  };
  const start = seconds(startSec, "startSec"), end = seconds(endSec, "endSec");
  let step;
  if (stride != null && String(stride).trim() !== "") {
    step = jsNumber(stride);
    if (!Number.isSafeInteger(step) || step < 1) throw badSetting("stride must be a positive integer");
  }
  if (end !== undefined && end < (start ?? 0)) throw badSetting("endSec must be at or after startSec");
  return {
    count: clamp(wholeNumber(count, 1), 1, MAX_FRAMES),
    gap: Math.max(0, jsNumber(gap) ?? DEFAULT_GAP),
    fromEnd: (dir || "end") === "end",
    stride: step, start, end,
  };
}

/**
 * Every picture of a clip in display order as { ticks, time }: its timestamp, and seconds since the
 * first picture. `tick` is the length of one tick in seconds.
 */
async function readFrameTimes(file, signal) {
  const { streams, frames = [] } = await ffprobe(["-select_streams", "V:0", "-show_frames",
    "-show_entries", "stream=time_base:frame=best_effort_timestamp"], file, { signal });
  const [units, scale] = String(streams?.[0]?.time_base || "").split("/").map(Number);
  const origin = frames[0]?.best_effort_timestamp;
  if (!(units > 0 && scale > 0) || !Number.isSafeInteger(origin)) throw failed("video has no readable frame timestamps");
  let previous = origin;
  const times = frames.map(({ best_effort_timestamp: ticks }) => {
    if (!Number.isSafeInteger(ticks) || ticks < previous) throw failed("video frame timestamps are missing or out of order");
    previous = ticks;
    return { ticks, time: (ticks - origin) * units / scale };
  });
  return { frames: times, tick: units / scale };
}

/** Frame numbers for a request with a range or a stride: real times decide, whatever the frame rate. */
function framesInRange(frames, { count, stride, gap, start = 0, end = Infinity, fromEnd }) {
  const inside = frames.map(({ time }, index) => ({ index, time })).filter(({ time }) => time + 1e-9 >= start && time <= end + 1e-9);
  if (!inside.length) throw failed(NO_FRAMES);
  if (fromEnd) inside.reverse();
  const picked = [];
  let last;
  for (const [offset, { index, time }] of inside.entries()) {
    if (stride ? offset % stride !== 0 : last !== undefined && Math.abs(time - last) + 1e-9 < gap) continue;
    picked.push(index);
    last = time;
    if (picked.length === count) break;
  }
  return picked;
}

export const isWebm = (bytes) => bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;

/**
 * Frame numbers for a time range of a WebM: the picture on screen at each time. A browser gets no list of the pictures in
 * such a file, so the page cannot count them, and this step gives the same ones.
 */
async function framesOnScreen(file, { frames, tick }, { count, gap, start = 0, end = Infinity, fromEnd }, signal) {
  const { start: clock, pictures } = await readPictures(file, signal), { duration } = await probeClip(file, signal);
  const length = duration || endOf(pictures);
  if (!(length > 0)) throw failed("video has no readable duration");
  const last = Math.min(length - 0.001, end), picked = []; // inside the last picture
  if (start > last) throw failed(NO_FRAMES);
  const starts = frames.map(({ ticks }) => ticks * tick - clock - SLACK);
  for (let i = 0; i < count; i++) {
    const time = fromEnd ? last - i * gap : start + i * gap;
    if (time < start - 1e-9 || time > last + 1e-9) break;
    picked.push(Math.max(0, starts.findLastIndex((at) => at <= time)));
  }
  return picked;
}

/**
 * Where to jump to for a request without a range, in port order. Going forward ffmpeg takes the first
 * picture at or after each time. Going back it is the picture that is on screen at that time.
 */
async function seekTimes(file, { count, gap, fromEnd }, signal) {
  const { start, pictures } = await readPictures(file, signal);
  const starts = pictures.map((p) => p.at - SLACK);
  const last = starts.at(-1) ?? await lastByLength(file, signal);
  const times = Array.from({ length: count }, (_, i) => (fromEnd
    ? starts.findLast((at) => at <= last - i * gap + SLACK) ?? starts[0] ?? last - i * gap
    : Math.min(i * gap, last)));
  return { start, times: times.map((time) => Math.max(0, time)) };
}

/** Just before the last picture, for a file that gives no times: a full picture before the end, and a little more. */
async function lastByLength(file, signal) {
  const { duration, frame } = await probeClip(file, signal);
  if (!(duration > 0)) throw failed("video has no readable duration");
  return duration - 1.5 * frame;
}

/** The number of the first picture at or after a time, or of the last one. */
function frameAt(frames, tick, time) {
  const wanted = Math.round(time / tick);
  let low = 0, high = frames.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (frames[middle].ticks < wanted) low = middle + 1; else high = middle;
  }
  return low;
}

const AS_JPEG = ["-pix_fmt", "yuvj420p", "-q:v", "2"];

/** The error to give when ffmpeg failed because it lacks the reader for see-through parts that probeClip names, else null. */
export function noClearReader(e) {
  const [, reader] = /unknown decoder '([^']+)'/i.exec(e.message) ?? [];
  return reader ? new NanoodleError(`this ffmpeg cannot read the see-through parts of the clip. Install an ffmpeg build with ${reader}.`, { code: "missing-tool", cause: e }) : null;
}

/** Save pictures by their number in one pass over the clip. A number may come up more than once. */
async function saveFrames({ file, clip, count }, dir, numbers, { onProgress, signal }) {
  const wanted = [...new Set(numbers)].sort((a, b) => a - b), { clear, colors } = clip;
  onProgress?.(`extracting ${numbers.length} frames…`);
  const save = (name, square, as) => ffmpeg([...clear ?? [], "-i", file, "-map", "0:V:0", "-vf", `select='${wanted.map((n) => `eq(n,${n})`).join("+")}',${square}`,
    "-fps_mode", "passthrough", "-frames:v", String(wanted.length), ...as, "-start_number", "0", `${dir}/${name}`], { signal });
  let urls;
  if (clear) {
    // A PNG holds red, green and blue, and ffmpeg would count every unnamed matrix as that of a small clip.
    await save("frame-%d.png", colors.matrix ? SQUARE : SQUARE.replace(",setsar", `:in_color_matrix=${colors.usual},setsar`), ["-pix_fmt", "rgba"])
      .catch((e) => { throw noClearReader(e) ?? e; });
    urls = await clearStills(wanted.map((_, i) => `${dir}/frame-${i}.png`), MOST_CLEAR / count, signal);
  } else {
    await save("frame-%d.jpg", SQUARE, AS_JPEG);
    urls = await Promise.all(wanted.map((_, i) => outputUrl(`${dir}/frame-${i}.jpg`, JPEG)));
  }
  return numbers.map((n) => urls[wanted.indexOf(n)]);
}

/**
 * The PNG files of a clip that can have see-through parts, as data: URLs. A JPEG would paint those parts, so only a picture
 * without any becomes one. One that takes more than its `share` of the room becomes a WebP.
 */
async function clearStills(files, share, signal) {
  const urls = [];
  let size = 0;
  for (const file of files) {
    const bytes = await readOutput(file), png = bytesToDataUrl(bytes, PNG), isClear = seeThrough(await decodePng(bytes, false, breather(signal)));
    const as = async (kind, args) => {
      await ffmpeg(["-i", file, ...args, `${file}.${kind}`], { signal });
      return outputUrl(`${file}.${kind}`, `image/${kind}`);
    };
    if (!isClear) urls.push(await as("jpeg", AS_JPEG));
    else if (png.length <= share) urls.push(png);
    else urls.push(await as("webp", ["-c:v", "libwebp", "-quality", "90"]).catch((e) => { if (isFinal(e)) throw e; return png; })); // not every ffmpeg writes WebP
    size += urls.at(-1).length;
    if (size > MOST_CLEAR && urls.some((url) => !url.startsWith("data:image/jpeg"))) {
      throw failed("These frames are larger than 64 MB together. Take fewer frames or use a smaller video.");
    }
  }
  return urls;
}

/** Jump to one time and save the picture there: its data: URL, or null when nothing is left to show. */
async function grabFrame(file, dir, time, signal) {
  const out = `${dir}/grab.jpg`;
  const grab = (t) => ffmpeg(["-ss", String(t), "-i", file, "-map", "0:V:0", "-vf", SQUARE,
    // FFmpeg 8 needs an explicit JPEG format when a late seek has no picture to take one from.
    "-frames:v", "1", ...AS_JPEG, out], { signal });
  try {
    await grab(time);
  } catch (e) {
    if (isFinal(e) || time <= 0) throw e;
    // The last pictures of a damaged file cannot be decoded: step back once before giving up.
    await grab(Math.max(0, time - 0.5));
  }
  const bytes = await readOutput(out).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  return bytes?.length ? bytesToDataUrl(bytes, JPEG) : null;
}

/** Take pictures out of a video: { frame1, frame2, … } as data: URLs. They are JPEG, but not where a picture has see-through parts. */
export async function extractVideoFrames(url, { fetch, onProgress, signal, ...asked } = {}) {
  throwIfAborted(signal);
  const want = frameRequest(asked);
  return withTemp(async (dir) => {
    const bytes = await mediaBytes(url, { fetch, signal, noPage: true }), file = await writeInput(dir, "video", bytes, linkOf(url));
    const clip = await probeClip(file, signal), source = { file, clip, count: want.count };
    const publish = (urls) => Object.fromEntries(urls.map((frame, i) => [`frame${i + 1}`, frame]));
    const readTimes = () => {
      onProgress?.("reading frame timestamps…");
      return readFrameTimes(file, signal);
    };
    if (want.stride !== undefined || want.start !== undefined || want.end !== undefined) {
      const times = await readTimes(), byTime = isWebm(bytes) && want.stride === undefined && (want.gap > 0 || want.count === 1);
      const numbers = byTime ? await framesOnScreen(file, times, want, signal) : framesInRange(times.frames, want);
      return publish(await saveFrames(source, dir, numbers, { onProgress, signal }));
    }

    const { times, start } = await seekTimes(file, want, signal);
    const grabbed = [];
    if (times.length <= SEEK_FRAMES && !clip.clear) {
      for (const [i, time] of times.entries()) {
        onProgress?.(`extracting frame ${i + 1}/${times.length}…`);
        const frame = await grabFrame(file, `${dir}`, time, signal);
        if (!frame) break;
        grabbed.push(frame);
      }
      if (grabbed.length === times.length) return publish(grabbed);
    }
    const { frames, tick } = await readTimes();
    const numbers = times.slice(grabbed.length).map((time) => frameAt(frames, tick, start + time));
    return publish([...grabbed, ...await saveFrames(source, dir, numbers, { onProgress, signal })]);
  });
}

/**
 * Still pictures spread evenly over a clip, small and in one pass, with what a page has to know of it:
 * { width, height, seconds, sound, stills }. The browser's twin is browserStills (browser-media.mjs).
 */
export async function videoStills(url, { count = 16, side = 480, fetch, signal } = {}) {
  throwIfAborted(signal);
  return withTemp(async (dir) => {
    const file = await inputFile(dir, "video", url, { fetch, signal });
    const { streams = [], format } = await ffprobe(["-show_entries", "stream=codec_type,width,height,duration:stream_disposition=attached_pic:format=duration"], file, { signal });
    const picture = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
    if (!picture) throw failed("the file has no picture track");
    const seconds = Math.min(...[picture.duration, format?.duration].map(parseFloat).filter((d) => d > 0));
    if (!Number.isFinite(seconds)) throw failed("video has no readable duration");
    // Each picture shows the middle of its share of the clip, so that the last one is never past the end.
    await ffmpeg(["-i", file, "-map", "0:V:0", "-vf", `fps=${count}/${seconds}:round=near,scale=${side}:${side}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
      "-frames:v", String(count), "-pix_fmt", "yuvj420p", "-q:v", "4", "-start_number", "0", `${dir}/still-%d.jpg`], { signal });
    const stills = [];
    for (let i = 0; i < count; i++) {
      const bytes = await readOutput(`${dir}/still-${i}.jpg`).catch((e) => { if (e.code !== "ENOENT") throw e; });
      if (bytes?.length) stills.push(bytesToDataUrl(bytes, JPEG));
    }
    if (!stills.length) throw failed("no picture could be read from the video");
    // A phone stores an upright clip lying down. The pictures stand right.
    const still = (await ffprobe(["-select_streams", "v:0", "-show_entries", "stream=width,height"], `${dir}/still-0.jpg`, { signal })).streams[0];
    const size = [picture.width, picture.height]; if ((size[0] - size[1]) * (still.width - still.height) < 0) size.reverse();
    return { width: size[0], height: size[1],
      seconds: Math.round(seconds * 100) / 100, sound: streams.some((s) => s.codec_type === "audio"), stills };
  });
}

/* ---------- combine ---------- */

/** Does a join leave out the first picture of each later clip? Yes unless the step says no. */
export const dropsSeam = (dedup) => dedup == null || String(dedup).trim() === "" || /^(true|1)$/i.test(String(dedup).trim());

/** Combine accepts vid1 and clip1. Keep every take in port order, including repeats and mixed names. */
export function wiredClips(inp) {
  return Object.keys(inp)
    .filter(k => CLIP_PORT_RE.test(k) || VID_PORT_RE.test(k))
    .sort((a, b) => portIdx(a) - portIdx(b) || a.localeCompare(b))
    .map(k => inp[k]).filter(Boolean);
}

/**
 * Concatenate clips in order — same dispatcher shape as play.html concatVideos.
 * Matching MP4s are copied when every frame stays. Trimming a seam means
 * decoding the next keyframe before dropping it, so ffmpeg makes that edit.
 */
export async function concatVideos(urls, dedup = true, { fetch, onProgress, signal } = {}) {
  if (!urls || urls.length < 2) throw new NanoodleError("wire at least two clips to combine", { code: "missing-input" });
  throwIfAborted(signal);
  const load = (i) => {
    onProgress?.(`loading clip ${i + 1}/${urls.length}…`);
    return mediaBytes(urls[i], { fetch, signal, noPage: true });
  };
  let clips = null;
  if (!dedup) {
    clips = [];
    for (const i of urls.keys()) clips.push(await load(i));
    const joined = copyJoin(clips);
    if (joined) return bytesToDataUrl(joined, MP4);
  }
  return withTemp(async (dir) => {
    const files = [];
    for (const [i, url] of urls.entries()) {
      // One clip in memory at a time; each is only fetched once.
      files.push(await writeInput(dir, `clip${i + 1}`, clips?.[i] ?? await load(i), linkOf(url)));
      if (clips) clips[i] = null;
    }
    onProgress?.("combining…");
    return encodeJoin(files, dedup, dir, signal);
  });
}

/** Join without encoding, or null when these clips need ffmpeg. */
function copyJoin(clips) {
  if (!clips.every((bytes) => MP4CAT.isMp4(bytes)) || !MP4CAT.mp4ParamsMatch(clips)) return null;
  try { return MP4CAT.concatMp4(clips, { dedup: false }); }
  catch { return null; } // tables this reader does not know
}

/**
 * A clip as a join needs it: with how long its first and last picture stay. `first` is 0 when there is
 * no other. `fps` is the mean. Only a clip that may be uneven, or does not state its length, is read for this.
 */
export async function measureClip(file, signal) {
  const clip = await probeClip(file, signal), { duration, frame } = clip;
  const { pictures } = clip.even ? { pictures: [] } : await readPictures(file, signal);
  if (!pictures.length) return { ...clip, fps: 1 / frame, first: duration > frame ? frame : 0, last: frame };
  const begin = pictures[0].at, last = pictures.at(-1).at - begin;
  // An uneven MP4 with B-frames can state a length that ends before its last picture.
  const length = Math.max(duration || 0, endOf(pictures) - begin || 0);
  return {
    ...clip, duration: length, fps: length > 0 ? pictures.length / length : 1 / frame,
    first: pictures.length > 1 ? pictures[1].at - begin : 0,
    last: Math.max(0, length - last) || frame,
    even: pictures.every((p, i) => Math.abs(p.at - begin - i * frame) < 3 * SLACK),
  };
}

const EVEN = "pad=ceil(iw/2)*2:ceil(ih/2)*2";
export const AAC = ["-c:a", "aac", "-b:a", "128k"];
const FAST_H264 = { crf: 18, preset: "ultrafast" };

// The concat demuxer can succeed with truncated audio when sample rates differ.
// Decode each input on its own clock, then join equal-sized pictures and PCM.
async function encodeJoin(files, dedup, dir, signal) {
  const input = ["-filter_complex_threads", "1"], info = [];
  for (const file of files) {
    info.push(await measureClip(file, signal));
    input.push("-threads", "2", "-i", file);
  }
  const w = info[0].width + (info[0].width % 2);
  const h = info[0].height + (info[0].height % 2);
  const audio = info.some((c) => c.audio);
  const graph = (closing = "") => {
    const filters = [], parts = [];
    for (const [i, c] of info.entries()) {
      const skip = dedup && i > 0 && c.first > 0;
      filters.push(`[${i}:V:0]${skip ? "trim=start_frame=1," : ""}${i === info.length - 1 ? closing : ""}setpts=PTS-STARTPTS,${SQUARE},` +
        `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,` +
        `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v${i}]`);
      parts.push(`[v${i}]`);
      if (audio) {
        if (!(c.duration > 0)) throw failed("clip has no readable duration");
        const length = (c.duration - (skip ? c.first : 0)).toFixed(6);
        // A silent clip must still occupy its place on the audio timeline.
        const src = c.audio
          ? `[${i}:a:0]${skip ? "atrim=start=" + c.first.toFixed(6) + "," : ""}asetpts=PTS-STARTPTS,` +
            // One channel goes to both sides as loud as it is. By itself ffmpeg takes 3 dB off.
            `aresample=48000,${c.mono ? "pan=stereo|c0=c0|c1=c0" : "aformat=channel_layouts=stereo"},apad`
          : "anullsrc=r=48000:cl=stereo";
        filters.push(`${src},atrim=duration=${length}[a${i}]`);
        parts.push(`[a${i}]`);
      }
    }
    filters.push(`${parts.join("")}concat=n=${info.length}:v=1:a=${audio ? 1 : 0}[v]${audio ? "[a]" : ""}`);
    return filters.join(";");
  };
  const { frame } = info[0];
  const encoder = await h264Args({ ...FAST_H264, width: w, height: h, fps: 1 / frame }, { signal });
  const out = `${dir}/out.mp4`;
  const join = (filters, timing) => [...input, "-filter_complex", filters, "-map", "[v]", ...timing, ...encoder, "-threads", "4",
    ...(audio ? ["-map", "[a]", ...AAC] : []), "-movflags", "+faststart", out];
  // setpts drops the length of each picture. With one rate for all clips ffmpeg can fill it in;
  // otherwise the last picture would get none and be lost, so give it its own.
  if (frame >= 1 / 240 && frame <= 1 && info.every((c) => c.even && c.frame === frame)) {
    await ffmpeg(join(graph(), ["-r", String(1 / frame)]), { signal });
  } else {
    const { last } = info.at(-1);
    await ffmpeg(join(graph(), ["-fps_mode", "vfr",
      "-bsf:v", `setts=duration=if(eq(NEXT_PTS\\,NOPTS)\\,${last}/TB\\,NEXT_PTS-PTS)`]), {
      signal,
      // An older setts cannot set lengths. Show the last picture twice there: only the copy is lost.
      // The copy of a picture without a length comes at the same time, so move it.
      older: join(graph(`tpad=stop=1:stop_mode=clone,setpts=PTS+eq(PTS\\,PREV_INPTS)*${last}/TB,`),
        ["-vsync", "vfr", "-enc_time_base", "1/90000"]),
    });
  }
  return outputUrl(out, MP4);
}

/* ---------- soundtrack ---------- */

// An old audio track may run past the last picture. Count only the pictures,
// ignoring attached covers, and read them unless they are even: other files can
// state a length that ends before the last one, or none. A null pass is the last
// resort: before ffmpeg 7 its clock stops where the last picture begins.
// Sound can begin before the pictures. With `late` that time counts for every file.
export async function pictureDuration(file, late, signal) {
  try {
    const { even, duration, begins } = await probeClip(file, signal);
    if (even) return late ? begins + duration : duration;
    const end = endOf((await readPictures(file, signal)).pictures);
    if (end > 0) return end;
  } catch (e) {
    if (isFinal(e) && e.code !== "missing-tool") throw e;
  }
  const report = await ffmpeg(["-i", file, "-map", "0:V:0", "-fps_mode", "passthrough", "-f", "null", "-", "-progress", "pipe:1"], { signal });
  const micros = Number([...report.matchAll(/^out_time_us=(\d+)/gm)].at(-1)?.[1]);
  if (!(micros > 0)) throw failed("video has no readable duration");
  return micros / 1e6;
}

/**
 * Keep the complete picture. After the replacement track ends, loop or play silence.
 * `volumes`: keep the video's own sound too, both at these factors: { video, audio }.
 */
export async function muxSoundtrack(videoUrl, audioUrl, loop = false, { volumes, fetch, onProgress, signal } = {}) {
  return withTemp(async (dir) => {
    onProgress?.("adding soundtrack…");
    const video = await inputFile(dir, "video", videoUrl, { fetch, signal });
    let audio = await inputFile(dir, "audio", audioUrl, { fetch, signal });
    const out = `${dir}/out.mp4`;
    const seconds = await pictureDuration(video, !!volumes, signal), duration = String(seconds);
    if (volumes) {
      audio = await mixSoundtrack(video, audio, { seconds, loop, volumes }, dir, signal);
      loop = false;
    }
    // A repeated MP3 can include encoder delay in its timestamps on every
    // pass. Count decoded samples instead so the AAC clock has no holes.
    const clock = "asettb=1/sr,asetpts=N" + (loop ? "" : ",apad=whole_dur=" + duration);
    const mux = (picture) => ffmpeg([
      "-i", video, ...(loop ? ["-stream_loop", "-1"] : []), "-i", audio,
      "-map", "0:V:0", "-map", "1:a:0", ...picture,
      "-af", clock, ...AAC, "-t", duration, "-movflags", "+faststart", out,
    ], { signal });
    try {
      await mux(["-c:v", "copy"]);
    } catch (e) {
      if (isFinal(e)) throw e;
      if (isMissingAudioStream(e)) throw failed("the audio input has no sound in it");
      // MP4 cannot hold this picture format, so encode it.
      const { width, height, frame } = await probeClip(video, signal);
      const encoder = await h264Args({ ...FAST_H264, width, height, fps: 1 / frame }, { signal });
      await mux(["-vf", `${EVEN},format=yuv420p`, "-fps_mode", "vfr", ...encoder]);
    }
    return outputUrl(out, MP4);
  });
}

/* ---------- depth shift (Edge Styles S6) ---------- */

/** Rows [from, to) of a depth-shifted frame; see depthShiftFrame. */
function shiftRows(out, src, depth, shiftX, shiftY, from, to) {
  const { w, h, rgba } = src;
  for (let y = from; y < to; y++) {
    const line = Math.min(depth.h - 1, Math.floor(y * depth.h / h)) * depth.w;
    for (let x = 0; x < w; x++) {
      const di = (line + Math.min(depth.w - 1, Math.floor(x * depth.w / w))) * 4;
      const lum = (depth.rgba[di] * 299 + depth.rgba[di + 1] * 587 + depth.rgba[di + 2] * 114) / 1000;
      const d = (lum / 255) * 2 - 1;
      const sx = clamp(x - d * shiftX, 0, w - 1), sy = clamp(y - d * shiftY, 0, h - 1);
      const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
      const i00 = (y0 * w + x0) * 4, i10 = (y0 * w + x1) * 4, i01 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) {
        out[o + c] = Math.round(rgba[i00 + c] * (1 - fx) * (1 - fy) + rgba[i10 + c] * fx * (1 - fy) +
          rgba[i01 + c] * (1 - fx) * fy + rgba[i11 + c] * fx * fy);
      }
    }
  }
}

/**
 * One depth-shifted frame (pure): every output pixel samples the source
 * offset by -(depthNorm × shift), where depthNorm is the depth map's
 * luma mapped to [-1, 1] — bright (near) content travels the full shift,
 * dark (far) content counter-travels, mid-gray stays. Bilinear sampling,
 * edges clamp. A specified pixel loop (not ffmpeg's `displace` filter,
 * whose measured gain is ~1.19× the map offset with a constant sampling
 * bias — calibrated 2026-11-21) so "shiftX px" means exactly shiftX px
 * and every surface porting this loop produces the same frames.
 */
export function depthShiftFrame(src, depth, shiftX, shiftY) {
  const rgba = new Uint8ClampedArray(src.w * src.h * 4);
  shiftRows(rgba, src, depth, shiftX, shiftY, 0, src.h);
  return { w: src.w, h: src.h, rgba };
}

/** What a depth-shift step asks for. Frames, fps and shifts outside their limits are moved to them. */
export function depthShiftPlan({ frames, fps, shiftX, shiftY } = {}) {
  const plan = {
    frames: clamp(Math.round(jsNumber(frames) || 24), 2, 240),
    fps: clamp(Math.round(jsNumber(fps) || 24), 1, 60),
    shiftX: clamp(jsNumber(shiftX) ?? 24, -512, 512),
    shiftY: clamp(jsNumber(shiftY) ?? 0, -512, 512),
  };
  if (!plan.shiftX && !plan.shiftY) throw badSetting("depthshift needs a non-zero shiftX or shiftY");
  return plan;
}

/**
 * Depth-Slice Parallax: a seamless looping video where
 * the virtual camera sways on a sine ramp and each pixel travels by its
 * depth — near content sweeps ±shiftX/shiftY px while far content
 * counter-sweeps. Frames are PNG-encoded per frame and muxed with
 * ffmpeg, like the other local video nodes.
 */
export async function depthShiftVideo(imageUrl, depthUrl, opts = {}, { fetch, signal, onProgress } = {}) {
  const { frames, fps, shiftX, shiftY } = depthShiftPlan(opts);
  throwIfAborted(signal);
  const breathe = breather(signal);
  const src = await loadPixels(imageUrl, { fetch, signal }, breathe);
  const depth = await loadPixels(depthUrl, { fetch, signal }, breathe);
  return withTemp(async (dir) => {
    const rgba = new Uint8ClampedArray(src.w * src.h * 4);
    const band = Math.max(1, Math.ceil(65536 / src.w)); // rows between looks at the clock
    for (let t = 0; t < frames; t++) {
      // At two frames, sampling at 0 and π would return two stationary frames.
      const s = frames === 2 ? (t ? -1 : 1) : Math.sin((t / frames) * Math.PI * 2);
      for (let y = 0; y < src.h; y += band) {
        await breathe();
        shiftRows(rgba, src, depth, shiftX * s, shiftY * s, y, Math.min(src.h, y + band));
      }
      await writeInput(dir, "f" + String(t).padStart(4, "0"), await encodePngRgba(src.w, src.h, rgba));
      if (t === 0 || t === frames - 1) onProgress?.(`rendering frame ${t + 1}/${frames}…`);
    }
    const encoder = await h264Args({ crf: 18, width: src.w, height: src.h, fps }, { signal });
    const out = `${dir}/out.mp4`;
    await ffmpeg(["-framerate", String(fps), "-i", `${dir}/f%04d.png`, "-vf", EVEN, ...encoder, "-pix_fmt", "yuv420p", out], { signal });
    return outputUrl(out, MP4);
  });
}
