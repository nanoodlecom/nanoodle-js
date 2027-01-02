/**
 * Types of `import … from "nanoodle/browser"`: the engine without Node, plus the parts the editor
 * and the player drive themselves. Those parts are typed loosely.
 */
export type * from "./index.mjs";
export {
  Workflow, RunResult, NanoodleError, UnsupportedNodeError, RunError,
  MediaRef, MEDIA_INLINE_MAX, coerceMediaInput, assertInlineMediaSize,
  bytesToDataUrl, dataUrlBytes, bytesToBase64, base64ToBytes, sniffMime, b64ImageMime, extForMime,
  NanoClient, NODE_TYPES, displayName, materialize, topoSort, wiredFramesFloor, MAX_FRAMES,
  IMG_INPUT_ROLES, deriveInputs, deriveOutputs, deriveSettings, INPUT_SPECS, SETTING_SPECS, planBranches,
  decodeShareUrl, decodeShareFragment, isShareRef, shareFragmentOf,
  parseNanoInvoice, qrTerminal, qrModules, PaidParts,
} from "./index.mjs";
import type { Catalog, Cost, GraphNode, NanoodleError } from "./index.mjs";

/** One runner per node type, for a host that schedules steps itself. Network runners cost money. */
export const RUNNERS: Record<string, (node: GraphNode, inputs: Record<string, any>, context: any) => Promise<Record<string, any>>>;

/** Send parts one after another and make one result of them. For a context's own `inParts`, with a store that lasts. */
export function inParts(job: { store?: import("./index.mjs").PaidParts; name: string; [rest: string]: any }): Promise<any>;
export function catItem(catalog: Catalog | null | undefined, kind: keyof Catalog, id: string): any | null;
/** Models that built, played and won the test games on their own. `effort` is sent when the step has none. */
export const GAME_BUILDERS: Record<string, { games: number; repairs: number; effort?: string }>;
/** Repairs a Game step may use when it does not say. */
export const GAME_ROUNDS: number;
/** Default rounds and reasoning effort for Draw 2D, Build 3D and Animated. */
export const CRAFT_ROUNDS: number;
export const CRAFT_EFFORT: string;

interface StageOptions { label?: string; words?: { clip?: string; play?: string; pause?: string; dialogue?: string; line?: string; speak?: string; stop?: string } }
interface Stage { clips: string[]; again(): void; close(): void; destroy(): void }
/** What a step that writes code is doing, in one line. Give the fields of a "node-live" event. */
export function liveLine(info: Record<string, any>, type: "game" | "draw2d" | "build3d" | "animated" | "trainnet" | "circuit" | "case" | "program", t?: (text: string) => string): string;
/** Shows in an empty element how such a step is coming along, with its own clock. */
export function livePanel(host: HTMLElement, options?: {
  type?: "game" | "draw2d" | "build3d" | "animated" | "trainnet" | "circuit" | "case" | "program";
  /** Translates a text. {places} stay as they are. */
  t?: (text: string) => string;
  /** When the step began, as Date.now() gives it. */
  since?: number;
}): { update(info: Record<string, any>): void; close(): void };
/** The live preview of a trained network as an HTML page, for a sandboxed frame of about 260 x 320 pixels. network: the text from a Train Network step. Throws when it is none. */
export function networkPreview(network: string, words?: { another?: string; play?: string; pause?: string; scheme?: string }): string;
/** The worker of the training as a classic script. Serve it as a file and put its address in globalThis.nanoodleTrainWorker when the page's own policy allows no WebAssembly. */
export function trainerSource(): string;
type GameNetworkKind = keyof GameMethods;
type GameStyles = { collision: "rubber" | "stone" | "gel"; effects: "sparks" | "dust" | "bloom"; steering: "seek" | "orbit" | "evade" };
interface GamePoint { x: number; y: number }
interface GameVelocity { vx: number; vy: number }
type GameActor = GamePoint & Partial<GameVelocity>;
type GameBody = GameActor & { mass?: number } & ({ r: number } | { w: number; h: number });
interface GameContact extends GamePoint {
  time: number; nx: number; ny: number; depth: number; speed: number; energy: number; impulse: number;
  restitution: number; friction: number; squash: number; duration: number;
  a: GamePoint & GameVelocity; b: GamePoint & GameVelocity;
}
interface GameParticle extends GamePoint, GameVelocity {
  ax: number; ay: number; life: number; size: number; delay: number; color: string;
}
type NetworkOptions<K extends keyof GameStyles> = { style?: GameStyles[K]; seed?: number; strength?: number; event?: number };
type GameSettings<K extends GameNetworkKind> = K extends keyof GameStyles
  ? { version: 1; kind: K; style: GameStyles[K]; strength: number; seed: number }
  : VoiceSettings;
interface GameMethods {
  voice: {
    (model?: object): VoiceSpeaker<undefined>;
    (name: string, model?: object): VoiceSpeaker<string>;
    readonly names: readonly string[];
    readonly spoken: boolean;
  };
  collision(a: GameBody, b: GameBody, options?: NetworkOptions<"collision"> & { dt?: number }): GameContact | null;
  effects(hit: GamePoint & { nx?: number; ny?: number; energy?: number }, options?: NetworkOptions<"effects"> & { scale?: number }): GameParticle[];
  steering(actor: GameActor, target: GameActor, options?: NetworkOptions<"steering"> & { dt?: number; time?: number; radius?: number; speed?: number }): GameVelocity;
}
/** Make a compact recipe, the same text that the corresponding local step returns. */
export function gameNetwork(type: `${GameNetworkKind}net`, fields?: Record<string, unknown>): { network: string };
/** Pack trusted, self-contained game HTML with the selected offline helpers. */
export function gamePage(html: string, options?: {
  networks?: Partial<Record<GameNetworkKind, string>>;
  art?: Record<string, string>;
}): string;
/** Instantiate the helpers for just the named Game inputs. */
export function gameKit<R extends Partial<Record<GameNetworkKind, string>>>(recipes: R): {
  readonly [K in keyof R as K & GameNetworkKind]: GameMethods[K & GameNetworkKind];
} & {
  readonly used: ReadonlySet<GameNetworkKind>;
  readonly settings: { readonly [K in keyof R as K & GameNetworkKind]: Readonly<GameSettings<K & GameNetworkKind>> };
};

/** Read a local asset plan or an Art Director starting plan. */
export function designSettings(type: string, fields?: Record<string, unknown>, known?: (field: string) => boolean): Record<string, string | number>;
/** Check a design plan connection against the effective node settings. */
export function checkDesignLink(source: Pick<GraphNode, "type" | "fields">, from: string, target: Pick<GraphNode, "type" | "fields">, to: string): string | undefined;
/** Validate known circuit text before a board, enclosure or program can start paid work. */
export function checkCircuitInput(type: string, text: unknown): void;
/** Check nonempty network inputs. Use null for a guaranteed Train Network result and omit undecided wires. */
export function checkTrainedInputs(type: "game" | "trainnet", start: string | null | undefined, networks: ReadonlyMap<string, string | null>): void;
/** The normalized recipe carried by a Voice Network wire. */
export type VoiceSettings = {
  version: 1;
  kind: "voice";
  speaker: "bright" | "warm" | "clear" | "deep";
  delivery: "natural" | "upbeat" | "gentle";
  pace: number;
  pronunciations?: string;
  cast?: string;
};
type VoiceLineOptions = { rate?: number; delivery?: VoiceSettings["delivery"]; take?: 1 | 2 | 3 | 4 };
/** Check a Voice Network description and fill in the local player defaults. */
export function voiceSettings(fields?: Record<string, unknown>, known?: (field: string) => boolean): VoiceSettings;
/** Stop the audition with the returned function. When a cast selector is supplied, updateCast refreshes its options. */
export function voiceControls(input: HTMLInputElement, button: HTMLButtonElement, fields: () => Record<string, unknown>, options?: {
  play?: string; stop?: string; onError?: (error: Error) => void; cast?: HTMLSelectElement;
}): (() => void) & { updateCast?: () => void };
export function voicePreview(view: Window, fields?: Record<string, unknown>, model?: object): VoiceSpeaker<undefined>;
type VoiceSpeaker<Id extends string | undefined> = {
  readonly id: Id;
  readonly model?: object;
  readonly speaker: VoiceSettings["speaker"];
  readonly spoken: boolean;
  readonly active: boolean;
  readonly text: string;
  readonly weights?: Record<string, number>;
  /** Word in the spoken line after number expansion. Times in seconds from the start of the line. */
  readonly word: Readonly<{ text: string; index: number; start: number; end: number }> | null;
  /** Current mouth shape for sprites. */
  readonly viseme: "rest" | "aa" | "oh" | "ee" | "mbp" | "sh" | "dd" | "l" | "rr" | "fv" | "ih" | "ss" | "ou";
  /** Hint that a short line may be needed soon. Silent, optional and non-blocking. */
  prepare(text: string, options?: VoiceLineOptions): void;
  say(text: string, options?: VoiceLineOptions & { muted?: boolean }): void;
  stop(): void;
};
/** Validate an optional cue sheet and normalize local Lip Sync 3D settings. */
export function lipSettings(fields: Record<string, unknown>): { mode: "game" | "recording"; take: number; strength: number; expression: string; blink: boolean; dialogue: string; cues: string };
/** Install the embedded Game 3D toolkit on a window or a private scratch object. */
export function stageKit(target: object): asserts target is { kit3d: object };
export function stageKit(): void;
export interface SpellScore {
  dna: { kind: "spell"; v: 1; spell: string; blendWith: string; blend: number; color: string; intensity: number; seed: number };
  controls: ArrayLike<number>; colors: Record<string, string>; report: string;
}
export interface IslandMap {
  version: 1;
  /** First grid coordinate in metres on X and Z, followed by sample spacing in metres. */
  origin: [number, number];
  step: number;
  /** Height in centimetres at each row and column. */
  heights: number[][];
  tiles: string[];
  key: Record<string, string>;
  river: [number, number, number][];
  buildings: Array<{ name: string; at: [number, number, number] }>;
  bridge: [number, number, number] | null;
}
export interface WorldDNA {
  kind: "world"; v: 1; biome: string; seed: number; relief: number; forest: number;
  village: number; river: number; color: string; particle: number;
}
/** Low-level local generators for games. Normalize user input first with designSettings. */
export function generateWorld(settings?: Record<string, string | number>): { dna: WorldDNA; model: Uint8Array; map: IslandMap; report: string };
export function generateSpell(settings?: Record<string, string | number>): SpellScore;
export function drawSpell(ctx: CanvasRenderingContext2D, phase: number, score: SpellScore): void;
/** Show a GLB file in host: turn it with the pointer, pick one of its clips. Needs WebGL 2. */
export function modelStage(host: HTMLElement, glb: string | Uint8Array, options?: StageOptions & { audio?: string; voiceNetwork?: Record<string, unknown> }): Stage;
/** Show the clips of a sprite sheet in host. `layout` is the parsed `layout` of a Draw 2D step. */
export function sheetStage(host: HTMLElement, sheet: string, layout: { cell: [number, number]; clips: Record<string, { row: number; frames: number; seconds: number; loop?: boolean }> }, options?: StageOptions): Stage;
/** false only when the catalog states that the model lacks the capability. */
export function chatModelCan(catalog: Catalog | null | undefined, model: string, capability: string): boolean;

export function httpError(status: number, bodyText: string, headers?: Headers): NanoodleError;
export function costFromJson(json: any): Cost;
export function costFromHeaders(response: { headers?: Pick<Headers, "get"> } | null | undefined): Cost;
export function costWithHeaders(json: any, response: { headers?: Pick<Headers, "get"> } | null | undefined): Cost;
/** Wait, or reject as soon as the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void>;

/** Run or resume a paid media job, using the host's own list of accepted jobs. */
/** Is this a chat answer that arrives in pieces? */
export function isChatStream(response: Response): boolean;
/** Put such an answer together. onText hears it grow. What went wrong comes back as `error`, beside what arrived, which can hold the price. */
export function readChatStream(response: Response, onText?: (said: { text: string; reasoning: string }) => void): Promise<{ json: Record<string, any>; error: Error | null }>;
export function runResumableMedia(options: {
  jobs: Map<string, any>;
  key?: string;
  sig?: any;
  /** "runId" for video and 3D, "job" for audio and transcriptions. */
  idField: string;
  signal?: AbortSignal;
  run: (options: { resume?: any; onRunId: (id: any) => void }) => Promise<any>;
  /** What to do with the finished result: a link, or the answer to a transcription. */
  resolve: (result: any) => any | Promise<any>;
  onTerminalFailure?: () => void;
}): Promise<any>;

export interface ResizePlan { cw: number; ch: number; dx: number; dy: number; dw: number; dh: number }
/** `mode` is "fit", "fill" or "exact". null when neither side is set. */
export function resizePlan(sourceWidth: number, sourceHeight: number, mode: string, width: number, height: number,
  focusX?: number | string, focusY?: number | string): ResizePlan | null;
export function resizeCropImage(url: string, mode: string, width: number | string, height: number | string,
  options?: { fetch?: typeof fetch; signal?: AbortSignal; focusX?: number | string; focusY?: number | string }): Promise<string>;
/** The mask on black at the size of the source picture, as a PNG data: URL. */
export function maskToSource(maskUrl: string, sourceUrl: string, options?: { fetch?: typeof fetch; signal?: AbortSignal }): Promise<string>;
/** 16-bit WAV, mono unless `channels` says otherwise. The samples of the channels take turns. */
export function encodeWavMono(samples: ArrayLike<number>, sampleRate: number, channels?: number): Uint8Array;
/** The `sound` of the context of a Trim or Extract audio step, from the types of the steps its result is wired to. */
export function soundFor(consumers: string[]): number | "fit" | "full";

export function mediaArrayBuffer(url: string, signal?: AbortSignal): Promise<ArrayBuffer>;
export function watchLocalVideo(video: HTMLVideoElement): void;
export function extractBrowserFrames(url: string, fields: Record<string, any>, options: {
  count: number; localize?: (url: string) => Promise<any>; indexedFrames?: any; exact?: any;
  onProgress?: (message: string) => void; signal?: AbortSignal;
}): Promise<any>;
export function recordCombinedVideo(clips: HTMLVideoElement[], options: {
  mime?: string; destination?: MediaStreamAudioDestinationNode; buffers?: any; loop?: boolean; dedup?: boolean;
  onProgress?: (message: string) => void; signal?: AbortSignal;
}): Promise<any>;
export function combineBrowserVideos(urls: string[], options: {
  localize: (url: string) => Promise<{ src: string; revoke?: () => void }>;
  record: (handles: any[], dedup?: boolean, onProgress?: (message: string) => void) => any;
  dedup?: boolean; onProgress?: (message: string) => void; signal?: AbortSignal;
}): Promise<any>;
/** An object URL, or null when this browser cannot do it on the exact timeline. */
export function tryTimedSoundtrack(video: string, audio: string, loop?: boolean, signal?: AbortSignal): Promise<string | null>;

/** Reading, joining and writing MP4 files without a codec. */
export const MP4CAT: {
  isMp4(bytes: Uint8Array): boolean;
  parseMp4(bytes: Uint8Array): any;
  mp4ParamsMatch(files: Uint8Array[]): boolean;
  concatMp4(files: Uint8Array[], options?: { dedup?: boolean }): Uint8Array;
  muxAvc(samples: any[], width: number, height: number, seconds: number, sps: Uint8Array, pps: Uint8Array): Uint8Array;
  writer: Record<string, any>;
};
