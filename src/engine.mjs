/**
 * Runs a prepared graph: each step starts when everything it depends on has settled, at most
 * `maxConcurrency` at a time. Workflow.run() resolves names, values and preflight checks first
 * (workflow.mjs); what a step does is in nodes.mjs.
 */
import { answersYesNo, isRunIf } from "./branches.mjs";
import { catItem, modelId, MODEL_KINDS } from "./catalog.mjs";
import { holdsFile } from "./data-url.mjs";
import { abortReason, enforceDeadline, normalizeTimeoutMs, reportedAbort, startDeadline, throwIfAborted } from "./deadline.mjs";
import { endpointResolveTarget } from "./endpoint.mjs";
import { NanoodleError } from "./errors.mjs";
import { NODE_TYPES, MAX_FRAMES, displayName, isFieldWire, sourcesOf, wiredFramesFloor } from "./graph.mjs";
import { COMPETING_INPUT_WIRES, competingInputIssues } from "./input-wires.mjs";
import { isLocalLink } from "./local-link.mjs";
import { soundFor } from "./local-media.mjs";
import { readFileOfKind, redactUrl } from "./media.mjs";
import { checkMissingFiles, checkStillRender } from "./missing-outputs.mjs";
import { isMeshLink, meshReaders, moveViews, wiredMeshes } from "./model3d-request.mjs";
import { withModelLists } from "./model-lists.mjs";
import { notSentMessage } from "./model-settings.mjs";
import { RUNNERS } from "./nodes.mjs";
import { closedLink, isUsersLink, LINKED_SOUND_STEPS, writtenLink } from "./own-links.mjs";
import { inParts, withPart } from "./paid-parts.mjs";
import { takesList } from "./picture-lists.mjs";
import { outputOf } from "./picture-sets.mjs";
import { storedSettings } from "./planned-settings.mjs";
import { learnPromptCap, withFittedPrompt } from "./prompt-caps.mjs";
import { withoutQuietWires } from "./quiet-wires.mjs";
import { ResultFiles } from "./result-files.mjs";
import { settingKit } from "./setting-kit.mjs";
import { isSettingPort } from "./setting-ports.mjs";
import { wiredFieldValue, wiredText, wholeNumber } from "./values.mjs";
import { fitWiredModel } from "./wired-model.mjs";
import { fillWiredSettings } from "./wired-settings.mjs";

/** Steps in flight at once unless the caller says otherwise. The same in every executor. */
export const DEFAULT_MAX_CONCURRENCY = 32;

/** The data inputs that carry strings (including Game network recipes and circuits), with the address and the kind of result of a custom endpoint, or a document, which is never a link. All others take media, whose links must be checked, so a port that is missing here is refused and not let through. */
export const TEXT_PORT = /^(?:a|b|text|document|url|mode|multi_prompt|keyframes|element_list|collision|effects|steering|voice|network|trained\d*|circuit)$/;
/** The error for a value on such an input that is neither a link nor a file. `from`: the name of the step that brings it. */
export const noFile = (port, from) => new NanoodleError(`the ${port} port needs a link to a file or the file itself, but ${from} gave something else`, { code: "invalid-input" });
/** What a file has to be for a port that takes one: the first part of its type. */
const kindOfPort = (port) => (/audio|music/.test(port) ? "audio" : /vid|^top$/.test(port) ? "video" : /^(?:model|mesh\d*)$/.test(port) ? "model" : port === "game" ? "text" : "image");
const MEDIA_OUT_TYPES = new Set(["image", "audio", "video", "model3d", "game"]);

/** A wire from a later frame raises the number of frames, also one that a wire brings. The step still uses its stride and range. */
export function withWiredFrames(node, fields, links) {
  if (node.type !== "vframes") return fields;
  const floor = wiredFramesFloor({ links }, node.id), count = Math.max(1, Math.min(MAX_FRAMES, wholeNumber(fields.frames, 1)));
  return floor > count ? { ...fields, frames: String(floor) } : fields;
}

export function mediaOutputKeys(node, out) {
  const keys = [];
  const add = (k) => { if (k && !keys.includes(k)) keys.push(k); };
  if (!out || typeof out !== "object") return keys;
  if (node.type === "vframes") {
    for (const k of Object.keys(out)) if (/^frame\d+$/.test(k)) add(k);
  } else {
    for (const p of NODE_TYPES[node.type]?.outputs || []) {
      if (MEDIA_OUT_TYPES.has(p.type) || (p.type === "document" && node.type !== "dupload")) add(p.name); // a document that came in is no result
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
 * are stored or wired onward. `files` fetches each distinct link once.
 *
 * All of it was paid for, so what can be collected is kept: a companion file or one picture of
 * several that cannot is left out and `leftOut(message, link, port)` is told. Only without the main result
 * the step fails. A 3D job that has no mesh has no main result: it fails when nothing could be collected.
 */
async function publishNodeMedia(files, node, out, { foreign, leftOut }) {
  if (foreign || !out || typeof out !== "object" || Array.isArray(out)) return out;
  const keys = mediaOutputKeys(node, out).filter((key) => out[key] != null);
  const report = node.type === "model3d" ? out.text?.url : null; // it came as a file
  if (!keys.length && !report && !files.errors().length) return out;
  const { network } = NODE_TYPES[node.type];

  const published = { ...out };
  if (Array.isArray(out.images)) {
    const pictures = [];
    for (const link of out.images) pictures.push(await files.collect(link));
    const kept = pictures.filter((p) => !p.error);
    const lost = pictures.filter((p) => p.error);
    if (lost.length && (!kept.length || !network)) throw lost[0].error;
    if (lost.length) {
      published.images = kept.map((p) => p.value);
      // The layer notes are read by position, beside the pictures.
      if (Array.isArray(out.layers)) published.layers = out.layers.filter((_, i) => !pictures[i].error);
      const chosen = await files.collect(out.image);
      published.image = chosen.error ? kept[0].value : chosen.value;
      pictures.forEach(({ error }, i) => {
        if (error) leftOut(`picture ${i + 1} of ${pictures.length} could not be collected and is left out (${error.message})`, error.url, `picture${i + 1}`);
      });
      return published;
    }
    published.images = pictures.map((p) => p.value);
  }
  const main = node.type === "model3d" && out.model == null ? null : keys[0];
  const ports = keys.filter((key) => key !== "images"), lost = [];
  if (report) ports.push("text");
  for (const key of ports) {
    const { value, error } = await (key === "text" ? files.read(report) : files.collect(out[key]));
    if (!error) published[key] = value;
    else if (key === main || !network) throw error;
    else {
      delete published[key];
      lost.push({ key, error });
    }
  }
  // A 3D step also looked into files that have no output of their own.
  const others = files.errors().filter((error) => !lost.some((one) => one.error === error));
  if (main === null && lost.length === ports.length && !published.text) {
    const error = lost[0]?.error ?? others[0];
    if (error) throw error;
  }
  for (const { key, error } of lost) leftOut(`the ${key} file could not be collected and is left out (${error.message})`, error.url, key);
  for (const error of others) leftOut(`one of the files could not be collected and is left out (${error.message})`, error.url, "");
  return published;
}

/**
 * The steps whose output a custom endpoint wrote, also when a local step or a Decide only passes it on → the ids of
 * those endpoints. Their links are never read with the user's NanoGPT key: the endpoint would choose
 * what the key opens.
 */
function foreignSteps(order, inbound) {
  const foreign = new Map();
  for (const n of order) {
    if (NODE_TYPES[n.type].network && n.type !== "decide") continue;
    const writers = n.type === "endpoint" ? [n.id] : inbound.get(n.id).flatMap((l) => [...(foreign.get(l.from.node) ?? [])]);
    if (writers.length) foreign.set(n.id, new Set(writers));
  }
  return foreign;
}

const strangersLink = (url) => new NanoodleError(`${redactUrl(url)} is on your own computer or network, but the custom endpoint that returned it is not, `
  + "so it was not opened. Have the endpoint return the file itself, or a public link", { code: "download", url });

/** Text such as "http://" starts like a link and is none. */
const isAddress = (value) => { try { return !!new URL(value).host; } catch { return false; } };
export const isMediaValue = (value) => holdsFile(value) || /^blob:\S/i.test(value) || (/^https?:/i.test(value) && isAddress(value));

/**
 * Does this wire bring an input, and not a value for a field? The url and mode of a custom endpoint are inputs too:
 * endpointResolveTarget joins a path like "/post" from a Choice onto the typed host.
 */
const isInput = (n, link, source, value) => !isFieldWire(n, link, source) || isMeshLink(n, link, () => value) || (n.type === "endpoint" && (link.to.port === "url" || link.to.port === "mode"));
const isBlank = (value) => value == null || (typeof value === "string" && value.trim() === "");

function foreignLink(value) {
  const link = value.trim();
  if (isMediaValue(link)) return link;
  throw new NanoodleError("a custom endpoint's answer is wired in as media, but it is not a web link or a file", { code: "invalid-input" });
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

/** A listener that throws, or an async one that rejects, never disturbs a run that may have been paid for. */
function progressEmitter(onProgress) {
  if (!onProgress) return () => {};
  return (evt) => {
    try {
      const pending = onProgress(evt);
      if (typeof pending?.then === "function") pending.then(undefined, () => {});
    } catch { /* see above */ }
  };
}

/** A counting semaphore. Steps hold a slot only while they work, never while they wait for each other. */
function slots(limit) {
  let free = limit, next = 0;
  const waiting = [];
  return {
    /** undefined when a slot was free, else a promise for one. */
    take() {
      if (free > 0) { free--; return undefined; }
      return new Promise((resolve) => waiting.push(resolve));
    },
    give() {
      if (next < waiting.length) waiting[next++]();
      else free++;
    },
  };
}

const newRecord = (status) => ({ status, out: null, error: null, costUsd: null, ms: null, runId: null });

class GraphRun {
  constructor({ client, catalog, hostMedia, circuitKit, promptCaps, parts, warn, plan, controller, maxConcurrency, onProgress }) {
    Object.assign(this, plan, { client, catalog, hostMedia, circuitKit, promptCaps, parts, warn });
    this.controller = controller;
    this.signal = controller.signal;
    this.foreign = foreignSteps(this.order, this.inbound);
    this.atHome = new Set(); // the custom endpoints with an address on this computer or its network
    this.emit = progressEmitter(onProgress);
    this.slots = slots(maxConcurrency);
    // Without a key every paid call settles its own invoice, which needs its own abort signal.
    this.canPay = !client.apiKey && !!client.payment;
    this.nodes = Object.fromEntries(plan.graph.nodes.map((n) => [n.id, null]));
    this.settled = new Map();
    this.closedGates = new Map();
    this.localFiles = new Map(); // kind and link → the file, read once for all steps
    this.reading = new AbortController(); // ends these reads with the run, and not with the first step that has no time left
    this.signal.addEventListener("abort", () => this.reading.abort(this.signal.reason), { once: true });
    this.errors = [];
    this.gated = [];
    this.payments = [];
    this.promptTrims = [];
    this.lostFiles = new Map(); // "node.port" → the link of a file that could not be collected, "node." when its port is not known
    this.warnings = [];
    this.lists = new Map(); // kind of model → its list from the provider
    this.drawings = new Map();
    this.cost = { total: 0, exact: true, balance: null };
    this.over = false;
  }

  async execute() {
    for (const n of this.order) {
      if (NODE_TYPES[n.type].note) { this.nodes[n.id] = newRecord("skipped"); continue; }
      this.nodes[n.id] = newRecord("pending");
      this.settled.set(n.id, this.runNode(n));
    }
    const ends = await Promise.allSettled(this.settled.values());
    // Late callbacks from a runner that ignored its abort signal must not change the result.
    this.over = true;
    this.reading.abort();
    // runNode settles its own record. If it could not, the step still failed.
    let i = 0;
    for (const id of this.settled.keys()) {
      const { reason } = ends[i++];
      if (this.nodes[id].status !== "pending") continue;
      const n = this.byId.get(id), message = reason?.message ?? "the step stopped without a result";
      Object.assign(this.nodes[id], { status: "error", error: message });
      this.errors.push({ nodeId: id, name: displayName(n), message });
    }
    const place = new Map(this.order.map((n, index) => [n.id, index]));
    const inGraphOrder = (a, b) => place.get(a.nodeId) - place.get(b.nodeId);
    for (const list of [this.errors, this.gated, this.promptTrims, this.warnings]) list.sort(inGraphOrder);
    for (const gate of this.gated) gate.skipped.sort((a, b) => place.get(a) - place.get(b));
  }

  /** Run one step to a settled record. Dependents read the record, so this does not reject. */
  async runNode(n) {
    const rec = this.nodes[n.id];
    const step = {
      n, rec, name: displayName(n), final: false, unpriced: 0, startedAt: 0,
      signal: this.signal, controller: null, timer: null, unlink: null,
      waiting: new Set(), payments: [], openPayments: new Set(), stated: new Set(), node: n,
    };
    let holding = false;
    try {
      throwIfAborted(this.signal);
      const supplied = await this.gather(step);
      if (!supplied) return;
      const turn = this.slots.take();
      holding = true;
      if (turn) await turn;
      throwIfAborted(this.signal);
      await this.work(step, supplied);
    } catch (e) {
      await this.fail(step, e);
    } finally {
      if (holding) this.slots.give();
      step.final = true;
      // What had not left when the step ended never will: its signal has aborted.
      const unsent = [...step.waiting].filter((neverLeft) => neverLeft()).length;
      if (step.unpriced > unsent) this.cost.exact = false;
      if (step.timer) clearTimeout(step.timer);
      step.unlink?.();
    }
  }

  skip({ n, rec, name }, reason, detail = {}) {
    rec.status = "skipped";
    rec.skipReason = reason;
    this.emit({ type: "node-skipped", nodeId: n.id, name, reason, ...detail });
  }

  /** Wait for the step's wires. Returns the values they carry, or null when the step is skipped. */
  async gather(step) {
    const { n, rec } = step;
    let active = this.arriving.get(n.id);
    for (const l of active) await this.settled.get(l.from.node);
    if (this.branches) {
      // A step that failed and was skipped for it has given nothing, so it opens no "run only if".
      active = this.branches.activeLinks(n.id, (id) => (this.nodes[id].status === "done" || this.nodes[id].skipReason === "error" ? this.nodes[id].out : null), (link) => this.valueOf(link));
      if (active === null) { this.skip(step, "branch", this.branches.byRunIf(n.id) ? { byRunIf: true } : {}); return null; }
    }
    const inbound = active.filter((link) => !isRunIf(link)), supplied = [], skipped = [];
    let failed = null, gatedBy = null, offRoute = false;
    for (const link of active) {
      const source = this.nodes[link.from.node];
      if (source.status === "done") {
        const value = isRunIf(link) ? null : this.oneForText(n, link, this.valueOf(link));
        if (value != null) supplied.push({ link, value });
      } else if (source.skipReason === "error") skipped.push(link.from.node);
      else if (source.status === "gated") gatedBy ??= link.from.node;
      else if (source.gatedBy) gatedBy ??= source.gatedBy;
      else if (source.offRoute) offRoute = true;
      else if (source.status === "error") failed ??= link.from.node;
    }
    throwIfAborted(this.signal);
    // a real failure upstream wins over a gate (the browser runners agree): that is an error
    if (failed) throw new NanoodleError("upstream failed: " + this.nameOf(failed), { code: "upstream-failed" });
    // onError:"skip" upstreams leave their ports undefined. A node whose EVERY wire comes from
    // a skipped node has nothing left to work with — fail clearly.
    if (inbound.length && skipped.length === inbound.length) {
      throw new NanoodleError("all inputs were skipped after failing: " +
        [...new Set(skipped.map((id) => this.nameOf(id)))].join(", "), { code: "inputs-skipped" });
    }
    if (gatedBy) {
      rec.gatedBy = gatedBy;
      this.closedGates.get(gatedBy)?.skipped.push(n.id);
      this.skip(step, "gated", { gatedBy });
      return null;
    }
    const unanswered = this.unansweredWire(active);
    if (unanswered && !this.outbound.get(unanswered.from.node).some((link) => this.carries(link))) {
      throw new NanoodleError(`${this.nameOf(unanswered.from.node)} returned no ${unanswered.from.port}, which this step is wired to — `
        + "wire the output that it did return, or change its mode", { code: "missing-input" });
    }
    if (unanswered || offRoute) {
      rec.offRoute = true;
      this.skip(step, "branch");
      return null;
    }
    checkMissingFiles(inbound, {
      out: (id) => (this.nodes[id].status === "done" ? this.nodes[id].out : null),
      brings: (link) => this.carries(link),
      lost: ({ from }) => this.lostFiles.get(`${from.node}.${from.port}`) ?? this.lostFiles.get(from.node + "."),
      typeOf: (id) => this.byId.get(id).type,
      made: (id) => (this.nodes[id].out.images?.length ?? 1) + this.lostPictures(id),
      nameOf: (id) => this.nameOf(id),
    });
    const madePicture = ({ image, video } = {}) => image != null && video == null;
    checkStillRender(inbound, (id) => (madePicture(this.nodes[id].out ?? undefined) ? this.byId.get(id).type : undefined), (link) => this.carries(link));
    const conflict = competingInputIssues(supplied.map(({ link }) => link))[0];
    if (conflict) throw new NanoodleError(conflict, { code: COMPETING_INPUT_WIRES });
    return withoutQuietWires(n, this.fields.get(n.id), supplied, (id) => ({ node: this.byId.get(id), out: this.nodes[id].out }));
  }

  /** What a wire brings, nothing while its step has no result. */
  valueOf({ from: { node, port } }) {
    return outputOf(this.byId.get(node).type, this.nodes[node]?.out, port, (k) => this.lostFiles.has(`${node}.picture${k}`));
  }

  carries(link) { return this.valueOf(link) != null; }

  lostPictures(id) { return [...this.lostFiles.keys()].filter((key) => key.startsWith(`${id}.picture`)).length; }

  /**
   * A wire from a custom endpoint that returned nothing for this step: its mode can be switched to another kind of
   * result than the step is wired to. The step would then run, and be paid for, on what is saved in its fields.
   * Not when another wire fills the same input.
   */
  unansweredWire(inbound) {
    return inbound.find(({ from, to }) => this.byId.get(from.node).type === "endpoint" && this.nodes[from.node].status === "done"
      && !inbound.some((link) => (link.from.node === from.node || link.to.port === to.port) && this.carries(link)));
  }

  /** An input that reads a text gets the first picture of a list. A media input takes the list to wiredMedia. */
  oneForText(n, link, value) {
    const isText = link.from.port === "images" && Array.isArray(value) && (TEXT_PORT.test(link.to.port) || !isInput(n, link, this.byId.get(link.from.node), value));
    return isText ? value.find((item) => !isBlank(item)) : value;
  }

  /** The fields of a step with what its wires bring for them, and what its model does not take: `notSent`. */
  wiredFields(n, supplied) {
    let fields = this.fields.get(n.id);
    // Wires that brought nothing leave the stored value, read as if they were not there. The text for a setting of the
    // model is fitted to the model that runs, so it waits, and what is stored can say how large a "portrait" is.
    const brought = new Set(supplied.map(({ link }) => link.to.port)), texts = new Map();
    fields = storedSettings(n, fields, this.inbound.get(n.id).filter((link) =>
      isFieldWire(n, link, this.byId.get(link.from.node)) && (!brought.has(link.to.port) || isSettingPort(n.type, link.to.port))), this);
    for (const { link, value } of supplied) {
      const { port } = link.to;
      if (isInput(n, link, this.byId.get(link.from.node), value)) continue;
      if (isSettingPort(n.type, port)) texts.set(port, wiredText(value));
      else fields = { ...fields, [port]: wiredFieldValue(n, port, value) };
    }
    const own = this.fields.get(n.id), fitted = brought.has("model") ? fitWiredModel(n, fields, { catalog: this.catalog, saved: own, wired: brought }) : null;
    if (fitted) ({ fields } = fitted);
    if (texts.size) fields = fillWiredSettings(n.type, fields, texts, settingKit({ type: n.type, fields }, this.catalog));
    fields = withWiredFrames(n, fields, this.outbound.get(n.id));
    // Whether a Decide routes is fixed by the graph: the plan was built on it.
    if (n.type === "decide" && fields.branch !== n.fields.branch) fields = { ...fields, branch: n.fields.branch };
    return { fields, notSent: fitted?.notSent ?? [] };
  }

  /** What the wires bring to the ports of a step. Opening files takes time, which counts as the step's own. */
  async wiredInputs({ n, signal }, fields, supplied) {
    let inp = {};
    for (const { link, value } of supplied) {
      const { port } = link.to;
      if (isInput(n, link, this.byId.get(link.from.node), value)) inp[port] = TEXT_PORT.test(port) ? wiredText(value) : await this.wiredMedia({ ...n, fields }, link, isMeshLink(n, link, () => value) ? value.trim() : value, signal);
    }
    const saved = this.fields.get(n.id).model;
    if (n.type === "model3d" && fields.model !== saved) inp = moveViews(inp, saved, fields.model, this.catalog);
    // The link in the step stands in for a wired sound.
    const link = isBlank(inp.audio) && isBlank(inp.video) ? String(fields.url ?? "").trim() : "";
    if (LINKED_SOUND_STEPS[n.type]?.test(link)) {
      const from = supplied.find((wire) => wire.link.to.port === "url")?.link.from ?? { node: n.id };
      const sound = await this.openLink(n, { from, to: { port: "audio" } }, link);
      if (sound !== link) inp.audio = sound;
    }
    if (n.type === "endpoint") this.checkEndpoint({ ...n, fields }, inp, supplied);
    return inp;
  }

  /**
   * The media a wire brings. A list of pictures (`images`) goes on whole to the inputs that take
   * several (picture-lists.mjs); the others get the first.
   */
  async wiredMedia(n, link, value, signal) {
    const read = async (item) => {
      if (isBlank(item)) return "";
      // Resolve an upstream provider's content URL before the consumer builds its payload.
      const media = typeof item !== "string" ? null
        : this.foreign.has(link.from.node) ? foreignLink(item)
        : await withSignal(() => this.client.resolveContentUrl(item, { signal }), signal);
      if (media != null && isMediaValue(media)) return this.openLink(n, link, media);
      // A server of its own can know the file by a name.
      if (media != null && n.type === "endpoint") return media;
      throw noFile(link.to.port, this.nameOf(link.from.node));
    };
    if (!Array.isArray(value)) return read(value);
    const list = value.filter((item) => !isBlank(item));
    const isWhole = n.type === "endpoint" ? list.length > 0 : list.length > 1; // a server of its own always gets the list as one
    if (!isWhole || !takesList(n, link.to.port, this.catalog)) return read(list[0]);
    const media = [];
    for (const item of list) media.push(await read(item));
    return media;
  }

  /**
   * NanoGPT cannot open a link to the user's own computer or network, so a paid step gets the file, and
   * another custom endpoint does too. Whoever wrote such a link chooses what is read on that network. So
   * only one that the user put into an input step is read, or that an endpoint on this network returned.
   */
  async openLink(n, { from, to }, media) {
    if (!isLocalLink(media)) return media;
    const { network: paid } = NODE_TYPES[n.type], endpoint = n.type === "endpoint", writer = this.linkWriter(from.node, media), home = writer === "home";
    if (writer === "stranger") {
      if (endpoint) return media;
      throw strangersLink(media);
    }
    if (!paid && !(home && endpoint)) return media;
    if (!home && isLocalLink(this.client.baseUrl)) return media;
    const kind = kindOfPort(to.port), key = `${kind} ${media}`;
    if (!home && !isUsersLink(media, [...this.byId.values()].map(({ id, type }) => ({ type, fields: this.fields.get(id) })))) throw writtenLink(media);
    const { signal } = this.reading, read = () => withSignal(() => readFileOfKind(media, kind, { fetch: this.client.fetch, signal }), signal);
    if (!this.localFiles.has(key)) this.localFiles.set(key, read());
    // The server may still be writing it, and without it the step cannot be paid for.
    const file = await this.localFiles.get(key) ?? (paid && home ? await read() : null);
    if (file || !paid) return file ?? media;
    throw closedLink(media, `the ${kind} could not be read there`, home ? "Have your server return the file itself" : "Put the file itself into the input step");
  }

  /**
   * Whose rule a local link follows that `id` gives or passes on: "home" when a custom endpoint on this computer or
   * its network returned exactly this link as a file, "stranger" when another endpoint may have written it, else null.
   * What the one at home says in words can be anybody's: a chat repeats what it is told.
   */
  linkWriter(id, media) {
    const writers = [...this.foreign.get(id) ?? []], home = writers.filter((writer) => this.atHome.has(writer));
    const returned = home.some((writer) => {
      const { text, ...files } = this.nodes[writer].out ?? {};
      return Object.values(files).flat().includes(media);
    });
    return returned ? "home" : home.length < writers.length ? "stranger" : null;
  }

  /** Note where a custom endpoint is, before it is asked. In a chat the sound itself goes out, so it must not come from a link that stays closed. */
  checkEndpoint(n, inp, supplied) {
    const { url, mode } = endpointResolveTarget(n, inp), sound = supplied.find(({ link }) => link.to.port === "audio")?.link.from.node;
    if (isLocalLink(url)) this.atHome.add(n.id);
    if (mode === "chat" && isLocalLink(inp.audio) && this.linkWriter(sound, inp.audio) === "stranger") throw strangersLink(inp.audio);
  }

  async work(step, supplied) {
    const { n, rec, name } = step;
    const wired = this.wiredFields(n, supplied);
    // Prompt length caps (see prompt-caps.mjs). Many image/video models reject an over-long
    // prompt at the route, and in a graph the prompt is WRITTEN by an upstream LLM — so a
    // caller has nothing to shorten. Trim it to fit rather than send a request certain to 400,
    // and report it below. The graph's own prompts are never rewritten to avoid this.
    const { fields, trimmed } = withFittedPrompt(n, wired.fields, { catalog: this.catalog, learned: this.promptCaps });
    this.startStep(step, fields.timeoutMs);
    const inp = await withSignal(() => this.wiredInputs(step, fields, supplied), step.signal);
    throwIfAborted(step.signal);
    for (const entry of wired.notSent) this.note(step, "setting-dropped", notSentMessage(entry, modelId({ fields })));
    // A fitted prompt changed what this run pays for — never silent, even headless.
    if (trimmed) {
      this.promptTrims.push({ nodeId: n.id, name, ...trimmed });
      this.emit({ type: "prompt-trimmed", nodeId: n.id, name, ...trimmed });
      this.warn(`node ${n.id}: prompt trimmed ${trimmed.from} → ${trimmed.to} characters — ` +
        `${fields.model} rejects prompts over ${trimmed.cap}`);
      throwIfAborted(step.signal);
    }
    const nodeForRun = step.node = { ...n, fields };
    step.files = new ResultFiles(this.client, { network: NODE_TYPES[n.type].network, signal: step.signal, runId: () => rec.runId });
    const out = await withSignal(async () => {
      const rawOut = await RUNNERS[n.type](nodeForRun, inp, this.contextFor(step, supplied));
      throwIfAborted(step.signal);
      return publishNodeMedia(step.files, nodeForRun, rawOut, { foreign: this.foreign.has(n.id),
        leftOut: (message, url, port) => {
          if (port != null) this.lostFiles.set(`${n.id}.${port}`, url ?? "");
          this.note(step, "download", message, url);
        } });
    }, step.signal);
    throwIfAborted(step.signal);
    step.final = true;
    rec.status = "done";
    rec.out = out;
    rec.ms = Date.now() - step.startedAt;
    this.emit({ type: "node-done", nodeId: n.id, name, ms: rec.ms, costUsd: rec.costUsd });
  }

  /** Start the step's clock. Its deadline covers progress callbacks, opening the wired files, the runner and media publication. */
  startStep(step, storedTimeout) {
    const { n, rec, name } = step;
    step.startedAt = Date.now();
    // Incoming wires can override the stored timeout after preflight.
    const timeoutMs = normalizeTimeoutMs(storedTimeout, `node ${n.id} timeoutMs`);
    if (timeoutMs != null || this.canPay) {
      step.controller = new AbortController();
      const onRunAbort = () => step.controller.abort(this.signal.reason);
      this.signal.addEventListener("abort", onRunAbort, { once: true });
      step.unlink = () => this.signal.removeEventListener("abort", onRunAbort);
      step.signal = step.controller.signal;
      step.timer = startDeadline(step.controller, timeoutMs, `node timed out after ${timeoutMs}ms`, this.signal);
    }
    rec.started = true;
    this.emit({ type: "node-start", nodeId: n.id, name });
    throwIfAborted(step.signal);
  }

  /** Something was left out: the run goes on, and its result says so. */
  note({ n, name, final, signal }, code, message, url) {
    if (this.over || final) return;
    this.warnings.push({ code, message, nodeId: n.id, ...(url ? { url } : {}) });
    this.emit({ type: "node-progress", nodeId: n.id, name, message });
    throwIfAborted(signal);
  }

  /** The catalog row of the step's model. When no list has it, the provider's is asked for, once in a run. */
  async findRow({ node }) {
    const kind = MODEL_KINDS[node.type], id = modelId(node), known = () => catItem(this.catalog, kind, id);
    if (known() || this.missingLists.includes(kind)) return known();
    this.lists.has(kind) || this.lists.set(kind, withModelLists(this.client, {}, [kind], this.signal));
    const rows = (await this.lists.get(kind))[kind];
    return catItem({ [kind]: rows }, kind, id);
  }

  /** Count what an answer said its request cost, or that it did not say. */
  count(step, c) {
    const { rec } = step, { cost } = this;
    if (step.unpriced > 0) step.unpriced--;
    // A host can report costs through its own ctx hooks, so the total checks
    // them too: only a finite, non-negative figure is money spent.
    if (typeof c.usd === "number" && Number.isFinite(c.usd) && c.usd >= 0) {
      rec.costUsd = (rec.costUsd || 0) + c.usd;
      cost.total += c.usd;
    } else cost.exact = false;
    if (c.balance != null) cost.balance = c.balance;
  }

  /** What a runner may use: the provider calls, wired to this step's cost, job id, events and signal. */
  contextFor(step, supplied) {
    const { n, rec, name, signal } = step;
    const { client } = this;
    const frozen = () => this.over || step.final;
    const report = (evt) => {
      if (frozen()) return;
      this.emit(evt);
      throwIfAborted(signal);
    };
    const io = {
      signal,
      onSend: (neverLeft) => {
        if (frozen()) return undefined;
        step.unpriced++;
        if (neverLeft) step.waiting.add(neverLeft);
        return () => {
          if (frozen()) return;
          step.unpriced--;
          step.waiting.delete(neverLeft);
        };
      },
      onCost: (c) => {
        if (c && !frozen()) this.count(step, c);
      },
      onPrice: (c) => {
        step.stated.add(c);
        return () => step.stated.delete(c);
      },
      onPoll: (info) => report({ type: "poll", nodeId: n.id, name, ...info }),
      onRunId: (job) => {
        if (frozen()) return;
        const id = job && typeof job === "object" ? (job.runId || job.id) : job;
        if (id == null) return;
        const runId = String(id);
        rec.runId = runId;
        report({ type: "node-run-id", nodeId: n.id, name, runId });
      },
      ...(this.canPay ? {
        trackPayment: (record, drained) => {
          record.nodeId = n.id;
          step.payments.push(record);
          this.payments.push(record);
          step.openPayments.add(drained);
          drained.then(() => step.openPayments.delete(drained));
        },
      } : {}),
    };
    const progress = (message) => report({ type: "node-progress", nodeId: n.id, name, message });
    // A payment for one request at a time has to end with its step.
    const sendParts = (job) => inParts({ ...job, name: `${client.baseUrl} ${n.id} ${job.name}`, store: this.parts, lingers: !this.canPay });
    return {
      // onText hears the answer grow. A payment for one request at a time (x402) is not streamed.
      chat: (messages, model, opts, onText) => client.chat(messages, model, opts, onText && !this.canPay ? { ...io, onText } : io),
      decide: (body) => client.decide(body, io),
      image: (args) => client.image(args, io),
      video: (model, prompt, opts, imageDataUrl) => client.video(model, prompt, opts, imageDataUrl, io),
      audio: (model, input, extra, part) => client.audio(model, input, extra, withPart(io, part)),
      audioFiles: (model, input, extra) => client.audio(model, input, extra, { ...io, wantAssets: true }),
      transcribe: (model, source, language, { fields, link } = {}) =>
        client.transcription(model, source, { language, ...fields }, { ...io, link, run: sendParts, onProgress: progress,
          row: ({ cached } = {}) => cached ? catItem(this.catalog, "audio", model) : this.findRow(step) }),
      inParts: sendParts,
      findRow: () => this.findRow(step),
      promptCaps: this.promptCaps,
      fetchMedia: (url, more) => client.fetchMediaDataUrl(url, { ...io, ...more }),
      openFile: (link) => step.files.open(link),
      fileKind: (link, opts) => step.files.kindOf(link, opts),
      // local media (resize/combine/…) and custom endpoints — same fetch + signal as network I/O
      fetch: client.fetch,
      signal,
      submitTimeoutMs: client.submitTimeoutMs,
      paysPerCall: this.canPay,
      catalog: this.catalog,
      hostMedia: this.hostMedia,
      circuitKit: this.circuitKit,
      wiredType: (port) => this.byId.get(this.inbound.get(n.id).find(({ to }) => to.port === port)?.from.node)?.type, // the type of the step that is wired into this input
      drawings: this.drawings, // Texture maker pictures, see page-drawing.mjs
      // How good a cut sound must be for the steps that take it.
      sound: soundFor(this.outbound.get(n.id).filter((link) => !isRunIf(link)).map((link) => this.byId.get(link.to.node)?.type)),
      textWired: this.outbound.get(n.id).some((link) => link.from.port === "text"),
      taken: new Set(this.outbound.get(n.id).map((link) => link.from.port)),
      sources: (port) => sourcesOf(supplied.map(({ link }) => link), port, (id) => this.byId.get(id), (id) => this.fields.get(id)),
      meshReaders: meshReaders(this.outbound.get(n.id), (id) => this.byId.get(id)),
      heldMeshes: (port) => wiredMeshes(this.inbound.get(n.id).filter(({ to }) => to.port === port), (id) => this.byId.get(id), (id) => (this.inbound.get(id).length ? null : this.fields.get(id))),
      // The inputs whose sound was cut here. A request gets a smaller copy of it.
      cuts: new Set(this.inbound.get(n.id).filter(({ from }) => /^(?:trim|extractaudio)$/.test(this.byId.get(from.node).type)).map(({ to }) => to.port)),
      progress,
      // What a model has written so far in a step of many requests. It was paid for, so a step that is stopped or fails leaves it in its error.
      wrote: (text) => { if (!frozen()) step.wrote = text; },
      // How a long step is coming along: live.mjs. Not a remark, so a log can leave it out.
      live: (info) => report({ type: "node-live", nodeId: n.id, name, ...info }),
      // Something else went out than what was wired or set. It stays in the result.
      note: (code, message) => this.note(step, code, message),
      // A wired extra the model cannot take.
      inputDropped: (message) => this.note(step, "input-dropped", message),
    };
  }

  async fail(step, failure) {
    const { n, rec, name } = step;
    let e = failure;
    // Prices that came with answers this step no longer waits for.
    if (!step.final) for (const c of step.stated) this.count(step, c);
    step.final = true;
    if (rec.started) rec.ms = Date.now() - step.startedAt;
    enforceDeadline(step.signal);
    if (this.signal.aborted) e = reportedAbort(this.signal);
    else if (step.signal.aborted) e = reportedAbort(step.signal);
    // A node can make concurrent paid calls. Close the losing branch's
    // transport, then wait only for any wallet callbacks already entered.
    if (this.canPay && step.controller && !step.signal.aborted) step.controller.abort(e);
    if (step.openPayments.size) {
      await Promise.all(step.openPayments);
      enforceDeadline(this.signal);
      if (this.signal.aborted) e = reportedAbort(this.signal);
    }
    // ⚖️ Decide gate answered no: a settled, billed decision — not an error. Downstream skips.
    if (e?.gate === true && !this.signal.aborted) return this.closeGate(step, e);

    // A prompt-length rejection is free (nothing generated) and, once banked, preventable: the
    // next run budgets the LLM above this node and fits whatever is left. Say that, rather than
    // relaying "please shorten it" about a prompt the caller never wrote.
    let message = e?.message ?? String(e);
    if (learnPromptCap(this.promptCaps, step.node, message)) {
      message += " — noted: nanoodle keeps this model's prompt inside that limit from now on, so running again should succeed";
    }
    const code = typeof e?.code === "string" ? { code: e.code } : {};
    // The lost link may be signed, so it is in no message.
    const lost = code.code === "download" && typeof e.url === "string" ? { url: e.url }
      : ["empty-result", "media-failed"].includes(code.code) && typeof e.text === "string" ? { text: e.text } // what a model wrote and was paid for
      : step.wrote ? { text: step.wrote } : {};
    const error = { nodeId: n.id, name, ...code, ...lost, ...this.paymentReference(step, failure) };
    message += paymentAdvice(step.payments, e);
    rec.error = message;
    this.errors.push({ ...error, message });
    // fields.onError:"skip" — a failed (or timed-out) node is recorded and skipped; its
    // dependents see undefined ports. A run-level abort/timeout is never skipped.
    if (this.fields.get(n.id).onError === "skip" && !answersYesNo(n) && !this.signal.aborted) {
      rec.skippedOnError = true; // older name for skipReason "error"; nanoodle-mcp bills by it
      rec.out = {};
      this.skip(step, "error", { error: message, ...code });
      return;
    }
    rec.status = "error";
    this.emit({ type: "node-error", nodeId: n.id, name, error: message, ...code });
  }

  closeGate({ n, rec, name }, e) {
    rec.status = "gated";
    rec.out = e.out || null;
    rec.gate = { yes: typeof e.decision?.yes === "number" ? e.decision.yes : null, message: e.message };
    const gate = { nodeId: n.id, name, ...rec.gate, skipped: [] };
    this.gated.push(gate);
    this.closedGates.set(n.id, gate);
    this.emit({ type: "node-gated", nodeId: n.id, name, message: e.message, yes: rec.gate.yes, costUsd: rec.costUsd });
  }

  /** The x402 payment a failed step should be traced by, as fields for its errors[] entry. */
  paymentReference({ payments }, failure) {
    const reference = this.canPay && typeof failure?.paymentId === "string" ? failure : null;
    const payment = reference ? payments.find((p) => p.paymentId === reference.paymentId)
      : payments.length === 1 ? payments[0] : null;
    if (!payment && !reference) return {};
    const { paymentId, statusUrl, completeUrl, stage, status, requestId } = reference || {};
    return {
      paymentId: paymentId ?? payment?.paymentId,
      statusUrl: statusUrl ?? payment?.statusUrl,
      completeUrl: completeUrl ?? payment?.completeUrl,
      stage: stage ?? payment?.stage,
      status: status ?? payment?.httpStatus ?? null,
      requestId: requestId ?? payment?.requestId ?? null,
    };
  }

  nameOf(id) { return displayName(this.byId.get(id)); }
}

function paymentAdvice(payments, e) {
  let advice = "";
  for (const p of payments) {
    if (e?.paymentId === p.paymentId) continue; // the typed transport error already gives that reference
    if (p.status === "callback-failed") advice += " The wallet callback failed and may already have sent a transfer.";
    advice += ` Payment ${p.paymentId}. Check ${p.statusUrl || "the payment status"} before paying again.`;
  }
  return advice;
}

/**
 * Execute a prepared plan and return what happened: { nodes, errors, gated, payments, promptTrims,
 * warnings, cost }. Never rejects for a failed step; the caller decides what a failure means.
 */
export async function executeGraph(options) {
  const run = new GraphRun(options);
  await run.execute();
  return run;
}
