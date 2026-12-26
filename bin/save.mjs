/** Write a run's results to disk. A result that cannot be written stays in the report: it may have been paid for. */
import { access, constants, mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { throwIfAborted } from "../src/deadline.mjs";
import { MediaRef, NanoodleError, extForMime } from "../src/index.mjs";
import { stepResults } from "./steps.mjs";

/** Refuse an output folder that cannot be used while the run is still free. Creates nothing. */
export async function assertWritable(dir) {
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

const NAME_MAX = 100;

/**
 * A step's name as a file name: no signs that a system refuses, not a Windows device, and not too
 * long. Only ASCII is left, so its length in bytes is the same.
 */
function fileName(name) {
  const base = name.replace(/[^\w.-]+/g, "_");
  return (/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(base) ? "_" + base : base).slice(0, NAME_MAX);
}

/** What the file of another output has after the name of its step. The author of a Split text step chose the name of the port. */
const suffixFor = (port) => "_" + port.replace(/[^\w.-]+/g, "_").slice(0, NAME_MAX);

/** Files under --out. `save` returns the path, or null after noting the failure in `errors`. */
class OutputFolder {
  constructor(dir, { signal, say }) {
    Object.assign(this, { dir, signal, say, errors: [] });
    this.made = false;
    this.names = new Set();
  }

  async save(nodeId, name, label, value, { suffix = "", step = false, json = false } = {}) {
    const media = value instanceof MediaRef;
    try {
      // The deadline is for downloads. A result that is already here is always written.
      const hosted = media && !/^data:/i.test(value.url);
      if (hosted) throwIfAborted(this.signal);
      if (!this.made) { await mkdir(this.dir, { recursive: true }); this.made = true; }
      // Fetch before naming. Hosted media may reveal its type only in the response.
      const data = media ? await value.bytes(hosted ? { signal: this.signal } : {}) : String(value);
      if (hosted) throwIfAborted(this.signal);
      const ext = media ? extForMime(value.mime) : json ? "json" : "txt";
      const path = await this.write(fileName(label) + suffix, ext, data, step ? { flag: "wx", mode: 0o600 } : { flag: "wx" });
      this.say(`${label}${suffix}: saved ${path}`);
      return path;
    } catch (error) {
      const message = `could not save output "${label}${suffix}" — ${error?.message || String(error)}`;
      // The link may be signed, so it goes into the report and not into the message, which ends up in logs.
      this.errors.push({ nodeId, name, code: "output-save-failed", message, ...(media ? { url: value.url } : { text: String(value) }) });
      console.error("error: " + message);
      return null;
    }
  }

  /** Never replace a file: an earlier run's output may have been paid for. A taken name gets the next number. */
  async write(base, ext, data, options) {
    for (let i = 1; ; i++) {
      const filename = (i === 1 ? base : base + "_" + i) + "." + ext;
      if (this.names.has(filename.toLowerCase())) continue;
      const path = join(this.dir, filename);
      try {
        await writeFile(path, data, options);
      } catch (e) {
        if (e.code === "EEXIST") continue;
        throw e;
      }
      this.names.add(filename.toLowerCase());
      return path;
    }
  }
}

/**
 * Save the final outputs, then the steps asked for with --save-step.
 * @returns {{ outputs, frameFiles, extraOutputs, stepFiles, errors }} for the report: paths for media, text as it is
 */
export async function saveResults(wf, result, steps, { dir, signal, say }) {
  const folder = new OutputFolder(dir, { signal, say });
  const outputs = Object.create(null), frameFiles = Object.create(null);
  const extraOutputs = Object.create(null), stepFiles = Object.create(null);
  const { fetch } = wf.client;

  const nodes = new Map(wf.graph.nodes.map((node) => [node.id, node]));
  const finals = wf.outputs.map((o) => ({ o, results: [...stepResults(nodes.get(o.nodeId), result, fetch)] }));
  const kept = new Map(); // what became of the files of the final steps
  const keep = async (o, { port, value, text }, suffix) => {
    const saved = value instanceof MediaRef ? await folder.save(o.nodeId, o.key, o.key, value, { suffix }) : value;
    if (!text) kept.set(JSON.stringify([o.nodeId, port]), saved);
    return saved;
  };
  // The main results come first, so that the others cannot take the file name of one.
  for (const { o, results: [main] } of finals) {
    outputs[o.key] = main ? await keep(o, main, "") : null;
    if (main && !(main.value instanceof MediaRef)) say(`${o.key}${o.type === "compare" ? " " + main.port : ""}: ${main.value}`);
  }
  for (const { o, results: [, ...others] } of finals) {
    for (const other of others) {
      const saved = await keep(o, other, suffixFor(other.port));
      if (other.port === "report" || o.type === "split") say(`${o.key} ${other.port}: ${saved}`);
      if (o.type === "vframes") (frameFiles[o.key] ??= [outputs[o.key]]).push(saved);
      else (extraOutputs[o.nodeId] ??= Object.create(null))[other.port] = saved;
    }
  }

  for (const node of steps) {
    for (const [i, { port, value, text, json }] of [...stepResults(node, result, fetch)].entries()) {
      const files = stepFiles[node.id] ??= Object.create(null), id = JSON.stringify([node.id, port]);
      // Never download a final result twice, even if the first save failed.
      if (kept.has(id)) files[port] = kept.get(id);
      else if (value === "" && !text) files[port] = ""; // an optional upload that was left out
      else files[port] = await folder.save(node.id, node.id, "step-" + node.id, value, { suffix: i ? suffixFor(port) : "", step: true, json });
    }
  }
  return { outputs, frameFiles, extraOutputs, stepFiles, errors: folder.errors };
}
