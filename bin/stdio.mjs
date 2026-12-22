/** Lost output streams and signals: what must not end a run that may have been paid for. */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { constants } from "node:os";
import process from "node:process";

/**
 * The reader of stdout or stderr can go away, and a log can fill the disk. Node ends the process for
 * that unless somebody listens. Progress nobody reads is dropped. A report that cannot be delivered
 * makes the exit code 1, after the files are saved.
 */
export function surviveLostOutput() {
  process.stderr.on("error", () => {});
  process.stdout.on("error", (e) => {
    if (!process.exitCode) process.exitCode = 1;
    console.error(`error: could not write to stdout (${e.code ?? e.message})`);
  });
}

/**
 * Was this process started with SIGHUP ignored, as nohup does? Node puts every signal back to its
 * default at startup, so the process cannot see that about itself. What it can see is a parent that
 * ignores SIGHUP, and that the shell (bash, zsh, ksh) started it through nohup.
 */
function hangupIgnored() {
  if (process.platform === "win32") return false;
  if (/(?:^|\/)nohup$/.test(process.env._ ?? "")) return true;
  try {
    const pid = String(process.ppid);
    const mask = process.platform === "linux" ? /^SigIgn:\s*([0-9a-f]+)$/m.exec(readFileSync(`/proc/${pid}/status`, "latin1"))[1]
      : execFileSync("ps", ["-o", "sigignore=", "-p", pid], { encoding: "latin1", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();
    return (Number.parseInt(mask.slice(-1), 16) & 1) === 1; // SIGHUP is signal 1, the lowest bit
  } catch {
    return false;
  }
}

/** Call onSignal(name) for every signal of this system that asks a program to stop. */
export function onStopSignals(onSignal) {
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"]) {
    if (!(name in constants.signals)) continue;
    // Without a listener Node would end at an ignored hangup too.
    process.on(name, name === "SIGHUP" && hangupIgnored() ? () => {} : onSignal);
  }
}
