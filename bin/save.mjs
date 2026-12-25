/** Write a run's results to disk. A result that cannot be written stays in the report: it may have been paid for. */
import { access, constants, mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { throwIfAborted } from "../src/deadline.mjs";
import { MediaRef, NanoodleError, extForMime, sniffMime } from "../src/index.mjs";
import { isTextPort, morePorts, stepValues } from "./steps.mjs";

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

/** Files under --out. `save` returns the path, or null after noting the failure in `errors`. */
class OutputFolder {
  constructor(dir, { signal, say }) {
    Object.assign(this, { dir, signal, say, errors: [] });
    this.made = false;
    this.names = new Set();
  }

  async save(nodeId, name, label, value, { suffix = "", step = false } = {}) {
    const media = value instanceof MediaRef;
    try {
      // The deadline is for downloads. A result that is already here is always written.
      const hosted = media && !/^data:/i.test(value.url);
      if (hosted) throwIfAborted(this.signal);
      if (!this.made) { await mkdir(this.dir, { recursive: true }); this.made = true; }
      // Fetch before naming. Hosted media may reveal its type only in the response.
      const data = media ? await value.bytes(hosted ? { signal: this.signal } : {}) : String(value);
      if (hosted) throwIfAborted(this.signal);
      const ext = media ? extForMime(value.mime || sniffMime(data)) : "txt";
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

  // Keep the primary output contract and filename. Append the other actual
  // ports last so they cannot displace another sink's preferred filename.
  // Use the run's ports: a setting or a short source can change their count.
  const pending = wf.outputs.map((o) => ({ o, value: result.outputs[o.key], frame: 1 }));
  for (const o of wf.outputs) {
    if (!(result.outputs[o.key] instanceof MediaRef)) continue;
    const out = result.nodes[o.nodeId]?.out || {};
    // An animated sheet produces a movie even with the turntable off.
    // A single pose without a turntable produces only the existing PNG.
    for (const port of morePorts(o.type, out)) pending.push({ o, value: isTextPort(o.type, port) ? out[port] : new MediaRef(out[port]), port });
    if (o.type !== "vframes") continue;
    for (let frame = 2; out["frame" + frame]; frame++) {
      frameFiles[o.key] ??= [];
      pending.push({ o, value: new MediaRef(out["frame" + frame]), frame });
    }
  }
  for (const { o, value, frame, port } of pending) {
    if (value === undefined) { outputs[o.key] = null; continue; }
    if (!(value instanceof MediaRef)) {
      if (port) (extraOutputs[o.nodeId] ??= Object.create(null))[port] = value;
      else outputs[o.key] = value;
      say(`${o.key}${port ? " " + port : ""}: ${value}`);
      continue;
    }
    const suffix = port ? `_${port}` : frame === 1 ? "" : `_frame${frame}`;
    const saved = await folder.save(o.nodeId, o.key, o.key, value, { suffix });
    if (port) (extraOutputs[o.nodeId] ??= Object.create(null))[port] = saved;
    else {
      if (frame === 1) outputs[o.key] = saved;
      frameFiles[o.key]?.push(saved);
    }
  }

  for (const node of steps) {
    const final = wf.outputs.find((o) => o.nodeId === node.id);
    for (const { port, value, suffix, frame } of stepValues(node, result, wf.client.fetch)) {
      const paths = stepFiles[node.id] ??= Object.create(null);
      if (final && value instanceof MediaRef) {
        // Never download a final output twice, even if the first save failed.
        paths[port] = frame ? frameFiles[final.key][frame - 1]
          : suffix ? extraOutputs[node.id][port] : outputs[final.key];
      } else {
        paths[port] = await folder.save(node.id, node.id, "step-" + node.id, value, { suffix, step: true });
      }
    }
  }
  return { outputs, frameFiles, extraOutputs, stepFiles, errors: folder.errors };
}
