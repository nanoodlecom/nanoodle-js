import { NanoodleError, RunError, UnsupportedNodeError, fileErrorCode } from "./errors.mjs";
import { enforceDeadline, normalizeTimeoutMs, reportedAbort, startDeadline } from "./deadline.mjs";
import { NODE_TYPES, assertNodeRecord, displayName, isFieldWire, lockedNode, materialize, optionalNode, sourcesOf, topoSort, wireIssue } from "./graph.mjs";
import { absoluteLink } from "./content-url.mjs";
import { canOmitOutput, COMPETING_INPUT_WIRES, conditionalNodes, linksBy } from "./input-wires.mjs";
import { deriveInputs, deriveOutputs, deriveSettings, inputLookup, mainPort, resolveInputKey, resolveSettingKey, settingLookup } from "./io.mjs";
import { catItem, MODEL_KINDS, modelOpts } from "./catalog.mjs";
import { NanoClient } from "./client.mjs";
import { DEFAULT_MAX_CONCURRENCY, executeGraph, isMediaValue, noFile, TEXT_PORT, withWiredFrames } from "./engine.mjs";
import { inBrowserPage } from "./browser-host.mjs";
import { missingTool, neededTools } from "./tools.mjs";
import { headless } from "./ffmpeg.mjs";
import { GAME_NETWORK_STEPS, MOTION_STEPS, TRAINED_PORT_RE } from "./io-specs.mjs";
import { checkTrainedInputs } from "./game-kit.mjs";
import { DESIGN_STEPS } from "./atelier/settings.mjs";
import { hasTimes } from "./lettering.mjs";
import { isLocalLink } from "./local-link.mjs";
import { sureLinks } from "./link-only.mjs";
import { MAGIXX, magixxLink } from "./magixx.mjs";
import { isDataUrl, isSvgUrl, MediaRef, MEDIA_INLINE_MAX } from "./media.mjs";
import { checkHeld, heldTooLarge } from "./fitted-sound.mjs";
import { limitsMatter } from "./long-recording.mjs";
import { checkStillRender, isStillRender } from "./missing-outputs.mjs";
import { withModelLists } from "./model-lists.mjs";
import { SVG_MODELS } from "./model-rules.mjs";
import { isMeshLink, moveViews, needsModel3dEntry, wiredMeshes } from "./model3d-request.mjs";
import { checkWrittenLink, LINKED_SOUND_STEPS } from "./own-links.mjs";
import { PaidParts } from "./paid-parts.mjs";
import { PIXVERSE_V7 } from "./pixverse.mjs";
import { SHORTEST_SPEECH } from "./prompt-caps.mjs";
import { takesList } from "./picture-lists.mjs";
import { checkPicturesPlanned, countsPictures, listAskedFor, pictureNumber, plannedList } from "./picture-sets.mjs";
import { plannedSpeech, speechOverride } from "./speech-parts.mjs";
import { checkRequirements, meshSource, REQUIRED_MEDIA_FIELD, soundTooLong } from "./requirements.mjs";
import { broughtTo, lacksList, plannedModel, plannedSettings, refuseAnswers, refuseUnread, sureText, videoSelector } from "./planned-settings.mjs";
import { orPlain, ownSides } from "./qr-code.mjs";
import { knownPicture } from "./known-picture.mjs";
import { opensRunIf } from "./run-only-if.mjs";
import { RunResult } from "./run-result.mjs";
import { decodeShareUrl, isShareRef } from "./share.mjs";
import { needsEntry } from "./saved-settings.mjs";
import { isSettingPort } from "./setting-ports.mjs";
import { staticCompetingInputIssues } from "./shared-inputs.mjs";
import { isAnswer, isRunIf, planBranches } from "./branches.mjs";
import { savedFields } from "./texture-recipe.mjs";
import { coerceInput, coerceSetting, mayMisread, normalizeFields, settingValueProblem, storedFieldValue, wiredFieldValue } from "./values.mjs";
import { needsVideoList, readsInlineVoice } from "./video-jobs.mjs";
import { JSON_PORTS } from "./video-reference.mjs";

export { RunResult };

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
    return JSON.parse(text.replace(/^\ufeff/, "")); // editors on Windows add a byte-order mark
  } catch (e) {
    // V8 quotes the start of the text in some messages; the file name says where instead.
    const why = String(text).trim() === "" ? "it is empty"
      : String(e.message).replace(/, ".*" is not valid JSON$/s, "");
    throw new NanoodleError(`${where} is not valid JSON — ${why}`, { code: "invalid-json", cause: e });
  }
}

/** Graph file bytes as text. Replacing broken characters would quietly change a prompt someone pays for. */
function decodeGraphFile(bytes, path) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (e) {
    throw new NanoodleError(`${path} is not valid UTF-8 text — save it as UTF-8`, { code: "invalid-json", cause: e });
  }
}

/** A file-system failure reading a graph, in the caller's terms. */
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
  return new NanoodleError(message, { code: fileErrorCode(e), cause: e });
}

function isPlainObject(v) {
  if (v == null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Input step → port of the next step, without its number → the steps that need no small file there: they send
 * something else than the file, a smaller copy of it, or parts, or have a limit of their own. For avatars soundOverLimit looks.
 */
const CHECKED_LATER = {
  aupload: {
    audio: ["trim", "mixaudio", "tts", "vlettering", "lipsync", "lipsync3d", "game", "transcribe", "remix", "vedit"],
    refaudio: ["tvideo", "ivideo", "vedit"], presenter_audio: ["tvideo", "vedit"], guest_audio: ["tvideo", "vedit"],
  },
  vupload: { video: ["trimvideo", "transitionvideo", "overlayvideo", "extractaudio", "vframes", "vlettering"], top: ["overlayvideo"], vid: ["game"] },
  mupload: { mesh: ["skeleton", "localskeleton", "moveset", "game", "build3d", "animated", "facerig", "lipsync3d", "case"] },
};

/** Does this file only feed such steps? */
function isCheckedLater({ nodeId, field }, outbound, byId) {
  const ports = CHECKED_LATER[byId.get(nodeId)?.type] ?? {}, destinations = outbound.get(nodeId);
  return destinations.length > 0 && destinations.every((link) => isRunIf(link)
    || (link.from.port === field && ports[link.to.port.replace(/\d+$/, "")]?.includes(byId.get(link.to.node)?.type)));
}

/** An optional media input left empty: its wire will deliver a blank, not a file. */
function isEmptyUpload(node, fields, pending) {
  const [field] = REQUIRED_MEDIA_FIELD[node.type] ?? [];
  return !!field && !pending.get(node.id).has(field) && String(fields.get(node.id)[field] ?? "").trim() === "";
}

/**
 * The first avatar whose sound is over the limit of a request by itself, where that is known now: { node, picture }.
 * A sound that was given for this run counts even for a step that may not run or whose failure would be skipped.
 */
function soundOverLimit(nodes, certain, supplied, inbound, held) {
  const tooLong = (wire) => { const url = held(wire); return isDataUrl(url) && url.length > MEDIA_INLINE_MAX; };
  for (const node of nodes) {
    if (node.type !== "lipsync") continue;
    const wires = (port) => inbound.get(node.id).filter((l) => l.to.port === port);
    const sounds = wires("audio");
    const sure = certain.includes(node) && sounds.length > 0 && sounds.every(tooLong);
    if (!sure && !sounds.some((wire) => supplied.has(wire.from.node) && tooLong(wire))) continue;
    const [picture] = wires("image");
    return { node, picture: picture ? held(picture) : null };
  }
  return null;
}

/** What a wire will deliver, when that is known now: the clip an upload step holds, or the list a Text step holds for a video step. */
function heldMedia({ from, to }, byId, fields, pending) {
  const { type } = byId.get(from.node);
  const [field] = type === "text" && JSON_PORTS.includes(to.port) ? ["text"] : from.port === "text" ? [] : REQUIRED_MEDIA_FIELD[type] ?? [];
  return field && !pending.get(from.node).has(field) ? fields.get(from.node)[field] : undefined;
}

/** Train Network always makes a network on success. A Text input can still change or bring nothing. */
function checkPlannedNetworks(step, wires, settled, isSure, textOf) {
  const { type } = step;
  const networks = new Map();
  for (const wire of wires) {
    const port = wire.to.port;
    const matches = type === "game" ? TRAINED_PORT_RE.test(port) : port === "network";
    if (!matches || !isSure(wire)) continue;
    const { node, pending } = settled.get(wire.from.node);
    if (node.type === "trainnet") networks.set(port, null);
    else if (node.type === "text" && !pending.has("text") && node.fields.text) networks.set(port, node.fields.text);
  }
  let start;
  if (type === "game" && networks.size) {
    // A blank Game wire leaves the saved page in place. A future result may replace it.
    const source = wires.find(w => w.to.port === "game");
    const input = !source ? null : isSure(source) ? textOf(source) : undefined;
    if (input !== undefined) start = input?.trim() || step.fields.game;
  }
  checkTrainedInputs(type, start, networks);
}

/** Is this wire sure to bring an SVG? "file" when an upload step holds it, "result" when a model makes nothing else, which can come as a link. */
function svgFrom(link, byId, fields, pending) {
  const { node, port } = link.from, { type } = byId.get(node);
  if (type === "upload") return isSvgUrl(heldMedia(link, byId, fields, pending)) ? "file" : null;
  const makes = ["image", "edit", "inpaint"].includes(type) && (/^images?$/.test(port) || pictureNumber(type, port)) && !pending.get(node).has("model");
  return makes && SVG_MODELS.has(String(fields.get(node).model ?? "").trim()) ? "result" : null;
}

/** What the wires into the fields of this step are sure to bring. The settings that plannedSettings reads are not among them. */
function broughtFields(node, wires, textOf, own, defaults) {
  const brought = {};
  for (const { to: { port } } of wires) {
    const text = isSettingPort(node.type, port) ? undefined : broughtTo(port, wires, textOf);
    if (text === undefined) continue;
    brought[port] = text === null ? storedFieldValue(node, port, own[port], { defaults }) : wiredFieldValue(node, port, text);
  }
  normalizeTimeoutMs(brought.timeoutMs, `node ${node.id} timeoutMs`); // what is wrong with the other wires is said first
  return brought;
}

/** The same failure, saying which step it belongs to. */
function atNode(e, node) {
  const named = [`(node ${node.id})`, `node ${node.id} `, `"${node.id}.`].some((words) => e.message.includes(words));
  return new NanoodleError(named ? e.message : `${e.message} (node ${node.id})`, { code: e.code, nodeId: node.id });
}

/** Do the work for one node, and have a failure name it. */
function forNode(id, work) {
  try { return work(); } catch (e) { throw e instanceof NanoodleError ? atNode(e, { id }) : e; }
}

/**
 * The code a failed run goes by: that of the first step, in graph order, that broke by itself. A
 * failure that onError "skip" tolerated counts only when there is no other.
 */
function rootCode(errors, nodes) {
  const own = errors.filter((e) => e.code !== "upstream-failed");
  // A step whose inputs were all skipped only passes on an earlier failure.
  const caused = own.filter((e) => e.code !== "inputs-skipped");
  const causes = caused.length ? caused : own;
  const code = (causes.find((e) => nodes[e.nodeId]?.status === "error") ?? causes[0])?.code;
  return code ? { code } : {};
}

/** Refuse the run when a step that is sure to run lacks a program. A run that is stopped meanwhile is left to the engine. */
async function checkTools(tools, signal, circuitKit) {
  const answers = new Map();
  for (const { node, tool, byLook } of tools) {
    if (signal.aborted) return;
    if (!answers.has(tool)) {
      try { answers.set(tool, await missingTool(tool, { signal, step: displayName(node), circuitKit })); }
      catch (e) {
        if (signal.aborted) return;
        throw e;
      }
    }
    const error = answers.get(tool);
    if (error) throw atNode(byLook ? orPlain(error) : error, node);
  }
}

/** Refuse the run when a film that is sure to be drawn has all its words after its end. */
async function checkFilms(films, signal) {
  const { checkFilm } = inBrowserPage() ? await import("./browser-local.mjs") : await headless(() => import("./vlettering.mjs"));
  for (const { node, fields, wired } of films) {
    try { await checkFilm(fields, wired, { signal }); }
    catch (e) {
      if (signal.aborted) return;
      throw atNode(e, node);
    }
  }
}

/** Refuse the run when the sounds that the graph holds cannot be made small enough for their step. */
async function checkSounds(sounds, signal) {
  for (const { node, step, held, catalog } of sounds) {
    try { await checkHeld(step, held, catalog, signal); }
    catch (e) {
      if (signal.aborted) return;
      throw atNode(e, node);
    }
  }
}

function assertConcurrency(value) {
  if (Number.isSafeInteger(value) && value > 0) return value;
  throw new NanoodleError("maxConcurrency expects a whole number of steps, 1 or more", { code: "invalid-setting" });
}

export class Workflow {
  /**
   * @param {object} graphData parsed noodle-graph.json
   * @param {{ apiKey?, payment?, baseUrl?, fetch?, pollIntervals?, timeouts?, maxPollFailures?, quiet?, catalog?, parts?, hostMedia?, circuitKit? }} [opts]
   *   hostMedia: optional function that gives a wired file a public HTTPS link for a model that requires one
   *   circuitKit: optional function that is the circuit kit for Circuit and Case, instead of the program that NANOODLE_CIRCUIT_KIT names
   *   parts: a PaidParts of the caller's own, to be shared by workflows, or a PartsFolder, which outlives the process
   *   quiet: do not print warnings; read them from loadWarnings and the run's result
   *   catalog: opt-in raw model-catalog arrays ({ chat, image, video, audio, model3d, decision }) enabling
   *   the same payload gates play RUNTIME_JS applies (see src/catalog.mjs) — data only,
   *   never fetched by the library
   */
  constructor(graphData, opts = {}) {
    const { nodes, links, warnings, issues } = materialize(graphData);
    this.graph = { nodes, links };
    this.catalog = opts.catalog || null;
    this._hostMedia = typeof opts.hostMedia === "function" ? opts.hostMedia : null;
    this._circuitKit = typeof opts.circuitKit === "function" ? opts.circuitKit : null;
    /**
     * Prompt character caps learned from live 400s ("kind:id" → cap), on top of the probed table in
     * prompt-caps.mjs. Per-instance and in-memory: a run that hits an unknown model's limit teaches
     * the next run of the same Workflow, which is where a retry actually happens.
     */
    this._promptCaps = new Map();
    /** What is paid for of long texts and recordings that go out in parts, for the next run when one of them fails. */
    this._parts = opts.parts ?? new PaidParts();
    /** Load-time graph warnings as text: unknown node types, invalid wires, placeholders in media fields. */
    this.warnings = warnings;
    /**
     * The same as [{ code, message, nodeId? }], and also "cycle", which run() refuses by itself, and
     * "share-link-recovered" when the link was damaged. Those are not in `warnings`, which hosts
     * read as their own reasons not to run a graph.
     */
    this.loadWarnings = issues;
    this._quiet = !!opts.quiet;
    this.client = new NanoClient({
      apiKey: opts.apiKey !== undefined ? opts.apiKey : envApiKey(),
      baseUrl: opts.baseUrl,
      fetch: opts.fetch,
      pollIntervals: opts.pollIntervals,
      timeouts: opts.timeouts,
      maxPollFailures: opts.maxPollFailures,
      payment: opts.payment, // accountless x402: a callback that sends the Nano invoice (never a seed)
    });
    /** [{ key, nodeId, field, kind, label, optional, def, options? }] */
    this.inputs = deriveInputs(this.graph, this.catalog);
    /** [{ key, nodeId, type, ports }] */
    this.outputs = deriveOutputs(this.graph);
    /** [{ key, nodeId, field, kind, def, options?, locked? }] */
    this.settings = deriveSettings(this.graph);
    for (const { message } of issues) this._say(message);
  }

  _say(message) {
    if (!this._quiet) warnGraph(message);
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
      const wf = new Workflow(graph, opts);
      if (recovered) {
        const message = "share link was damaged (usually a copy/paste artifact) — recovered the graph's nodes and wires best-effort; re-copy the link from the editor for a pristine version";
        wf.loadWarnings.push({ code: "share-link-recovered", message });
        wf._say(message);
      }
      return wf;
    }
    if (typeof src === "string" && /^\s*[\[{]/.test(src)) {
      return Workflow.fromJSON(src, opts);
    }
    const { readFile } = await import("node:fs/promises");
    let bytes;
    try {
      bytes = await readFile(src);
    } catch (e) {
      throw graphFileError(src, e);
    }
    return new Workflow(parseGraphJson(decodeGraphFile(bytes, String(src)), String(src)), opts);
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
   * @param {{ settings?, defaults?, timeoutMs?, signal?, maxConcurrency?, onProgress? }} [runOpts]
   *   defaults: false treats graph fields as authoritative — no def backfill for
   *   unsupplied inputs (the play UI materializes defs into fields itself, so a
   *   deliberately blank field must stay blank when it delegates to this engine)
   *   maxConcurrency: steps in flight at once (default 32)
   * @returns {Promise<RunResult>} rejects with NanoodleError when the run cannot start, before
   *   anything is sent, and with RunError (carrying .result) when it started and an output failed
   */
  async run(inputs = {}, runOpts = {}) {
    const { settings = {}, defaults = true, timeoutMs, signal, maxConcurrency = DEFAULT_MAX_CONCURRENCY, onProgress } = runOpts;
    let plan = this._plan(inputs, settings, defaults), { catalog } = this;
    // How much of the sound would fit depends on the picture, and reading that has to wait.
    if (plan.tooLong) throw atNode(await soundTooLong(plan.tooLong.picture, { fetch: this.client.fetch }), plan.tooLong.node);
    const runTimeoutMs = normalizeTimeoutMs(timeoutMs, "run timeoutMs");
    assertConcurrency(maxConcurrency);

    const controller = new AbortController();
    const onOuterAbort = () => controller.abort(signal.reason);
    if (signal?.aborted) onOuterAbort();
    else signal?.addEventListener("abort", onOuterAbort, { once: true });
    const timer = runTimeoutMs == null ? null : startDeadline(controller, runTimeoutMs, `run timed out after ${runTimeoutMs}ms`);
    let ran;
    try {
      // Looking for programs is the one check that has to wait, so only wait when needed.
      if (plan.tools.length) await checkTools(plan.tools, controller.signal, this._circuitKit);
      if (plan.films.length && !controller.signal.aborted) await checkFilms(plan.films, controller.signal);
      // API key (or an x402 payment callback) required only when the graph actually calls NanoGPT
      if (!this.client.apiKey && !this.client.payment && plan.hasNetwork) {
        throw new NanoodleError("no API key — pass { apiKey } to Workflow.load/fromJSON, set NANOGPT_API_KEY, or pass { payment } for accountless x402 runs (this workflow calls the NanoGPT API)", { code: "no-key" });
      }
      if (plan.hasNetwork) {
        this.client._assertKey();
        this.client._assertBaseUrl();
      }
      if (plan.missingLists.length && !controller.signal.aborted) {
        catalog = await withModelLists(this.client, catalog, plan.missingLists, controller.signal);
        if (!controller.signal.aborted) {
          plan = this._plan(inputs, settings, defaults, { catalog, isLast: true });
          if (plan.tools.length) await checkTools(plan.tools, controller.signal, this._circuitKit);
        }
      }
      if (plan.sounds.length && !controller.signal.aborted) await checkSounds(plan.sounds, controller.signal);
      ran = await executeGraph({
        client: this.client, catalog, hostMedia: this._hostMedia, circuitKit: this._circuitKit, promptCaps: this._promptCaps, parts: this._parts, warn: (message) => this._say(message),
        plan, controller, maxConcurrency, onProgress,
      });
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onOuterAbort);
    }
    return this._finish(ran, plan, controller.signal);
  }

  /**
   * Everything that can be settled before the first request: the graph's shape, every name and
   * value the caller gave, and whether any step is already certain to fail. Throws, or returns
   * what the engine needs. `isLast`: the lists that were missing have been asked for.
   */
  _plan(inputs, settings, defaults, { catalog = this.catalog, isLast = false } = {}) {
    const graph = this.graph;
    for (const [index, n] of graph.nodes.entries()) {
      // Workflow.graph can be edited after materialize; validate before scheduling it.
      assertNodeRecord(n, index);
      if (n.unknown || !Object.hasOwn(NODE_TYPES, n.type)) {
        throw new UnsupportedNodeError(
          `node ${n.id}: unknown node type '${n.type}' — this graph needs a newer nanoodle library`,
          { code: "unknown-node-type", nodeId: n.id, nodeType: n.type });
      }
    }
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    for (const link of graph.links) {
      const issue = wireIssue(link, byId);
      if (issue) throw new NanoodleError(issue.message, { code: issue.code });
    }

    // Resolve every key before running or spending anything.
    const suppliedInputs = this._resolveInputs(inputs);
    const suppliedSettings = this._resolveSettings(settings, byId);

    const order = topoSort(graph); // throws naming cyclic nodes
    const branches = planBranches(graph, order.map(n => n.id));
    const arriving = linksBy("to", graph), outbound = linksBy("from", graph);
    const inbound = new Map([...arriving].map(([id, links]) => [id, links.filter((link) => !isRunIf(link))])); // the wires that bring something
    const hasNetwork = graph.nodes.some((n) => NODE_TYPES[n.type].network);

    // effective fields: graph fields + settings overrides + user inputs
    const fields = new Map(graph.nodes.map((n) => [n.id, savedFields(n)]));
    const fieldsFor = (node) => fields.get(node.id);
    for (const { entry, value } of suppliedSettings) {
      const own = fields.get(entry.nodeId);
      own[entry.field] = coerceSetting(entry, value);
      if (entry.field === "language") own.languagePicked = own.language; // a choice (audio-params.mjs)
    }
    let conditional;
    const checkJoins = (brings) => {
      const known = { fieldsFor, brings };
      conditional = conditionalNodes(graph, order, known);
      const [conflict] = staticCompetingInputIssues(graph, order, branches, known, conditional);
      if (conflict) throw new NanoodleError(conflict, { code: COMPETING_INPUT_WIRES });
    };
    checkJoins();
    for (const { entry, value } of suppliedInputs) {
      // Mixed/network graphs keep the ~4 MB inline cap so we fail before spending on an
      // oversize body. Local-only graphs never POST media.
      const enforceInlineMax = hasNetwork && !isCheckedLater(entry, outbound, byId);
      fields.get(entry.nodeId)[entry.field] = forNode(entry.nodeId, () => coerceInput(entry, value, { enforceInlineMax }));
    }
    const meshLinks = new Set(); // texts that bring a 3D file and no name of a model, as soon as the texts are known
    const isField = (n, l) => isFieldWire(n, l, byId.get(l.from.node)) && !meshLinks.has(l);
    const fieldWires = (n) => inbound.get(n.id).filter((l) => isField(n, l));
    const pending = new Map(graph.nodes.map((n) => [n.id, new Set(fieldWires(n).map((l) => l.to.port))]));
    for (const n of graph.nodes) normalizeFields(n, fields.get(n.id), pending.get(n.id));
    for (const n of graph.nodes) {
      if (n.type !== "mupload" || pending.get(n.id).has("model")) continue;
      const own = fields.get(n.id), source = forNode(n.id, () => meshSource(own));
      // An empty value given for this run also takes the link away. A file has another name than the saved one.
      if (suppliedInputs.some(({ entry }) => entry.nodeId === n.id)) delete own.modelFile;
      else own.model = source;
      own.url = "";
    }
    const blank = this._fillInputs(fields, new Set(suppliedInputs.map(({ entry }) => entry)), defaults);

    // Now it is known which wires into "run only if" start at an input that was left empty.
    if (graph.links.some(isRunIf)) {
      const known = { stepOf: (id) => byId.get(id), fieldsOf: (id) => fields.get(id), isFilled: (id) => inbound.get(id).length > 0 };
      checkJoins((link) => opensRunIf(link, known));
    }
    // A list of shots can take the place of the prompt. Whether it does, the entry of the model says (requirements.mjs).
    const hasShots = (id) => inbound.get(id).some(({ to }) => to.port === "multi_prompt");
    // A picture that is given for the run can stand in for the prompt of a 3D step, and its check says what is missing.
    const lacking = blank.find(({ nodeId, field }) => !conditional.has(nodeId) && !(field === "prompt" && (hasShots(nodeId) || byId.get(nodeId).type === "model3d")));
    if (lacking) throw new NanoodleError(`missing required input "${lacking.key}" (${lacking.nodeId}.${lacking.field})`, { code: "missing-input", nodeId: lacking.nodeId });

    // A wired timeout is read when it arrives.
    for (const n of graph.nodes) if (!pending.get(n.id).has("timeoutMs")) forNode(n.id, () => normalizeTimeoutMs(fields.get(n.id).timeoutMs, `node ${n.id} timeoutMs`));

    // Steps the run is sure to reach, and whose failure is sure to fail it.
    const isCertain = (n) => !conditional.has(n.id) && fields.get(n.id).onError !== "skip", certain = graph.nodes.filter(isCertain);
    const settled = new Map(graph.nodes.map((n) => [n.id, { node: { ...n, fields: fields.get(n.id) }, pending: pending.get(n.id) }]));
    const pictures = { wiresTo: (id) => inbound.get(id), settled, held: (wire) => heldMedia(wire, byId, fields, pending), catalog };
    const textOf = ({ from }) => sureText(byId.get(from.node), from.port, fields.get(from.node), inbound.get(from.node).length > 0);
    for (const l of graph.links) {
      if (!isMeshLink(byId.get(l.to.node), l, () => textOf(l))) continue;
      meshLinks.add(l);
      pending.get(l.to.node).delete("model");
    }
    const modelOf = (n) => plannedModel(fields.get(n.id), fieldWires(n), textOf);
    const brings = (wire) => !isEmptyUpload(byId.get(wire.from.node), fields, pending) && textOf(wire) !== null;
    const planned = { stepOf: (id) => byId.get(id), fieldsOf: (id) => fields.get(id), isPending: (id, field) => pending.get(id).has(field), wiresTo: (id) => inbound.get(id).filter(brings) };
    const opensAll = isLocalLink(this.client.baseUrl); // then the provider can open the links of the user's network
    const steps = graph.nodes.map(({ id, type }) => ({ type, fields: fields.get(id) }));
    // What a text is sure to bring to this port, by itself or through an input step.
    const writtenTo = (port, wires) => broughtTo(port, wires, (wire) => {
      const source = byId.get(wire.from.node), [field] = REQUIRED_MEDIA_FIELD[source.type] ?? [];
      return field && pending.get(source.id).has(field) ? broughtTo(field, fieldWires(source), textOf) : textOf(wire);
    });
    // A long text or recording goes out in parts, and the list says how long they are.
    const spokenBy = (n) => (n.type === "tts" ? broughtTo("prompt", fieldWires(n), textOf) : undefined);
    const speechAt = (n) => {
      const extra = broughtTo("extraJson", fieldWires(n), textOf);
      if (extra === undefined) return; // a wire may replace the text
      const step = { type: n.type, fields: { model: modelOf(n), extraJson: extra ?? fields.get(n.id).extraJson } };
      const brought = spokenBy(n), override = speechOverride(step);
      return { step, override, text: override ?? String((brought === null ? fields.get(n.id).prompt : brought) ?? "") };
    };
    const isLong = (n) => {
      if (n.type === "tts") return speechAt(n)?.text.length > SHORTEST_SPEECH;
      const heard = n.type === "transcribe" && inbound.get(n.id).filter((l) => l.to.port === "audio").map((l) => heldMedia(l, byId, fields, pending)).find(isDataUrl);
      return !!heard && limitsMatter(modelOf(n) ?? "", heard.length * 3 / 4);
    };
    // Only the entry of a model says how to ask for some jobs of a video, what becomes of the prompt beside a list of shots, and
    // how a 3D model takes more than one picture.
    const isListedJob = (n) => needsVideoList(n.type, modelOf(n), modelOpts({ fields: plannedFields(n) }))
      || (MODEL_KINDS[n.type] === "video" && broughtTo("modelOpts", fieldWires(n), textOf) === undefined)
      || inbound.get(n.id).some((l) => (l.to.port === "multi_prompt" || (n.type === "model3d" && needsModel3dEntry(l))) && brings(l));
    // Not every text is a number, a color or JSON, so a known one that is none is found before the run. The editor looks at
    // the other fields for a film, which may stand behind steps that cost money. The other steps named here are free, and
    // what they cannot do is certain. So is a blank text for every step.
    const bringsEarly = (n) => {
      const wires = fieldWires(n), looksAhead = ["vlettering", "transitionvideo", ...MOTION_STEPS, ...DESIGN_STEPS, ...GAME_NETWORK_STEPS, "upload", "aupload", "vupload", "dupload", "split", "compare"].includes(n.type);
      const early = wires.filter(({ to: { port } }) => looksAhead || mayMisread(n.type, port)
        || (port === "prompt" && MODEL_KINDS[n.type] === "video" && modelOf(n) === PIXVERSE_V7)
        || (n.type === "tts" && port === "instructions") || (n.type === "transcribe" && port === "output")
        || broughtTo(port, wires, textOf)?.trim() === "");
      const brought = forNode(n.id, () => broughtFields(n, early, textOf, fields.get(n.id), defaults));
      return Object.hasOwn(brought, "frames") ? withWiredFrames(n, brought, outbound.get(n.id)) : brought; // a "0" beside a wire from frame5 is 5
    };
    const plannedFields = (n) => { try { return { ...fields.get(n.id), ...bringsEarly(n) }; } catch { return fields.get(n.id); } }; // settle says what is wrong
    const isUnlisted = (n) => lacksList(n.type, modelOf(n), inbound.get(n.id).filter(brings), catalog, countsPictures({ ...n, fields: fields.get(n.id) }, outbound.get(n.id)) || isLong(n) || isListedJob(n)
      || needsEntry({ type: n.type, fields: plannedFields(n) }, modelOf(n), fieldWires(n), textOf));
    const isJoined = (n) => {
      const source = n.type === "tts" && speechAt(n);
      return !!source && plannedSpeech(source.step, source.text, catalog, this._promptCaps, source.override)?.length > 1;
    };
    // A game can lack each of its pictures.
    const isSure = ({ from: { node, port } }) => { const source = byId.get(node); return isCertain(source) && source.type !== "game" && !canOmitOutput(source, port); };
    // A wire to a picture port can be present without a picture. An optional
    // upload that gets its own picture at run time can still be left blank.
    const surePicture = (link) => {
      if (!isSure(link)) return false;
      const { node, pending } = settled.get(link.from.node);
      if (node.type !== "upload") return true;
      if (pending.has("image")) return !optionalNode(node) && !pending.has("optional");
      return String(node.fields.image ?? "").trim() !== "";
    };
    // A Decide or Compare can pass on nothing but its answer, an optional text can be blank, and an endpoint can return something else.
    const bringsText = (wire) => {
      const source = byId.get(wire.from.node), text = textOf(wire);
      if (text !== undefined) return text !== null;
      return !["decide", "compare", "endpoint"].includes(source.type) && !optionalNode(source) && fields.get(source.id).onError !== "skip";
    };
    // A file that an input step holds is no text for a setting, which its base64 or its link tells before the run.
    const settingText = (wire) => {
      if (!brings(wire)) return null;
      const text = textOf(wire), held = text === undefined ? heldMedia(wire, byId, fields, pending) : text;
      return held == null ? undefined : String(held);
    };
    const missingLists = [...new Set(graph.nodes.filter(isUnlisted).map((n) => MODEL_KINDS[n.type]))];
    for (const n of graph.nodes) {
      const answers = inbound.get(n.id).filter((l) => isAnswer(l, byId.get(l.from.node))), model = modelOf(n);
      if (answers.length && model !== undefined) forNode(n.id, () => refuseAnswers(n.type, fields.get(n.id), model, answers, catalog));
    }
    const settle = (n) => {
      const brought = bringsEarly(n), model = modelOf(n), stored = { ...fields.get(n.id), ...brought }, unlisted = isUnlisted(n), isWaiting = unlisted && !isLast;
      let set = { fields: stored, known: new Set() };
      if (unlisted && isLast) forNode(n.id, () => refuseUnread(n.type, fieldWires(n), bringsText));
      if (model !== undefined && !isWaiting) set = forNode(n.id, () => plannedSettings(n, stored, model, fieldWires(n), settingText, catalog));
      const later = new Set([...pending.get(n.id)].filter((port) => !Object.hasOwn(brought, port) && !set.known.has(port) && broughtTo(port, fieldWires(n), textOf) !== null));
      if (isWaiting) later.add("model"); // its list is asked for next, and then all this is checked again
      // A selector wire wins over JSON model options, even before a writer supplies the JSON.
      let wiredOptions;
      const key = videoSelector(n.type, model, catalog), port = `modelOpts.${key}`;
      if (key && set.known.has(port) && broughtTo(port, fieldWires(n), settingText) != null) {
        wiredOptions = { [key]: set.fields.modelOpts?.[key] };
        brought.modelOpts = set.fields.modelOpts;
      }
      settled.set(n.id, { node: { ...n, fields: { ...set.fields, ...brought } }, pending: later, wiredOptions });
    };
    // The settings of all steps first: what one step needs can depend on what another one makes. What is wrong with a
    // step that may never run is said at its turn.
    for (const n of graph.nodes) {
      try { settle(n); } catch (e) { if (isCertain(n)) throw e; }
    }
    const linkAt = sureLinks(order, { fieldsOf: (id) => settled.get(id).node.fields, isPending: (id, field) => settled.get(id).pending.has(field), wiresTo: planned.wiresTo,
      isOpened: (link) => !opensAll && isLocalLink(link), isJoined, isSure });
    const tools = [], films = [], sounds = [];
    const stillOf = (id) => (isStillRender(id, planned) ? byId.get(id).type : undefined);
    for (const n of certain) {
      const { node, pending: later, wiredOptions } = settled.get(n.id), own = node.fields;
      const wires = inbound.get(n.id).filter((l) => !isField(n, l));
      const asFile = (l) => (TEXT_PORT.test(l.to.port) ? undefined : textOf(l)?.trim()); // a text where a file belongs
      const ports = new Map(wires.map((l) => [l.to.port, brings(l) && asFile(l) !== ""]));
      const heldBy = { split: textOf, compare: textOf, music: (l) => broughtTo(l.to.port, wires, textOf) }[n.type] ?? ((l) => heldMedia(l, byId, fields, pending));
      const media = new Map(wires.map((l) => [l.to.port, l.to.port === "circuit" ? textOf(l) : heldBy(l)]));
      // An inline recording can arrive as text as well as from an upload.
      if (n.type === "lipsync" && !media.get("audio") && readsInlineVoice(n.type, catItem(catalog, "video", own.model))) {
        const audio = writtenTo("audio", wires)?.trim();
        if (isDataUrl(audio)) media.set("audio", audio);
      }
      const svg = new Map(wires.map((l) => [l.to.port, svgFrom(l, byId, fields, pending)]).filter(([, from]) => from));
      const lists = new Map();
      for (const { from, to } of wires) {
        // Two sides of a Decide can share the port: then one that nobody knows leaves it open.
        if (from.port === "images" && takesList(node, to.port, catalog) && lists.get(to.port) !== 0) lists.set(to.port, (n.type === "model3d" ? listAskedFor : plannedList)(settled.get(from.node), catalog));
      }
      // The ports of a 3D step show the sides of the saved model.
      const sides = n.type === "model3d" && forNode(n.id, () => moveViews(Object.fromEntries(ports), fields.get(n.id).model, own.model, catalog));
      const knownLink = (port) => (own.model === MAGIXX ? magixxLink(media.get(port) ?? writtenTo(port, wires)) : undefined) ?? linkAt(n.id, port);
      const given = { ports: sides ? new Map(Object.entries(sides)) : ports, lists, media, svg, link: knownLink, wiredOptions,
        hostPort: this._hostMedia ? () => {} : null, // check only, never host a file before its step runs
        meshes: (port) => wiredMeshes(wires.filter((l) => l.to.port === port && brings(l)), (id) => byId.get(id), (id) => (inbound.get(id).length ? null : fields.get(id))), picture: () => knownPicture(n.id, pictures), pending: later, catalog,
        spoken: spokenBy(n), promptCaps: this._promptCaps, taken: new Set(outbound.get(n.id).map((l) => l.from.port)), textWired: outbound.get(n.id).some((l) => l.from.port === "text"),
        surePicture: (port) => wires.some((link) => link.to.port === port && surePicture(link)),
        sources: (port) => sourcesOf(inbound.get(n.id), port, (id) => byId.get(id), (id) => settled.get(id).node.fields, isCertain) };
      try {
        if (NODE_TYPES[n.type].network && !opensAll) {
          for (const port of ports.keys()) if (!TEXT_PORT.test(port)) checkWrittenLink(writtenTo(port, wires), steps);
          const sound = LINKED_SOUND_STEPS[n.type] && ![...ports.values()].includes(true) ? writtenTo("url", fieldWires(n)) : null;
          if (sound && LINKED_SOUND_STEPS[n.type].test(sound)) checkWrittenLink(sound, steps);
        }
        checkRequirements(n.type, node, given);
        // A link without a host belongs to the provider.
        const words = n.type === "endpoint" ? undefined : wires.find((l) => asFile(l) && !isMediaValue(absoluteLink(asFile(l), this.client.baseUrl)));
        if (words) throw noFile(words.to.port, displayName(byId.get(words.from.node)));
        if (n.type === "game" || n.type === "trainnet") checkPlannedNetworks(node, wires, settled, isSure, textOf);
        checkStillRender(inbound.get(n.id), stillOf, () => true);
      } catch (e) {
        throw atNode(e, n);
      }
      if (n.type === "vlettering" && !later.has("text") && hasTimes(own.text)) {
        films.push({ node: n, fields: Object.fromEntries(Object.entries(own).filter(([f]) => !later.has(f))), wired: [...ports.keys(), ...later] });
      }
      const step = { type: n.type, fields: own }, held = ["model", "modelOpts", "extraJson"].some((field) => later.has(field)) ? null : heldTooLarge(step, media, catalog);
      if (held) sounds.push({ node: n, step, held, catalog });
      for (const tool of neededTools(n.type, own, { ...given, shrinks: !!held })) tools.push({ node: n, tool, byLook: n.type === "qr" && !ownSides(own, (port) => ports.get(port)) });
    }
    // A "run only if" that waits for a picture nobody makes would never let its step run.
    for (const n of graph.nodes) {
      const wires = arriving.get(n.id).filter((l) => isRunIf(l) || isCertain(n));
      forNode(n.id, () => checkPicturesPlanned(wires, { settled, nameOf: (id) => displayName(byId.get(id)), catalog }));
    }
    const supplied = new Set(suppliedInputs.map(({ entry }) => entry.nodeId));
    const tooLong = soundOverLimit(graph.nodes, certain, supplied, inbound, (wire) => heldMedia(wire, byId, fields, pending));
    return { graph, byId, order, branches, arriving, inbound, outbound, fields, tools, films, sounds, tooLong, missingLists, hasNetwork, defaults };
  }

  _resolveInputs(inputs) {
    // bare scalar → the single required input
    if (!isPlainObject(inputs)) {
      const required = this.inputs.filter((i) => !i.optional);
      if (required.length !== 1) {
        throw new NanoodleError(
          `a bare input value needs exactly one required input; this workflow has ${required.length} ` +
          `(${required.map((i) => `"${i.key}"`).join(", ")}) — pass an object instead`, { code: "invalid-input" });
      }
      return [{ entry: required[0], value: inputs }];
    }
    const given = Object.entries(inputs);
    if (!given.length) return [];
    const lookup = inputLookup(this.graph, this.inputs, this.catalog);
    return given.map(([key, value]) => ({ entry: resolveInputKey(this.graph, this.inputs, key, lookup), value }));
  }

  _resolveSettings(settings, byId) {
    const given = Object.entries(settings);
    if (!given.length) return [];
    const lookup = settingLookup(this.graph, this.settings);
    const problems = [], problemNodes = new Set();
    const resolved = given.map(([key, value]) => {
      let entry = resolveSettingKey(this.graph, this.settings, key, lookup);
      const target = byId.get(entry.nodeId);
      // Before the menu, scripts passed fit=auto or fit=original to Particle morph.
      // Resolve the replacement normally so a wire still prevents an override.
      if (entry.field === "fit" && target.type === "transitionimage" && target.fields.effect === "particlemorph" &&
          (value === "auto" || value === "original")) {
        entry = resolveSettingKey(this.graph, this.settings, target.id + ".morphFit", lookup);
      }
      if (lockedNode(target)) {
        throw new NanoodleError(
          `setting "${key}" targets locked node ${entry.nodeId} (${displayName(target)}) — ` +
          `a locked node always runs with its stored fields, so settings can't override ${entry.nodeId}.${entry.field}`,
          { code: "locked", nodeId: entry.nodeId });
      }
      // Check the value now: a runner drops a number it can't parse, so a typo would
      // otherwise run (and bill) with the graph's own value instead.
      const problem = settingValueProblem(entry, value, target);
      if (problem) { problems.push(problem); problemNodes.add(entry.nodeId); }
      return { entry, value };
    });
    if (problems.length) {
      throw new NanoodleError(problems.length === 1 ? problems[0]
        : `${problems.length} settings are invalid — ${problems.join("; ")}`,
        { code: "invalid-setting", ...(problemNodes.size === 1 ? { nodeId: [...problemNodes][0] } : {}) });
    }
    return resolved;
  }

  /** Backfill input defaults. Returns the required inputs that are still empty. */
  _fillInputs(fields, explicit, defaults) {
    const blank = [];
    for (const entry of this.inputs) {
      const own = fields.get(entry.nodeId);
      const v = own[entry.field];
      if (v != null && String(v).trim() !== "") continue;
      // an EXPLICIT empty value clears an optional input (e.g. run with no system prompt) —
      // the def only backfills when the key wasn't supplied at all (the app's prefilled textarea)
      if (entry.optional && (explicit.has(entry) || !defaults)) continue;
      if (defaults && entry.def != null && String(entry.def) !== "") own[entry.field] = entry.def;
      else if (!entry.optional) blank.push(entry);
    }
    return blank;
  }

  /** Turn what the engine did into a RunResult, or a RunError when an output failed. */
  _finish(ran, { byId }, signal) {
    const { nodes, errors, gated, cost } = ran;
    const outputEntries = [];
    for (const o of this.outputs) {
      const rec = nodes[o.nodeId];
      if (!rec || !(rec.status === "done" || (rec.status === "gated" && rec.out))) continue;
      const primary = mainPort(byId.get(o.nodeId), rec.out);
      const value = this._wrapValue(rec.out[primary.name], primary.type);
      outputEntries.push([o.key, value], [o.nodeId, value]);
    }
    const result = new RunResult({
      outputs: Object.fromEntries(outputEntries),
      nodes, errors, gated,
      payments: ran.payments.map(p => ({ ...p })), // an injected fetch may still settle after abort
      promptTrims: ran.promptTrims,
      warnings: ran.warnings,
      costUsd: cost.total,
      costExact: cost.exact,
      remainingBalance: cost.balance,
    });
    // sinks a closed gate skipped: get() names the gate instead of "no output"
    Object.defineProperty(result, "_gatedOutputs", {
      enumerable: false,
      value: this.outputs.filter((o) => nodes[o.nodeId]?.gatedBy)
        .map((o) => ({ key: o.key, nodeId: o.nodeId, gateName: displayName(byId.get(nodes[o.nodeId].gatedBy)) })),
    });

    // timeout/abort must fail the run even when local media finished after the deadline
    // (or nodes never observed the signal). Prefer the abort reason when present.
    enforceDeadline(signal);
    if (signal.aborted) {
      const reason = reportedAbort(signal);
      const unsettled = result.payments.filter(p => !p.redeemed);
      const recovery = unsettled.length ? ` Check the original payment status before paying again (${unsettled.map(p => p.paymentId).join(", ")}).` : "";
      throw new RunError(reason.message + recovery, result, { code: reason.code, ...(reason.cause ? { cause: reason.cause } : {}) });
    }

    const named = (outputs) => outputs.map((o) => `"${o.key}": ${nodes[o.nodeId].error}`).join("; ");
    const failedSinks = this.outputs.filter((o) => nodes[o.nodeId]?.status === "error");
    if (failedSinks.length) {
      // "upstream failed: X" only names the sink's neighbor — name the node(s) that actually broke
      const sinkIds = new Set(failedSinks.map((o) => o.nodeId));
      const roots = errors.filter((e) => !sinkIds.has(e.nodeId) && e.code !== "upstream-failed");
      const cause = roots.length ? ` (root cause — ${roots.map((e) => `"${e.name}": ${e.message}`).join("; ")})` : "";
      throw new RunError("run failed — " + named(failedSinks) + cause, result, rootCode(errors, nodes));
    }
    // onError:"skip" never makes a run succeed with nothing: if every output skipped, fail.
    const skippedSinks = this.outputs.filter((o) => nodes[o.nodeId]?.skipReason === "error");
    if (this.outputs.length && skippedSinks.length === this.outputs.length) {
      throw new RunError("run failed — every output was skipped after failing: " + named(skippedSinks), result, rootCode(errors, nodes));
    }
    return result;
  }

  _wrapValue(value, portType) {
    if (portType !== "text" && typeof value === "string" && value) {
      return new MediaRef(value, { fetch: this.client.fetch });
    }
    return value;
  }
}
