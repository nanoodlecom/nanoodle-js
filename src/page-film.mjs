/**
 * A film that a page of page-assets/ draws in Chromium. The page hands over one raw picture after the other
 * (page-assets/film-out.mjs), and ffmpeg writes them. Pictures only pass through, a few at a time.
 */
import { withChromium } from "./chromium.mjs";
import { ffmpeg, h264Args, readOutput, withTemp } from "./ffmpeg.mjs";
import { bytesToDataUrl } from "./media.mjs";
import { start } from "./page-drawing.mjs";

const TO_BT709 = "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p";
const BT709 = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"];
export const FAST_START = ["-movflags", "+faststart"];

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

/**
 * Have the page run `job` for this step, and give what it draws as an MP4 data: URL.
 * @param {(tools: { dir: string, files: Map, io: { fetch?: Function, signal: AbortSignal }, run: Function }) => Promise<{ input: object, answers?: Record<string, Function>, finish?: (silent: string, seconds: number) => Promise<string> }>} prepare
 *   gets a folder, the `files` of the page and a way to run ffmpeg on a stream until the film is done or broken off. Gives the
 *   input of the job, the answers to requests that only this job makes, and what becomes of the silent film: the path of a file
 */
export function filmOf(step, job, { fetch, signal, onProgress }, prepare) {
  return withTemp((dir) => withChromium(step, signal, async ({ signal, open, alive }) => {
    const streams = programs(signal), silent = `${dir}/silent.mp4`, files = new Map();
    try {
      await h264Args({}, { signal }); // said before anything is drawn
      const { input, answers, finish = () => silent } = await prepare({ dir, files, io: { fetch, signal }, run: streams.run });
      const film = filmWriter(silent, streams, signal);
      const all = {
        "/alive"({ query }) { if (query.has("percent")) onProgress?.(`drawing… ${query.get("percent")}%`); },
        "/film": ({ query, req }) => film.add(Object.fromEntries([...query].map(([name, value]) => [name, Number(value)])), req),
        ...answers,
      };
      // Every request is a sign of life.
      const post = Object.fromEntries(Object.entries(all).map(([path, answer]) => [path, (asked) => { alive(); return answer(asked); }]));
      const run = await start(open, files, post);
      await Promise.race([run(job, input), film.broken]);
      const seconds = await film.finish();
      return bytesToDataUrl(await readOutput(await finish(silent, seconds)), "video/mp4");
    } finally { await streams.stop(); }
  }));
}
