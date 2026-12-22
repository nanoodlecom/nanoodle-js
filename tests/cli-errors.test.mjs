/**
 * CLI and loader errors name the file, input or command at fault, in the
 * CLI's own terms. Fully offline: no command here reaches a network node.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { Workflow, NanoodleError } from "../src/index.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, "..", "bin", "nanoodle.mjs");
const starter = join(here, "fixtures", "starter-graph.json");

function runCli(args, { cwd, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const base = { ...process.env, NANOGPT_BASE_URL: "http://127.0.0.1:9", ...env };
    delete base.NANOGPT_API_KEY;
    if (env.NANOGPT_API_KEY) base.NANOGPT_API_KEY = env.NANOGPT_API_KEY;
    const p = spawn(process.execPath, ["--", bin, ...args], { cwd, env: base });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => { stdout += d; });
    p.stderr.on("data", (d) => { stderr += d; });
    p.on("error", reject);
    p.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

async function tempDir(t) {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-errors-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return cwd;
}

test("an unknown command says so before the help text", async () => {
  const r = await runCli(["frobnicate"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^unknown command: frobnicate \(commands: run, inspect, init\)/);
  assert.match(r.stderr, /usage:/);
  const flag = await runCli(["-v"]);
  assert.match(flag.stderr, /^unknown flag: -v/);
  const help = await runCli(["help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /usage:/);
});

test("run and inspect name a missing graph, a folder, broken JSON and a schemeless share link", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-out-"));
  await writeFile(join(cwd, "broken.json"), '{\n  "nodes": [\n  "x": 1\n}');
  await writeFile(join(cwd, "empty.json"), "");
  await mkdir(join(cwd, "graphs"));
  const cases = [
    ["missing.json", /^error: graph not found: missing\.json \(ENOENT\)$/m, "file-not-found"],
    ["graphs", /^error: graphs is a folder — pass the noodle-graph\.json file inside it/m, "file-unreadable"],
    ["broken.json", /^error: broken\.json is not valid JSON — .*line 3\b/m, "invalid-json"],
    ["empty.json", /^error: empty\.json is not valid JSON — it is empty$/m, "invalid-json"],
    ["nanoodle.com/#g=abc", /graph not found: nanoodle\.com\/#g=abc \(ENOENT\) — to open a share link, include https:\/\//, "file-not-found"],
  ];
  for (const [file, message, code] of cases) {
    const inspect = await runCli(["inspect", file], { cwd });
    assert.equal(inspect.status, 1, file);
    assert.match(inspect.stderr, message, file);
    const run = await runCli(["run", file, "--json"], { cwd });
    assert.equal(run.status, 1, file);
    assert.match(run.stderr, message, file);
    const { errors } = JSON.parse(run.stdout);
    assert.equal(errors[0].code, code, file);
  }
});

test("--input @file names the input and the file it could not read", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-out-"));
  await mkdir(join(cwd, "folder"));
  for (const [value, why] of [["@missing.txt", "file not found \\(ENOENT\\)"], ["@missing.png", "file not found \\(ENOENT\\)"], ["@folder", "it is a folder \\(EISDIR\\)"]]) {
    const r = await runCli(["run", starter, "--input", "Text=" + value, "--json"], { cwd, env: { NANOGPT_API_KEY: "test-key" } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`^error: --input "Text": cannot read ${value.slice(1)} — ${why}$`, "m"));
  }
});

test("a missing key is explained with the CLI's own options, not the SDK's", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-out-"));
  const r = await runCli(["run", starter, "--json"], { cwd });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no API key — this workflow calls the NanoGPT API\. Set NANOGPT_API_KEY, or pass --key K or --env-file path/);
  assert.match(r.stderr, /https:\/\/nano-gpt\.com/);
  assert.doesNotMatch(r.stderr + r.stdout, /Workflow\.load|fromJSON|\{ apiKey \}/);
  assert.equal(JSON.parse(r.stdout).errors[0].code, "no-key");
});

test("init into a folder that doesn't exist says why", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-out-"));
  const r = await runCli(["init", "sub/dir/graph.json"], { cwd });
  assert.equal(r.status, 1);
  assert.equal(r.stderr.trim(), "init: cannot write sub/dir/graph.json — its folder does not exist (ENOENT)");
});

test("Workflow.load and fromJSON report the file and keep a code to branch on", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-out-"));
  const missing = join(cwd, "nope.json");
  await assert.rejects(Workflow.load(missing), (e) => {
    assert.ok(e instanceof NanoodleError);
    assert.equal(e.code, "file-not-found");
    assert.equal(e.message, `graph not found: ${missing} (ENOENT)`);
    assert.equal(e.cause.code, "ENOENT");
    return true;
  });
  await writeFile(join(cwd, "bad.json"), "{");
  await assert.rejects(Workflow.load(join(cwd, "bad.json")), { code: "invalid-json", message: /bad\.json is not valid JSON — .*line 1\b/ });
  assert.throws(() => Workflow.fromJSON("{"), { code: "invalid-json", message: /^graph JSON is not valid JSON/ });
});

test("an output folder that cannot be used is refused before the run", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-out-"));
  await writeFile(join(cwd, "taken"), "a file");
  await writeFile(join(cwd, "g.json"), JSON.stringify({ nodes: [{ id: "a", type: "text", fields: { text: "hi" } }] }));
  for (const out of ["taken", "taken/deeper"]) {
    const r = await runCli(["run", "g.json", "--out", out, "--json"], { cwd });
    assert.equal(r.status, 1, r.stderr);
    const report = JSON.parse(r.stdout);
    assert.equal(report.errors[0].code, "output-save-failed");
    assert.deepEqual(report.nodes, {});
  }
  const fine = await runCli(["run", "g.json", "--out", "new/deeper", "--json"], { cwd });
  assert.equal(fine.status, 0, fine.stderr);
});

test("a skipped step says why it was skipped", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-out-"));
  await writeFile(join(cwd, "g.json"), JSON.stringify({
    nodes: [
      { id: "bad", type: "llm", fields: { prompt: "hi", onError: "skip" } },
      { id: "t", type: "text", fields: { text: "kept" } },
      { id: "j", type: "join", fields: {} },
    ],
    links: [
      { from: { node: "bad", port: "text" }, to: { node: "j", port: "a" } },
      { from: { node: "t", port: "text" }, to: { node: "j", port: "b" } },
    ],
  }));
  const r = await runCli(["run", "g.json"], { cwd, env: { NANOGPT_API_KEY: "test-key" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /\(bad\) skipped after failing: /);
  assert.doesNotMatch(r.stderr, /gate undefined/);
});
