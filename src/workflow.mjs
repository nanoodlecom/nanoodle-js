import { NanoodleError, RunError, UnsupportedNodeError } from "./errors.mjs";
import { abortReason, enforceDeadline, normalizeTimeoutMs, startDeadline, throwIfAborted } from "./deadline.mjs";
import { NODE_TYPES, assertNodeRecord, displayName, isInputPort, lockedNode, materialize, topoSort, wireIssue, wiredFramesFloor, MAX_FRAMES } from "./graph.mjs";
import { COMPETING_INPUT_WIRES, competingInputIssues, staticCompetingInputIssues } from "./input-wires.mjs";
import { endpointOutPort } from "./endpoint.mjs";
import { MEDIA_INPUT_KINDS, deriveInputs, deriveOutputs, deriveSettings, resolveInputKey, resolveSettingKey } from "./io.mjs";
import { NanoClient } from "./client.mjs";
import { MediaRef, coerceMediaInput } from "./media.mjs";
import { RUNNERS } from "./nodes.mjs";
import { learnPromptCap, withFittedPrompt } from "./prompt-caps.mjs";
import { decodeShareUrl, isShareRef } from "./share.mjs";
import { isBranchDecider, planBranches } from "./branches.mjs";

/** Env / process access — safe when `process` is missing (browsers, some workers). */
function envApiKey() {
  try {
    return typeof process !== "undefined" && process.env ? process.env.NANOGPT_API_KEY : undefined;
  } catch {
    return undefined;
  }
}

function warnGraph(msg) {
  try {
    if (typeof process !== "undefined" && typeof process.emitWarning === "function") {
      process.emitWarning(msg, { code: "NANOODLE_GRAPH" });
      return;
    }
  } catch { /* ignore */ }
  if (typeof console !== "undefined" && console.warn) console.warn("[nanoodle]", msg);
}

/** Parse a saved graph, naming where it came from when the JSON is broken. */
function parseGraphJson(text, where) {
  try {
    return JSON.parse(text);
  } catch (e) {
    // V8 quotes the start of the text in some messages; the file name says where instead.
    const why = String(text).trim() === "" ? "it is empty"
      : String(e.message).replace(/, ".*" is not valid JSON$/s, "");
    throw new NanoodleError(`${where} is not valid JSON — ${why}`, { code: "invalid-json", cause: e });
  }
}

/** A file-system failure reading a graph, in the caller's terms. Keeps the fs code. */
function graphFileError(path, e) {
  const code = e && e.code;
  let message;
  if (code === "ENOENT") {
    message = `graph not found: ${path} (ENOENT)`;
    // A share link pasted without its scheme reads as a file name.
    if (/#(?:g|j|a)=/.test(String(path)) && !/^https?:/i.test(String(path))) {
      message += " — to open a share link, include https:// at the start";
    }
  } else if (code === "EISDIR") {
    message = `${path} is a folder — pass the noodle-graph.json file inside it (EISDIR)`;
  } else {
    message = `cannot read graph ${path} — ${e && e.message ? e.message : String(e)}`;
  }
  return new NanoodleError(message, { ...(code ? { code } : {}), cause: e });
}

/** Ports whose value is media a later node will fetch or inline. */
const HANDED_MEDIA_PORT = /^(?:video|audio|image|mask|depth|endframe|keyframe|background|model)$|^(?:img|image|vid|clip|ref|frame)\d+$/;
const MEDIA_OUT_TYPES = new Set(["image", "audio", "video", "model3d"]);

function mediaOutputKeys(node, out) {
  const keys = [];
  const add = (k) => { if (k && !keys.includes(k)) keys.push(k); };
  if (!out || typeof out !== "object") return keys;
  if (node.type === "endpoint") {
    const p = endpointOutPort(node, out);
    if (MEDIA_OUT_TYPES.has(p.type)) add(p.name);
  } else if (node.type === "vframes") {
    for (const k of Object.keys(out)) if (/^frame\d+$/.test(k)) add(k);
  } else {
    const spec = NODE_TYPES[node.type];
    for (const p of (spec && spec.outputs) || []) {
      if (MEDIA_OUT_TYPES.has(p.type)) add(p.name);
    }
  }
  if (node.type === "model3d") {
    for (const k of Object.keys(out)) if (/^model\d+$/.test(k)) add(k);
  }
  if (Array.isArray(out.images)) add("images");
  return keys;
}

/**
 * Resolve provider-relative content URLs on a node's media outputs before they
 * are stored or wired onward. One fetch per distinct URL (image + images[]).
 */
async function publishNodeMedia(client, node, out, signal) {
  if (!out || typeof out !== "object" || Array.isArray(out)) return out;
  const keys = mediaOutputKeys(node, out);
  if (!keys.length) return out;
  const cache = new Map();
  const resolve = async (value) => {
    if (typeof value === "string") {
      if (!value) return value;
      if (cache.has(value)) return cache.get(value);
      throwIfAborted(signal);
      const resolved = await client.resolveContentUrl(value, { signal });
      cache.set(value, resolved);
      return resolved;
    }
    if (Array.isArray(value)) {
      let changed = false;
      const next = [];
      for (const item of value) {
        const r = await resolve(item);
        if (r !== item) changed = true;
        next.push(r);
      }
      return changed ? next : value;
    }
    return value;
  };
  let copy = null;
  for (const k of keys) {
    const resolved = await resolve(out[k]);
    if (resolved !== out[k]) {
      if (!copy) copy = { ...out };
      copy[k] = resolved;
    }
  }
  return copy || out;
}

/** Bound an async stage even when injected I/O ignores AbortSignal. Always observe late rejection. */
function withSignal(work, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve().then(async () => {
      throwIfAborted(signal);
      const value = await work();
      throwIfAborted(signal);
      return value;
    }).then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** The outcome of Workflow.run(). Media values are MediaRef; text values plain strings. */
/** Internal: thrown by a node skipped behind a closed gate, so ITS dependents skip too. Never surfaced. */
class GateSkip extends Error {
  constructor(gatedBy) { super("skipped — a gate upstream said no"); this.gatedBy = gatedBy; }
}

export class RunResult {
  constructor({ outputs, nodes, errors, gated = [], payments = [], costUsd, costExact, remainingBalance }) {
    /** { [friendlyKey | nodeId]: value } — sink node primary outputs (a sink skipped by a closed gate has none) */
    this.outputs = outputs;
    /**
     * per-node { status: "done"|"error"|"gated"|"skipped", out, error, costUsd, ms, runId }.
     * runId: the provider's async video/3D/audio job ID, or null when none was returned.
     * Retained on failure/timeout too, so an accepted job can be traced without resubmitting.
     * "gated": a ⚖️ Decide yes/no gate that answered no — it ran and billed, `out` holds its answer
     * ({ text: "no", decision }), and it carries `gate: { yes, message }`. Not an error.
     * "skipped" + `gatedBy: <decide node id>`: downstream of a closed gate — never ran, never billed.
     * (Annotation notes are "skipped" with no gatedBy.)
     */
    this.nodes = nodes;
    /** [{ nodeId, name, message }] for every node that failed (incl. non-sink warnings) — never gates */
    this.errors = errors;
    /**
     * [{ nodeId, name, message, yes, skipped: [nodeId…] }] — every Decide gate that closed this run.
     * A closed gate is a deliberate, successful outcome: run() resolves, it never throws for one.
     */
    this.gated = gated;
    /** summed USD cost of all calls that reported one */
    this.costUsd = costUsd;
    /** false when any network call omitted its price (total is a floor) */
    this.costExact = costExact;
    /** last remaining-balance the API reported, or null */
    this.remainingBalance = remainingBalance;
    /** x402 wallet attempts and provider acknowledgement/recovery details for this run */
    this.payments = payments;
  }

  /** Output lookup by friendly key or node id (case-insensitive). */
  get(key) {
    // own-key check: `in` would leak Object.prototype members (get("toString") → a function)
    if (Object.hasOwn(this.outputs, key)) return this.outputs[key];
    const norm = String(key).trim().toLowerCase();
    for (const k of Object.keys(this.outputs)) {
      if (k.toLowerCase() === norm) return this.outputs[k];
    }
    const g = (this._gatedOutputs || []).find((o) => o.key.toLowerCase() === norm || o.nodeId.toLowerCase() === norm);
    if (g) throw new NanoodleError(`output "${g.key}" was skipped — the gate "${g.gateName}" answered no, so it never ran (see result.gated)`, { code: "gated" });
    throw new NanoodleError(`no output "${key}" — available outputs: ${Object.keys(this.outputs).map((k) => `"${k}"`).join(", ") || "(none)"}`);
  }
}

const BOOLEAN_WORDS = new Map([
  ["true", "true"], ["1", "true"], ["yes", "true"], ["on", "true"],
  ["false", "false"], ["0", "false"], ["no", "false"], ["off", "false"],
]);

/**
 * Why a setting override can't run as given, or null. Only what is knowable offline:
 * a number that doesn't parse, a flag that isn't yes/no, and a value outside a closed
 * option list. Model ids and model-dependent lists (sizes, durations) are left to the
 * provider. The value the graph already stores is always accepted.
 */
function settingValueProblem(entry, value, node) {
  if (value == null || (typeof value === "object" && !(value instanceof String))) return null;
  const s = String(value).trim();
  if (s === "" || s === String(node?.fields?.[entry.field] ?? "").trim()) return null;
  const shown = JSON.stringify(String(value));
  if (entry.kind === "number" && !Number.isFinite(Number(s))) {
    return `setting "${entry.key}" expects a number — got ${shown}`;
  }
  if (entry.kind === "boolean" && !BOOLEAN_WORDS.has(s.toLowerCase())) {
    return `setting "${entry.key}" expects true or false — got ${shown}`;
  }
  if (entry.kind === "select" && entry.options && !entry.open
      && !entry.options.some((o) => o.toLowerCase() === s.toLowerCase())) {
    return `setting "${entry.key}" expects one of ${entry.options.join(", ")} — got ${shown}`;
  }
  return null;
}

function isPlainObject(v) {
  if (v == null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function isTrimmedAudioInput(entry, graph, byId) {
  if (entry.kind !== "audio" || byId.get(entry.nodeId)?.type !== "aupload") return false;
  const destinations = graph.links.filter(link => link.from.node === entry.nodeId);
  return destinations.length > 0 && destinations.every(({ from, to }) =>
    from.port === "audio" && to.port === "audio" && byId.get(to.node)?.type === "trim");
}

export class Workflow {
  /**
   * @param {object} graphData parsed noodle-graph.json
   * @param {{ apiKey?, payment?, baseUrl?, fetch?, pollIntervals?, timeouts?, quiet?, catalog? }} [opts]
   *   catalog: opt-in raw model-catalog arrays ({ chat, image, video, audio }) enabling
   *   the same payload gates play RUNTIME_JS applies (see src/catalog.mjs) — data only,
   *   never fetched by the library
   */
  constructor(graphData, opts = {}) {
    const { nodes, links, warnings } = materialize(graphData);
    this.graph = { nodes, links };
    this.catalog = opts.catalog || null;
    /**
     * Prompt character caps learned from live 400s ("kind:id" → cap), on top of the probed table in
     * prompt-caps.mjs. Per-instance and in-memory: a run that hits an unknown model's limit teaches
     * the next run of the same Workflow, which is where a retry actually happens.
     */
    this._promptCaps = new Map();
    /** Load-time graph warnings, including unknown node types and invalid wires. */
    this.warnings = warnings;
    this.client = new NanoClient({
      apiKey: opts.apiKey !== undefined ? opts.apiKey : envApiKey(),
      baseUrl: opts.baseUrl,
      fetch: opts.fetch,
      pollIntervals: opts.pollIntervals,
      timeouts: opts.timeouts,
      payment: opts.payment, // accountless x402: a callback that sends the Nano invoice (never a seed)
    });
    /** [{ key, nodeId, field, kind, label, optional, def, options? }] */
    this.inputs = deriveInputs(this.graph, this.catalog);
    /** [{ key, nodeId, type, ports }] */
    this.outputs = deriveOutputs(this.graph);
    /** [{ key, nodeId, field, kind, def, options? }] */
    this.settings = deriveSettings(this.graph);
    if (warnings.length && !opts.quiet) {
      for (const w of warnings) warnGraph(w);
    }
  }

  /**
   * Load a workflow from a noodle-graph.json file on disk, or from any nanoodle
   * share link — a full URL (nanoodle.com/#g=…, /play.html#a=…, a da.gd/TinyURL
   * short link) or a bare #g=/#j=/#a= fragment. Direct fragment links decode
   * offline; only fragment-less short links touch the network (redirect-header
   * reads, no credentials attached).
   *
   * File paths use Node's `fs` (dynamic import). In browsers, pass a parsed
   * object / JSON string to `Workflow.fromJSON`, or a share URL/fragment.
   */
  static async load(src, opts = {}) {
    if (isShareRef(src)) {
      const { graph, recovered } = await decodeShareUrl(src, { fetch: opts.fetch });
      if (recovered && !opts.quiet) {
        warnGraph("share link was damaged (usually a copy/paste artifact) — recovered the graph's nodes and wires best-effort; re-copy the link from the editor for a pristine version");
      }
      return new Workflow(graph, opts);
    }
    if (typeof src === "string" && /^\s*[\[{]/.test(src)) {
      return Workflow.fromJSON(src, opts);
    }
    const { readFile } = await import("node:fs/promises");
    let text;
    try {
      text = await readFile(src, "utf8");
    } catch (e) {
      throw graphFileError(src, e);
    }
    return new Workflow(parseGraphJson(text, String(src)), opts);
  }

  /** Build from a parsed object or a JSON string. */
  static fromJSON(objOrString, opts = {}) {
    const data = typeof objOrString === "string" ? parseGraphJson(objOrString, "graph JSON") : objOrString;
    return new Workflow(data, opts);
  }

  /**
   * Execute the whole graph.
   * @param {object|string|Uint8Array|MediaRef} inputs friendly-keyed values, or a bare scalar
   *   when the workflow has exactly one required input
   * @param {{ settings?, defaults?, timeoutMs?, signal?, onProgress? }} [runOpts]
   *   defaults: false treats graph fields as authoritative — no def backfill for
   *   unsupplied inputs (the play UI materializes defs into fields itself, so a
   *   deliberately blank field must stay blank when it delegates to this engine)
   * @returns {Promise<RunResult>} rejects with RunError (carrying .result) when a sink failed
   */
  async run(inputs = {}, runOpts = {}) {
    const { settings = {}, defaults = true, timeoutMs, signal, onProgress } = runOpts;
    const graph = this.graph;

    for (const [index, n] of graph.nodes.entries()) {
      // Workflow.graph can be edited after materialize; validate before scheduling it.
      assertNodeRecord(n, index);
      if (n.unknown || !Object.hasOwn(NODE_TYPES, n.type)) {
        throw new UnsupportedNodeError(
          `node ${n.id}: unknown node type '${n.type}' — this graph needs a newer nanoodle library`,
          { nodeId: n.id, nodeType: n.type });
      }
    }

    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    for (const link of graph.links) {
      const issue = wireIssue(link, byId);
      if (issue) throw new NanoodleError(issue.message, { code: issue.code });
    }

    // bare scalar → the single required input
    if (!isPlainObject(inputs)) {
      const required = this.inputs.filter((i) => !i.optional);
      if (required.length !== 1) {
        throw new NanoodleError(
          `a bare input value needs exactly one required input; this workflow has ${required.length} ` +
          `(${required.map((i) => `"${i.key}"`).join(", ")}) — pass an object instead`);
      }
      inputs = { [required[0].key]: inputs };
    }

    // ---- upfront validation: resolve every key BEFORE running/spending anything ----
    const inputAssignments = [];
    for (const [key, value] of Object.entries(inputs)) {
      const entry = resolveInputKey(graph, this.inputs, key);
      inputAssignments.push({ entry, value });
    }
    const settingAssignments = [];
    const settingProblems = [];
    for (const [key, value] of Object.entries(settings)) {
      const entry = resolveSettingKey(graph, this.settings, key);
      const target = graph.nodes.find((x) => x.id === entry.nodeId);
      if (lockedNode(target)) {
        throw new NanoodleError(
          `setting "${key}" targets locked node ${entry.nodeId} (${displayName(target)}) — ` +
          `a locked node always runs with its stored fields, so settings can't override ${entry.nodeId}.${entry.field}`,
          { code: "locked" });
      }
      // Check the value now: a runner drops a number it can't parse, so a typo would
      // otherwise run (and bill) with the graph's own value instead.
      const problem = settingValueProblem(entry, value, target);
      if (problem) settingProblems.push(problem);
      settingAssignments.push({ entry, value });
    }
    if (settingProblems.length) {
      throw new NanoodleError(settingProblems.length === 1 ? settingProblems[0]
        : `${settingProblems.length} settings are invalid — ${settingProblems.join("; ")}`, { code: "invalid-setting" });
    }

    const order = topoSort(graph); // throws naming cyclic nodes
    const branches = planBranches(graph, order.map(n => n.id));

    // Local-only graphs never POST media — skip the ~4 MB inline cap on inputs.
    // Mixed/network graphs keep the cap so we fail before spending on an oversize body.
    const hasNetwork = graph.nodes.some((n) => NODE_TYPES[n.type] && NODE_TYPES[n.type].network);
    const mediaCoerceOpts = { enforceInlineMax: hasNetwork };

    // effective fields: graph fields + settings overrides + user inputs
    const effFields = new Map(graph.nodes.map((n) => [n.id, { ...n.fields }]));
    for (const { entry, value } of settingAssignments) {
      effFields.get(entry.nodeId)[entry.field] = this._coerceSetting(entry, value);
    }
    const inputConflict = staticCompetingInputIssues(graph, order, branches, node => effFields.get(node.id))[0];
    if (inputConflict) throw new NanoodleError(inputConflict, { code: COMPETING_INPUT_WIRES });
    const explicit = new Set();
    for (const { entry, value } of inputAssignments) {
      // When all uses go through Trim, only the trimmed output can reach a request.
      const opts = hasNetwork && isTrimmedAudioInput(entry, graph, byId)
        ? { enforceInlineMax: false } : mediaCoerceOpts;
      effFields.get(entry.nodeId)[entry.field] = this._coerceInput(entry, value, opts);
      explicit.add(entry);
    }
    // defaults + required check
    for (const entry of this.inputs) {
      const fields = effFields.get(entry.nodeId);
      const v = fields[entry.field];
      if (v == null || String(v).trim() === "") {
        // an EXPLICIT empty value clears an optional input (e.g. run with no system prompt) —
        // the def only backfills when the key wasn't supplied at all (the app's prefilled textarea)
        if (entry.optional && (explicit.has(entry) || !defaults)) continue;
        if (defaults && entry.def != null && String(entry.def) !== "") fields[entry.field] = entry.def;
        else if (!entry.optional) {
          throw new NanoodleError(`missing required input "${entry.key}" (${entry.nodeId}.${entry.field})`);
        }
      }
    }

    const runTimeoutMs = normalizeTimeoutMs(timeoutMs, "run timeoutMs");
    for (const n of graph.nodes) {
      normalizeTimeoutMs(effFields.get(n.id).timeoutMs, `node ${n.id} timeoutMs`);
    }

    // API key (or an x402 payment callback) required only when the graph actually calls NanoGPT
    if (!this.client.apiKey && !this.client.payment && hasNetwork) {
      throw new NanoodleError("no API key — pass { apiKey } to Workflow.load/fromJSON, set NANOGPT_API_KEY, or pass { payment } for accountless x402 runs (this workflow calls the NanoGPT API)", { code: "no-key" });
    }

    // ---- execution ----
    const ac = new AbortController();
    let timer = null;
    const onOuterAbort = () => ac.abort(signal.reason);
    if (signal) {
      if (signal.aborted) ac.abort(signal.reason);
      else signal.addEventListener("abort", onOuterAbort, { once: true });
    }
    if (runTimeoutMs != null) {
      timer = startDeadline(ac, runTimeoutMs, `run timed out after ${runTimeoutMs}ms`);
    }

    const emit = (evt) => { if (onProgress) { try { onProgress(evt); } catch { /* listener errors never kill the run */ } } };
    const nodesRec = Object.fromEntries(graph.nodes.map(n => [n.id, null]));
    const errors = [];
    const payments = [];
    const canPay = !this.client.apiKey && this.client.payment;
    const cost = { total: 0, exact: true, balance: null };
    const promises = new Map();
    const mediaFetch = this.client.fetch;

    // Once a node is finalized (done / skipped / error) or the run has settled, late
    // callbacks from a runner that ignored its abort signal must not mutate anything.
    let runSettled = false;
    const frozen = (rec) => runSettled || rec.final === true;
    const ctxFor = (node, rec, nodeSignal, trackPayment) => {
      const report = (evt) => {
        if (frozen(rec)) return;
        emit(evt);
        throwIfAborted(nodeSignal);
      };
      const onCost = (c) => {
        if (!c || frozen(rec)) return;
        // A host can report costs through its own ctx hooks, so the total checks
        // them too: only a finite, non-negative figure is money spent.
        if (typeof c.usd === "number" && Number.isFinite(c.usd) && c.usd >= 0) { rec.costUsd = (rec.costUsd || 0) + c.usd; cost.total += c.usd; }
        else cost.exact = false;
        if (c.balance != null) cost.balance = c.balance;
      };
      const onPoll = (info) => report({ type: "poll", nodeId: node.id, name: displayName(node), ...info });
      const onRunId = (job) => {
        if (frozen(rec)) return;
        const runId = job && typeof job === "object" ? (job.runId || job.id) : job;
        if (runId == null) return;
        rec.runId = runId;
        report({ type: "node-run-id", nodeId: node.id, name: displayName(node), runId });
      };
      const io = { onCost, onPoll, onRunId, signal: nodeSignal, trackPayment };
      return {
        chat: (messages, model, opts) => this.client.chat(messages, model, opts, io),
        decide: (body) => this.client.decide(body, io),
        image: (args) => this.client.image(args, io),
        video: (model, prompt, opts, imageDataUrl) => this.client.video(model, prompt, opts, imageDataUrl, io),
        audio: (model, input, extra) => this.client.audio(model, input, extra, io),
        transcribe: (model, audioUrl, language) => this.client.transcribe(model, audioUrl, language, io),
        fetchMedia: (url) => this.client.fetchMediaDataUrl(url, io),
        // local media (resize/combine/…) — same fetch + signal as network I/O
        fetch: mediaFetch,
        signal: nodeSignal,
        catalog: this.catalog,
        progress: (msg) => report({ type: "node-progress", nodeId: node.id, name: displayName(node), message: msg }),
      };
    };

    const gated = [];
    // a node whose upstream settled as a closed gate (or was itself skipped by one) → that gate's id
    const gateOf = (id) => {
      const r = nodesRec[id];
      if (!r) return null;
      if (r.status === "gated") return id;
      if (r.status === "skipped" && r.gatedBy) return r.gatedBy;
      return null;
    };
    const execNode = async (n) => {
      const rec = nodesRec[n.id];
      let nodeTimer = null, unlinkNode = null;
      let nodeController = null;
      let nodeSignal = ac.signal;
      const nodePayments = [];
      const activePayments = canPay ? new Set() : null;
      const trackPayment = canPay ? (record, drained) => {
        record.nodeId = n.id;
        nodePayments.push(record);
        payments.push(record);
        activePayments.add(drained);
        drained.then(() => activePayments.delete(drained));
      } : undefined;
      try {
        throwIfAborted(ac.signal);
        let inbound = graph.links.filter((l) => l.to.node === n.id);
        if (branches) {
          await Promise.allSettled(inbound.map(l => promises.get(l.from.node)));
          inbound = branches.activeLinks(n.id, id => nodesRec[id]?.status === "done" ? nodesRec[id].out : null);
          if (inbound === null) {
            rec.status = "skipped";
            rec.skipReason = "branch";
            emit({ type: "node-skipped", nodeId: n.id, name: displayName(n), reason: "branch" });
            return {};
          }
        }
        const supplied = [];
        let upstreamFail = null, gatedBy = null, skippedIn = 0;
        for (const l of inbound) {
          let srcOut;
          try {
            srcOut = await promises.get(l.from.node);
            if (nodesRec[l.from.node] && nodesRec[l.from.node].skippedOnError) { skippedIn++; continue; }
          }
          catch {
            const g = gateOf(l.from.node);
            if (g) { if (!gatedBy) gatedBy = g; } else if (!upstreamFail) upstreamFail = displayName(byId.get(l.from.node));
            continue;
          }
          const v = srcOut[l.from.port];
          if (v != null) supplied.push({ link: l, value: v });
        }
        // a real failure upstream wins over a gate (the browser runners agree): that is an error
        if (upstreamFail) throw new NanoodleError("upstream failed: " + upstreamFail);
        // onError:"skip" upstreams leave their ports undefined (ignored above). A node whose
        // EVERY wire comes from a skipped node has nothing left to work with — fail clearly.
        if (inbound.length && skippedIn === inbound.length) {
          throw new NanoodleError("all inputs were skipped after failing: " +
            [...new Set(inbound.map((l) => displayName(byId.get(l.from.node))))].join(", "));
        }
        if (gatedBy) {
          rec.status = "skipped";
          rec.gatedBy = gatedBy;
          const gr = gated.find((x) => x.nodeId === gatedBy);
          if (gr) gr.skipped.push(n.id);
          emit({ type: "node-skipped", nodeId: n.id, name: displayName(n), reason: "gated", gatedBy });
          throw new GateSkip(gatedBy);
        }
        throwIfAborted(ac.signal);
        const conflict = competingInputIssues(supplied.map(({ link }) => link))[0];
        if (conflict) throw new NanoodleError(conflict, { code: COMPETING_INPUT_WIRES });
        const inp = {};
        let fields = effFields.get(n.id);
        for (const { link, value } of supplied) {
          const port = link.to.port;
          // The editor uses the same name for a mesh input and the model picker.
          // A text/Choice wire selects a generator, a 3D output supplies geometry.
          const modelChoice = n.type === "model3d" && port === "model" && link.from.port === "text";
          if (isInputPort(n, port) && !modelChoice) {
            // Resolve an upstream provider's content URL before the consumer builds its payload.
            inp[port] = (typeof value === "string" && value && HANDED_MEDIA_PORT.test(port))
              ? await withSignal(() => this.client.resolveContentUrl(value, { signal: ac.signal }), ac.signal)
              : value;
          }
          // Custom endpoint url/mode: a Choice path like "/post" must ride inp so
          // endpointResolveTarget can join it onto the typed host.
          else if (n.type === "endpoint" && (port === "url" || port === "mode")) {
            inp[port] = value;
          }
          else fields = { ...fields, [port]: value };
        }
        // The floor applies to the resolved frame count, which a wire can override.
        // The extractor still uses the requested stride and range.
        if (n.type === "vframes") {
          const floor = wiredFramesFloor(graph, n.id);
          const count = Math.max(1, Math.min(MAX_FRAMES, parseInt(fields.frames, 10) || 1));
          if (floor > count) fields = { ...fields, frames: String(floor) };
        }
        throwIfAborted(ac.signal);
        // Prompt length caps (see prompt-caps.mjs). Many image/video models reject an over-long
        // prompt at the route, and in a graph the prompt is WRITTEN by an upstream LLM — so a
        // caller has nothing to shorten. Trim it to fit rather than send a request certain to 400,
        // and report it below. The graph's own prompts are never rewritten to avoid this.
        if (n.type === "decide" && fields.branch !== n.fields.branch) fields = { ...fields, branch: n.fields.branch };
        const fit = withFittedPrompt(n, fields, { catalog: this.catalog, learned: this._promptCaps });
        fields = fit.fields;
        throwIfAborted(ac.signal);
        const t0 = Date.now();
        // The node deadline covers progress callbacks, the runner and media publication.
        // Incoming wires can override the stored timeout after preflight.
        const timeoutMs = normalizeTimeoutMs(fields.timeoutMs, `node ${n.id} timeoutMs`);
        if (timeoutMs != null || canPay) {
          nodeController = new AbortController();
          const onRunAbort = () => nodeController.abort(ac.signal.reason);
          ac.signal.addEventListener("abort", onRunAbort, { once: true });
          unlinkNode = () => ac.signal.removeEventListener("abort", onRunAbort);
          nodeSignal = nodeController.signal;
          nodeTimer = startDeadline(nodeController, timeoutMs, `node timed out after ${timeoutMs}ms`, ac.signal);
        }
        rec.started = true;
        emit({ type: "node-start", nodeId: n.id, name: displayName(n) });
        throwIfAborted(nodeSignal);
        // A fitted prompt changed what this run pays for — never silent, even headless.
        if (fit.trimmed) {
          emit({ type: "prompt-trimmed", nodeId: n.id, name: displayName(n), ...fit.trimmed });
          warnGraph(`node ${n.id}: prompt trimmed ${fit.trimmed.from} → ${fit.trimmed.to} characters — ` +
            `${fields.model} rejects prompts over ${fit.trimmed.cap}`);
        }
        throwIfAborted(nodeSignal);
        const nodeForRun = { ...n, fields };
        const out = await withSignal(async () => {
          const rawOut = await RUNNERS[n.type](nodeForRun, inp, ctxFor(n, rec, nodeSignal, trackPayment));
          throwIfAborted(nodeSignal);
          return publishNodeMedia(this.client, nodeForRun, rawOut, nodeSignal);
        }, nodeSignal);
        throwIfAborted(nodeSignal);
        rec.final = true;
        rec.status = "done";
        rec.out = out;
        rec.ms = Date.now() - t0;
        emit({ type: "node-done", nodeId: n.id, name: displayName(n), ms: rec.ms, costUsd: rec.costUsd });
        return out;
      } catch (e) {
        rec.final = true;
        if (e instanceof GateSkip) throw e;
        // A node can make concurrent paid calls. Close the losing branch's
        // transport, then wait only for any wallet callbacks already entered.
        const failure = e;
        enforceDeadline(nodeSignal);
        if (ac.signal.aborted) e = abortReason(ac.signal);
        else if (nodeSignal.aborted) e = abortReason(nodeSignal);
        if (canPay && nodeController && !nodeSignal.aborted) nodeController.abort(e);
        if (activePayments?.size) {
          await Promise.all(activePayments);
          enforceDeadline(ac.signal);
          if (ac.signal.aborted) e = abortReason(ac.signal);
        }
        // ⚖️ Decide gate answered no: a settled, billed decision — not an error. Downstream skips.
        if (e && e.gate === true && !ac.signal.aborted) {
          rec.status = "gated";
          rec.out = e.out || null;
          rec.gate = { yes: e.decision && typeof e.decision.yes === "number" ? e.decision.yes : null, message: e.message };
          gated.push({ nodeId: n.id, name: displayName(n), message: e.message, yes: rec.gate.yes, skipped: [] });
          emit({ type: "node-gated", nodeId: n.id, name: displayName(n), message: e.message, yes: rec.gate.yes, costUsd: rec.costUsd });
          throw e;
        }
        // A prompt-length rejection is free (nothing generated) and, once banked, preventable: the
        // next run budgets the LLM above this node and fits whatever is left. Say that, rather than
        // relaying "please shorten it" about a prompt the caller never wrote.
        let message = e?.message ?? String(e);
        if (learnPromptCap(this._promptCaps, n, message)) {
          message += " — noted: nanoodle keeps this model's prompt inside that limit from now on, so running again should succeed";
        }
        const error = { nodeId: n.id, name: displayName(n), ...(e?.code ? { code: e.code } : {}) };
        const reference = canPay && typeof failure?.paymentId === "string" ? failure : null;
        const payment = reference
          ? nodePayments.find(p => p.paymentId === reference.paymentId)
          : nodePayments.length === 1 ? nodePayments[0] : null;
        if (payment || reference) {
          const { paymentId, statusUrl, completeUrl, stage, status, requestId } = reference || {};
          error.paymentId = paymentId ?? payment?.paymentId;
          error.statusUrl = statusUrl ?? payment?.statusUrl;
          error.completeUrl = completeUrl ?? payment?.completeUrl;
          error.stage = stage ?? payment?.stage;
          error.status = status ?? payment?.httpStatus ?? null;
          error.requestId = requestId ?? payment?.requestId ?? null;
        }
        for (const p of nodePayments) {
          if (e?.paymentId === p.paymentId) continue; // the typed transport error already gives that reference
          if (p.status === "callback-failed") message += " The wallet callback failed and may already have sent a transfer.";
          message += ` Payment ${p.paymentId}. Check ${p.statusUrl || "the payment status"} before paying again.`;
        }
        rec.error = message;
        errors.push({ ...error, message });
        // fields.onError:"skip" — a failed (or timed-out) node is recorded and skipped; its
        // dependents see undefined ports. A run-level abort/timeout is never skipped.
        const onError = (effFields.get(n.id) || {}).onError;
        if (onError === "skip" && !isBranchDecider(n) && !ac.signal.aborted) {
          rec.status = "skipped";
          rec.skippedOnError = true;
          rec.out = {};
          emit({ type: "node-skipped", nodeId: n.id, name: displayName(n), reason: "error", error: message });
          return {};
        }
        rec.status = "error";
        emit({ type: "node-error", nodeId: n.id, name: displayName(n), error: message });
        throw e;
      } finally {
        if (nodeTimer) clearTimeout(nodeTimer);
        if (unlinkNode) unlinkNode();
      }
    };

    try {
      for (const n of order) {
        if (NODE_TYPES[n.type].note) { nodesRec[n.id] = { status: "skipped", out: null, error: null, costUsd: null, ms: null, runId: null }; continue; }
        nodesRec[n.id] = { status: "pending", out: null, error: null, costUsd: null, ms: null, runId: null };
        promises.set(n.id, execNode(n)); // siblings run concurrently; a node starts when ITS deps finish
      }
      await Promise.allSettled([...promises.values()]);
    } finally {
      runSettled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onOuterAbort);
    }

    // A network node that started but was skipped, timed out or aborted without ever reporting
    // a price may still have been billed: the total can't be exact.
    for (const n of order) {
      const rec = nodesRec[n.id];
      const t = NODE_TYPES[n.type];
      if (!rec || !rec.started || rec.status === "done" || rec.costUsd != null || (t && t.local)) continue;
      cost.exact = false;
    }
    // ---- result ----
    const outputEntries = [];
    for (const o of this.outputs) {
      const rec = nodesRec[o.nodeId];
      if (!rec || !(rec.status === "done" || (rec.status === "gated" && rec.out))) continue;
      let primary = o.ports[0];
      if (o.type === "endpoint") primary = endpointOutPort(byId.get(o.nodeId), rec.out);
      else if (o.type === "render3d") {
        // Render 3D emits only one port. Settings and wires can change its mode after inspection.
        primary = o.ports.find(p => Object.hasOwn(rec.out, p.name)) ?? primary;
      }
      const value = this._wrapValue(rec.out[primary.name], primary.type);
      outputEntries.push([o.key, value], [o.nodeId, value]);
    }
    const outputsMap = Object.fromEntries(outputEntries);
    const result = new RunResult({
      outputs: outputsMap,
      nodes: nodesRec,
      errors,
      gated,
      payments: payments.map(p => ({ ...p })), // an injected fetch may still settle after abort
      costUsd: cost.total,
      costExact: cost.exact,
      remainingBalance: cost.balance,
    });
    // sinks a closed gate skipped: get() names the gate instead of "no output"
    Object.defineProperty(result, "_gatedOutputs", {
      enumerable: false,
      value: this.outputs.filter((o) => nodesRec[o.nodeId] && nodesRec[o.nodeId].gatedBy)
        .map((o) => ({ key: o.key, nodeId: o.nodeId, gateName: displayName(byId.get(nodesRec[o.nodeId].gatedBy)) })),
    });
    const failedSinks = this.outputs.filter((o) => nodesRec[o.nodeId] && nodesRec[o.nodeId].status === "error");
    const skippedSinks = this.outputs.filter((o) => nodesRec[o.nodeId] && nodesRec[o.nodeId].skippedOnError);

    // timeout/abort must fail the run even when local media finished after the deadline
    // (or nodes never observed the signal). Prefer the abort reason when present.
    enforceDeadline(ac.signal);
    if (ac.signal.aborted) {
      const reason = abortReason(ac.signal);
      const msg = reason.message || "run aborted";
      // mark any still-pending nodes so result.errors is complete
      for (const n of order) {
        const rec = nodesRec[n.id];
        if (rec && rec.status === "pending") {
          rec.status = "error";
          rec.error = msg;
          if (!errors.some((e) => e.nodeId === n.id)) {
            errors.push({ nodeId: n.id, name: displayName(n), message: msg });
          }
        }
      }
      const pending = result.payments.filter(p => !p.redeemed);
      const recovery = pending.length ? ` Check the original payment status before paying again (${pending.map(p => p.paymentId).join(", ")}).` : "";
      throw new RunError(msg + recovery, result, reason.code ? { code: reason.code } : {});
    }

    if (failedSinks.length) {
      let detail = failedSinks.map((o) => `"${o.key}": ${nodesRec[o.nodeId].error}`).join("; ");
      // "upstream failed: X" only names the sink's neighbor — name the node(s) that actually broke
      const sinkIds = new Set(failedSinks.map((o) => o.nodeId));
      const roots = errors.filter((e) => !sinkIds.has(e.nodeId) && !/^upstream failed: /.test(e.message));
      if (roots.length) {
        detail += ` (root cause — ${roots.map((e) => `"${e.name}": ${e.message}`).join("; ")})`;
      }
      throw new RunError("run failed — " + detail, result);
    }
    // onError:"skip" never makes a run succeed with nothing: if every output skipped, fail.
    if (this.outputs.length && skippedSinks.length === this.outputs.length) {
      throw new RunError("run failed — every output was skipped after failing: " +
        skippedSinks.map((o) => `"${o.key}": ${nodesRec[o.nodeId].error}`).join("; "), result);
    }
    return result;
  }

  _coerceInput(entry, value, mediaOpts) {
    if (MEDIA_INPUT_KINDS.has(entry.kind)) {
      // Images may shrink before sending. A model can stay local in Slice 3D
      // even when another branch uses NanoGPT. The client caps actual POST bodies.
      if (entry.kind === "model3d" && (value == null || value === "")) return value;
      const localOrResizable = entry.kind === "model3d" || entry.kind === "image";
      const opts = localOrResizable ? { ...mediaOpts, enforceInlineMax: false } : mediaOpts;
      return coerceMediaInput(value, `input "${entry.key}"`, opts);
    }
    if (entry.kind === "choice") {
      const v = String(value);
      if (!(entry.options || []).includes(v)) {
        throw new NanoodleError(`input "${entry.key}": "${v}" is not one of the choices (${(entry.options || []).join(", ")})`);
      }
      return v;
    }
    if (value != null && typeof value === "object" && !(value instanceof String)) {
      throw new NanoodleError(`input "${entry.key}" expects text — got ${Array.isArray(value) ? "an array" : "an object"}`);
    }
    return value == null ? value : String(value);
  }

  _coerceSetting(entry, value) {
    // settings come from DOM inputs in the app, so runners assume strings — coerce scalars
    // (numbers/booleans) the same way instead of crashing a runner mid-run
    if (value == null) return value;
    if (typeof value === "object" && !(value instanceof String)) {
      throw new NanoodleError(`setting "${entry.key}" expects a scalar — got ${Array.isArray(value) ? "an array" : "an object"}`);
    }
    const s = String(value);
    if (s.trim() === "") return s;
    // Runners read a flag as true only when it is true or "true".
    if (entry.kind === "boolean") return BOOLEAN_WORDS.get(s.trim().toLowerCase()) ?? s;
    // A closed select matches its options without regard to case ("json" → "JSON").
    if (entry.kind === "select" && entry.options && !entry.open) {
      return entry.options.find((o) => o.toLowerCase() === s.trim().toLowerCase()) ?? s;
    }
    return s;
  }

  _wrapValue(value, portType) {
    if (portType !== "text" && typeof value === "string" && value) {
      return new MediaRef(value, { fetch: this.client.fetch });
    }
    return value;
  }
}
