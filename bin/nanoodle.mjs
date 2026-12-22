#!/usr/bin/env node
/**
 * nanoodle CLI — run and inspect noodle-graph.json workflows and share links.
 *
 *   nanoodle run graph.json --input Text="a cozy ramen shop" --out ./noodle-out
 *   nanoodle inspect "$link"
 *   nanoodle inspect graph.json
 *   nanoodle init [path]
 *
 * Contract: media outputs are written under --out (default ./noodle-out); a JSON
 * run summary always goes to stdout; progress/log lines go to stderr; exit 0 on
 * success, 1 on failure.
 *
 * API key: NANOGPT_API_KEY env var, --key <key>, or --env-file <path> (.env-style file).
 * Precedence: --key > --env-file > NANOGPT_API_KEY. NANOGPT_BASE_URL overrides the API host.
 */
import { access, constants, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import process from "node:process";
import { MEDIA_INPUT_KINDS } from "../src/io.mjs";
import { selectSteps, stepValues } from "./steps.mjs";
import { Workflow, NanoodleError, RunError, mediaFromFile } from "../src/index.mjs";
import { MediaRef, extForMime, sniffMime } from "../src/media.mjs";
import { startDeadline, throwIfAborted } from "../src/deadline.mjs";

// Node schedules a 1 ms timer for delays above the signed 32-bit limit.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

const HELP = `nanoodle — run nanoodle.com visual AI workflows from the terminal

usage:
  nanoodle run <graph.json|share-url> [--input k=v]... [--set k=v]... [--out dir] [--save-step ID]... [--json] [--key K] [--env-file path] [--pay] [--video-models file] [--timeout ms]
  nanoodle inspect <graph.json|share-url> [--video-models file]
  nanoodle init [path]
  nanoodle --help | --version

commands:
  run       execute a workflow (local steps are free, provider calls can cost money)
  inspect   show inputs, outputs and settings without running models. Short links need a connection
  init      write the starter graph (text → LLM prompt-writer → image) to path (default ./noodle-graph.json)

flags:
  --input k=v   set a workflow input ("Text=hello", "n2.system=@notes.txt"; @path reads a file —
                media files ride as media, .txt/.md/.json as text)
  --set k=v     override a setting ("n3.sep=, ", "n3.size=2k")
  --out dir     media directory for images, sprite videos and all extracted frames (default ./noodle-out)
  --save-step ID  keep this step’s result under --out, even if another step uses it
                (repeat for more steps. Find IDs under Nodes in inspect)
  --json        quiet mode: skip progress/log lines on stderr
                (the JSON run summary is always printed to stdout either way)
  --key K       NanoGPT API key (defaults to NANOGPT_API_KEY)
  --env-file p  read NANOGPT_API_KEY from a .env-style file (--key wins if both given)
  --pay         accountless run — no API key or account: each paid call prints a Nano (XNO)
                invoice as a scannable QR + nano: URI on stderr and waits for the deposit
                (x402; ignores any configured key; self-custody wallet does the send)
  --video-models file
                use a saved /api/v1/video-models response for supported video settings
                such as resolution, duration and reference images
  --timeout ms  run and media-download timeout (0 disables it; maximum ${MAX_TIMEOUT_MS} ms)

examples:
  # Free. Download https://nanoodle.com/guide/greeting.json, then try the saved file.
  nanoodle inspect greeting.json
  nanoodle run greeting.json --input "n2.text=reader!"

  # Free. Create a poster workflow in an empty folder and check its inputs.
  nanoodle init && nanoodle inspect noodle-graph.json

  # Paid. With NANOGPT_API_KEY set, the starter calls a text model and an image model.
  nanoodle run noodle-graph.json --input Text="a cozy ramen shop on a rainy night"

  # Paid. Read your instructions from style.txt, choose a size and save the image.
  nanoodle run noodle-graph.json --input n2.system=@style.txt --set n3.size=2k --out ./renders

  # Paid. To use a Nano invoice, review the amount and destination in your wallet.
  nanoodle run noodle-graph.json --input Text="a paper dragon" --pay

To inspect a full share link in Bash, type read -r link, paste the link on the next
line, then run nanoodle inspect "$link". Links such as https://nanoodle.com/#g=
need the entire value after the equals sign. Full #g=, #j= and #a= links decode
locally. Short links need a lookup. For #library=, #field= and #example=, open
the link in the editor and use Save to get the JSON file.
Exit codes: 0 success, 1 failure, 130 stopped with Ctrl-C (finished outputs and job ids are
still reported; a second Ctrl-C quits at once).`;

function usage(code = 1) {
  (code === 0 ? console.log : console.error)(HELP);
  process.exit(code);
}

function skipExplanation({ reason, gatedBy, error }) {
  if (reason === "error") return `after failing: ${error}`;
  if (reason === "branch") return "— its branch was not chosen";
  return `— gate ${gatedBy} said no`;
}

/** Refuse an output folder that cannot be used while the run is still free. Creates nothing. */
async function assertWritable(dir) {
  for (let at = resolve(dir); ; at = dirname(at)) {
    try {
      if (!(await stat(at)).isDirectory()) throw Object.assign(new Error(`${at} is not a folder`), { code: "ENOTDIR" });
      await access(at, constants.W_OK | constants.X_OK);
      return;
    } catch (e) {
      if (e.code === "ENOENT" && dirname(at) !== at) continue; // it will be created inside its parent
      throw new NanoodleError(`cannot save outputs in ${dir}: ${e.message}`, { code: "output-save-failed", cause: e });
    }
  }
}

function parseKv(arg, flag) {
  const eq = arg.indexOf("=");
  if (eq < 1) { console.error(`${flag} expects key=value, got: ${arg}`); process.exit(1); }
  return [arg.slice(0, eq), arg.slice(eq + 1)];
}

function parseTimeout(value) {
  const decimal = /^(?<mantissa>[+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:e[+-]?\d+)?$/i.exec(value.trim());
  const timeoutMs = Number(value);
  if (!decimal || timeoutMs < 0 || timeoutMs > MAX_TIMEOUT_MS ||
      (timeoutMs === 0 && /[1-9]/.test(decimal.groups.mantissa))) {
    console.error(`--timeout expects milliseconds between 0 and ${MAX_TIMEOUT_MS}`);
    usage();
  }
  return timeoutMs;
}

const TEXT_EXT = new Set([".txt", ".md", ".json", ".csv", ".html", ".xml"]);

async function resolveValue(key, v) {
  if (!v.startsWith("@")) return v;
  const path = v.slice(1);
  try {
    if (TEXT_EXT.has(extname(path).toLowerCase())) return await readFile(path, "utf8");
    return await mediaFromFile(path);
  } catch (e) {
    throw new NanoodleError(`--input "${key}": cannot read ${path} — ${fileProblem(e)}`, e?.code ? { code: e.code } : {});
  }
}

function fileProblem(e) {
  if (e?.code === "ENOENT") return "file not found (ENOENT)";
  if (e?.code === "EISDIR") return "it is a folder (EISDIR)";
  return e?.message || String(e);
}

// The library speaks to JavaScript callers. Say the same thing in terms of this CLI.
function cliMessage(error) {
  if (error?.code === "no-key") {
    return "no API key — this workflow calls the NanoGPT API. Set NANOGPT_API_KEY, or pass --key K or " +
      "--env-file path (get a key at https://nano-gpt.com), or use --pay for an accountless Nano invoice";
  }
  return error?.message || String(error);
}

// Inspect and Run stay offline until the graph or provider needs a request.
// Accept the public endpoint response or its data array. Do not echo file
// contents on error, even when the user passed the wrong file.
async function videoCatalog(file) {
  if (file == null) return undefined;
  let data;
  try {
    data = JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw new NanoodleError("Could not read --video-models. Supply a local JSON file from /api/v1/video-models.");
  }
  const video = Array.isArray(data) ? data : data?.data;
  if (!Array.isArray(video) || !video.length || video.some(row => typeof row?.id !== "string" || !row.id.trim())
      || !video.some(row => {
        const params = row.supported_parameters?.parameters;
        return params && typeof params === "object" && !Array.isArray(params);
      })) {
    throw new NanoodleError("Invalid --video-models file. Save the JSON response from /api/v1/video-models.");
  }
  return { video };
}

/**
 * The NANOGPT_API_KEY value in .env text, read the way dotenv and Node's own
 * --env-file read it: an optional `export`, single or double quotes, a ` #`
 * comment after an unquoted value, CRLF line ends, and the last entry wins.
 * Returns null when there is no entry and "" when it is empty.
 */
function envFileKey(text) {
  let value = null;
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?NANOGPT_API_KEY\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const raw = m[1].trim();
    const quoted = /^(["'`])(.*?)\1/.exec(raw);
    value = quoted ? quoted[2].trim() : raw.replace(/\s+#.*$/, "").trim();
  }
  return value;
}

async function loadWorkflow(graphPath, { keyFlag, envFile, pay, videoModels }) {
  // key precedence: --key > --env-file > NANOGPT_API_KEY (.env syntax: see envFileKey)
  let apiKey = keyFlag ?? process.env.NANOGPT_API_KEY;
  if (envFile && keyFlag == null) {
    let envText;
    try { envText = await readFile(envFile, "utf8"); }
    catch (e) { throw new NanoodleError(`--env-file: cannot read ${envFile}: ${e.message}`, { code: e.code }); }
    const found = envFileKey(envText);
    if (found == null) throw new NanoodleError(`--env-file: no NANOGPT_API_KEY entry in ${envFile}`);
    if (!found) throw new NanoodleError(`--env-file: NANOGPT_API_KEY is empty in ${envFile}`);
    apiKey = found;
  }

  // --pay = accountless x402: the key (flag or env) is deliberately ignored, each paid call
  // prints a Nano invoice on stderr and the run resumes once the deposit is seen on-chain.
  // The send happens in the user's own wallet — the CLI never asks for a seed or key.
  let payment;
  if (pay) {
    apiKey = null; // null, not undefined — undefined would let Workflow's NANOGPT_API_KEY env fallback re-inject a key
    const { qrTerminal } = await import("../src/qr.mjs");
    payment = async (inv) => {
      const mins = inv.expiresAt ? Math.max(1, Math.round((inv.expiresAt - Date.now()) / 60000)) : null;
      console.error(`\n⚡ payment required: ${inv.amount || inv.amountRaw + " raw"}${inv.amountUsd != null ? ` (~$${inv.amountUsd})` : ""}`);
      console.error(qrTerminal(inv.uri));
      console.error("scan with your Nano wallet (dark terminals scan best), or send to:");
      console.error("  " + inv.payTo);
      console.error("  " + inv.uri);
      if (inv.explorerUrl) console.error("  explorer: " + inv.explorerUrl);
      console.error(`waiting for the deposit…${mins ? ` (invoice expires in ~${mins} min,` : " ("}Ctrl-C aborts)\n`);
    };
  }

  return Workflow.load(graphPath, { apiKey, payment, baseUrl: process.env.NANOGPT_BASE_URL || undefined,
    catalog: await videoCatalog(videoModels) });
}

function printRunSummary(result, outputs, outputErrors = [], frameFiles = {}, extraOutputs = {}, stepFiles = {}) {
  console.log(JSON.stringify({
    outputs,
    ...(Object.keys(frameFiles).length ? { frameFiles } : {}),
    ...(Object.keys(extraOutputs).length ? { extraOutputs } : {}),
    ...(Object.keys(stepFiles).length ? { stepFiles } : {}),
    costUsd: result.costUsd,
    costExact: result.costExact,
    remainingBalance: result.remainingBalance,
    errors: [...result.errors, ...outputErrors],
    gated: result.gated || [],
    ...(result.payments?.length ? { payments: result.payments } : {}),
    nodes: Object.fromEntries(Object.entries(result.nodes).map(([id, r]) => [id, {
      status: r.status, ms: r.ms, costUsd: r.costUsd, error: r.error,
      ...(r.runId != null ? { runId: r.runId } : {}),
      ...(r.gate ? { gate: r.gate } : {}), ...(r.gatedBy ? { gatedBy: r.gatedBy } : {}),
    }])),
  }, null, 2));
}

function reportUnstartedRun(error) {
  const message = cliMessage(error);
  const { code, nodeId, nodeType } = error ?? {};
  console.error("error: " + message);
  printRunSummary({
    costUsd: 0, costExact: true, remainingBalance: null, nodes: {},
    errors: [{ message, code, nodeId, nodeType }],
  }, {});
  process.exitCode = 1;
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv.shift();
  if (cmd === "--version") {
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    console.log(`nanoodle ${pkg.version}`);
    process.exit(0);
  }
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") usage(cmd ? 0 : 1);

  if (cmd === "init") {
    const dest = argv[0] ?? "noodle-graph.json";
    if (argv.length > 1 || dest.startsWith("-")) usage();
    // the template is the same starter graph the tests exercise (tests/fixtures/starter-graph.json)
    const tpl = await readFile(new URL("../templates/starter-graph.json", import.meta.url), "utf8");
    try {
      await writeFile(dest, tpl, { flag: "wx" }); // never overwrite
    } catch (e) {
      if (e.code === "EEXIST") { console.error(`init: ${dest} already exists — not overwriting`); process.exit(1); }
      const why = e.code === "ENOENT" ? "its folder does not exist (ENOENT)" : fileProblem(e);
      console.error(`init: cannot write ${dest} — ${why}`);
      process.exit(1);
    }
    console.log(dest);
    console.error(`wrote ${dest} — starter graph (text → LLM prompt-writer → image)
next: nanoodle inspect ${dest}
then: NANOGPT_API_KEY=... nanoodle run ${dest} --input Text="your idea"`);
    return;
  }

  if (cmd !== "run" && cmd !== "inspect") {
    console.error(`${cmd.startsWith("-") ? "unknown flag" : "unknown command"}: ${cmd} (commands: run, inspect, init)\n`);
    usage();
  }

  let graphPath = null, outDir = null, quiet = false, keyFlag = null, envFile = null, videoModels, timeoutMs, pay = false;
  const inputArgs = [], setArgs = [], stepIds = [];
  let i = 0;
  const val = (flag) => {
    const v = argv[++i];
    if (v === undefined || handlers.has(v) || ["--help", "-h", "--version"].includes(v)) {
      console.error(`${flag} expects a value`);
      usage();
    }
    return v;
  };
  const handlers = new Map([
    ["--input", flag => inputArgs.push(val(flag))],
    ["--set", flag => setArgs.push(val(flag))],
    ["--save-step", flag => stepIds.push(val(flag))],
    ["--out", flag => { outDir = val(flag); }],
    ["--json", () => { quiet = true; }],
    ["--key", flag => { keyFlag = val(flag); }],
    ["--env-file", flag => { envFile = val(flag); }],
    ["--video-models", flag => { videoModels = val(flag); }],
    ["--pay", () => { pay = true; }],
    ["--timeout", flag => { timeoutMs = parseTimeout(val(flag)); }],
  ]);
  for (; i < argv.length; i++) {
    const a = argv[i];
    const handle = handlers.get(a);
    if (handle) handle(a);
    else if (a.startsWith("-")) { console.error("unknown flag: " + a); usage(); }
    else if (!graphPath) graphPath = a;
    else { console.error("unexpected argument: " + a); usage(); }
  }
  if (!graphPath) usage();
  if (cmd === "inspect" && stepIds.length) throw new NanoodleError("--save-step is a run option");

  let wf;
  try {
    wf = await loadWorkflow(graphPath, { keyFlag, envFile, pay, videoModels });
  } catch (e) {
    if (cmd === "inspect") throw e;
    return reportUnstartedRun(e);
  }

  if (cmd === "inspect") {
    const pad = (s, n) => String(s).padEnd(n);
    // Media defaults are data: URLs (megabytes of base64) — summarize instead of dumping,
    // and tell the caller HOW to supply an unfilled media input, right in the listing.
    const fmtSize = (chars) => chars >= 1024 * 1024
      ? (chars / 1024 / 1024).toFixed(1) + " MB" : Math.max(1, Math.round(chars / 1024)) + " KB";
    const describeDefault = (i) => {
      if (i.def == null) return null;
      const s = String(i.def);
      if (!MEDIA_INPUT_KINDS.has(i.kind)) return `default: ${JSON.stringify(i.def)}`;
      if (/^data:/i.test(s)) {
        const mime = (s.match(/^data:([^;,]+)/) || [])[1] || i.kind;
        return `prefilled: inline ${mime} (${fmtSize(s.length)})`;
      }
      return `prefilled: ${s.length > 60 ? s.slice(0, 57) + "…" : s}`;
    };
    console.log("Inputs:");
    for (const i of wf.inputs) {
      const extras = [i.optional ? "optional" : "required", describeDefault(i),
        i.options ? `options: ${i.options.join(" | ")}` : null,
        MEDIA_INPUT_KINDS.has(i.kind) && i.def == null ? `supply: --input "${i.key}=@file"` : null,
      ].filter(Boolean).join(", ");
      console.log(`  ${pad('"' + i.key + '"', 26)} ${pad(i.nodeId + "." + i.field, 16)} ${pad(i.kind, 9)} ${extras}`);
    }
    if (!wf.inputs.length) console.log("  (none)");
    console.log("Outputs:");
    for (const o of wf.outputs) {
      console.log(`  ${pad('"' + o.key + '"', 26)} ${pad(o.nodeId, 16)} ${o.type} → ${o.ports.map((p) => p.name + ":" + p.type).join(", ")}`);
    }
    if (!wf.outputs.length) console.log("  (none)");
    console.log("Settings:");
    for (const s of wf.settings) {
      const extras = [s.def != null && s.def !== "" ? `current: ${JSON.stringify(s.def)}` : null,
        s.options ? `${s.open ? "suggested" : "options"}: ${s.options.join(" | ")}` : null].filter(Boolean).join(", ");
      console.log(`  ${pad(s.key, 26)} ${pad(s.kind, 9)} ${extras}`);
    }
    if (!wf.settings.length) console.log("  (none)");
    console.log("Nodes:");
    for (const n of wf.graph.nodes) {
      console.log(`  ${pad(n.id, 5)} ${pad(n.type, 13)} ${n.name ? '"' + n.name + '"' : ""}`);
    }
    for (const w of wf.warnings) console.log("warning: " + w);
    return;
  }

  // ---- run ----
  const dir = outDir ?? "noodle-out";
  let result, steps;
  let started = false;
  let runStartedAt;
  // Ctrl-C stops the run instead of killing the process: a job NanoGPT already
  // accepted keeps running (and is billed) there, so its id must reach the summary,
  // and outputs that already finished are still saved. A second Ctrl-C quits at once.
  const stop = new AbortController();
  let interrupted = null;
  const onSignal = (sig) => {
    if (interrupted) {
      console.error(`${sig} again — quitting without saving`);
      process.exit(130);
    }
    interrupted = sig;
    console.error(`\n${sig}: stopping the run. Jobs already sent to NanoGPT keep running there and are billed;`
      + " the summary lists their job ids. Finished outputs are still saved. Press Ctrl-C again to quit now.");
    stop.abort(new NanoodleError(`run cancelled (${sig})`, { code: "cancelled" }));
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  const pollStatus = new Map();
  try {
    const inputs = Object.create(null);
    for (const arg of inputArgs) {
      const [k, v] = parseKv(arg, "--input");
      inputs[k] = await resolveValue(k, v);
    }
    const settings = Object.create(null);
    for (const arg of setArgs) {
      const [k, v] = parseKv(arg, "--set");
      settings[k] = v;
    }
    steps = selectSteps(wf.graph, stepIds);
    if (steps.length) {
      await mkdir(dir, { recursive: true });
      await access(dir, constants.W_OK | constants.X_OK);
    }
    if (outDir != null || wf.outputs.some((o) => o.ports.some((p) => p.type !== "text"))) await assertWritable(dir);
    runStartedAt = performance.now();
    result = await wf.run(inputs, {
      settings, timeoutMs, signal: stop.signal,
      onProgress: (e) => {
        if (e.type === "node-start") started = true;
        if (quiet) return;
        if (e.type === "node-start") console.error(`▶ ${e.name} (${e.nodeId})`);
        // A long video or 3D job is otherwise silent for minutes, and its id is the
        // only way to find it again if this process dies.
        if (e.type === "node-run-id") console.error(`⧗ ${e.name} (${e.nodeId}) job ${e.runId} submitted`);
        if (e.type === "poll" && e.status && pollStatus.get(e.nodeId) !== e.status) {
          pollStatus.set(e.nodeId, e.status);
          console.error(`⧗ ${e.name} (${e.nodeId}) ${e.status.toLowerCase()} after ${Math.round(e.elapsedMs / 1000)}s`);
        }
        if (e.type === "node-done") console.error(`✔ ${e.name} (${e.nodeId}) ${e.ms}ms${e.costUsd != null ? ` $${e.costUsd}` : ""}`);
        if (e.type === "node-error") console.error(`✖ ${e.name} (${e.nodeId}): ${e.error}`);
        if (e.type === "node-gated") console.error(`⛔ ${e.name} (${e.nodeId}) gated: ${e.message}${e.costUsd != null ? ` $${e.costUsd}` : ""}`);
        if (e.type === "node-skipped") console.error(`⤼ ${e.name} (${e.nodeId}) skipped ${skipExplanation(e)}`);
      },
    });
  } catch (e) {
    if (e instanceof RunError && e.result) {
      // RunError messages for a failed output already start with "run failed —".
      console.error(interrupted ? "run stopped: " + e.message
        : /^run failed\b/.test(e.message) ? e.message : "run failed: " + e.message);
      result = e.result;
      process.exitCode = 1;
    } else if (!started) {
      reportUnstartedRun(e);
      if (interrupted) process.exitCode = 130;
      return;
    }
    else throw e;
  }

  let dirMade = steps.length > 0;
  const printable = Object.create(null);
  const savedNames = new Set();
  const outputErrors = [];
  // Workflow returns lazy media. Downloads share the original budget instead
  // of starting a fresh timeout after generation.
  const outputController = new AbortController();
  const outputSignal = outputController.signal;
  const outputTimer = timeoutMs > 0
    ? startDeadline(outputController, Math.max(0, timeoutMs - (performance.now() - runStartedAt)),
      `run timed out after ${timeoutMs}ms`)
    : null;
  // Keep the primary output contract and filename. Append the other actual
  // ports last so they cannot displace another sink's preferred filename.
  // Use the run's ports: a setting or a short source can change their count.
  const frameFiles = Object.create(null);
  const extraOutputs = Object.create(null);
  const pending = wf.outputs.map(o => ({ o, value:result.outputs[o.key], frame:1 }));
  for (const o of wf.outputs) {
    if (!(result.outputs[o.key] instanceof MediaRef)) continue;
    const out = result.nodes[o.nodeId]?.out || {};
    // An animated sheet produces a movie even with the turntable off.
    // A single pose without a turntable produces only the existing PNG.
    if (o.type === "sprite-stack-render" && out.video)
      pending.push({ o, value:new MediaRef(out.video), port:"video" });
    if (o.type !== "vframes") continue;
    for (let frame = 2; out["frame"+frame]; frame++) {
      const value = out["frame"+frame];
      frameFiles[o.key] ??= [];
      pending.push({ o, value:new MediaRef(value), frame });
    }
  }
  async function save(nodeId, name, label, value, step = false) {
    try {
      throwIfAborted(outputSignal);
      if (!dirMade) { await mkdir(dir, { recursive: true }); dirMade = true; }
      throwIfAborted(outputSignal);
      const safe = label.replace(/[^\w.-]+/g, "_");
      // Fetch before naming. Hosted media may reveal its type only in the response.
      const media = value instanceof MediaRef;
      const data = media ? await value.bytes({ signal: outputSignal }) : String(value);
      throwIfAborted(outputSignal);
      const ext = media ? extForMime(value.mime || sniffMime(data)) : "txt";
      for (let i = 1; ; i++) {
        const filename = (i === 1 ? safe : safe + "_" + i) + "." + ext;
        if (savedNames.has(filename.toLowerCase())) continue;
        const path = join(dir, filename);
        try {
          // Never replace a file: an earlier run's output may have been paid for.
          // A taken name gets the next number (Image_2.png), and the summary says which.
          await writeFile(path, data, step ? { flag: "wx", mode: 0o600 } : { flag: "wx" });
        } catch (e) {
          if (e.code === "EEXIST") continue;
          throw e;
        }
        savedNames.add(filename.toLowerCase());
        if (!quiet) console.error(`${label}: saved ${path}`);
        return path;
      }
    } catch (error) {
      const message = `could not save output "${label}" — ${error?.message || String(error)}`;
      outputErrors.push({ nodeId, name, code: "output-save-failed", message });
      process.exitCode = 1;
      console.error("error: " + message);
      return null;
    }
  }

  for (const { o, value, frame, port } of pending) {
    if (value === undefined) { printable[o.key] = null; continue; }
    if (value instanceof MediaRef) {
      const label = port ? `${o.key}_${port}` : frame === 1 ? o.key : `${o.key}_frame${frame}`;
      const saved = await save(o.nodeId, o.key, label, value);
      if (port) (extraOutputs[o.nodeId] ??= Object.create(null))[port] = saved;
      else {
        if (frame === 1) printable[o.key] = saved;
        frameFiles[o.key]?.push(saved);
      }
    } else {
      printable[o.key] = value;
      if (!quiet) console.error(`${o.key}: ${value}`);
    }
  }

  const stepFiles = Object.create(null);
  for (const node of steps) {
    const final = wf.outputs.find(o => o.nodeId === node.id);
    for (const { port, value, suffix, frame } of stepValues(node, result, wf.client.fetch)) {
      const paths = stepFiles[node.id] ??= Object.create(null);
      if (final && value instanceof MediaRef) {
        // Never download a final output twice, even if the first save failed.
        paths[port] = frame ? frameFiles[final.key][frame - 1]
          : suffix ? extraOutputs[node.id][port] : printable[final.key];
      } else {
        paths[port] = await save(node.id, node.id, "step-" + node.id.slice(0, 80) + suffix, value, true);
      }
    }
  }
  if (outputTimer) clearTimeout(outputTimer);

  // the run summary is ALWAYS the JSON on stdout (contract shared with nanoodle-py and the docs)
  printRunSummary(result, printable, outputErrors, frameFiles, extraOutputs, stepFiles);
  if (!quiet) {
    const approx = result.costExact ? "" : "≥ ";
    console.error(`cost: ${approx}$${result.costUsd}${result.remainingBalance != null ? ` · balance: $${result.remainingBalance}` : ""}`);
  }
  // Name every accepted job this process stopped waiting for (Ctrl-C or a deadline).
  const stoppedCodes = new Set(["cancelled", "timeout", "aborted"]);
  const errorCode = new Map(result.errors.map((e) => [e.nodeId, e.code]));
  for (const [id, r] of Object.entries(result.nodes)) {
    if (quiet || !r || r.runId == null || r.status === "done") continue;
    if (interrupted || stoppedCodes.has(errorCode.get(id))) {
      console.error(`job ${r.runId} (${id}) was accepted by NanoGPT and may still finish there; it is billed`);
    }
  }
  if (interrupted) process.exitCode = 130;
}

main().catch((e) => { console.error("error: " + (e && e.message || e)); process.exit(1); });
