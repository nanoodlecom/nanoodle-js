/** Everything `run` and `inspect` need before a workflow exists: the key, the model list, the graph. */
import { readFile } from "node:fs/promises";
import process from "node:process";
import { fileErrorCode } from "../src/errors.mjs";
import { NanoodleError, Workflow } from "../src/index.mjs";

const given = (value) => value?.trim() || undefined;

export function fileProblem(e) {
  if (e?.code === "ENOENT") return "file not found (ENOENT)";
  if (e?.code === "EISDIR") return "it is a folder (EISDIR)";
  return e?.message || String(e);
}

/** A file the user named on the command line cannot be read. */
export function unreadable(what, path, cause) {
  return new NanoodleError(`${what}: cannot read ${path} — ${fileProblem(cause)}`, { code: fileErrorCode(cause), cause });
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

/** The flag, then the file that was asked for, then the environment. */
async function apiKey({ key, envFile }) {
  if (given(key)) return given(key);
  const ambient = given(process.env.NANOGPT_API_KEY);
  if (!envFile) return ambient;
  let text;
  try { text = await readFile(envFile, "utf8"); } catch (e) { throw unreadable("--env-file", envFile, e); }
  const found = envFileKey(text);
  if (found == null) throw new NanoodleError(`--env-file: no NANOGPT_API_KEY entry in ${envFile}`, { code: "no-key" });
  if (!found) throw new NanoodleError(`--env-file: NANOGPT_API_KEY is empty in ${envFile}`, { code: "no-key" });
  if (ambient && ambient !== found) {
    console.error(`warning: using the key from ${envFile}, not the different one in the NANOGPT_API_KEY variable`);
  }
  return found;
}

const SECTIONS = ["chat", "image", "video", "audio", "model3d", "decision"];

/**
 * A model list from a file: sections by kind, or a public /api/v1/video-models response or its rows.
 * File contents are never repeated in an error, even when the user passed the wrong file.
 */
async function readCatalog({ flag, path }) {
  let data, text;
  try { text = await readFile(path, "utf8"); } catch (e) { throw unreadable(flag, path, e); }
  try { data = JSON.parse(text.replace(/^\ufeff/, "")); } catch {
    throw new NanoodleError(`Could not read ${flag}. Supply a local JSON file, such as one from /api/v1/video-models.`, { code: "invalid-json" });
  }
  const sections = SECTIONS.filter((name) => data != null && Object.hasOwn(Object(data), name));
  if (sections.length && !Array.isArray(data)) {
    const catalog = Object.fromEntries(sections.map((name) => [name, Array.isArray(data[name]?.data) ? data[name].data : data[name]]));
    const bad = sections.find((name) => !Array.isArray(catalog[name]));
    if (bad) throw new NanoodleError(`Invalid ${flag} file. Its "${bad}" must be a list of models.`, { code: "invalid-input" });
    return catalog;
  }
  const video = Array.isArray(data) ? data : data?.data;
  const hasParameters = (row) => {
    const params = row.supported_parameters?.parameters;
    return params && typeof params === "object" && !Array.isArray(params);
  };
  if (!Array.isArray(video) || !video.length || video.some((row) => typeof row?.id !== "string" || !row.id.trim())
      || !video.some(hasParameters)) {
    throw new NanoodleError(`Invalid ${flag} file. Save the JSON response from /api/v1/video-models, or give lists under chat, image, video, audio, model3d and decision.`,
      { code: "invalid-input" });
  }
  return { video };
}

/**
 * --pay: accountless x402. Each paid call prints a Nano invoice on stderr, and the run resumes once
 * the deposit is seen on-chain. The send happens in the user's own wallet: the CLI never asks for a
 * seed or key.
 */
async function invoicePrinter() {
  const { qrTerminal } = await import("../src/qr.mjs");
  return async (inv) => {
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

/** `parts`: where what is paid for of a long text or recording is kept. */
export async function loadWorkflow(options, { parts } = {}) {
  const { graph, baseUrl, catalog, pay, submitTimeoutMs, pollIntervalMs } = options;
  const key = await apiKey(options);
  return Workflow.load(graph, {
    parts,
    quiet: true, // warnings go into the report, or to stderr in the CLI's own words
    // null, not undefined: that would let the library look in the environment again.
    apiKey: pay ? null : key ?? null,
    payment: pay ? await invoicePrinter() : undefined,
    baseUrl: given(baseUrl) ?? given(process.env.NANOGPT_BASE_URL),
    catalog: catalog && await readCatalog(catalog),
    timeouts: submitTimeoutMs == null ? undefined : { submit: submitTimeoutMs },
    pollIntervals: pollIntervalMs == null ? undefined
      : { video: pollIntervalMs, audio: pollIntervalMs, model3d: pollIntervalMs, transcribe: pollIntervalMs, x402: pollIntervalMs },
  });
}
