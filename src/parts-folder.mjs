/** Paid parts (paid-parts.mjs) in a folder, so that they outlive the process: a folder for each take, with a JSON file for each part. */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, utimes, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as pause } from "node:timers/promises";
import { PaidParts } from "./paid-parts.mjs";

const LOCK = "running";
/** A take whose process gave no sign for this long is free. */
const SILENT_MS = 30_000;
const PRIVATE = { mode: 0o600 };

/** The folders that this process uses. */
const held = new Set();

/** Does a process still use the take with this lock? */
async function isRunning(lock) {
  try {
    const { mtimeMs } = await stat(lock), { pid, host } = JSON.parse(await readFile(lock, "utf8"));
    if (Date.now() - mtimeMs > SILENT_MS) return false;
    if (host !== hostname()) return true;
    if (pid === process.pid) return false; // an earlier process with the same number, as in a container
    try { process.kill(pid, 0); } catch (e) { return e.code !== "ESRCH"; }
    return true;
  } catch (e) { return e instanceof SyntaxError; } // just begun, or gone
}

/** Claim a take for this process. False when somebody uses it. */
async function claim(dir) {
  if (held.has(dir)) return false;
  held.add(dir);
  const lock = join(dir, LOCK), content = JSON.stringify({ pid: process.pid, host: hostname(), id: randomUUID() });
  const take = () => writeFile(lock, content, { flag: "wx", ...PRIVATE })
    .then(() => true, (e) => { if (e.code === "EEXIST") return false; throw e; });
  let mine = false;
  try {
    mine = await take();
    if (!mine && !(await isRunning(lock))) {
      await rm(lock, { force: true });
      mine = await take();
      // Another process can have found the same dead lock, and removed this one instead.
      if (mine) await pause(50);
      mine &&= (await readFile(lock, "utf8")) === content;
    }
  } finally { if (!mine) held.delete(dir); }
  return mine;
}

async function readParts(dir) {
  const parts = [];
  for (const name of await readdir(dir)) {
    const nth = /^part-(\d+)\.json$/.exec(name)?.[1];
    if (nth) try { parts[nth - 1] = JSON.parse(await readFile(join(dir, name), "utf8")); } catch { /* cut off: it is sent again */ }
  }
  return parts;
}

export class PartsFolder extends PaidParts {
  #closing = new Set();

  /**
   * @param {string} dir made when the first part goes out, and removed again when it is empty
   * @param {{ onFailure?: (error: Error) => void }} [hooks] onFailure: told when parts cannot be kept there. They are then in memory only
   */
  constructor(dir, { onFailure } = {}) {
    super();
    Object.assign(this, { dir: resolve(dir), onFailure });
  }

  async open(name, shared) {
    await Promise.all(this.#closing);
    const take = await super.open(name, shared);
    take.ready ??= this.#find(take).catch((e) => this.#failed(e));
    await take.ready;
    return take;
  }

  keep(take, i) {
    if (!take.dir) return;
    take.writing = (take.writing ?? Promise.resolve()).then(async () => {
      const { job, answer } = take.parts[i], file = join(take.dir, `part-${i + 1}.json`);
      if (!job && answer === undefined) return rm(file, { force: true });
      await writeFile(file + ".new", JSON.stringify({ job, answer }), PRIVATE);
      await rename(file + ".new", file);
    }).catch((e) => this.#failed(e));
  }

  close(take, finished) {
    super.close(take, finished);
    return this.#release(take, finished);
  }

  #failed(e) {
    if (!this.failure) this.onFailure?.(this.failure = e);
  }

  /** Give the take a folder: one that an earlier run left, else a new one. */
  async #find(take) {
    const name = createHash("sha256").update(take.name).digest("hex").slice(0, 32);
    this.made ??= await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const old = (await readdir(this.dir)).filter((one) => one.split("-")[0] === name);
    for (const one of old) if (await this.#use(take, one)) return;
    for (let n = 1; ; n++) {
      const one = n === 1 ? name : `${name}-${n}`;
      if (old.includes(one)) continue;
      await mkdir(join(this.dir, one), { recursive: true, mode: 0o700 });
      if (await this.#use(take, one)) return;
    }
  }

  async #use(take, name) {
    const dir = join(this.dir, name);
    if (!(await claim(dir))) return false;
    take.dir = dir;
    take.parts = await readParts(dir);
    const lock = join(dir, LOCK);
    take.sign = setInterval(() => { const now = new Date(); utimes(lock, now, now).catch(() => {}); }, SILENT_MS / 6);
    take.sign.unref();
    return true;
  }

  /** Once nothing is on its way any more: free what is unfinished, and remove what is not needed. */
  async #release(take, finished) {
    await Promise.allSettled(take.parts.map((part) => part?.sending));
    await take.writing;
    if (take.users || !take.dir) return;
    this.forget(take); // the next run looks into the folder again, which another process may have used
    const clearing = this.#clear(take, finished).catch((e) => this.#failed(e)).finally(() => this.#closing.delete(clearing));
    this.#closing.add(clearing);
    await clearing;
  }

  async #clear(take, finished) {
    clearInterval(take.sign);
    const { dir } = take, isEmpty = !take.parts.some((part) => part?.job || part?.answer !== undefined);
    take.dir = null;
    await rm(finished || isEmpty ? dir : join(dir, LOCK), { recursive: true, force: true });
    held.delete(dir);
    // The folders that were made for it go too. After a stop somebody may be saving there.
    const top = finished && this.made ? this.made : this.dir;
    for (let at = this.dir; at.length >= top.length; at = dirname(at)) if (await rmdir(at).then(() => false, () => true)) return;
  }
}
