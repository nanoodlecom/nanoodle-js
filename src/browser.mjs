/**
 * Browser-oriented package entry (`import … from "nanoodle/browser"`).
 *
 * No module on this surface imports Node builtins at the top level. In a
 * page, Workflow uses sandboxed frames for generated code and loads the
 * browser media renderers on demand. The CLI uses Chromium and ffmpeg.
 * See docs/DESIGN.md § "Replacing the browser executor".
 *
 * Prefer `Workflow.fromJSON(obj, { apiKey, fetch, payment })` in the browser;
 * `Workflow.load(path)` and `mediaFromFile` remain Node-only (dynamic `node:fs`).
 */
export { Workflow, RunResult } from "./workflow.mjs";
export { NanoodleError, UnsupportedNodeError, RunError } from "./errors.mjs";
export {
  MediaRef,
  MEDIA_INLINE_MAX,
  coerceMediaInput,
  assertInlineMediaSize,
  bytesToDataUrl,
  dataUrlBytes,
  bytesToBase64,
  base64ToBytes,
  sniffMime,
  b64ImageMime,
  extForMime,
} from "./media.mjs";
export { NanoClient, httpError, costFromJson, costFromHeaders, costWithHeaders, sleep } from "./client.mjs";
export { isChatStream, readChatStream } from "./chat-stream.mjs";
export { runResumableMedia } from "./resumable-media.mjs";
export { inParts, PaidParts } from "./paid-parts.mjs"; // for a host's own ctx.inParts
export { NODE_TYPES, displayName, materialize, topoSort, wiredFramesFloor, MAX_FRAMES } from "./graph.mjs";
export { RUNNERS, IMG_INPUT_ROLES } from "./nodes.mjs"; // per-node executors — the play delegation shim drives these directly
export { CRAFT_EFFORT, CRAFT_ROUNDS, GAME_BUILDERS, GAME_ROUNDS } from "./model-rules.mjs"; // the model picker marks these
export { liveLine, livePanel } from "./live-panel.mjs"; // how one of these steps is coming along
export { gameNetwork, gameKit } from "./game-networks.mjs";
export { gamePage, checkTrainedInputs } from "./game-kit.mjs";
export { networkPreview } from "./trainnet/preview.mjs"; // the small live page of a trained network
export { trainerSource } from "./trainnet/crew.mjs"; // the worker file of the training, for a page that may not compile WebAssembly itself
export { designSettings, checkDesignLink } from "./atelier/settings.mjs";
export { checkCircuitInput } from "./requirements.mjs";
export { voiceControls, voicePreview } from "./voice/player.mjs";
export { voiceSettings } from "./voice/settings.mjs";
export { lipSettings } from "./face/settings.mjs";
export { stageKit } from "./stage-kit.mjs";
export { generate as generateSpell, draw as drawSpell } from "./atelier/spell/index.mjs";
export { generate as generateWorld } from "./atelier/world/index.mjs";
export { modelStage, sheetStage } from "./craft-view.mjs"; // moving previews of Build 3D and Draw 2D
export { catItem, chatModelCan } from "./catalog.mjs";
export { deriveInputs, deriveOutputs, deriveSettings, INPUT_SPECS, SETTING_SPECS } from "./io.mjs";
export { planBranches } from "./branches.mjs";
export { decodeShareUrl, decodeShareFragment, isShareRef, shareFragmentOf } from "./share.mjs";
export { resizePlan, maskToSource, resizeCropImage, encodeWavMono, soundFor } from "./local-media.mjs";
export { parseNanoInvoice } from "./x402.mjs";
export { qrTerminal, qrModules } from "./qr.mjs";
export { mediaArrayBuffer, watchLocalVideo, extractBrowserFrames, recordCombinedVideo, combineBrowserVideos, tryTimedSoundtrack } from "./browser-media.mjs";
export { MP4CAT } from "./mp4cat.mjs";
