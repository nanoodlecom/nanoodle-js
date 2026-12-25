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
  parseNanoInvoice, qrTerminal, qrModules,
} from "./index.mjs";
import type { Catalog, Cost, GraphNode, NanoodleError } from "./index.mjs";

/** One runner per node type, for a host that schedules steps itself. Network runners cost money. */
export const RUNNERS: Record<string, (node: GraphNode, inputs: Record<string, any>, context: any) => Promise<Record<string, any>>>;

export function catItem(catalog: Catalog | null | undefined, kind: keyof Catalog, id: string): any | null;
/** false only when the catalog states that the model lacks the capability. */
export function chatModelCan(catalog: Catalog | null | undefined, model: string, capability: string): boolean;

export function httpError(status: number, bodyText: string, headers?: Headers): NanoodleError;
export function costFromJson(json: any): Cost;
export function costFromHeaders(response: { headers?: Pick<Headers, "get"> } | null | undefined): Cost;
export function costWithHeaders(json: any, response: { headers?: Pick<Headers, "get"> } | null | undefined): Cost;
/** Wait, or reject as soon as the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void>;

/** Run or resume a paid media job, using the host's own list of accepted jobs. */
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
export function resizePlan(sourceWidth: number, sourceHeight: number, mode: string, width: number, height: number): ResizePlan | null;
export function resizeCropImage(url: string, mode: string, width: number | string, height: number | string,
  options?: { fetch?: typeof fetch; signal?: AbortSignal }): Promise<string>;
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
  mime?: string; destination?: MediaStreamAudioDestinationNode; buffers?: any; dedup?: boolean;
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
