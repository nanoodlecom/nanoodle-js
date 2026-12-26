/**
 * Video lettering. The website's own modules draw the pictures in Chromium (page-assets/vlettering.mjs), and
 * ffmpeg reads the clip behind the words and writes the film. Pictures only pass through, a few at a time.
 */
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { withChromium } from "./chromium.mjs";
import { NanoodleError } from "./errors.mjs";
import { ffmpeg, ffprobe, h264Args, isFinal, readOutput, withTemp, writeInput } from "./ffmpeg.mjs";
import { bytesToDataUrl, mediaBytes } from "./media.mjs";
import { picturesFor, start } from "./page-drawing.mjs";
import { AAC, measureClip, pictureDuration } from "./video-ops.mjs";

const LONGEST_SECONDS = 180;
/** How far apart the sound and the picture of a clip may begin and still count as together: about two pieces of AAC. */
const TOGETHER_SECONDS = 0.05;
const TO_BT709 = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p";
const BT709 = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"];
const FAST_START = ["-movflags", "+faststart"];

const unreadable = (what, cause) => (isFinal(cause) ? cause
  : new NanoodleError(`Couldn’t read the connected ${what}. Try another one.`, { code: "media-failed", cause }));
const save = async (dir, name, url, io) => writeInput(dir, name, await mediaBytes(url, { ...io, noPage: true }), String(url?.url ?? url));

/** Save a clip, and find out what the page must know about it and how its own sound gets into the film. */
async function openClip(dir, url, io) {
  const file = await save(dir, "clip", url, io), { signal } = io;
  try {
    const { width, height, fps, duration } = await measureClip(file, signal);
    const { streams, format } = await ffprobe(["-show_entries", "stream=codec_type,codec_name,pix_fmt,start_time," +
      "color_space,color_primaries,color_transfer:stream_disposition=attached_pic:format=start_time"], file, { signal });
    const picture = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
    const sound = streams.find((s) => s.codec_type === "audio");
    const begins = (stream) => (parseFloat(stream.start_time) || 0) - (parseFloat(format?.start_time) || 0);
    return {
      file,
      rgb: /rgb|bgr|gbr|pal/.test(picture.pix_fmt),
      begins: begins(picture),
      copySound: /^(aac|mp3|opus)$/.test(sound?.codec_name) && Math.abs(begins(sound) - begins(picture)) <= TOGETHER_SECONDS,
      facts: {
        width, height, fps, sound: !!sound, seconds: duration > 0 ? duration : await pictureDuration(file, false, signal),
        colors: { matrix: picture.color_space, primaries: picture.color_primaries, transfer: picture.color_transfer },
      },
    };
  } catch (e) { throw unreadable("video", e); }
}

/** Write a clip as raw pictures at an even rate: each time the one on screen, with half a millisecond of slack. */
const asPictures = ({ file, rgb, facts: { width, height } }, fps) => ["-i", file, "-map", "0:V:0", "-vf",
  `scale=${width}:${height}:out_range=tv${rgb ? ":out_color_matrix=bt709" : ""},format=yuv420p,` +
  `setpts=PTS-STARTPTS,settb=1/1000000,setpts=PTS-500,fps=${fps}:round=up`, "-f", "rawvideo", "pipe:1"];

/** A wired song as the page can read it: WAV, and only a little more than the longest film needs. */
async function openSong(dir, url, io) {
  const file = await save(dir, "song", url, io), out = `${dir}/song-out.wav`;
  try {
    await ffmpeg(["-i", file, "-map", "0:a:0", "-t", String(LONGEST_SECONDS + 1), "-af", "aformat=channel_layouts=mono|stereo",
      "-ar", "48000", "-c:a", "pcm_f32le", "-f", "wav", out], io);
  } catch (e) { throw unreadable("sound", e); }
  return readOutput(out);
}

/** Programs that work on a stream. None of them is left once stop() settles. */
function programs(signal) {
  const over = new AbortController(), until = AbortSignal.any([signal, over.signal]), all = [];
  return {
    run(args, connect, gone) {
      const program = ffmpeg(args, { signal: gone ? AbortSignal.any([until, gone]) : until, connect });
      all.push(program);
      return program;
    },
    stop() { over.abort(); return Promise.allSettled(all); },
  };
}

/** What the page sends its pictures to. `broken` rejects as soon as the encoder has failed. */
function filmWriter(file, streams, signal) {
  let fps, pictures = 0, taken = 0, requests = 0, opening, written, fail;
  const broken = new Promise((_, reject) => { fail = reject; });
  const begin = async (size) => {
    fps = size.fps;
    const encoder = await h264Args({ crf: 18, ...size }, { signal });
    return new Promise((opened) => {
      written = streams.run(["-f", "rawvideo", "-pix_fmt", "rgba", "-video_size", `${size.width}x${size.height}`, "-framerate", String(fps),
        "-i", "pipe:0", "-vf", TO_BT709, ...encoder, ...BT709, ...FAST_START, file], ({ stdin }) => opened(stdin));
      written.catch(fail);
    });
  };
  return {
    broken,
    /** Take one picture. When its request breaks off, it comes again in another one, and goes on after the bytes that ffmpeg has. */
    async add({ picture, ...size }, body) {
      const request = ++requests, input = await (opening ??= begin(size));
      let skip = picture < pictures ? Infinity : taken;
      for await (const part of body) {
        if (request !== requests) return;
        const fresh = part.subarray(Math.min(skip, part.length));
        skip -= part.length - fresh.length;
        taken += fresh.length;
        // One piece after the other: the page draws no faster than ffmpeg writes. The encoder's own words come first.
        if (fresh.length) await new Promise((next, stop) => { input.write(fresh, (e) => (e ? stop(e) : next())); }).catch(async (e) => { await written; throw e; });
      }
      if (picture === pictures) { pictures++; taken = 0; }
    },
    /** Resolves to the length of the film in seconds. */
    async finish() {
      (await opening).end();
      await written;
      return pictures / fps;
    },
  };
}

/** The film with its sound in it: a new file, or the silent one when the clip's own sound can't be read. */
async function withSound(dir, silent, seconds, clip, song, { signal, onProgress }) {
  const out = `${dir}/out.mp4`;
  const add = (sound, codec) => ffmpeg(["-i", silent, ...sound, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", ...codec,
    "-t", String(seconds), ...FAST_START, out], { signal });
  if (song) {
    await add(["-f", "f32le", "-ar", "48000", "-ac", "2", "-i", song], AAC);
    return out;
  }
  if (!clip?.facts.sound) return silent;
  const again = ["-af", `asetpts=PTS-${clip.begins}/TB,aresample=async=1:first_pts=0`, ...AAC];
  for (const codec of clip.copySound ? [["-c:a", "copy"], again] : [again]) {
    try {
      await add(["-i", clip.file], codec);
      return out;
    } catch (e) { if (isFinal(e)) throw e; }
  }
  onProgress?.("the sound of this clip can't be read, so the film has none");
  return silent;
}

/**
 * The film of a Video lettering step, as an MP4 data: URL.
 * @param {object} fields the settings of the step
 * @param {{ video?: any, background?: any, audio?: any, material?: any }} wired
 */
export function drawFilm(fields, { video, background, audio, material }, { fetch, signal, onProgress } = {}) {
  return withTemp((dir) => withChromium("vlettering", signal, async ({ signal, open, alive }) => {
    const io = { fetch, signal }, streams = programs(signal), silent = `${dir}/silent.mp4`, song = audio && `${dir}/song.f32`;
    try {
      await h264Args({}, { signal }); // said before anything is drawn
      const clip = video ? await openClip(dir, video, io) : null, files = new Map(), input = { fields };
      if (clip) input.clip = clip.facts;
      if (audio) files.set(input.audio = "/audio", { type: "audio/wav", bytes: await openSong(dir, audio, io) });
      Object.assign(input, await picturesFor({ background: clip ? null : background, material }, files, io));

      const film = filmWriter(silent, streams, signal);
      const answers = {
        "/alive"({ query }) { if (query.has("percent")) onProgress?.(`drawing… ${query.get("percent")}%`); },
        "/clip"({ query, res }) {
          const gone = new AbortController();
          res.once("close", () => gone.abort());
          res.writeHead(200, { "content-type": "application/octet-stream" });
          // The page says it when nothing arrives.
          streams.run(asPictures(clip, Number(query.get("fps"))), ({ stdout }) => stdout.pipe(res), gone.signal).catch(() => res.end());
        },
        "/sound": ({ req }) => pipeline(req, createWriteStream(song)),
        "/film": ({ query, req }) => film.add(Object.fromEntries([...query].map(([name, value]) => [name, Number(value)])), req),
      };
      // Every request is a sign of life.
      const post = Object.fromEntries(Object.entries(answers).map(([path, answer]) => [path, (asked) => { alive(); return answer(asked); }]));
      const run = await start(open, files, post);
      await Promise.race([run("vlettering", input), film.broken]);
      const seconds = await film.finish();
      return bytesToDataUrl(await readOutput(await withSound(dir, silent, seconds, clip, song, { signal, onProgress })), "video/mp4");
    } finally { await streams.stop(); }
  }));
}

/** What the page refuses is wrong with the step. What Chromium itself fails at is left to the run. */
const REFUSALS = new Set(["missing-input", "invalid-setting", "invalid-input"]);

/**
 * Ask the website's modules before the run whether a film can be made, as the editor does.
 * @param {object} fields the settings that are known by now
 * @param {string[]} wired the ports that a wire fills later
 */
export async function checkFilm(fields, wired, { signal } = {}) {
  try {
    await withChromium("vlettering", signal, async ({ open }) => (await start(open))("vletteringCheck", { fields, wired }));
  } catch (e) {
    if (signal?.aborted || REFUSALS.has(e.code)) throw e;
  }
}
