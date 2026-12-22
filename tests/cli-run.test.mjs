/**
 * CLI run contract (shared with nanoodle-py and the docs):
 *   nanoodle run <graph.json> [--input k=v]... [--out dir]
 *   - media outputs saved under --out (default ./noodle-out, created only when needed)
 *   - JSON run summary ALWAYS on stdout; progress/log lines on stderr
 *   - exit 0 success / 1 failure / 2 wrong usage
 * Plus: --help with runnable examples, --version, init (starter-graph scaffold).
 * Fully offline — all network goes to the mock server via NANOGPT_BASE_URL.
 */
import test from "node:test";
import { createServer } from "node:http";
import { readStackApng } from "../src/sprite-sequence.mjs";
import { MP4CAT } from "../src/mp4cat.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { startMockServer, chatJson, PNG_B64 } from "./harness/mock-server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, "..", "bin", "nanoodle.mjs");
const starterFixture = join(here, "fixtures", "starter-graph.json");

// async spawn — MUST NOT be spawnSync: the mock server lives in THIS process, and a blocked
// event loop can never answer the child CLI's request (deadlock until undici's 5-min timeout)
function runCli(args, { env = {}, cwd } = {}) {
  return new Promise((resolve, reject) => {
    // End Node's own option parsing so Nanoodle sees --env-file itself.
    const p = spawn(process.execPath, ["--", bin, ...args], {
      cwd,
      env: { ...process.env, NANOGPT_API_KEY: "test-key", ...env },
    });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => { stdout += d; });
    p.stderr.on("data", (d) => { stderr += d; });
    p.on("error", reject);
    p.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("CLI runs a saved walking character graph with --input model=@file.glb", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-model-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "walk.json"), JSON.stringify({
    nodes: [
      { id: "m", type: "mupload", fields: {} },
      { id: "s", type: "slice-3d", fields: { clip: "Walk", frames: 2, slices: 8, resolution: 16 } },
    ],
    links: [{ from: { node: "m", port: "model" }, to: { node: "s", port: "model" } }],
  }));
  const model = join(here, "fixtures", "fox", "Fox.glb");
  const r = await runCli(["run", "walk.json", "--input", "m.model=@" + model, "--json"], { cwd });
  assert.equal(r.status, 0, r.stderr);
  const {outputs, errors} = JSON.parse(r.stdout);
  assert.deepEqual(errors, []);
  const sheet = await readFile(join(cwd, outputs["Slice 3D"]));
  assert.equal(readStackApng(sheet).length, 2);
});

function scriptStarterRoutes(srv) {
  srv.script("POST /api/v1/chat/completions", chatJson("a vivid ramen-shop prompt"));
  srv.script("POST /v1/images/generations", {
    headers: { "x-remaining-balance": "4.85" },
    json: { data: [{ b64_json: PNG_B64 }], cost: 0.02 },
  });
}

test("installed poster skill runs from its own directory and returns the documented file", async t => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  scriptStarterRoutes(srv);
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-skill-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await cp(join(here, "../examples/agent-skill/poster-generator"), cwd, { recursive: true });

  const file = "workflows/poster.noodle-graph.json";
  const idea = "a paper dragon above a rainy market";
  const command = `npx nanoodle run ${file} --input "Idea=${idea}" --out ./poster-out --json`;
  for (const path of [join(cwd, "SKILL.md"), join(here, "../docs/agent-skills.md")]) {
    const text = (await readFile(path, "utf8")).replace(/\\\r?\n\s*/g, "");
    assert.ok(text.includes("npx nanoodle inspect " + file));
    assert.ok(text.includes(command));
    assert.ok(text.includes("outputs.Poster"));
  }
  const r = await runCli(["run", file, "--input", "Idea=" + idea, "--out", "./poster-out", "--json"], {
    cwd, env: { NANOGPT_BASE_URL: srv.url },
  });
  assert.equal(r.status, 0, r.stderr);
  const summary = JSON.parse(r.stdout);
  assert.deepEqual(summary.errors, []);
  assert.equal(summary.costExact, true);
  assert.equal(summary.costUsd, 0.0212);
  assert.equal(srv.requests[0].json.messages.at(-1).content, idea);
  assert.equal(srv.requests[1].json.prompt, "a vivid ramen-shop prompt");
  assert.equal(summary.outputs.Poster, join("poster-out", "Poster.png"));
  assert.equal((await readFile(join(cwd, summary.outputs.Poster))).toString("base64"), PNG_B64);
});

test("the conversion guide accepts a local file and writes the returned SVG intact", async t => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-vector-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const guide = await readFile(join(here, "../docs/vector-and-video-workflows.md"), "utf8");
  const graph = guide.replaceAll("\r\n", "\n").split("```json\n")[1].split("\n```")[0];
  await writeFile(join(cwd, "trace.json"), graph);
  await writeFile(join(cwd, "sticker.png"), Buffer.from(PNG_B64, "base64"));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>';
  srv.script("POST /v1/images/generations", {
    json: { data: [{ b64_json: Buffer.from(svg).toString("base64") }], cost: 0.02 },
  });
  const args = ["run", "trace.json", "--input", "Source=@sticker.png", "--out", "./traced"];
  assert.ok(guide.includes("npx nanoodle " + args.join(" ")));
  const r = await runCli(args, { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(srv.requests.length, 1);
  const body = srv.requests[0].json;
  assert.equal(body.model, "ideogram/vector");
  assert.equal(body.vector_operation, "convert");
  assert.equal(body.imageDataUrl, "data:image/png;base64," + PNG_B64);
  assert.equal(body.prompt, undefined);
  const saved = JSON.parse(r.stdout).outputs.Vector;
  assert.equal(saved, join("traced", "Vector.svg"));
  assert.equal(await readFile(join(cwd, saved), "utf8"), svg);
});

test("CLI contract: run with no --out saves media under ./noodle-out and prints a JSON summary to stdout", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  scriptStarterRoutes(srv);
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-"));

  const r = await runCli(["run", starterFixture, "--input", "Text=a moonlit koi pond"],
    { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(r.status, 0, r.stderr);

  // stdout is EXACTLY one JSON summary (machine-parseable without flags)
  const summary = JSON.parse(r.stdout);
  assert.equal(summary.outputs.Image, join("noodle-out", "Image.png"));
  assert.equal(summary.costUsd, 0.0212);
  assert.deepEqual(summary.errors, []);
  assert.deepEqual(summary.payments, []);
  assert.equal(summary.contract, 1);
  assert.equal(summary.runError, null);

  // the media file really exists in the DEFAULT out dir, with the mock's PNG bytes
  const saved = await readFile(join(cwd, "noodle-out", "Image.png"));
  assert.deepEqual(saved, Buffer.from(PNG_B64, "base64"));

  // human progress went to stderr, not stdout
  assert.match(r.stderr, /saved/);
});

test("CLI contract: --out overrides the default directory", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  scriptStarterRoutes(srv);
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-"));

  const r = await runCli(["run", starterFixture, "--out", "renders"],
    { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).outputs.Image, join("renders", "Image.png"));
  await stat(join(cwd, "renders", "Image.png")); // throws if missing
  await assert.rejects(stat(join(cwd, "noodle-out")), /ENOENT/, "default dir must not be created when --out is given");
});

test("CLI contract: text-only runs print JSON to stdout without --json and create no out dir", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", chatJson("mock reply"));
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-"));
  const graph = {
    nodes: [
      { id: "n1", type: "text", fields: { text: "hello" } },
      { id: "n2", type: "llm", fields: { model: "test-model" } },
    ],
    links: [{ id: "l1", from: { node: "n1", port: "text" }, to: { node: "n2", port: "prompt" } }],
  };
  const graphPath = join(cwd, "g.json");
  await writeFile(graphPath, JSON.stringify(graph));

  const r = await runCli(["run", graphPath], { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).outputs.LLM, "mock reply");
  await assert.rejects(stat(join(cwd, "noodle-out")), /ENOENT/, "no media → no out dir");
});

test("CLI contract: a failed sink exits 1 but still emits the JSON summary with the error", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", chatJson("a prompt"));
  srv.script("POST /v1/images/generations", { status: 500, json: { error: "mock boom" } });
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-"));

  const r = await runCli(["run", starterFixture], { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /run failed/);
  const summary = JSON.parse(r.stdout);
  assert.equal(summary.outputs.Image, null);
  assert.ok(summary.errors.length >= 1, "summary.errors must name the failure");
});

test("CLI reports preflight failures as one zero-cost run summary", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", chatJson("unexpected request"));
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-preflight-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  const source = { id: "source", type: "text", fields: { text: "wired value" } };
  const writer = { id: "writer", type: "llm", fields: { model: "fixture", prompt: "stored prompt" } };
  const wire = (from, to) => ({ from: { node: from, port: "text" }, to: { node: "writer", port: to } });
  const files = {
    "invalid-target.json": { nodes: [source, writer], links: [wire("source", "promtp")] },
    "missing-source.json": { nodes: [writer], links: [wire("source", "prompt")] },
    "missing-node-type.json": { nodes: [writer, { id: "damaged" }] },
    "missing-node-id.json": { nodes: [{ type: "text" }, writer] },
    "null-node.json": { nodes: [null, writer] },
    "required.json": { nodes: [{ ...writer, fields: { ...writer.fields, prompt: "" } }] },
    "deadline.json": { nodes: [{ ...writer, fields: { ...writer.fields, timeoutMs: 2147483648 } }] },
    "unknown.json": { nodes: [{ id: "future", type: "future-node" }] },
    "valid.json": { nodes: [writer] },
  };
  await Promise.all(Object.entries(files).map(([path, data]) => writeFile(join(cwd, path), JSON.stringify(data))));
  await writeFile(join(cwd, "malformed.json"), "{");
  const cases = [
    { file: "missing.json", message: /ENOENT/, code: "file-not-found" },
    { file: "malformed.json", message: /malformed\.json is not valid JSON/, code: "invalid-json" },
    { file: "invalid-target.json", message: /undeclared target port "promtp"/, code: "invalid-target-port" },
    { file: "missing-source.json", message: /missing source node "source"/, code: "missing-wire-node" },
    { file: "missing-node-type.json", message: /node at position 2 has a missing or invalid type/, code: "invalid-node-record" },
    { file: "missing-node-id.json", message: /node at position 1 has a missing or invalid id/, code: "invalid-node-record" },
    { file: "null-node.json", message: /node at position 1 must be an object/, code: "invalid-node-record" },
    { file: "required.json", message: /missing required input.*writer\.prompt/, code: "missing-input", nodeId: "writer", json: false },
    { file: "deadline.json", message: /node writer timeoutMs expects milliseconds/, code: "invalid-timeout", nodeId: "writer" },
    { file: "unknown.json", message: /unknown node type/, code: "unknown-node-type", nodeId: "future", nodeType: "future-node" },
    { file: "valid.json", args: ["--set", "missing.model=foo"], message: /unknown setting/, code: "unknown-setting" },
    { file: "valid.json", args: ["--input", "writer.prompt=@missing.txt"], message: /missing\.txt/, code: "file-not-found" },
    { file: "valid.json", args: ["--env-file", "missing.env"], message: /--env-file: cannot read missing\.env/, code: "file-not-found" },
  ];
  for (const { file, args = [], message, code, nodeId, nodeType, json = true } of cases) {
    const r = await runCli(["run", file, ...args, ...(json ? ["--json"] : [])], {
      cwd, env: { NANOGPT_BASE_URL: srv.url },
    });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, message);
    const { errors, warnings, runError, ...summary } = JSON.parse(r.stdout);
    assert.deepEqual(summary, {
      contract: 1, outputs: {}, costUsd: 0, costExact: true, remainingBalance: null,
      gated: [], promptTrims: [], payments: [], nodes: {},
    });
    assert.ok(Array.isArray(warnings));
    assert.deepEqual(runError, { code, message: errors[0].message });
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, message);
    assert.equal(errors[0].code, code);
    assert.equal(errors[0].nodeId, nodeId ?? null);
    assert.equal(errors[0].nodeType, nodeType);
    assert.equal(srv.requests.length, 0);
  }
  await assert.rejects(stat(join(cwd, "noodle-out")), { code: "ENOENT" });
});

test("CLI contract: --help exits 0 and reads like docs (runnable examples, default out dir, share URLs)", async () => {
  const r = await runCli(["--help"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /examples:/);
  assert.match(r.stdout, /nanoodle run noodle-graph\.json --input Text=/);
  assert.match(r.stdout, /nanoodle init && nanoodle inspect/);
  assert.match(r.stdout, /noodle-out/);
  assert.match(r.stdout, /NANOGPT_API_KEY/);
  assert.match(r.stdout, /<graph\.json\|share-url>/);          // share links are first-class now
  assert.match(r.stdout, /nanoodle\.com\/#g=/);                // …with a paste-a-link example
});

test("CLI: inspect accepts an editor-minted share URL, fully offline", async () => {
  const golden = JSON.parse(await readFile(join(here, "fixtures", "share", "g-starter.json"), "utf8"));
  const r = await runCli(["inspect", golden.url]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Inputs:/);
  assert.match(r.stdout, /Nodes:/);
});

test("CLI: init scaffolds the exact starter-graph fixture and never overwrites", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-"));
  const r = await runCli(["init"], { cwd });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "noodle-graph.json");

  // drift guard: the shipped template must stay byte-identical to the tested fixture
  const written = await readFile(join(cwd, "noodle-graph.json"), "utf8");
  assert.equal(written, await readFile(starterFixture, "utf8"));

  const again = await runCli(["init"], { cwd });
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists/);
});

test("CLI: init accepts a custom path and the result inspects cleanly offline", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-"));
  const r = await runCli(["init", "custom.json"], { cwd });
  assert.equal(r.status, 0, r.stderr);

  const insp = await runCli(["inspect", "custom.json"], { cwd });
  assert.equal(insp.status, 0, insp.stderr);
  assert.match(insp.stdout, /Inputs:/);
  assert.match(insp.stdout, /"Text"/);
  assert.match(insp.stdout, /"Image"/);
});

test("CLI: hosted media outputs are named from the download's Content-Type, not .bin", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", chatJson("a vivid ramen-shop prompt"));
  // API hands back a hosted URL (no b64_json) — the mime is only knowable after fetching it
  srv.script("POST /v1/images/generations", {
    headers: { "x-remaining-balance": "4.85" },
    json: { data: [{ url: srv.url + "/media/out" }], cost: 0.02 },
  });
  srv.script("GET /media/out", {
    headers: { "content-type": "image/png" },
    body: Buffer.from(PNG_B64, "base64"),
  });
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-"));

  const r = await runCli(["run", starterFixture, "--input", "Text=a moonlit koi pond"],
    { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).outputs.Image, join("noodle-out", "Image.png"));
  await stat(join(cwd, "noodle-out", "Image.png")); // throws if missing (e.g. saved as Image.bin)
});

test("CLI retains the run summary and other outputs when a hosted media download fails", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /v1/images/generations", {
    json: { data: [{ url: srv.url + "/media/missing?sig=fixture-signature" }], cost: 0.02 },
  });
  srv.script("GET /media/missing", { status: 404 });
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-download-error-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "graph.json"), JSON.stringify({
    nodes: [
      { id: "remote", type: "image", name: "Remote", fields: { model: "fixture", prompt: "synthetic pixels" } },
      { id: "inline", type: "upload", name: "Inline", fields: { image: "data:image/png;base64," + PNG_B64 } },
      { id: "note", type: "text", name: "Note", fields: { text: "keep this output" } },
    ],
  }));
  const r = await runCli(["run", "graph.json", "--json"], { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(r.status, 1, r.stderr);
  const summary = JSON.parse(r.stdout);
  assert.deepEqual(summary.outputs, { Remote: null, Inline: join("noodle-out", "Inline.png"), Note: "keep this output" });
  assert.equal(summary.costUsd, 0.02);
  assert.equal(summary.costExact, true);
  assert.equal(summary.nodes.remote.status, "done");
  assert.equal(summary.errors.length, 1);
  const [error] = summary.errors;
  assert.equal(error.code, "output-save-failed");
  assert.equal(error.nodeId, "remote");
  assert.match(error.message, /could not save output "Remote".*couldn't download media \(404\)/);
  assert.match(r.stderr, /could not save output "Remote"/);
  // The picture was paid for, so the report keeps its link. Messages and logs do not show it.
  assert.equal(error.url, srv.url + "/media/missing?sig=fixture-signature");
  assert.doesNotMatch(error.message + summary.runError.message + r.stderr, /fixture-signature/);
  assert.deepEqual(await readFile(join(cwd, summary.outputs.Inline)), Buffer.from(PNG_B64, "base64"));
  assert.deepEqual(srv.requests.map(req => req.method + " " + req.path), ["POST /v1/images/generations", "GET /media/missing"]);
});

test("CLI reports an output directory lost during the run without losing the run summary", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-output-error-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  // The folder is usable when the run starts. A folder that is not is refused before the run
  // (cli-errors.test.mjs).
  const service = createServer(async (req, res) => {
    await writeFile(join(cwd, "blocked"), "existing file");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content: "done" } }] }));
  });
  await new Promise((ready) => service.listen(0, "127.0.0.1", ready));
  t.after(() => service.close());
  await writeFile(join(cwd, "graph.json"), JSON.stringify({
    nodes: [
      { id: "service", type: "endpoint", name: "Service", fields: { url: `http://127.0.0.1:${service.address().port}/`, mode: "chat", prompt: "x" } },
      { id: "inline", type: "upload", name: "Inline", fields: { image: "data:image/png;base64," + PNG_B64 } },
      { id: "note", type: "text", name: "Note", fields: { text: "keep this output" } },
    ],
  }));
  const r = await runCli(["run", "graph.json", "--out", "blocked", "--json"], {
    cwd, env: { NANOGPT_BASE_URL: "http://127.0.0.1:1" },
  });
  assert.equal(r.status, 1, r.stderr);
  const summary = JSON.parse(r.stdout);
  assert.deepEqual(summary.outputs, { Service: "done", Inline: null, Note: "keep this output" });
  assert.equal(summary.nodes.inline.status, "done");
  assert.equal(summary.errors.length, 1);
  assert.equal(summary.errors[0].code, "output-save-failed");
  assert.equal(summary.errors[0].nodeId, "inline");
  assert.match(summary.errors[0].message, /could not save output "Inline"/);
  assert.equal(summary.errors[0].url, "data:image/png;base64," + PNG_B64, "the picture itself is still in the report");
  assert.equal(summary.runError.code, "output-save-failed");
  assert.equal(await readFile(join(cwd, "blocked"), "utf8"), "existing file");
});

test("CLI media downloads share the workflow timeout and keep the partial summary", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  // Each request fits the deadline on its own, but their combined time does not.
  // Allow for a cold fetch connection on a busy CI runner.
  srv.script("POST /render", {
    delayMs: 1500, json: { data: [{ url: srv.url + "/media/slow.png" }] },
  });
  srv.script("GET /media/slow.png", {
    delayMs: 2000, headers: { "content-type": "image/png" }, body: Buffer.from(PNG_B64, "base64"),
  });
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-output-timeout-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "graph.json"), JSON.stringify({
    nodes: [
      { id: "remote", type: "endpoint", name: "Remote", fields: { url: srv.url + "/render", mode: "image", prompt: "fixture" } },
      { id: "note", type: "text", name: "Note", fields: { text: "keep this output" } },
    ],
  }));
  const r = await runCli(["run", "graph.json", "--timeout", "3000", "--json"], { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(r.status, 1, r.stderr);
  const summary = JSON.parse(r.stdout);
  assert.deepEqual(summary.outputs, { Remote: null, Note: "keep this output" });
  assert.equal(summary.nodes.remote.status, "done");
  assert.equal(summary.errors.length, 1);
  assert.equal(summary.errors[0].code, "output-save-failed");
  assert.match(summary.errors[0].message, /run timed out after 3000ms/);
  assert.deepEqual(srv.requests.map(req => req.method + " " + req.path), ["POST /render", "GET /media/slow.png"]);
  await assert.rejects(stat(join(cwd, "noodle-out", "Remote.png")), { code: "ENOENT" });
});

test("CLI contract: a closed ⚖️ Decide gate exits 0 and reports gated, not failed", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/decisions", { json: { answers: { answer: { type: "noul", noul: 0.12 } }, usage: { input_tokens: 30, output_tokens: 0, cost: 0.000003 } } });
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-"));
  const graph = join(cwd, "gate.json");
  await writeFile(graph, JSON.stringify({
    nodes: [
      { id: "t", type: "text", fields: { text: "a dog" } },
      { id: "g", type: "decide", fields: { model: "liquid/d1", mode: "yesno", gate: true, question: "Is it a cat?" } },
      { id: "l", type: "llm", fields: { model: "gpt-x", prompt: "x" } },
    ],
    links: [
      { id: "l1", from: { node: "t", port: "text" }, to: { node: "g", port: "text" } },
      { id: "l2", from: { node: "g", port: "text" }, to: { node: "l", port: "prompt" } },
    ],
  }));
  t.after(() => rm(cwd, { recursive:true, force:true }));
  const r = await runCli(["run", graph, "--save-step", "g", "--save-step", "l"], { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  assert.deepEqual(s.errors, []);
  assert.equal(s.gated.length, 1);
  assert.equal(s.gated[0].nodeId, "g");
  assert.deepEqual(s.gated[0].skipped, ["l"]);
  assert.equal(s.nodes.g.status, "gated");
  assert.deepEqual(Object.keys(s.stepFiles), ["g"]);
  assert.equal(await readFile(join(cwd, s.stepFiles.g.text), "utf8"), "no");
  assert.equal(s.nodes.g.gate.yes, 0.12);
  assert.equal(s.nodes.l.status, "skipped");
  assert.equal(s.nodes.l.gatedBy, "g");
  assert.equal(s.outputs.LLM, null);
  assert.equal(s.costUsd, 0.000003);
  assert.match(r.stderr, /⛔ Decide \(g\) gated: gate closed/);
  assert.match(r.stderr, /⤼ LLM \(l\) skipped — gate g said no/);
  assert.ok(srv.requests.every((q) => q.path !== "/api/v1/chat/completions"));
});

test('CLI failure summary retains accepted job ID for recovery', async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script('POST /api/generate-video', { json: { runId: 'accepted-job', cost: 0.2 } });
  const cwd = await mkdtemp(join(tmpdir(), 'nanoodle-cli-'));
  const graphPath = join(cwd, 'g.json');
  await writeFile(graphPath, JSON.stringify({ nodes: [{ id: 'v', type: 'tvideo', fields: { model: 'test', prompt: 'hi' } }], links: [] }));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const r = await runCli(['run', graphPath, '--timeout', '1800'], { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(r.status, 1, r.stderr);
  const summary = JSON.parse(r.stdout);
  assert.equal(summary.nodes.v.runId, 'accepted-job');
  assert.equal(summary.nodes.v.status, 'error');
});

test("CLI rejects malformed or out-of-range --timeout before running the workflow", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  scriptStarterRoutes(srv);
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const value of ["nonsense", "", "  ", "500ms", "0x20", "Infinity", "-1", "2147483648", "1e-500"]) {
    const r = await runCli(["run", starterFixture, "--timeout", value, "--json"], {
      cwd, env: { NANOGPT_BASE_URL: srv.url },
    });
    assert.equal(r.status, 2, JSON.stringify(value));
    assert.equal(r.stdout, "", JSON.stringify(value));
    assert.match(r.stderr, /--timeout expects milliseconds between 0 and 2147483647/);
    assert.equal(srv.requests.length, 0);
  }
});

test("CLI reports a missing option value before another flag", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  scriptStarterRoutes(srv);
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const flag of ["--timeout", "--input", "--set", "--out", "--key", "--env-file"]) {
    const r = await runCli(["run", starterFixture, flag, "--json"], {
      cwd, env: { NANOGPT_BASE_URL: srv.url },
    });
    assert.equal(r.status, 2, flag);
    assert.equal(r.stdout, "", flag);
    assert.match(r.stderr, new RegExp(`${flag} expects a value`));
    assert.equal(srv.requests.length, 0);
  }
});

test("CLI preserves valid timeouts, dash-leading input names, and quiet JSON output", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const graph = join(cwd, "g.json");
  await writeFile(graph, JSON.stringify({ nodes: [{ id: "t", type: "text", name: "--prompt", fields: { text: "saved" } }] }));
  for (const value of ["0", "1500.5", "2e3", "2147483647"]) {
    const r = await runCli(["run", graph, "--timeout", value, "--input", "--prompt=--hello", "--json"], { cwd });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, "");
    assert.equal(JSON.parse(r.stdout).outputs["--prompt"], "--hello");
  }
});

test("CLI --pay JSON reports the original payment after a completion failure", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /v1/images/generations", {
    status: 402, json: { accepts: [{ scheme: "nano", payTo: "nano_test", paymentId: "pay_cli", amount: "1" }] },
  });
  srv.script("POST /api/x402/complete/pay_cli", {
    status: 502, headers: { "x-request-id": "request_cli" }, json: { error: "private provider error" },
  });
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-pay-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const graphPath = join(cwd, "g.json");
  await writeFile(graphPath, JSON.stringify({ nodes: [{ id: "n", type: "image", fields: { model: "test", prompt: "hi" } }] }));
  const r = await runCli(["run", graphPath, "--pay", "--json"], { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(r.status, 1, r.stderr);
  const summary = JSON.parse(r.stdout);
  assert.equal(summary.payments[0].paymentId, "pay_cli");
  assert.equal(summary.payments[0].statusUrl, srv.url + "/api/x402/status/pay_cli");
  assert.equal(summary.payments[0].status, "callback-returned");
  assert.equal(summary.payments[0].redeemed, false);
  assert.equal(summary.errors[0].requestId, "request_cli");
  assert.doesNotMatch(r.stdout, /nano_test|private provider error/);
});

test("CLI keeps the sprite poster and saves the animation only when produced", async t => {
  const sheet = await readFile(join(here, "fixtures/sprite-images/stack-animation.apng"));
  for (const animated of [true, false]) {
    // A fresh folder per run: a second run into the same folder never replaces Walk.png.
    const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-sprites-"));
    t.after(() => rm(cwd, { recursive:true, force:true }));
    const path = join(cwd, "sprite.json");
    const image = Buffer.from(animated ? sheet : readStackApng(sheet).png(0)).toString("base64");
    await writeFile(path, JSON.stringify({
      nodes:[
        { id:"source", type:"upload", fields:{ image:"data:image/png;base64," + image } },
        { id:"render", type:"sprite-stack-render", name:"Walk", fields:{ turntable:false } },
      ],
      links:[{ from:{ node:"source", port:"image" }, to:{ node:"render", port:"sheet" } }],
    }));
    const result = await runCli(["run", path, "--json", "--save-step", "render"], { cwd, env:{ NANOGPT_API_KEY:"" } });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const { outputs, extraOutputs, costUsd, stepFiles } = JSON.parse(result.stdout);
    assert.deepEqual(stepFiles.render, { image:outputs.Walk, ...extraOutputs?.render });
    assert.equal(costUsd, 0);
    assert.deepEqual(outputs, { Walk:join("noodle-out", "Walk.png") });
    assert.equal((await readFile(join(cwd, outputs.Walk))).toString("ascii",1,4), "PNG");
    if (animated) {
      const movie = join("noodle-out", "Walk_video.mp4");
      assert.deepEqual(extraOutputs, { render:{ video:movie } });
      assert.equal(MP4CAT.parseMp4(await readFile(join(cwd, movie))).tracks[0].samples.length, 3);
    } else assert.equal(extraOutputs, undefined);
  }
});

test('CLI inspect distinguishes a time gap from an explicit frame stride', async t => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-gap-"));
  t.after(() => rm(cwd, { recursive:true, force:true }));
  for (const stride of [undefined, "1", "60"]) {
    const graph = { nodes:[
      { id:"take", type:"vupload", fields:{} },
      { id:"frames", type:"vframes", fields:{ frames:"4", gap:"2.5", dir:"start", stride } },
    ], links:[{ from:{node:"take",port:"video"}, to:{node:"frames",port:"video"} }] };
    await writeFile(join(cwd, "g.json"), JSON.stringify(graph));
    const r = await runCli(["inspect", "g.json"], { cwd, env:{ NANOGPT_API_KEY:"" } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /frames\.gap\s+number\s+current: "2\.5"/);
    const line = r.stdout.split("\n").find(s => s.trim().startsWith("frames.stride "));
    assert.ok(line, r.stdout);
    if (stride === undefined) assert.doesNotMatch(line, /current:/);
    else assert.ok(line.includes('current: "' + stride + '"'), line);
  }
});

test('CLI saves every actual frame and reserves other primary names first', async t => {
  if (spawnSync("ffmpeg", ["-version"], { stdio:"ignore" }).error) return t.skip("needs ffmpeg");
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-cli-frames-"));
  t.after(() => rm(cwd, { recursive:true, force:true }));
  const graph = { nodes:[
    { id:"clip", type:"vupload", fields:{} },
    { id:"stills", type:"vframes", name:"Look", fields:{ frames:1, dir:"start", gap:0.25 } },
    { id:"cover", type:"vframes", name:"Look_frame2", fields:{ frames:1 } },
  ], links:["stills","cover"].map(node => ({ from:{node:"clip",port:"video"}, to:{node,port:"video"} })) };
  await writeFile(join(cwd,"g.json"), JSON.stringify(graph));
  const input = join(here,"fixtures/media/clipA.mp4");
  const result = await runCli(["run","g.json","--input","clip.video=@"+input,
    "--set","stills.frames=4","--out","frames","--json","--save-step","stills"], { cwd, env:{ NANOGPT_API_KEY:"" } });
  assert.equal(result.status, 0, result.stderr);
  const { outputs, frameFiles, costUsd, stepFiles } = JSON.parse(result.stdout);
  assert.deepEqual(Object.values(stepFiles.stills), frameFiles.Look);
  assert.equal(costUsd, 0);
  assert.deepEqual(outputs, { Look:join("frames","Look.jpg"), Look_frame2:join("frames","Look_frame2.jpg") });
  assert.equal(frameFiles.Look[0], outputs.Look);
  assert.equal(frameFiles.Look.length, 4);
  const files = [...frameFiles.Look, outputs.Look_frame2];
  assert.equal(new Set(files).size, 5);
  for (const file of files) assert.equal((await readFile(join(cwd, file))).readUInt16BE(0), 0xffd8);
});

test('CLI preserves distinct media outputs when sanitized filenames or suffixes collide', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'nanoodle-cli-'));
  const names = ['A B', 'A_B', 'A_B_2', 'a-b?', 'A-b!'];
  const bytes = names.map((name) => Buffer.concat([Buffer.from(PNG_B64, 'base64'), Buffer.from(name)]));
  const graphPath = join(cwd, 'g.json');
  await writeFile(graphPath, JSON.stringify({ nodes: names.map((name, i) => ({
    id: `n${i}`, type: 'upload', name, fields: { image: 'data:image/png;base64,' + bytes[i].toString('base64') },
  })), links: [] }));
  const r = await runCli(['run', graphPath, '--json'], { cwd });
  assert.equal(r.status, 0, r.stderr);
  const summary = JSON.parse(r.stdout);
  const paths = names.map(name => summary.outputs[name]);
  assert.equal(new Set(paths.map(path => path.toLowerCase())).size, names.length, 'every output receives a distinct path');
  for (let i = 0; i < names.length; i++) assert.deepEqual(await readFile(join(cwd, paths[i])), bytes[i], names[i]);
});

test('CLI accepts and summarizes prototype-named friendly input/output keys', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'nanoodle-cli-'));
  const graphPath = join(cwd, 'g.json');
  await writeFile(graphPath, JSON.stringify({ nodes: [{ id: '__proto__', type: 'text', name: '__proto__', fields: { text: 'stored' } }], links: [] }));
  const r = await runCli(['run', graphPath, '--input', '__proto__=supplied', '--json'], { cwd });
  assert.equal(r.status, 0, r.stderr);
  const summary = JSON.parse(r.stdout);
  assert.ok(Object.hasOwn(summary.outputs, '__proto__'));
  assert.equal(summary.outputs.__proto__, 'supplied');
  assert.ok(Object.hasOwn(summary.nodes, '__proto__'));
});

test("CLI uses a saved video catalog for resolution and the model's field names", async t => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-catalog-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const run = () => runCli(["run", "g.json", "--video-models", "models.json", "--json"],
    { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  const fields = { model: "film", prompt: "fish", duration: "5", aspect: "16:9", resolution: "480p" };
  await writeFile(join(cwd, "g.json"), JSON.stringify({ nodes: [{ id: "shot", type: "tvideo", fields }], links: [] }));
  for (const wrong of ["private contents", '{"data":[]}', '[{"id":"film"}]']) {
    await writeFile(join(cwd, "models.json"), wrong);
    const r = await run();
    assert.equal(r.status, 1);
    assert.match(JSON.stringify(JSON.parse(r.stdout).errors), /--video-models/);
    assert.doesNotMatch(r.stdout + r.stderr, /private contents/);
    assert.equal(srv.requests.length, 0);
  }
  const parameters = { resolution: {}, seconds: {}, orientation: {} };
  await writeFile(join(cwd, "models.json"), JSON.stringify({
    data: [{ id: "film", supported_parameters: { parameters } }],
  }));
  // Inspect the first request and intentionally stop before polling.
  srv.script("POST /api/generate-video", { status: 400, json: { error: "test stop" } });
  await run();
  assert.equal(srv.requests.length, 1);
  assert.deepEqual(srv.requests[0].json, {
    model: "film", prompt: "fish", seconds: "5", orientation: "16:9", resolution: "480p",
  });
});

test("--save-step keeps only the requested draft and reuses a final file without running twice", async t => {
  const srv = await startMockServer();
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-steps-"));
  t.after(() => srv.close());
  t.after(() => rm(cwd, { recursive: true, force: true }));
  scriptStarterRoutes(srv);
  const { status, stdout, stderr } = await runCli(["run", starterFixture, "--out", "work",
    "--save-step", "n2", "--save-step", "n3", "--save-step", "n2", "--json"],
    { cwd, env: { NANOGPT_BASE_URL: srv.url } });
  assert.equal(status, 0, stderr);
  const report = JSON.parse(stdout);
  assert.equal(srv.requests.length, 2);
  assert.deepEqual(Object.keys(report.outputs), ["Image"]);
  assert.deepEqual(report.stepFiles, { n2: {text: join("work", "step-n2.txt")}, n3: {image: report.outputs.Image} });
  assert.equal(await readFile(join(cwd, report.stepFiles.n2.text), "utf8"), "a vivid ramen-shop prompt");
  assert.deepEqual(await readFile(join(cwd, report.stepFiles.n3.image)), Buffer.from(PNG_B64, "base64"));
});

test("--save-step rejects a typo or unusable output path before any model call", async t => {
  const srv = await startMockServer();
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-invalid-step-"));
  t.after(() => srv.close());
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "taken"), "unchanged");
  for (const [id, out, msg] of [["n99", "folder", /--save-step.*n99/], ["n2", "taken", /taken/]]) {
    const r = await runCli(["run", starterFixture, "--save-step", id, "--out", out, "--json"],
      {cwd, env:{NANOGPT_BASE_URL:srv.url}});
    assert.equal(r.status, 1);
    const report = JSON.parse(r.stdout);
    assert.equal(report.costUsd, 0);
    assert.match(report.errors[0].message, msg);
    assert.deepEqual(report.nodes, {});
  }
  assert.equal(srv.requests.length, 0);
});

test("--save-step retains a finished draft if a later image fails", async t => {
  const srv = await startMockServer();
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-partial-step-"));
  t.after(() => srv.close());
  t.after(() => rm(cwd, { recursive: true, force: true }));
  srv.script("POST /api/v1/chat/completions", chatJson("an unfinished trip"));
  srv.script("POST /v1/images/generations", { status: 400, json: { error:"invalid drawing" } });
  const r = await runCli(["run", starterFixture, "--save-step", "n2", "--save-step", "n3"],
    {cwd, env:{NANOGPT_BASE_URL:srv.url}});
  assert.equal(r.status, 1);
  const report = JSON.parse(r.stdout);
  assert.equal(report.nodes.n3.status, "error");
  assert.deepEqual(Object.keys(report.stepFiles), ["n2"]);
  assert.equal(await readFile(join(cwd, report.stepFiles.n2.text), "utf8"), "an unfinished trip");
});

test("--save-step keeps the image that Vision reviewed and reports a failed download", async t => {
  const srv = await startMockServer();
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-review-"));
  t.after(() => srv.close());
  t.after(() => rm(cwd, { recursive:true, force:true }));
  await writeFile(join(cwd, "review.json"), JSON.stringify({
    nodes: [
      {id:"paint", type:"image", fields:{model:"fixture", prompt:"a lighthouse"}},
      {id:"review", type:"vision", name:"Notes", fields:{model:"fixture", prompt:"What do you see?"}},
    ],
    links:[{from:{node:"paint", port:"image"}, to:{node:"review", port:"image"}}],
  }));
  for (const missing of [false, true]) {
    const url = srv.url + "/picture?sig=private-fixture";
    srv.script("POST /v1/images/generations", {json:{data:[{url}], cost:0.02}});
    srv.script("POST /api/v1/chat/completions", chatJson("the light is on"));
    srv.script("GET /picture", missing ? {status:404} : {
      headers:{"content-type":"image/png"}, body:Buffer.from(PNG_B64, "base64"),
    });
    const r = await runCli(["run", "review.json", "--save-step", "paint", "--json"],
      {cwd, env:{NANOGPT_BASE_URL:srv.url}});
    assert.equal(r.status, Number(missing), r.stderr);
    const report = JSON.parse(r.stdout);
    assert.deepEqual(report.outputs, { Notes:"the light is on" });
    assert.doesNotMatch(r.stderr + JSON.stringify(report.errors.map(e => e.message)), /private-fixture/);
    const path = report.stepFiles.paint.image;
    if (missing) {
      assert.equal(path, null);
      assert.equal(report.errors[0].nodeId, "paint");
      assert.equal(report.errors[0].code, "output-save-failed");
      assert.equal(report.errors[0].url, url);
    } else {
      assert.equal(path, join("noodle-out", "step-paint.png"));
      assert.deepEqual(await readFile(join(cwd, path)), Buffer.from(PNG_B64, "base64"));
    }
  }
  assert.equal(srv.requests.length, 6);
});

test("--save-step writes distinct local files for arbitrary IDs and keeps old drafts", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "nanoodle-file-names-"));
  t.after(() => rm(cwd, { recursive:true, force:true }));
  const ids = ["A B", "a_B", "../draft", "__proto__", "constructor"];
  await writeFile(join(cwd, "graph.json"), JSON.stringify({
    nodes:ids.map((id, i) => ({id, name:"Note "+i, type:"text", fields:{text:"word "+i}})),
  }));
  await writeFile(join(cwd, "step-A_B.txt"), "precious");
  const r = await runCli(["run", "graph.json", "--out", ".", ...ids.flatMap(id => ["--save-step", id])], {cwd});
  assert.equal(r.status, 0, r.stderr);
  const {stepFiles} = JSON.parse(r.stdout);
  const paths = ids.map(id => stepFiles[id].text);
  assert.equal(new Set(paths.map(p => p.toLowerCase())).size, ids.length);
  assert.equal(await readFile(join(cwd, "step-A_B.txt"), "utf8"), "precious");
  for (const [i, p] of paths.entries()) {
    assert.equal(dirname(p), ".");
    assert.equal(await readFile(join(cwd, p), "utf8"), "word "+i);
  }
});
