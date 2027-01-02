/**
 * ffmpeg and ffprobe: finding them, running them in a private folder, and choosing an H.264 encoder.
 * What they are asked to do is in image-ops, audio-ops, video-ops and render3d.
 *
 * Node builtins load on first use, so importing this in a browser is harmless.
 */
import { abortReason, throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { extForMime, sniffMime } from "./media.mjs";

const STDOUT_MAX = 32 * 1024 * 1024;
const STDERR_TAIL = 64 * 1024;
const PROGRAM_TIMEOUT_MS = 120_000;
const TEMP_PREFIX = "nanoodle-media-";

let cp, fsp, os, path, loading;
function builtins() {
  return loading ??= Promise.all([
    import("node:child_process"), import("node:fs/promises"), import("node:os"), import("node:path"),
  ]).then((modules) => { [cp, fsp, os, path] = modules; });
}

/* ---------- files ---------- */

/** Give work(dir) a folder of its own, which is gone when it settles. */
export async function withTemp(work) {
  await builtins();
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
  try { return await work(dir); }
  finally { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

/**
 * Is this a list of other files: HLS, DASH or ffmpeg's own? ffmpeg would open each one, whatever path or address it names.
 * It looks for DASH in the first megabyte, up to a zero byte.
 */
function isPlaylist(bytes) {
  const start = bytes.subarray(0, 1 << 20), zero = start.indexOf(0);
  return /^\s*(?:#EXTM3U|ffconcat)|<MPD/i.test(new TextDecoder().decode(zero < 0 ? start : start.subarray(0, zero)));
}

/**
 * ffmpeg's option to begin reading at this second. None for the start: a jump to 0 drops the first packet of a clip whose
 * sound begins a little before its picture, as Opus does in a WebM.
 */
export const seekTo = (seconds) => (seconds > 0 ? ["-ss", seconds.toFixed(6)] : []);

/** Write one input and return its path. The bytes decide the extension; `url` only helps with unknown ones. ffmpeg runs an .avs file as a script. */
export async function writeInput(dir, name, bytes, url = "") {
  await builtins();
  if (isPlaylist(bytes)) throw new NanoodleError("this is a playlist, a list of other files, and not the picture, sound or video itself", { code: "media-failed" });
  const known = extForMime(sniffMime(bytes));
  const named = known === "bin" && /^https?:/i.test(url) && /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(url)?.[1].toLowerCase();
  const file = path.join(dir, `${name}.${(named !== "avs" && named) || known}`);
  await fsp.writeFile(file, bytes);
  return file;
}

/** Write a list of our own files for ffmpeg's concat demuxer, each with the seconds until the next one begins, and return its path. */
export async function writeList(dir, parts) {
  const list = path.join(dir, "list.txt");
  await fsp.writeFile(list, `ffconcat version 1.0\n${parts.map(({ file, seconds }) => `file ${path.basename(file)}\nduration ${seconds.toFixed(6)}\n`).join("")}`);
  return list;
}

/** Read what a program wrote. */
export const readOutput = (file) => fsp.readFile(file);

export const fileSize = async (file) => (await fsp.stat(file)).size;

/** Open what a program wrote, to read it in parts. Close the handle afterwards. */
export const openOutput = (file) => fsp.open(file);

/* ---------- programs ---------- */

/** Load a module that draws in Chromium. Those and their assets stay out of the classic browser bundle. */
export async function headless(load) {
  if (!globalThis.process?.versions?.node) throw new NanoodleError("this step requires a Node.js executor with Chromium", { code: "missing-tool" });
  return load();
}

/** Full path of a program on PATH, or null. */
export async function findProgram(name) {
  await builtins();
  const extensions = process.platform === "win32" ? (process.env.PATHEXT || ".EXE").split(";") : [""];
  for (const dir of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    for (const ext of extensions) {
      const file = path.join(dir, name + ext);
      try {
        await fsp.access(file, fsp.constants.X_OK);
        if ((await fsp.stat(file)).isFile()) return file;
      } catch { /* look further */ }
    }
  }
  return null;
}

export function missingProgram(name) {
  return new NanoodleError(`local media nodes need ffmpeg on PATH (not found: ${name}). ` +
    "Install ffmpeg, or run this graph in the nanoodle browser app.", { code: "missing-tool" });
}

// Temporary folders have a new name every time and mean nothing to a reader.
const TEMP_PATH = new RegExp(`[^\\s'"\\[]*${TEMP_PREFIX}[^/\\\\\\s'"]+[/\\\\]`, "g");

// A long output path can push this diagnostic out of the 400-character
// excerpt. Only an actual map failure means a silent clip. A filename can
// contain the same words, so callers use the error's identity, not its text.
const missingAudio = new WeakSet();
export const isMissingAudioStream = error => missingAudio.has(error);

function missingAudioMap(diagnostic) {
  const lines = diagnostic.split(/\r?\n/).map(line => line.replace(/^(?:\[[^\]\r\n]+\][ \t]*)+/, ""));
  for (let i = 0; i < lines.length; i++) {
    const missing = /^Stream map '([01]:a:0)?' matches no streams\.?$/i.exec(lines[i]);
    if (!missing) continue;
    if (missing[1]) return missing[1].toLowerCase();
    // ffmpeg 8 may print empty quotes, then the selector in the option
    // error. Only its standard advice can come between the two lines.
    const advice = /^To ignore this, add a trailing '\?' to the map\.?$/i.test(lines[i + 1]);
    const failed = /^Failed to set value '([01]:a:0)' for option 'map': Invalid argument\.?$/i.exec(lines[i + (advice ? 2 : 1)]);
    if (failed) return failed[1].toLowerCase();
  }
}

/**
 * Run a program to its end and return what it printed. When the signal aborts or the time is up it
 * is killed, and the promise settles once it is gone, so its folder can be removed.
 * `connect` gets { stdin, stdout } of a program that works on a stream. Then nothing is returned, and only the signal ends it early.
 */
export async function runProgram(name, args, { signal, timeoutMs = PROGRAM_TIMEOUT_MS, cwd, connect } = {}) {
  await builtins();
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const child = cp.spawn(name, args, { cwd, stdio: [connect ? "pipe" : "ignore", "pipe", "pipe"] });
    const out = [];
    let outBytes = 0, err = Buffer.alloc(0), stopped = null;
    const stop = (reason) => { stopped ??= reason; child.kill("SIGKILL"); };
    const onAbort = () => stop(abortReason(signal));
    const timer = connect ? null : setTimeout(() => stop(new NanoodleError(`${name} timed out after ${timeoutMs}ms`, { code: "timeout" })), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    const settle = (finish) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      finish();
    };
    if (connect) {
      child.stdin.on("error", () => {}); // it is gone, and its exit says why
      connect(child);
    } else child.stdout.on("data", (part) => {
      if (outBytes < STDOUT_MAX) out.push(part.subarray(0, STDOUT_MAX - outBytes));
      outBytes += part.length;
    });
    child.stderr.on("data", (part) => { err = Buffer.concat([err, part]).subarray(-STDERR_TAIL); });
    child.on("error", (e) => {
      if (child.pid !== undefined) return; // a failed kill; the exit still comes
      settle(() => reject(e.code === "ENOENT" ? missingProgram(name)
        : new NanoodleError(`could not start ${name} (${e.code || e.message})`, { code: "missing-tool", cause: e })));
    });
    // A killed program may leave a grandchild holding its pipes open, so do not wait for "close" then.
    child.on("exit", () => {
      if (!stopped) return;
      child.stdout.destroy();
      child.stderr.destroy();
      settle(() => reject(stopped));
    });
    child.on("close", (status, killedBy) => settle(() => {
      if (stopped) return reject(stopped);
      if (status === 0) return resolve(Buffer.concat(out).toString("utf8"));
      const diagnostic = err.toString("utf8"), missing = name === "ffmpeg" && missingAudioMap(diagnostic);
      const said = missing ? `Stream map '${missing}' matches no streams.` : diagnostic.replace(TEMP_PATH, "").trim().slice(-400);
      const failure = new NanoodleError(`${name} failed (exit ${status ?? killedBy}): ${said || "no message"}`, { code: "media-failed" });
      if (missing) missingAudio.add(failure);
      reject(failure);
    }));
  });
}

/**
 * ffmpeg reads a % anywhere in the path of a picture as the place of a frame number. When the
 * temporary folder has one in its own path, work inside it and name its files without the folder.
 */
function insideFolder(args) {
  const [dir] = args.map((arg) => new RegExp(`^.*${TEMP_PREFIX}[^/\\\\]+(?=[/\\\\])`).exec(arg)?.[0]).filter(Boolean);
  if (!dir?.includes("%")) return { args };
  return { cwd: dir, args: args.map((arg) => (arg.startsWith(dir) ? arg.slice(dir.length + 1) : arg)) };
}

/**
 * Run ffmpeg. Only errors are printed, so the message holds the cause and not the build banner.
 * ffmpeg 5.1 brought -fps_mode and 9 dropped its old name, -vsync. For an ffmpeg that does not know
 * the new name, `older` replaces the arguments when more than that name has to change.
 */
export async function ffmpeg(given, { older = given.map((arg) => (arg === "-fps_mode" ? "-vsync" : arg)), ...options } = {}) {
  const run = (asked) => {
    const { args, cwd } = insideFolder(asked);
    return runProgram("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { ...options, cwd });
  };
  try {
    return await run(given);
  } catch (e) {
    if (isFinal(e) || !/Unrecognized option 'fps_mode'/.test(e.message)) throw e;
    return run(older);
  }
}

/** Ask ffprobe about a file: its JSON answer. */
export async function ffprobe(asked, file, options) {
  const { args, cwd } = insideFolder([...asked, "-of", "json", file]);
  const text = await runProgram("ffprobe", ["-v", "error", ...args], { ...options, cwd });
  try { return JSON.parse(text); }
  catch (e) { throw new NanoodleError("ffprobe gave no readable answer about this file", { code: "media-failed", cause: e }); }
}

/** Did the program end because it was told to, or because it is not there? Then no other way of asking helps. */
export function isFinal(error) {
  return error?.code !== "media-failed";
}

/* ---------- H.264 ---------- */

// Encoders without a constant-quality mode we can rely on get a bit rate that suits the picture.
const byBitrate = (name) => ({ width = 1280, height = 720, fps = 30, bitrate }) =>
  ["-c:v", name, "-b:v", String(bitrate ?? Math.round(Math.max(1e6, width * height * fps * 0.5))), ...(bitrate ? ["-bf", "0"] : [])];

/** libx264 with a bit rate, as an average, or as the limit of a clip that lasts so many seconds: its buffer adds one second's worth. */
function x264Rate({ crf = 18, bitrate, seconds, fps = 30 }) {
  if (!bitrate) return ["-crf", String(crf)];
  const limit = String(Math.round(bitrate * seconds / (seconds + 1)));
  return [...(seconds ? ["-crf", String(crf), "-maxrate", limit, "-bufsize", limit] : ["-b:v", String(bitrate)]), "-profile:v", "baseline",
    "-x264-params", `fps=${Math.round(fps * 1000)}/1000`]; // a filter or an uneven clip can leave it out
}

// In order of preference. The encoder list of a build says nothing about whether one works on this
// computer, so each is tried. "libopenh264" alone aims at a fixed 2 Mbit/s, which ruins large pictures.
const H264_ENCODERS = [
  { name: "libx264", args: ({ preset, ...want }) => ["-c:v", "libx264", ...(preset ? ["-preset", preset] : []), ...x264Rate(want)] },
  { name: "libopenh264", args: (want) => (want.bitrate ? [...byBitrate("libopenh264")(want), "-rc_mode", "bitrate"] : ["-c:v", "libopenh264", "-rc_mode", "off"]) },
  { name: "libopenh264", args: byBitrate("libopenh264") }, // ffmpeg builds from before rc_mode
  ...["h264_videotoolbox", "h264_mf", "h264_nvenc", "h264_qsv", "h264_amf"].map((name) => ({ name, args: byBitrate(name) })),
];
const TRY_TIMEOUT_MS = 20_000;

async function firstWorkingEncoder(signal) {
  for (const encoder of H264_ENCODERS) {
    try {
      await ffmpeg(["-f", "lavfi", "-i", "color=s=256x256:d=0.1", "-frames:v", "1", "-pix_fmt", "yuv420p",
        ...encoder.args({ preset: "ultrafast" }), "-f", "null", "-"], { signal, timeoutMs: TRY_TIMEOUT_MS });
      return encoder;
    } catch (e) {
      if (isFinal(e)) throw e;
    }
  }
  const tried = [...new Set(H264_ENCODERS.map((e) => e.name))].join(", ");
  throw new NanoodleError(`this ffmpeg has no working H.264 encoder (tried ${tried}). Install an ffmpeg build with libx264.`, { code: "missing-tool" });
}

/** ffmpeg file → the search for its encoder, shared by the steps that need it at the same time. */
const searches = new Map();

/**
 * Arguments that encode H.264 with this computer's ffmpeg.
 * @param {{ crf?: number, preset?: string, width?: number, height?: number, fps?: number, bitrate?: number, seconds?: number }} want
 *   crf and preset are for libx264. The size and rate are for encoders that need a bit rate.
 *   bitrate: bits a second to aim at, without B-frames. With seconds, the length of the clip, libx264 does not go over it.
 */
export async function h264Args(want = {}, { signal } = {}) {
  throwIfAborted(signal);
  const file = await findProgram("ffmpeg");
  if (!file) throw missingProgram("ffmpeg");
  const key = `${file} ${(await fsp.stat(file)).mtimeMs}`; // a replaced ffmpeg is a new one
  throwIfAborted(signal); // an abort during the lookup would not reach the listener below
  let search = searches.get(key);
  const forget = () => { if (searches.get(key) === search) searches.delete(key); };
  if (!search) {
    const controller = new AbortController();
    search = { controller, waiting: 0, settled: false, found: firstWorkingEncoder(controller.signal) };
    searches.set(key, search);
    // A failure to find out is not an answer to keep.
    search.found.then(() => { search.settled = true; }, (e) => {
      search.settled = true;
      if (e.code !== "missing-tool") forget();
    });
  }
  search.waiting++;
  let onAbort;
  const aborted = new Promise((_, reject) => { onAbort = () => reject(abortReason(signal)); });
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return (await Promise.race([search.found, aborted])).args(want);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    // Nobody is left to use the answer: stop the program instead of leaving it behind.
    if (--search.waiting === 0 && !search.settled) {
      forget();
      search.controller.abort();
    }
  }
}
