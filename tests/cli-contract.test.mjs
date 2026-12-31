/**
 * The CLI contract shared by the JavaScript, Python and Rust executors, on this CLI: exit codes, one
 * JSON report with the same keys whatever happens, and how flags, files and keys are read.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cliFolder, runCli } from "./harness/cli.mjs";
import { PNG_B64, PNG_DATA_URL, chatJson, startMockServer } from "./harness/mock-server.mjs";
import { graphOf } from "./harness/stub-provider.mjs";

const REPORT_KEYS = ["contract", "outputs", "costUsd", "costExact", "remainingBalance", "errors", "gated",
  "promptTrims", "payments", "warnings", "runError", "nodes"];

const echo = graphOf([["n1", "text", { text: "hello" }, "Words"]]);
const ask = graphOf([["n1", "text", { text: "hello" }, "Words"], ["n2", "llm", { model: "m" }, "Answer"]], ["n1.text > n2.prompt"]);
const draw = graphOf([["n1", "text", { text: "a fox" }, "Words"], ["n2", "image", { model: "m", size: "1024x1024" }, "Picture"]], ["n1.text > n2.prompt"]);

async function provider(t) {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", chatJson("ok"));
  srv.script("POST /v1/images/generations", { json: { data: [{ b64_json: PNG_B64 }], cost: 0.02 } });
  return srv;
}

test("a finished, a failed and a refused run print the same report keys", async (t) => {
  const srv = await provider(t);
  srv.script("POST /v1/images/generations", { status: 500, body: "down" });
  const cwd = await cliFolder(t, { "echo.json": echo, "draw.json": draw });
  const net = ["--api-key", "test-key", "--base-url", srv.url];

  const done = await runCli(["run", "echo.json"], { cwd });
  const failed = await runCli(["run", "draw.json", ...net], { cwd });
  const refused = await runCli(["run", "echo.json", "--set", "n9.size=1"], { cwd });
  const missing = await runCli(["run", "nothing.json"], { cwd });
  assert.deepEqual([done, failed, refused, missing].map((r) => r.status), [0, 1, 1, 1]);
  for (const r of [done, failed, refused, missing]) {
    for (const key of REPORT_KEYS) assert.ok(key in r.report, key);
    assert.equal(r.report.contract, 1);
  }
  assert.equal(done.report.runError, null);
  assert.deepEqual(done.report.nodes.n1, { status: "done", ms: done.report.nodes.n1.ms, costUsd: null, error: null, runId: null });
  assert.equal(failed.report.runError.code, "http");
  assert.equal(failed.report.costExact, false);
  assert.equal(refused.report.runError.code, "unknown-setting");
  assert.equal(refused.report.costExact, true);
  assert.equal(missing.report.runError.code, "file-not-found");
  assert.deepEqual(missing.report.nodes, {});
});

test("wrong usage exits 2 with the reason and a short usage, and prints no report", async (t) => {
  const cwd = await cliFolder(t, { "echo.json": echo });
  for (const [args, reason] of [
    [[], /no command given/],
    [["rnu", "echo.json"], /unknown command: rnu/],
    [["run"], /run needs a graph/],
    [["run", "echo.json", "--nope"], /unknown flag: --nope/],
    [["run", "echo.json", "--inp", "a=b"], /unknown flag: --inp/],
    [["run", "echo.json", "second.json"], /unexpected argument: second\.json/],
    [["run", "echo.json", "--input", "Words"], /--input expects key=value/],
    [["run", "echo.json", "--json=yes"], /--json takes no value/],
    [["run", "echo.json", "--out="], /--out expects a value/],
    [["run", "echo.json", "--max-concurrency", "0"], /--max-concurrency expects a whole number/],
    [["run", "echo.json", "--timeout-ms", "soon"], /--timeout-ms expects milliseconds/],
    [["inspect", "echo.json", "--save-step", "n1"], /--save-step is a run option/],
  ]) {
    const r = await runCli(args, { cwd });
    assert.equal(r.status, 2, args.join(" "));
    assert.equal(r.stdout, "", args.join(" "));
    assert.match(r.stderr, reason);
    assert.match(r.stderr, /usage:\n {2}nanoodle run/);
  }
});

test("--help after a command exits 0 and ends with where the docs are", async (t) => {
  const cwd = await cliFolder(t);
  for (const args of [["--help"], ["run", "--help"], ["inspect", "x.json", "-h"], ["init", "--help"]]) {
    const r = await runCli(args, { cwd });
    assert.equal(r.status, 0);
    assert.match(r.stdout.trimEnd().split("\n").at(-1), /^Docs: .*docs and https:\/\//);
  }
});

test("every flag reads as --flag value and --flag=value, and a value may hold more equals signs", async (t) => {
  const cwd = await cliFolder(t, { "echo.json": echo });
  for (const args of [["--input", "Words=a=b"], ["--input=Words=a=b"], ["--input=n1.text=a=b", "--timeout=5000", "--max-concurrency=1"]]) {
    const r = await runCli(["run", "echo.json", ...args], { cwd });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.report.outputs.Words, "a=b");
  }
});

test("@file is read by what the input takes, and @@ writes a text that starts with @", async (t) => {
  const pick = graphOf([["n1", "text", { text: "" }, "Words"], ["n2", "upload", {}, "Photo"], ["n3", "join", { sep: "-" }, "Both"]], ["n1.text > n3.a", "n1.text > n3.b"]);
  const cwd = await cliFolder(t, {
    "g.json": pick, "notes.png": "words in a file with a picture's name", "photo.txt": Buffer.from(PNG_B64, "base64"),
    "sep.txt": " + ", "bad.txt": Buffer.from([0x61, 0xff]),
  });
  const run = (...args) => runCli(["run", "g.json", ...args], { cwd });

  const read = await run("--input", "Words=@notes.png", "--input", "Photo=@photo.txt", "--set", "n3.sep=@sep.txt");
  assert.equal(read.status, 0, read.stderr);
  const words = "words in a file with a picture's name";
  assert.equal(read.report.outputs.Both, `${words} + ${words}`);
  assert.match(read.report.outputs.Photo, /\.png$/, "the bytes say what the picture is");

  const literal = await run("--input", "Words=@@home", "--input", "Photo=" + PNG_DATA_URL, "--set", "n3.sep=@@");
  assert.equal(literal.report.outputs.Both, "@home@@home");

  for (const [arg, code] of [["Words=@none.txt", "file-not-found"], ["Words=@.", "file-unreadable"], ["Words=@bad.txt", "invalid-input"]]) {
    const r = await run("--input", arg);
    assert.equal(r.status, 1);
    assert.equal(r.report.runError.code, code, arg);
    assert.match(r.report.runError.message, /Words/);
  }
});

test("the key comes from the flag, then the env file, then the environment, and is never printed", async (t) => {
  const srv = await provider(t);
  const cwd = await cliFolder(t, { "ask.json": ask, "keys.env": "NANOGPT_API_KEY=file-key-1\n" });
  const env = { NANOGPT_BASE_URL: srv.url, NANOGPT_API_KEY: "  ambient-key-1  " };
  const sent = async (...args) => {
    srv.requests.length = 0;
    const r = await runCli(["run", "ask.json", ...args], { cwd, env });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /(?:flag|file|ambient)-key-1/);
    return { key: srv.requests[0].headers["x-api-key"], stderr: r.stderr };
  };
  assert.equal((await sent("--api-key", "flag-key-1", "--env-file", "keys.env")).key, "flag-key-1");
  const file = await sent("--env-file", "keys.env", "--json");
  assert.equal(file.key, "file-key-1");
  assert.match(file.stderr, /warning: using the key from keys\.env/);
  assert.equal((await sent()).key, "ambient-key-1");
  assert.equal((await sent("--api-key", " ")).key, "ambient-key-1", "a blank flag is no key");
});

test("--catalog takes lists by kind and refuses what is not a model list without repeating it", async (t) => {
  const srv = await provider(t);
  const see = graphOf([["p", "upload", { image: PNG_DATA_URL }], ["n2", "llm", { model: "blind", prompt: "what is it" }, "Answer"]], ["p.image > n2.img1"]);
  const cwd = await cliFolder(t, {
    "see.json": see, "models.json": { chat: [{ id: "blind", capabilities: { vision: false } }] }, "wrong.json": { secret: "do-not-print" }, "bad.json": { chat: "x" },
  });
  const run = (file) => runCli(["run", "see.json", "--api-key=test-key", "--base-url=" + srv.url, "--catalog=" + file], { cwd });
  const refused = await run("models.json");
  assert.equal(refused.report.runError.code, "unsupported-model-input", refused.stderr);
  for (const file of ["wrong.json", "bad.json"]) {
    const r = await run(file);
    assert.equal(r.report.runError.code, "invalid-input");
    assert.doesNotMatch(r.stdout + r.stderr, /do-not-print/);
  }
  assert.equal(srv.requests.length, 0);
});

test("--submit-timeout-ms and --poll-interval-ms reach the client", async (t) => {
  const srv = await provider(t);
  srv.script("POST /api/v1/chat/completions", { ...chatJson("late"), delayMs: 6000 });
  srv.script("POST /api/generate-video", { json: { runId: "job-1", cost: 0.1 } });
  srv.script("GET /api/video/status", [{ json: { data: { status: "IN_PROGRESS" } } }, { json: { data: { status: "IN_PROGRESS" } } },
    { json: { data: { status: "COMPLETED", output: { video: { url: srv.url + "/clip.mp4" } } } } }]);
  srv.script("GET /clip.mp4", { body: Buffer.from("clip"), headers: { "content-type": "video/mp4" } });
  const film = graphOf([["n1", "tvideo", { model: "m", prompt: "a fox" }, "Clip"]]);
  const cwd = await cliFolder(t, { "ask.json": ask, "film.json": film });
  const net = ["--api-key", "test-key", "--base-url", srv.url];

  const late = await runCli(["run", "ask.json", ...net, "--submit-timeout-ms", "1500"], { cwd }); // a busy computer needs time to connect, and before that nothing is billed
  assert.equal(late.report.runError.code, "timeout", late.stderr);
  assert.equal(late.report.costExact, false, "it may have been billed");

  const started = performance.now();
  const polled = await runCli(["run", "film.json", ...net, "--poll-interval-ms", "5"], { cwd });
  assert.equal(polled.status, 0, polled.stderr);
  assert.ok(performance.now() - started < 9000, "the usual waits take ten seconds or more");
});

test("an --out that cannot be used is refused before anything is paid for", async (t) => {
  const srv = await provider(t);
  const cwd = await cliFolder(t, { "draw.json": draw, taken: "a file" });
  const r = await runCli(["run", "draw.json", "--api-key", "test-key", "--base-url", srv.url, "--out", "taken/deeper"], { cwd });
  assert.equal(r.status, 1);
  assert.equal(r.report.runError.code, "output-save-failed");
  assert.equal(srv.requests.length, 0);
});

test("a paid picture that could not be saved is still in the report", async (t) => {
  const srv = await provider(t);
  const cwd = await cliFolder(t, { "draw.json": draw });
  // The folder is lost while the picture is being made.
  srv.script("POST /v1/images/generations", async () => {
    await writeFile(join(cwd, "out"), "not a folder");
    return { json: { data: [{ b64_json: PNG_B64 }], cost: 0.02 } };
  });
  const r = await runCli(["run", "draw.json", "--api-key", "test-key", "--base-url", srv.url, "--out", "out"], { cwd });
  assert.equal(r.status, 1);
  assert.equal(r.report.runError.code, "output-save-failed");
  assert.equal(r.report.outputs.Picture, null);
  assert.equal(r.report.costUsd, 0.02);
  const entry = r.report.errors.find((e) => e.code === "output-save-failed");
  assert.equal(entry.url, PNG_DATA_URL);
  assert.ok(!entry.message.includes(PNG_B64));
});

test("a picture that finished before --timeout-ms ran out is saved", async (t) => {
  const srv = await provider(t);
  srv.script("POST /api/v1/chat/completions", { ...chatJson("late"), delayMs: 5000 });
  const both = graphOf([["a", "image", { model: "m", prompt: "a fox" }, "Picture"], ["b", "llm", { model: "m", prompt: "hi" }, "Answer"]]);
  const cwd = await cliFolder(t, { "both.json": both });
  const r = await runCli(["run", "both.json", "--api-key", "test-key", "--base-url", srv.url, "--timeout-ms", "1500"], { cwd });
  assert.equal(r.status, 1);
  assert.equal(r.report.runError.code, "timeout");
  assert.equal((await readFile(join(cwd, r.report.outputs.Picture))).toString("base64"), PNG_B64);
});

test("inspect keeps malformed defaults even when a field shadows toString", async (t) => {
  const value = { toString: "3" };
  const odd = graphOf([["t", "text", { text: value }], ["a", "lipsync", { duration: value }],
    ["d", "decide", { model: value }], ["m", "model3d", { model: value }], ["i", "inpaint", { model: value }],
    ["e", "endpoint", { mode: [value], url: value }]]);
  const cwd = await cliFolder(t, { "odd.json": odd });
  const json = await runCli(["inspect", "odd.json", "--json"], { cwd });
  assert.equal(json.status, 0, json.stderr);
  const { inputs, settings, outputs } = json.report;
  assert.deepEqual(inputs.find(i => i.nodeId === "t").def, value);
  for (const key of ["a.duration", "d.model", "m.model", "i.model", "e.url", "e.mode"]) {
    assert.deepEqual(settings.find(s => s.key === key).def, key === "e.mode" ? [value] : value, key);
  }
  assert.deepEqual(outputs.find(o => o.nodeId === "e").ports, [{ name: "text", type: "text" }]);
  const text = await runCli(["inspect", "odd.json"], { cwd });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /default: \{"toString":"3"\}/);
});

test("inspect --json names a cycle and an unknown step, and a failed one has the same lists, empty", async (t) => {
  const odd = graphOf([["a", "llm", { model: "m" }], ["b", "llm", { model: "m" }], ["c", "from-the-future"]], ["a.text > b.prompt", "b.text > a.prompt"]);
  const cwd = await cliFolder(t, { "odd.json": odd });
  await mkdir(join(cwd, "folder"));
  const ok = await runCli(["inspect", "odd.json", "--json"], { cwd });
  assert.equal(ok.status, 0);
  assert.deepEqual(ok.report.warnings.map((w) => w.code), ["unknown-node-type", "cycle"]);
  assert.deepEqual(ok.report.nodes[0], { id: "a", type: "llm", name: null });
  const bad = await runCli(["inspect", "folder", "--json"], { cwd });
  assert.equal(bad.status, 1);
  assert.deepEqual({ ...bad.report, runError: bad.report.runError.code },
    { contract: 1, inputs: [], outputs: [], settings: [], nodes: [], warnings: [], runError: "file-unreadable" });
});
