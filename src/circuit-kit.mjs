/**
 * The circuit kit, for the Circuit and Case steps: a package of its own, because it brings tens of megabytes that no
 * other step needs. It checks code that a model wrote, and that code never runs here. This module starts the kit as a
 * program, without the keys in this environment, and the kit runs the code in a page of a sandboxed Chromium.
 */
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findChromium } from "./chromium.mjs";
import { abortReason } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { withoutKeys } from "./game-host.mjs";

const API = 1, PACKAGE = "nanoodle-circuit-kit", ENTRY = "kit.mjs";
/** One check of a circuit takes up to 60 s for the code, 100 s for all routers together, and the waiting for the parts search. */
const TIME_LIMIT_MS = 300_000, MOST_ANSWER = 400 * 1024 * 1024;

/** The kit's program, or null: what NANOODLE_CIRCUIT_KIT names, else the installed package. */
export function findKit() {
  const named = process.env.NANOODLE_CIRCUIT_KIT;
  const isFile = (file) => existsSync(file) && statSync(file).isFile();
  if (named) return [join(named, ENTRY), named].find(isFile) ?? null;
  try { const file = fileURLToPath(import.meta.resolve(PACKAGE)); return isFile(file) ? file : null; } catch { return null; }
}

/** Ask the kit for one thing. job: see its README. → its answer */
export async function askKit(job, { signal = new AbortController().signal, step = "Circuit" } = {}) {
  const kit = findKit();
  if (!kit) {
    throw new NanoodleError(`${step} needs the circuit kit (not found${process.env.NANOODLE_CIRCUIT_KIT ? " where NANOODLE_CIRCUIT_KIT points" : ""}). ` +
      `Set NANOODLE_CIRCUIT_KIT to the folder of ${PACKAGE}.`, { code: "missing-tool" });
  }
  const chrome = await findChromium();
  if (signal.aborted) throw abortReason(signal);
  const child = spawn(process.execPath, [kit], { stdio: ["pipe", "pipe", "pipe"], env: { ...withoutKeys(process.env), ...(chrome && { NANOODLE_CHROME: chrome }) } });
  let late = false, size = 0, said = "", timer, harder;
  const parts = [];
  // The kit closes its browser when it is asked to end, and the browser closes by itself when the kit is gone.
  const stop = () => { child.kill(); harder ??= setTimeout(() => child.kill("SIGKILL"), 2000); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const ended = new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
      child.stdout.on("data", (chunk) => { parts.push(chunk); if ((size += chunk.length) > MOST_ANSWER) stop(); });
      child.stderr.on("data", (chunk) => { said = (said + chunk).slice(-2000); });
      child.stdin.on("error", () => {}); // it ended before it had read the job
      timer = setTimeout(() => { late = true; stop(); }, TIME_LIMIT_MS);
    });
    child.stdin.end(JSON.stringify(job) + "\n");
    await ended;
  } catch (error) {
    throw new NanoodleError(`${step}: the circuit kit could not be started: ${error.message}`, { code: "missing-tool" });
  } finally {
    clearTimeout(timer); clearTimeout(harder);
    signal.removeEventListener("abort", stop);
  }
  if (signal.aborted) throw abortReason(signal);
  let answer = null;
  try { answer = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { /* said below */ }
  if (!answer) throw new NanoodleError(`${step}: the circuit kit ${late ? "took longer than five minutes" : "ended without an answer: " + (said.trim().split("\n").at(-1) || "it said nothing")}`, { code: "media-failed" });
  if (answer.api !== API) throw new NanoodleError(`${step}: this circuit kit speaks version ${answer.api}, and version ${API} is needed. Update nanoodle or the kit.`, { code: "missing-tool" });
  const { code, message } = answer.error ?? {};
  if (answer.error) throw new NanoodleError(`${step}: ${message}`, { code: ["missing-tool", "invalid-input"].includes(code) ? code : "media-failed" });
  return answer;
}

/** The error a run would end in without the kit, or null when it is there and ready for this type of step. */
export async function missingKit(type, how) {
  try { await askKit({ do: "hello", step: type }, how); return null; } catch (error) {
    if (how?.signal?.aborted) throw error;
    return error.code === "missing-tool" ? error : new NanoodleError(error.message, { code: "missing-tool" });
  }
}
