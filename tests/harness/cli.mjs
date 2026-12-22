/** Run the real CLI in a child process, with no key and no address but the ones a test gives. */
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../../bin/nanoodle.mjs", import.meta.url));

// Spawn, never spawnSync: the mock server answers from this process.
export function runCli(args, { cwd, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--", bin, ...args], {
      cwd, env: { ...process.env, NANOGPT_API_KEY: "", NANOGPT_BASE_URL: "http://127.0.0.1:9", ...env },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", reject);
    child.on("close", (status) => resolve({
      status, stdout, stderr,
      get report() { return JSON.parse(stdout); },
    }));
  });
}

/** A folder for one test, holding `files` (objects are written as JSON). */
export async function cliFolder(t, files = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const [name, data] of Object.entries(files)) {
    await writeFile(join(cwd, name), typeof data === "string" || data instanceof Uint8Array ? data : JSON.stringify(data));
  }
  return cwd;
}
