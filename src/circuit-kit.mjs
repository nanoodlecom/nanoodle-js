/**
 * The circuit kit as a program, for the command line and other hosts in Node: a folder of its own, because it brings tens of
 * megabytes that no other step needs. It checks code that a model wrote, and that code never runs here. This module starts
 * the kit without the keys in this environment, and the kit runs the code in a page of a sandboxed Chromium.
 */
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { findChromium } from "./chromium.mjs";
import { abortReason } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { withoutKeys } from "./game-host.mjs";

const ENTRY = "kit.mjs", MOST_ANSWER = 400 * 1024 * 1024;

/**
 * The kit's program, or null. Only NANOODLE_CIRCUIT_KIT says where it is. An installed package is never looked for:
 * whoever owned its name on npm could run code here.
 */
function findKit() {
  const named = process.env.NANOODLE_CIRCUIT_KIT;
  return named ? [join(named, ENTRY), named].find((file) => existsSync(file) && statSync(file).isFile()) ?? null : null;
}

/** The kit as a function, for askKit in circuit-host.mjs. */
export function kitProgram(step) {
  const kit = findKit();
  if (!kit) {
    throw new NanoodleError(`${step} needs the circuit kit (${process.env.NANOODLE_CIRCUIT_KIT ? "not found where NANOODLE_CIRCUIT_KIT points" : "NANOODLE_CIRCUIT_KIT is not set"}). ` +
      `Set NANOODLE_CIRCUIT_KIT to its folder: vendor/circuit-kit of https://github.com/nanoodlecom/nanoodle`, { code: "missing-tool" });
  }
  return (job, how) => start(kit, job, how);
}

async function start(kit, job, { signal, step }) {
  const chrome = await findChromium();
  if (signal.aborted) throw abortReason(signal);
  const child = spawn(process.execPath, [kit], { stdio: ["pipe", "pipe", "pipe"], env: { ...withoutKeys(process.env), ...(chrome && { NANOODLE_CHROME: chrome }) } });
  let size = 0, said = "", harder;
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
    });
    child.stdin.end(JSON.stringify(job) + "\n");
    await ended;
  } catch (error) {
    throw new NanoodleError(`${step}: the circuit kit could not be started: ${error.message}`, { code: "missing-tool" });
  } finally {
    clearTimeout(harder);
    signal.removeEventListener("abort", stop);
  }
  if (signal.aborted) throw abortReason(signal);
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")); } catch {
    throw new NanoodleError(`${step}: the circuit kit ended without an answer: ${said.trim().split("\n").at(-1) || "it said nothing"}`, { code: "media-failed" });
  }
}
