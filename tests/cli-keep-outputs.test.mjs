/**
 * A second `nanoodle run` into the same --out folder keeps the first run's
 * files. Each paid picture used to land on the same Image.png, so running
 * again silently deleted the result the first run had paid for.
 * Fully offline — the mock server answers both model calls.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { startMockServer, chatJson, PNG_B64 } from "./harness/mock-server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, "..", "bin", "nanoodle.mjs");
const starter = join(here, "fixtures", "starter-graph.json");

function runCli(args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["--", bin, ...args], { cwd, env: { ...process.env, NANOGPT_API_KEY: "test-key", ...env } });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => { stdout += d; });
    p.stderr.on("data", (d) => { stderr += d; });
    p.on("error", reject);
    p.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("running twice into one folder keeps both paid pictures", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  const second = Buffer.from(PNG_B64, "base64");
  second[second.length - 1] ^= 1; // a different picture with the same type
  srv.script("POST /api/v1/chat/completions", chatJson("a prompt"));
  srv.script("POST /v1/images/generations", [
    { json: { data: [{ b64_json: PNG_B64 }], cost: 0.02 } },
    { json: { data: [{ b64_json: second.toString("base64") }], cost: 0.02 } },
  ]);
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-keep-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const env = { NANOGPT_BASE_URL: srv.url };

  const a = await runCli(["run", starter, "--json"], { cwd, env });
  const b = await runCli(["run", starter, "--json"], { cwd, env });
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  const first = JSON.parse(a.stdout).outputs.Image;
  const next = JSON.parse(b.stdout).outputs.Image;
  assert.equal(first, join("noodle-out", "Image.png"));
  assert.equal(next, join("noodle-out", "Image_2.png"));
  assert.equal((await readFile(join(cwd, first))).toString("base64"), PNG_B64);
  assert.deepEqual(await readFile(join(cwd, next)), second);
  assert.deepEqual((await readdir(join(cwd, "noodle-out"))).sort(), ["Image.png", "Image_2.png"]);
});

test("an output name taken by a symlink is never written through", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", chatJson("a prompt"));
  srv.script("POST /v1/images/generations", { json: { data: [{ b64_json: PNG_B64 }], cost: 0.02 } });
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-keep-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "precious.txt"), "keep me");
  const out = join(cwd, "renders");
  await mkdir(out);
  await symlink(join(cwd, "precious.txt"), join(out, "Image.png"));
  const r = await runCli(["run", starter, "--out", "renders", "--json"], { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).outputs.Image, join("renders", "Image_2.png"));
  assert.equal(await readFile(join(cwd, "precious.txt"), "utf8"), "keep me");
});
