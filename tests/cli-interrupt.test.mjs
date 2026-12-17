/**
 * Ctrl-C during `nanoodle run` stops the run instead of killing the process:
 * a video job NanoGPT already accepted keeps running and billing there, so its
 * id must reach the JSON summary, and an output that already finished is saved.
 * Fully offline: the mock server accepts the video job and never finishes it.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { startMockServer, PNG_B64 } from "./harness/mock-server.mjs";

const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "nanoodle.mjs");

const GRAPH = {
  nodes: [
    { id: "t", type: "text", fields: { text: "a fox in snow" } },
    { id: "img", type: "image", name: "Still", fields: { model: "fixture-image", size: "1024x1024" } },
    { id: "v", type: "tvideo", name: "Clip", fields: { model: "fixture-video", duration: "5", aspect: "16:9" } },
  ],
  links: [
    { from: { node: "t", port: "text" }, to: { node: "img", port: "prompt" } },
    { from: { node: "t", port: "text" }, to: { node: "v", port: "prompt" } },
  ],
};

function startCli(t, args, { cwd, env }) {
  const p = spawn(process.execPath, ["--", bin, ...args], {
    cwd, env: { ...process.env, NANOGPT_API_KEY: "test-key", ...env },
  });
  const out = { stdout: "", stderr: "" };
  p.stdout.on("data", (d) => { out.stdout += d; });
  p.stderr.on("data", (d) => { out.stderr += d; });
  const closed = new Promise((resolve) => p.on("close", (status, signal) => resolve({ status, signal, ...out })));
  // The mock video never finishes: never leave a child polling if an assertion fails.
  t.after(() => { if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL"); });
  const waitFor = async (re) => {
    for (let i = 0; i < 200 && !re.test(out.stderr); i++) await new Promise((r) => setTimeout(r, 25));
    assert.match(out.stderr, re);
  };
  return { p, closed, waitFor };
}

async function setup(t) {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /v1/images/generations", { json: { data: [{ b64_json: PNG_B64 }], cost: 0.02 } });
  srv.script("POST /api/generate-video", { json: { runId: "job-fox-1", cost: 0.26 } });
  srv.script("GET /api/video/status", { json: { data: { status: "IN_PROGRESS" } } });
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-sigint-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "graph.json"), JSON.stringify(GRAPH));
  return { srv, cwd };
}

test("Ctrl-C keeps the accepted video job id and saves the finished image", async (t) => {
  const { srv, cwd } = await setup(t);
  const cli = startCli(t, ["run", "graph.json"], { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  await cli.waitFor(/job job-fox-1 submitted/);
  await cli.waitFor(/✔ Still \(img\)/);
  cli.p.kill("SIGINT");
  const r = await cli.closed;
  assert.equal(r.status, 130, r.stderr);
  assert.match(r.stderr, /SIGINT: stopping the run/);
  assert.match(r.stderr, /run stopped: run cancelled \(SIGINT\)/);
  assert.match(r.stderr, /job job-fox-1 \(v\) was accepted by NanoGPT and may still finish there/);
  const summary = JSON.parse(r.stdout);
  assert.equal(summary.nodes.v.runId, "job-fox-1");
  assert.equal(summary.nodes.v.status, "error");
  assert.equal(summary.errors.find((e) => e.nodeId === "v").code, "cancelled");
  assert.equal(summary.costUsd, 0.28);
  assert.equal((await readFile(join(cwd, summary.outputs.Still))).toString("base64"), PNG_B64);
});

test("a second Ctrl-C quits at once with 130 while a finished output is still downloading", async (t) => {
  const { srv, cwd } = await setup(t);
  srv.script("POST /v1/images/generations", { json: { data: [{ url: srv.url + "/files/still.png" }], cost: 0.02 } });
  srv.script("GET /files/still.png", { delayMs: 3000, headers: { "content-type": "image/png" }, body: Buffer.from(PNG_B64, "base64") });
  const cli = startCli(t, ["run", "graph.json"], { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  await cli.waitFor(/job job-fox-1 submitted/);
  await cli.waitFor(/✔ Still \(img\)/);
  cli.p.kill("SIGINT");
  await cli.waitFor(/run stopped/);
  for (let i = 0; i < 200 && srv.of("GET /files/still.png").length === 0; i++) await new Promise((r) => setTimeout(r, 25));
  cli.p.kill("SIGINT");
  const r = await cli.closed;
  assert.equal(r.status, 130);
  assert.match(r.stderr, /SIGINT again — quitting without saving/);
});

test("a run that fails on its own prints the reason once and exits 1", async (t) => {
  const { srv, cwd } = await setup(t);
  srv.script("POST /api/generate-video", { status: 400, json: { error: { message: "bad prompt" } } });
  const cli = startCli(t, ["run", "graph.json"], { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  const r = await cli.closed;
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^run failed — "Clip": /m);
  assert.doesNotMatch(r.stderr, /run failed: run failed/);
  assert.doesNotMatch(r.stderr, /was accepted by NanoGPT/, "no job was accepted");
});
