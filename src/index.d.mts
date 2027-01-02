/**
 * Types of `import … from "nanoodle"`. Written by hand: tests/types.test.mjs checks that the names
 * match the module. Catalog rows and the internals of a graph are typed loosely on purpose.
 */

/* ---------- graph ---------- */

/** The type of data a port carries. */
export type PortType = "text" | "image" | "audio" | "video" | "model3d" | "game" | "document";

export interface GraphNode {
  id: string;
  type: string;
  name?: string;
  fields: Record<string, any>;
  /** This library does not know the node type. The graph loads; run() refuses it. */
  unknown?: true;
}

export interface GraphLink {
  id?: string | number;
  from: { node: string | null; port: string };
  to: { node: string | null; port: string };
}

export interface Graph {
  nodes: GraphNode[];
  links: GraphLink[];
}

export interface Port { name: string; type: PortType }

export interface NodeType {
  title: string;
  inputs: string[];
  /** Empty for `split`, which has one for each of its names. See deriveOutputs(). */
  outputs: Port[];
  /** Runtime outputs that are absent from the standard list. */
  extraSourcePorts?: string[];
  /** Runs on this computer and costs nothing. */
  local?: true;
  /** Calls NanoGPT, which can cost money. */
  network?: true;
  note?: true;
  defaultModel?: true;
  framesOut?: true;
}

/** Raw model lists as the public NanoGPT catalog endpoints return them (`.data`). A run asks for one only when a step needs the entry of its model, such as for a saved resolution. */
export interface Catalog {
  chat?: any[];
  image?: any[];
  video?: any[];
  audio?: any[];
  model3d?: any[];
  decision?: any[];
}

/* ---------- inputs, outputs, settings ---------- */

export type InputKind = "textarea" | "text" | "choice" | "image" | "audio" | "video" | "model3d" | "document";
export type SettingKind = "model" | "number" | "select" | "boolean" | "textarea" | "text" | "color";

export interface WorkflowInput {
  /** The name to use in run({ [key]: value }) and in --input. */
  key: string;
  nodeId: string;
  field: string;
  kind: InputKind;
  label: string;
  optional: boolean;
  /** The saved value, or the default. An Image input that holds a Texture maker recipe has that recipe here. */
  def?: string | TextureRecipe;
  /** Choice only. */
  options?: string[];
  title: string;
}

/** What the editor's Texture maker saves: a material, or a mix of `a` and `b`. The step draws its picture when it runs.
 * `v` 3 is drawn by the newer of the two networks, whose numbers mean other materials. */
export type TextureRecipe =
  | { v: 1; a: number; b: number; mix: number; seed: number; size: 256 | 512 | 1024 }
  | { v: 2 | 3; a: number | string; b: number | string; pattern: number; surface: number; wear: number; seed: number; size: 256 | 512 | 1024 };

export interface WorkflowOutput {
  key: string;
  nodeId: string;
  type: string;
  /** The first is the one that `outputs` holds. */
  ports: Port[];
}

export interface WorkflowSetting {
  /** "nodeId.field", for run(inputs, { settings: { [key]: value } }) and --set. */
  key: string;
  nodeId: string;
  field: string;
  kind: SettingKind;
  label: string;
  def?: any;
  options?: string[];
  /** The options are suggestions; other values are allowed. */
  open?: true;
  min?: number;
  max?: number;
  /** [field, value]: it does something only while that field of the step has that value. */
  when?: [string, any];
  title: string;
  /** The author locked this step. run() refuses to change it. */
  locked?: true;
}

/** A file as mediaFromFile() reads it. A Document input needs its name: in a page, `{ data: new Uint8Array(await file.arrayBuffer()), name: file.name }`. */
export interface MediaFile { data: Uint8Array; mime?: string; name?: string }

/** Text, a data: or http(s) URL, bytes, a file, or a MediaRef from an earlier run. */
export type InputValue = string | number | boolean | Uint8Array | ArrayBuffer | MediaFile | MediaRef | null | undefined;

export type OutputValue = string | MediaRef;

/* ---------- running ---------- */

/**
 * Stable words to branch on, shared with the Python and Rust executors. Other strings can occur, so
 * keep a default case.
 */
export type ErrorCode =
  | "no-key" | "auth" | "funds" | "blocked" | "http" | "network" | "download" | "redirect"
  | "timeout" | "cancelled" | "aborted" | "job-failed" | "poll-timeout" | "empty-result"
  | "no-model" | "missing-input" | "unknown-input" | "unknown-setting" | "ambiguous-name"
  | "invalid-input" | "invalid-setting" | "invalid-timeout" | "locked" | "wired"
  | "file-not-found" | "file-unreadable" | "invalid-json" | "invalid-graph" | "invalid-node-record"
  | "unknown-node-type" | "cycle" | "missing-wire-node" | "invalid-source-port" | "invalid-target-port"
  | "unsupported-target-port" | "competing-input-wires" | "decide-branch"
  | "upstream-failed" | "inputs-skipped" | "gated" | "unsupported-model-input" | "body-too-large"
  | "missing-tool" | "media-failed" | "output-save-failed" | "short-link" | "x402" | "x402-expired"
  | (string & {});

export type NodeStatus = "done" | "error" | "gated" | "skipped";

export interface NodeRun {
  status: NodeStatus;
  /** Raw port values. Media are data: or http(s) URLs. An LLM step with showThinking has the model's thoughts in `thinking`. */
  out: Record<string, any> | null;
  error?: string | null;
  /** USD. null when no price was reported. */
  costUsd: number | null;
  ms?: number | null;
  /** The provider's job id, also kept on a failure, so that a paid job can be traced. */
  runId?: string | null;
  /** Why a step was skipped: behind a closed gate, on a branch not taken (or not run by its "run only if", or wired to what a custom endpoint did not return), or failed with onError "skip". */
  skipReason?: "gated" | "branch" | "error";
  /** The Decide step that closed the gate. */
  gatedBy?: string;
  gate?: { yes: number | null; message: string };
}

export interface NodeError {
  nodeId: string;
  name: string;
  code?: ErrorCode;
  message: string;
  /** The link that could not be collected, for the code "download". It may be signed, so no message holds it. */
  url?: string;
  /** What a model wrote for a Circuit or Case that failed. It was paid for. */
  text?: string;
  /** Set for x402 payments. Check it before paying again. */
  paymentId?: string;
  statusUrl?: string | null;
  completeUrl?: string | null;
  stage?: string;
  status?: number | null;
  requestId?: string | null;
}

export interface GatedStep { nodeId: string; name: string; yes: number | null; message: string; skipped: string[] }
export interface PromptTrim { nodeId: string; name: string; from: number; to: number; cap: number }
/** `code` is "media-placeholder", "share-link-recovered", "input-dropped", "setting-dropped", "file-not-opened", "output-missing", "image-resized",
 * "audio-trimmed", "sound-reduced", "text-cut", "parts-kept", "qr-colors", "not-finished", "cycle", the code of a bad wire, or "download": a file beside the main result could not be collected. */
export interface Warning { code: ErrorCode | "not-finished" | "media-placeholder" | "share-link-recovered" | "input-dropped" | "setting-dropped" | "file-not-opened" | "output-missing" | "image-resized" | "audio-trimmed" | "sound-reduced" | "text-cut" | "parts-kept" | "qr-colors"; message: string; nodeId?: string;
  /** The link of a file that was left out, for the code "download". It may be signed. */
  url?: string;
}

export interface PaymentRecord {
  nodeId: string;
  paymentId: string;
  statusUrl: string | null;
  completeUrl: string | null;
  status: string;
  redeemed: boolean;
  [detail: string]: any;
}

export type ProgressEvent =
  | { type: "node-start"; nodeId: string; name: string }
  | { type: "node-progress"; nodeId: string; name: string; message: string }
  /** How a step is coming along in which a model writes code. It comes often, so a log can leave it out. */
  | { type: "node-live"; nodeId: string; name: string;
      stage: "plan" | "write" | "look" | "compare" | "repair" | "again" | "change";
      /** The usual time of the whole step in seconds, from and to. */
      usual?: [number, number];
      round?: number; rounds?: number;
      /** Checks that hold, of all. */
      passed?: number; checks?: number;
      /** Words of thinking before the first line of code. */
      thinking?: number;
      lines?: number; /** The last few lines. */ code?: string;
      /** What a playtest saw, as a data: URL, and what it shows. */
      picture?: string; label?: string }
  /** A paid job was accepted. Keep the id: the job goes on even if this process ends. */
  | { type: "node-run-id"; nodeId: string; name: string; runId: string }
  | { type: "poll"; nodeId: string; name: string; status: string; elapsedMs: number; runId: string; queuePosition?: number }
  | { type: "prompt-trimmed"; nodeId: string; name: string; from: number; to: number; cap: number }
  | { type: "node-done"; nodeId: string; name: string; ms: number; costUsd: number | null }
  | { type: "node-error"; nodeId: string; name: string; error: string; code?: ErrorCode }
  | { type: "node-gated"; nodeId: string; name: string; message: string; yes: number | null; costUsd: number | null }
  | { type: "node-skipped"; nodeId: string; name: string; reason: "gated" | "branch" | "error"; gatedBy?: string; /** "Run only if" shut it, and not its branch. */ byRunIf?: true; error?: string; code?: ErrorCode };

/** A Nano invoice of a 402 answer. */
export interface NanoInvoice {
  readonly scheme: "nano";
  readonly paymentId: string | null;
  readonly payTo: string;
  /** Raw units as text (1 XNO = 10^30 raw). */
  readonly amountRaw: string;
  readonly amount: string | null;
  readonly amountUsd: number | null;
  readonly uri: string;
  /** Milliseconds since 1970. */
  readonly expiresAt: number | null;
  readonly statusUrl: string | null;
  readonly completeUrl: string | null;
  readonly explorerUrl: string | null;
  readonly description: string | null;
  readonly requestHash: string | null;
}

export interface ClientOptions {
  /** NanoGPT key. Sent to `baseUrl` only. */
  apiKey?: string | null | undefined;
  /** Default https://nano-gpt.com. */
  baseUrl?: string | undefined;
  fetch?: typeof fetch | undefined;
  /** Milliseconds between two status checks, per kind of job. */
  pollIntervals?: { video?: number; audio?: number; model3d?: number; transcribe?: number; x402?: number } | undefined;
  /**
   * Milliseconds. `submit` is how long a request that can bill may take to answer (default
   * 1800000). The others are how long to wait for a job of that kind. 0 is no limit for each.
   */
  timeouts?: { submit?: number; video?: number; audio?: number; model3d?: number; transcribe?: number } | undefined;
  /** Status checks in a row that may fail before a job is given up. Default 60. */
  maxPollFailures?: number | undefined;
  /** Pay per call without a key: sends the Nano payment from your own wallet. Never pass a seed. */
  payment?: ((invoice: NanoInvoice) => unknown | Promise<unknown>) | undefined;
}

export interface WorkflowOptions extends ClientOptions {
  /**
   * Supply a public HTTPS link for a wired file or URL only when its model requires one.
   * The caller validates the media, hosts it and decides when to revoke access.
   */
  hostMedia?: ((input: { nodeId: string; type: string; port: string; value: string; signal: AbortSignal }) => string | Promise<string>) | undefined;
  /**
   * The circuit kit for Circuit and Case, in place of the program that the variable NANOODLE_CIRCUIT_KIT names. A page
   * needs it. It answers a job as the kit does: a copy and its README are in vendor/circuit-kit of the website's
   * repository. It runs code that a model wrote, so it has to keep that away from keys, files and the network. A job has
   * 10 minutes. While it only waits for another one, `const go = pause()` stops that clock until `go()`.
   */
  circuitKit?: ((job: { do: "hello" | "contract" | "parts" | "circuit" | "case"; [key: string]: unknown }, how: { signal: AbortSignal; step: string; pause: () => () => void }) => Promise<Record<string, any>>) | undefined;
  /** NanoGPT key. Left out: the NANOGPT_API_KEY variable. null: no key. */
  apiKey?: string | null | undefined;
  /** What the models support. Without it nothing model-specific is checked before the run. */
  catalog?: Catalog | null | undefined;
  /** Do not print warnings. Read them from loadWarnings and the result. */
  quiet?: boolean | undefined;
  /**
   * Where the paid parts of a long text or recording wait until all are there. Left out: in memory, for the next run of
   * this workflow. A PartsFolder also keeps them for the next process.
   */
  parts?: PaidParts | undefined;
}

/** The paid parts of long texts and recordings, in memory. Give the same one to workflows that should share it. */
export class PaidParts {
  /** Parts that are on their way. Their answers are kept, also when the run has ended. */
  sending: number;
  /** Has a run ended with parts that the next one can use? */
  left: boolean;
}

/** The same in a folder (Node only). It is made when it is needed, and removed when it is empty. */
export class PartsFolder extends PaidParts {
  constructor(dir: string, options?: { onFailure?: (error: Error) => void });
  dir: string;
}

export interface RunOptions {
  /** Overrides by "nodeId.field" key. A bad value is refused before anything is sent. */
  settings?: Record<string, string | number | boolean | null | undefined> | undefined;
  /** false: use the graph's fields as they are, without filling in defaults. */
  defaults?: boolean | undefined;
  /** Milliseconds for the whole run. 0 or left out: no limit. */
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
  /** Steps that work at the same time. Default 32. */
  maxConcurrency?: number | undefined;
  onProgress?: ((event: ProgressEvent) => unknown) | undefined;
}

/** The outcome of Workflow.run(). */
export class RunResult {
  constructor(parts: any);
  /** By output key and also by node id. Text is a string, media a MediaRef. */
  outputs: Record<string, OutputValue>;
  nodes: Record<string, NodeRun>;
  /** In graph order. */
  errors: NodeError[];
  gated: GatedStep[];
  /** USD spent on NanoGPT, as far as it was reported. */
  costUsd: number;
  /** false: a request that can bill got no price back, so costUsd is a minimum. */
  costExact: boolean;
  remainingBalance: number | null;
  payments: PaymentRecord[];
  promptTrims: PromptTrim[];
  /** What the run left out. */
  warnings: Warning[];
  /** An output by key or node id, in any letter case. Throws when there is none. */
  get(key: string): OutputValue;
}

/** A saved graph, ready to inspect and run. */
export class Workflow {
  constructor(graph: object, options?: WorkflowOptions);
  /** Load a noodle-graph.json file (Node only), a share link, or JSON text. */
  static load(source: string | URL, options?: WorkflowOptions): Promise<Workflow>;
  /** Build from a parsed graph or JSON text. */
  static fromJSON(graph: object | string, options?: WorkflowOptions): Workflow;
  graph: Graph;
  catalog: Catalog | null;
  client: NanoClient;
  inputs: WorkflowInput[];
  outputs: WorkflowOutput[];
  settings: WorkflowSetting[];
  /** Problems found on load, as text. A graph with any may be refused by run(). */
  warnings: string[];
  /** The same with codes, and also whether a damaged share link was recovered. */
  loadWarnings: Warning[];
  /**
   * Run the whole graph. **Steps that call NanoGPT cost money.**
   *
   * Rejects with a NanoodleError before anything is sent when the run cannot succeed, and with a
   * RunError, whose `result` holds what finished and what it cost, when an output failed or the run
   * was stopped.
   *
   * @param inputs values by input key, or one bare value when exactly one input is required
   */
  run(inputs?: Record<string, InputValue> | InputValue, options?: RunOptions): Promise<RunResult>;
}

/* ---------- errors ---------- */

/** Everything the library throws on purpose. */
export class NanoodleError extends Error {
  constructor(message: string, props?: Record<string, unknown>);
  code?: ErrorCode;
  /** The step to blame, when it is one. */
  nodeId?: string;
  /** HTTP status, for an answer from a server. */
  status?: number;
  cause?: unknown;
}

/** The graph has a node type this version does not know. */
export class UnsupportedNodeError extends NanoodleError {
  nodeType?: string;
}

/** The run started and an output failed, or it was stopped. */
export class RunError extends NanoodleError {
  constructor(message: string, result: RunResult, props?: Record<string, unknown>);
  /** What finished, and what it cost. */
  result: RunResult;
}

/* ---------- media ---------- */

/** A media value: a data: or http(s) URL with its bytes one call away. Becomes its URL as text or in JSON. */
export class MediaRef {
  constructor(url: string, options?: { mime?: string; fetch?: typeof fetch });
  url: string;
  /** null until known. Hosted media may tell only when it is read. */
  readonly mime: string | null;
  toString(): string;
  toJSON(): string;
  bytes(options?: { signal?: AbortSignal }): Promise<Uint8Array>;
  /** Write to disk (Node only). Adds an extension when there is none and returns the path. */
  save(path: string): Promise<string>;
}

/** Read a file as an input: a picture, a sound, a clip, a 3D file or a document (Node only). */
export function mediaFromFile(path: string | URL, mime?: string): Promise<MediaFile>;
/** Longest data: URL, in characters, that goes into a request. */
export const MEDIA_INLINE_MAX: number;
/** A supplied media value as a data: or http(s) URL. Throws `invalid-input` or `body-too-large`. */
export function coerceMediaInput(value: InputValue, what: string, options?: { enforceInlineMax?: boolean }): string;
export function assertInlineMediaSize(url: string, what?: string): void;
export function bytesToDataUrl(bytes: Uint8Array | ArrayBuffer | ArrayLike<number>, mime?: string): string;
export function dataUrlBytes(url: string): { bytes: Uint8Array; mime: string };
export function bytesToBase64(bytes: Uint8Array): string;
export function base64ToBytes(base64: string): Uint8Array;
/** The media type by the first bytes; "application/octet-stream" when unknown. */
export function sniffMime(bytes: Uint8Array): string;
export function b64ImageMime(base64: string): string;
/** File extension without the dot. */
export function extForMime(mime: string | null | undefined): string;

/* ---------- the provider ---------- */

/** Hooks of one call. */
export interface CallHooks {
  signal?: AbortSignal;
  /** Just before a request that can bill leaves. May return a function, called if it never left. */
  onSend?: () => (() => void) | void;
  onCost?: (cost: Cost) => void;
  onPoll?: (info: { status: string; elapsedMs: number; runId: string; queuePosition?: number }) => void;
  /** The accepted job: an id for video and 3D, the submit answer for audio, `{ runId, ... }` for a transcription. */
  onRunId?: (job: any) => void;
  /** Go on with a job that was already paid for. */
  resume?: any;
}

export interface Cost { usd: number | null; balance: number | null }

/** The NanoGPT transport that Workflow uses. Calls to it can cost money. */
export class NanoClient {
  constructor(options?: ClientOptions);
  apiKey: string | null | undefined;
  baseUrl: string;
  fetch: typeof fetch;
  payment: ClientOptions["payment"] | null;
  pollIntervals: Record<string, number>;
  timeouts: Record<string, number>;
  /** How long a request that can bill may take to answer. null is no limit. */
  submitTimeoutMs: number | null;
  maxPollFailures: number;
  /** The answer alone. `options.onThinking(text)` is called with the model's thoughts when the reply has them. */
  chat(messages: any[], model: string, options?: Record<string, any>, hooks?: CallHooks): Promise<string>;
  decide(body: Record<string, any>, hooks?: CallHooks): Promise<any>;
  /**
   * White in `maskDataUrl` marks what to change. For ideogram/v4.5/edit and ideogram/v4.6 black does. An inpaint step
   * turns its mask round for them, this method does not.
   */
  image(request: {
    prompt?: string; model: string; size?: string; imageDataUrl?: string | string[]; maskDataUrl?: string;
    extra?: Record<string, any>; n?: number; multi?: boolean; items?: boolean;
  }, hooks?: CallHooks): Promise<any>;
  /** Submit a video or 3D job and wait for its link. */
  video(model: string, prompt: string, options?: Record<string, any>, imageDataUrl?: string | null, hooks?: CallHooks): Promise<any>;
  audio(model: string, input: string, extra?: Record<string, any>, hooks?: CallHooks): Promise<string>;
  /** `files`: the sounds of a job that makes several. */
  audio(model: string, input: string, extra: Record<string, any>, hooks: CallHooks & { wantAssets: true }): Promise<{ url?: string; files: { stem: string; url: string }[] }>;
  /** Speech to text, as text alone. */
  transcribe(model: string, audioUrl: string, language?: string, hooks?: CallHooks & { link?: boolean }): Promise<string>;
  /**
   * The whole answer to a transcription, with its segments or words. An https source goes out as a link,
   * unless `link` is false or the model is qwen-audio-4-asr. That model accepts only automatic
   * language detection and JSON output. Other models can request timestamps and diarization.
   * A file that the model does not take whole goes in parts. The result is then a list of `{ start, reply }`.
   */
  transcription(model: string, source: string, fields?: Record<string, any>, hooks?: CallHooks & {
    link?: boolean;
    /** The model's entry in the catalog, for the longest recording that it takes. */
    row?: () => any;
    onProgress?: (message: string) => void;
  }): Promise<Record<string, any> | { start: number; reply: Record<string, any> }[]>;
  fetchMediaDataUrl(url: string, options?: { signal?: AbortSignal }): Promise<string>;
  /** `json`: the file may be JSON. Otherwise that counts as no file. */
  resolveContentUrl(url: string, options?: { signal?: AbortSignal; runId?: string; json?: boolean }): Promise<string>;
  /** Free. */
  checkBalance(signal?: AbortSignal): Promise<any>;
}

/** The Nano option of a 402 answer, or null. */
export function parseNanoInvoice(body: any, baseUrl: string): NanoInvoice | null;
/** A QR code as text for a terminal. */
export function qrTerminal(text: string): string;
/** A QR code as rows of modules; true is dark. */
export function qrModules(text: string): boolean[][];

/* ---------- cost estimates ---------- */

export interface EstimateItem {
  nodeId: string;
  type: string;
  kind: keyof Catalog;
  model: string | null;
  /** null when the step could not be priced. */
  usd: number | null;
  exact: boolean;
  basis: "catalog" | "guess" | null;
  guesses?: string[];
  /** The paid requests of a step that sends a long text or recording in parts. */
  requests?: number;
  /** The most requests of a recording by link, when NanoGPT cannot open the link. */
  requestsAtMost?: number;
  /** What to say about these requests. */
  note?: string;
}

export interface Estimate {
  /** The sum of the priced steps. A minimum when `unpriced` is above 0. */
  usd: number;
  exact: boolean;
  priced: number;
  unpriced: number;
  guessed: number;
  items: EstimateItem[];
}

/**
 * What a run is likely to cost, from saved catalogs. Sends nothing.
 * Throws NanoodleError with code `invalid-setting` for an invalid Motion director target.
 * `strict`: a guessed step counts as unpriced, for servers that charge others.
 */
export function estimateGraphCost(graph: { nodes: any[]; links?: any[] }, catalogs?: Catalog, options?: { strict?: boolean }): Estimate;
/** The catalogs a graph needs for an estimate. */
export function graphModelKinds(graph: { nodes: any[] }): Set<keyof Catalog>;

/* ---------- graphs for hosts with their own editor or runner ---------- */

export const NODE_TYPES: Record<string, NodeType>;
/** Most frames one Video to frames step takes. */
export const MAX_FRAMES: number;
/** Parsed JSON as a graph this library can run, with what is wrong with it. */
export function materialize(data: any): Graph & { warnings: string[]; issues: Warning[] };
/** Steps in the order of their wires. Throws `cycle`. */
export function topoSort(graph: Graph): GraphNode[];
export function displayName(node: { type: string; name?: string }): string;
export function wiredFramesFloor(graph: { links: GraphLink[] }, nodeId: string): number;
export function deriveInputs(graph: Graph, catalog?: Catalog | null): WorkflowInput[];
export function deriveOutputs(graph: Graph): WorkflowOutput[];
export function deriveSettings(graph: Graph): WorkflowSetting[];

export interface FieldSpec {
  f: string;
  label: string;
  kind: string;
  def?: any;
  options?: string[];
  open?: boolean;
  optional?: boolean;
  min?: number;
  max?: number;
  when?: [string, any];
  /** List this setting only when this input port is wired. */
  needs?: string;
}
export const INPUT_SPECS: Record<string, FieldSpec[]>;
export const SETTING_SPECS: Record<string, FieldSpec[]>;
/** Edit models whose picture ports have fixed roles, in port order. */
export const IMG_INPUT_ROLES: Record<string, string[]>;

export interface BranchPlan {
  isRouted(id: string): boolean;
  /** The wires that deliver, or null when the step's branch was not chosen. */
  activeLinks(id: string, outFor: (id: string) => Record<string, any> | null | undefined): GraphLink[] | null;
  /** Of a step that activeLinks gave null for: was it "run only if" that shut it? */
  byRunIf(id: string): boolean;
}
/** How yes or no answers and the port runIf route a graph, or null when nothing does. `order` is the ids in topological order. */
export function planBranches(graph: Graph, order: string[]): BranchPlan | null;

/* ---------- prompt limits ---------- */

export const PROMPT_CAPS: { generated: string } & Record<string, any>;
/** The longest prompt, in characters, that the node's model takes, or null when not known. */
export function promptCap(node: { type: string; fields?: Record<string, any> }, options?: { catalog?: Catalog | null; learned?: Map<string, number> }): number | null;
/** Cut text to a limit at the end of a sentence or word. */
export function fitPromptText(text: string, cap: number): string;
export function isPromptTooLong(message: unknown): boolean;
export function promptCapFromError(message: unknown): number | null;

/* ---------- share links ---------- */

export interface SharedGraph {
  graph: any;
  /** Workflow link, uncompressed workflow link, or app link. */
  kind: "g" | "j" | "a";
  app: { name?: string; lang?: string; hasFiles: boolean } | null;
  /** The link was damaged and only its steps and wires were saved. */
  recovered?: true;
}

/** Decode "#g=…", "#j=…" or "#a=…" without a network request. `salvage: false` refuses a damaged link. */
export function decodeShareFragment(fragment: string, options?: { salvage?: boolean }): Promise<SharedGraph>;
/** Decode a share link. A short link is looked up unless `followShortLinks` is false. */
export function decodeShareUrl(input: string, options?: {
  fetch?: typeof fetch; maxHops?: number; followShortLinks?: boolean; salvage?: boolean;
}): Promise<SharedGraph & { url: string }>;
export function isShareRef(value: unknown): boolean;
/** The part that decodes without a network request, or null for a short link. */
export function shareFragmentOf(input: string | null | undefined): string | null;
