/**
 * ffmpeg and ffprobe: finding them, running them in a private folder, and choosing an H.264 encoder.
 * What they are asked to do is in image-ops, audio-ops, video-ops and render3d.
 *
 * Node builtins load on first use, so importing this in a browser is harmless.
 */
import { abortReason, throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { sniffMime } from "./media.mjs";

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

const EXTENSIONS = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "audio/wav": "wav", "audio/mpeg": "mp3", "audio/ogg": "ogg", "audio/flac": "flac",
  "video/mp4": "mp4", "video/webm": "webm",
};

/**
 * Is this a list of other files: HLS, DASH or ffmpeg's own? ffmpeg would open each one, whatever path or address it names.
 * It looks for DASH in the first megabyte, up to a zero byte.
 */
function isPlaylist(bytes) {
  const start = bytes.subarray(0, 1 << 20), zero = start.indexOf(0);
  return /^\s*(?:#EXTM3U|ffconcat)|<MPD/i.test(new TextDecoder().decode(zero < 0 ? start : start.subarray(0, zero)));
}

/** Write one input and return its path. The bytes decide the extension; `url` only helps with unknown ones. ffmpeg runs an .avs file as a script. */
export async function writeInput(dir, name, bytes, url = "") {
  await builtins();
  if (isPlaylist(bytes)) throw new NanoodleError("this is a playlist, a list of other files, and not the picture, sound or video itself", { code: "media-failed" });
  const known = EXTENSIONS[sniffMime(bytes)];
  const named = !known && /^https?:/i.test(url) && /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(url)?.[1].toLowerCase();
  const file = path.join(dir, `${name}.${known || (named !== "avs" && named) || "bin"}`);
  await fsp.writeFile(file, bytes);
  return file;
}

/** Read what a program wrote. */
export const readOutput = (file) => fsp.readFile(file);

/* ---------- programs ---------- */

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

/**
 * Run a program to its end and return what it printed. When the signal aborts or the time is up it
 * is killed, and the promise settles once it is gone, so its folder can be removed.
 */
export async function runProgram(name, args, { signal, timeoutMs = PROGRAM_TIMEOUT_MS, cwd } = {}) {
  await builtins();
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const child = cp.spawn(name, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    let outBytes = 0, err = Buffer.alloc(0), stopped = null;
    const stop = (reason) => { stopped ??= reason; child.kill("SIGKILL"); };
    const onAbort = () => stop(abortReason(signal));
    const timer = setTimeout(() => stop(new NanoodleError(`${name} timed out after ${timeoutMs}ms`, { code: "timeout" })), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    const settle = (finish) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      finish();
    };
    child.stdout.on("data", (part) => {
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
      const said = err.toString("utf8").replace(TEMP_PATH, "").trim().slice(-400);
      reject(new NanoodleError(`${name} failed (exit ${status ?? killedBy}): ${said || "no message"}`, { code: "media-failed" }));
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

/** Run ffmpeg. Only errors are printed, so the message holds the cause and not the build banner. */
export function ffmpeg(given, options) {
  const { args, cwd } = insideFolder(given);
  return runProgram("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { ...options, cwd });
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
const byBitrate = (name) => ({ width = 1280, height = 720, fps = 30 }) =>
  ["-c:v", name, "-b:v", String(Math.round(Math.max(1e6, width * height * fps * 0.5)))];

// In order of preference. The encoder list of a build says nothing about whether one works on this
// computer, so each is tried. "libopenh264" alone aims at a fixed 2 Mbit/s, which ruins large pictures.
const H264_ENCODERS = [
  { name: "libx264", args: ({ crf = 18, preset }) => ["-c:v", "libx264", ...(preset ? ["-preset", preset] : []), "-crf", String(crf)] },
  { name: "libopenh264", args: () => ["-c:v", "libopenh264", "-rc_mode", "off"] },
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
 * @param {{ crf?: number, preset?: string, width?: number, height?: number, fps?: number }} want
 *   crf and preset are for libx264. The size and rate are for encoders that need a bit rate.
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
