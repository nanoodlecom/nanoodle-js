import { slice3d, renderSpriteStack } from "./sprite-stack.mjs";
import { imageModelOpts } from "./image-options.mjs";
import { isUnset } from "./unset.mjs";
import { NanoodleError } from "./errors.mjs";
import { airParams } from "./air.mjs";
import { audioParams, checkSpeechInstructions, filledText, needsSpeechOptions, remixTrack } from "./audio-params.mjs";
import { catItem, chatModelCan, modelId as mdl, modelOpts, model3dInputMods, model3dReturns, MODEL3D_IMAGE_DEFAULT, takesNoPrompt } from "./catalog.mjs";
import { loraParams } from "./lora.mjs";
import { checkJsonSettings, glbSetting, meshFor, placePictures, planPictures, settingsInUse, unopenedMesh } from "./model3d-request.mjs";
import { withKinds } from "./model3d-result.mjs";
import { chatSettings, imageSettings, notSentMessage, videoSettings } from "./model-settings.mjs";
import { MAGIXX, magixxLink } from "./magixx.mjs";
import { PIXVERSE_V7 } from "./pixverse.mjs";
import { NODE_TYPES, IMG_PORT_RE, EDIT_IMG_RE, portIdx, soundPorts } from "./graph.mjs";
import { linkKind } from "./link-only.mjs";
import { checkedLink } from "./public-link.mjs";
import { avatarNeedsPortrait, checkRequirements, decideLimits, deliveredLists, deliveredPorts, meshSource, soundTooLong } from "./requirements.mjs";
import { chosenOption, jsNumber, wholeNumber, wiredText } from "./values.mjs";
import { checkInlineClip, clipType, isDataUrl, MEDIA_INLINE_MAX, requestTooLarge, soundFormat } from "./media.mjs";
import {
  resizeCropImage, trimAudioToWav, extractAudioToWav,
  extractVideoFrames, concatVideos, muxSoundtrack, maskToSource, fitImageInline, fitImageJpeg, INLINE_IMAGE_BUDGET,
  compositeImages, depthShiftVideo, mixSounds, overlayVideo, transitionVideo, trimVideo, videoStills,
} from "./local-media.mjs";
import { modelImage, pictureSize } from "./image-fit.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { submitRefused, withinLimit } from "./http.mjs";
import { pictureLimit } from "./picture-size.mjs";
import { loudness, startOf } from "./audio-mix.mjs";
import { dropsSeam, wiredClips } from "./video-ops.mjs";
import { assetOutputs } from "./job-status.mjs";
import { decideRun } from "./decide.mjs";
import { cleanVoiceRun, CLEANVOICE_DEFAULT_MODEL } from "./cleanvoice.mjs";
import { compareText } from "./compare.mjs";
import { SONG_SPLITTER, splitSong, videoSound, VIDEO_SOUND_MODEL } from "./linked-sound.mjs";
import { withFittedSounds } from "./fitted-sound.mjs";
import { checkSoundLength } from "./sound-limit.mjs";
import { SHORTEST_SPEECH } from "./prompt-caps.mjs";
import { speakInParts, speechOverride, textsToSpeak } from "./speech-parts.mjs";
import { runEndpoint } from "./endpoint.mjs";
import { checkDocumentFits, documentText, documentTooMuch, withDocument } from "./documents.mjs";
import { splitText } from "./split-text.mjs";
import { headless } from "./ffmpeg.mjs";
import { maskImage, turnedMask } from "./mask.mjs";
import { withMusicFiles } from "./music-files.mjs";
import { ownMask } from "./own-mask.mjs";
import { inputMedia } from "./public-link.mjs";
import { orPlain, ownSides, plainQr } from "./qr-code.mjs";
import { takesList } from "./picture-lists.mjs";
import { firstOfEach, picturesAsked } from "./picture-sets.mjs";
import { textureRecipe } from "./texture-recipe.mjs";
import { QWEN_ASR, transcriptFields, transcriptLanguage, transcriptSource, transcriptText } from "./transcript.mjs";
import { jobOptions, soundJobOpts, videoJobRow } from "./video-jobs.mjs";
import { portName, shotsForPrompt, soundKey, videoEntry, videoFilled, videoJobOpts, videoWires, withShotSecs, withVideoWires } from "./video-reference.mjs";
import { withVoiceSample } from "./voice-sample.mjs";
import { browserLocal } from "./browser-host.mjs";
import { canPlayInFrame, framePlayer } from "./game-frame.mjs";
import { gameNetwork } from "./game-network-settings.mjs";
import { GAME_REPAIR_MODEL } from "./game.mjs";
import { GAME_NETWORKS, GAME_NETWORK_STEPS, SETTING_SPECS, TRAINED_PORT_RE } from "./io-specs.mjs";
import { DESIGN_STEPS } from "./atelier/settings.mjs";
import { askKit, missingKit } from "./circuit-host.mjs";
import { readCircuit } from "./circuit-text.mjs";
import { HARDWARE_STEPS } from "./hardware.mjs";
import { make } from "./makers.mjs";
import { trainInWorkers } from "./trainnet/crew.mjs";
import { runDirector } from "./motion-director.mjs";
import { browserStills } from "./browser-media.mjs";

export { IMG_INPUT_ROLES } from "./model-rules.mjs";
export { loraParams } from "./lora.mjs";

/** For a step that cuts a sound: what it can do and whom it tells that the cut has less than its source. */
const cutOpts = (ctx) => ({
  ...mediaOpts(ctx),
  onReduced: (rate) => noteChanged(ctx, "sound-reduced", `this sound is too long to keep as it is, so it is in mono at ${rate / 1000} kHz`),
});

/** Match a refusal's words whole: "enlarge" is not "large". The words of an ERROR_CODE count too. */
const words = (source) => new RegExp(`(?<![a-z0-9])(?:${source})(?![a-z0-9])`, "i");
const AUDIO_CAP_RE = words("up to\\s+(\\d+(?:\\.\\d+)?)\\s*seconds?");
const AUDIO_DURATION_RE = words("audio.{0,15}duration");
const TWO_VOICES_RE = words("left.{0,6}audio|right.{0,6}audio|left and right");

/** Say that a wired extra was left out. A run also reports it as a warning; other hosts may only show progress. */
function noteDropped(ctx, message) {
  if (ctx?.inputDropped) ctx.inputDropped(message);
  else ctx?.progress?.(message);
}

/** Say what was sent instead of what was wired or set. A run keeps it as a warning; other hosts may only show progress. */
function noteChanged(ctx, code, message) {
  if (ctx?.note) ctx.note(code, message);
  else ctx?.progress?.(message);
}

/** Local-media opts from the workflow ctx (custom fetch + AbortSignal). */
function mediaOpts(ctx) {
  if (!ctx) return {};
  return {
    ...(ctx.fetch ? { fetch: ctx.fetch } : {}),
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  };
}

/**
 * Shrink an inline image under the ~4.4 MB request-body budget before a paid send —
 * over it, NanoGPT 413s (FUNCTION_PAYLOAD_TOO_LARGE, verified live; there is no upload
 * endpoint), so a downscaled image beats a dead node. Modern image models routinely
 * return 4K PNGs (~13 MB as base64), which killed every generate→animate/edit chain.
 * Hosts may inject ctx.fitImage(url, { budget, onShrink, fetch, signal }); the default is
 * fitImageInline. http(s) URLs and already-fitting images pass through untouched.
 */
async function fitImage(url, ctx, what, budget = INLINE_IMAGE_BUDGET) {
  if (url == null) return url;
  let sizes = null;
  const options = { ...mediaOpts(ctx), budget, onShrink: ({ from, to }) => { sizes = { from: sizes?.from ?? from, to }; } };
  let out = await (ctx?.fitImage || fitImageInline)(url, options);
  // A host that only knows the usual budget may leave more than there is room for here.
  if (budget < INLINE_IMAGE_BUDGET) out = await fitImageInline(out, options);
  if (out === url) return out;
  const { from, to } = sizes ?? {};
  if (!sizes) ctx?.progress?.(what + " resized to fit the ~4 MB send limit");
  else if (from.w === to.w && from.h === to.h) ctx?.progress?.(`${what} compressed to fit the ~4 MB send limit, still ${to.w}×${to.h}`);
  else noteChanged(ctx, "image-resized", `${what} made smaller to fit the ~4 MB send limit: ${to.w}×${to.h} instead of ${from.w}×${from.h}`);
  return out;
}

/** Pictures as the step's model takes them (modelImage), before they share the room in the request. */
function modelPictures(n, pictures, ctx) {
  const limit = pictureLimit(ctx?.catalog, n.type, n.fields);
  return Promise.all(pictures.map(async ({ url, what }) => {
    const onShrink = ({ from, to }) =>
      noteChanged(ctx, "image-resized", `${what} made smaller for ${mdl(n)}, which takes no larger one: ${to.w}×${to.h} instead of ${from.w}×${from.h}`);
    return { what, url: await modelImage(url, { ...mediaOpts(ctx), limit, onShrink }) };
  }));
}

/** How long the link to a picture may take to show its shape. */
const LOOK_MS = 10 * 1000;

/** The size of the picture that an edit starts from, null when that cannot be told in time. */
async function sourceSize(url, { fetch, signal }) {
  const size = await withinLimit((limit) => pictureSize(url, { fetch, signal: limit.signal }),
    { signal, ms: LOOK_MS, message: "the picture takes too long to load" }).catch(() => null);
  throwIfAborted(signal);
  return size;
}

/** The characters that a file takes in a request. A link takes next to none. */
const inlineLength = (url) => (isDataUrl(url) ? url.length : 0);
/** The bytes that a text takes in a request. */
const textLength = (text) => new TextEncoder().encode(JSON.stringify(String(text ?? ""))).length;
/** A picture is not worth sending in fewer characters than this. */
const MIN_PICTURE = 16 * 1024;

/**
 * The most characters that each picture may have when they have to share the room. One that needs less than an
 * equal part leaves the rest to the others. Infinity when all fit as they are.
 */
function equalShare(lengths, room) {
  const sorted = lengths.filter(Boolean).sort((a, b) => a - b);
  for (const [i, length] of sorted.entries()) {
    const share = Math.floor(room / (sorted.length - i));
    if (length > share) return share;
    room -= length;
  }
  return room < 0 ? room : Infinity;
}

/**
 * Send a request with pictures in it, as the step's model takes them (modelPictures). When everything fits, they go out like that.
 * Otherwise they are made to fit into the room that the rest of the request leaves, each into the same share of it.
 * @param {{ url: string|null, what: string }[]} pictures
 * @param {{ audio?: number, video?: number, image?: number, model?: number, file?: number, text?: number }} beside characters of what
 *   else is in the request, which is never made smaller
 * @param {(urls: string[]) => Promise} send posts the request
 * @param {(cause?: Error) => Promise<Error>} [refused] the error when it cannot be made to fit
 */
async function sendPictures(n, given, beside, ctx, send, refused) {
  const pictures = await modelPictures(n, given, ctx);
  const other = Object.values(beside).reduce((sum, length) => sum + length, 0);
  const inline = pictures.some((p) => inlineLength(p.url) > 0);
  const share = equalShare(pictures.map((p) => inlineLength(p.url)), INLINE_IMAGE_BUDGET - other);
  const fit = (budget) => Promise.all(pictures.map((p) => fitImage(p.url, ctx, p.what, budget)));
  // Pictures can be made smaller, so they are only to blame when they have most of the room.
  const tooLarge = (cause) => requestTooLarge(other > INLINE_IMAGE_BUDGET / 2 ? beside : { ...beside, image: Infinity }, cause);
  let cause;
  if (pictures.every((p) => inlineLength(p.url) <= INLINE_IMAGE_BUDGET)) {
    const urls = await fit(INLINE_IMAGE_BUDGET);
    if (!inline || urls.reduce((sum, url) => sum + inlineLength(url), other) <= MEDIA_INLINE_MAX) {
      try { return await send(urls); }
      catch (e) {
        // Only our own check of the size came before anything was sent. Files that fit are not what it is about.
        if (e?.code !== "body-too-large" || e.status != null || share === Infinity) throw e;
        cause = e;
      }
    }
  }
  if (share < MIN_PICTURE) throw (await refused?.(cause)) ?? (inline ? tooLarge(cause) : cause);
  let urls;
  try { urls = await fit(Math.min(share, INLINE_IMAGE_BUDGET)); }
  catch (e) {
    if (e?.code !== "body-too-large" || share >= INLINE_IMAGE_BUDGET) throw e;
    // One that could not be redrawn at all has a cause, and says so itself.
    throw (await refused?.(e)) ?? (e.cause ? e : tooLarge(e));
  }
  return send(urls);
}

function collectPorts(inp, re) {
  return Object.keys(inp)
    .filter((k) => re.test(k))
    .sort((a, b) => portIdx(a) - portIdx(b))
    .flatMap((k) => inp[k])
    .filter(Boolean);
}

/**
 * edit/inpaint surface EVERY image a model returns. `image` is the picked one
 * (fields.sel), or the first, `images`
 * carries them all in response order (mirroring the image node's variations
 * output), and when response items carry layer metadata (layer-decomposition
 * models), `layers` carries it aligned by index with `images`. Fixed-batch
 * models (midjourney fixed_image_count: 4) surface their variants the same way;
 * nothing a model returns is dropped silently anymore.
 */
function multiOut(res, { sel }) {
  if (typeof res === "string") return { image: res, images: [res] }; // a host-injected ctx.image that ignores multi/items → already one url
  const urls = Array.isArray(res) ? res : res.urls; // …or one that honors multi but not `items` → bare urls
  const out = { image: urls[wholeNumber(sel, 0)] ?? urls[0], images: urls };
  if (!Array.isArray(res) && res.layers) out.layers = res.layers;
  return out;
}

function promptOf(n, inp) {
  return String(inp.prompt ?? n.fields.prompt ?? "").trim();
}

/** The instruction for a picture, none for a model that works from the picture alone. */
function imagePrompt(n, inp, ctx) {
  return takesNoPrompt(ctx.catalog, mdl(n)) ? "" : promptOf(n, inp);
}

/** A wired sound or clip as a data: URL that a chat request can carry. */
async function inlineClip(url, what, ctx) {
  const data = /^(?:https?|blob):/i.test(url) ? await ctx.fetchMedia(url) : url;
  checkInlineClip(data, what);
  return data;
}

/** An input_audio part carries bytes and never a link, which would be paid for as garbage audio. */
async function audioInputPart(url, ctx) {
  const sound = await inlineClip(url, "audio", ctx);
  return { type: "input_audio", input_audio: { data: sound.slice(sound.indexOf(",") + 1), format: soundFormat(sound) } };
}

/** A video_url part. The provider opens an https link itself. */
async function videoInputPart(url, ctx) {
  if (!/^https:/i.test(url)) {
    url = await inlineClip(url, "video", ctx);
    const type = clipType(url);
    if (!url.slice(0, 99).toLowerCase().startsWith(`data:${type}`)) url = `data:${type};base64,${url.slice(url.indexOf(",") + 1)}`;
  }
  return { type: "video_url", video_url: { url } };
}

/** What every request to the step's chat model carries. Its reasoning effort is added where it is known what the model takes. */
function chatOpts(n, ctx) {
  const f = n.fields, o = { temperature: jsNumber(f.temperature) };
  // maxTokens is opt-in (D1 ruling, 2026-11-18): absent by default, honored
  // exactly when the node sets it — twin of nanoodle-py _run_llm (truthy +
  // numeric → int(float(v)); non-numeric degrades gracefully, sends nothing).
  // A blank or zero cap (" ", "0") is no cap, as the estimate prices it (isUnset).
  if (!isUnset(f.maxTokens) && Number.isFinite(+f.maxTokens)) o.max_tokens = Math.trunc(+f.maxTokens);
  // JSON response_format on a non-structured_output model bills but returns empty
  if (f.format === "JSON" && chatModelCan(ctx.catalog, mdl(n), "structured_output")) o.response_format = { type: "json_object" };
  if (f.showThinking === true || f.showThinking === "true") o.showThinking = true;
  return o;
}

/** The request keys that the step's settings make (model-settings.mjs, audio-params.mjs), with a warning for each value that is not used. */
function ownSettings(n, ctx, { send, notSent }) {
  for (const entry of notSent) noteChanged(ctx, "setting-dropped", notSentMessage(entry, mdl(n)));
  return send;
}

/** A host that cannot import modules, such as a downloaded app, brings its own. */
const loadPatchling = (ctx) => ctx.patchling || (() => import("./patchling/index.js"));

/** The ports of these steps that bring a file. */
const MAKER_PORTS = /^(?:image|mesh|vid)\d*$|^(?:audio|game|drawing|network)$/;

/** One step of makers.mjs: what it has to make, and the host that answers its questions. */
export function makerJob(type, n, inp, ctx) {
  const model = mdl(n), opts = type === "artdirector" ? { temperature: 0 } : chatOpts(n, ctx), files = { ...inp };
  const inline = async (url, page = false) => (isDataUrl(url) ? url : ctx.fetchMedia(url, { page }));
  // The game to change is wired in, or kept in the step: as a data URL, or as the text of a saved page.
  if (type === "game" && !files.game && filledText(n.fields.game)) files.game = String(n.fields.game);
  const networks = type === "game" && Object.fromEntries([...Object.keys(GAME_NETWORKS), ...Object.keys(inp).filter((port) => TRAINED_PORT_RE.test(port))]
    .filter((port) => inp[port] != null && inp[port] !== "").map((port) => [port, inp[port]]));
  const each = (port, read) => Promise.all([files[port]].flat().filter(Boolean).map(read));
  let hasCode = false; // Circuit and Case: until there is code, a list is all that was paid for
  let isReady = !ctx.circuitKit; // the program of this computer was asked before the run. A page that runs its steps itself may not have asked its own kit
  return {
    job: {
      type, model, prompt: promptOf(n, inp), rounds: jsNumber(n.fields.rounds), effort: n.fields.reasoningEffort, sees: chatModelCan(ctx.catalog, model, "vision"),
      ...(networks && Object.keys(networks).length && { networks }),
      ...(DESIGN_STEPS.includes(type) && Object.fromEntries(SETTING_SPECS[type].filter(({ f }) => f !== "model").map(({ f }) => [f, n.fields[f]]))),
      ...(type === "lipsync3d" && { mode: n.fields.mode, take: n.fields.take, strength: n.fields.strength, expression: n.fields.expression, blink: n.fields.blink, dialogue: n.fields.dialogue, cues: n.fields.cues }),
      ...(type === "animated" && { clip: n.fields.clip, duration: n.fields.duration, loop: n.fields.loop }),
      ...(type === "trainnet" && { training: n.fields.training }),
      ...(type === "moveset" && { moves: n.fields.moves, take: n.fields.take, speed: n.fields.speed }),
      ...((type === "program" || HARDWARE_STEPS.includes(type)) && filledText(inp.circuit) && { circuit: wiredText(inp.circuit), ...(["case", "program"].includes(type) && !["circuit", undefined].includes(ctx.wiredType?.("circuit")) && { pasted: true }) }),
      ports: Object.keys(files).filter((port) => files[port] && MAKER_PORTS.test(port)),
    },
    host: {
      file: (port) => each(port, (url) => (port === "network" ? url : port === "game" && /^\s*</.test(url) ? url : inline(url, port === "game"))),
      picture: async (port) => {
        const what = type === "game" ? "game picture" : "reference picture";
        const files = await each(port, (url) => inline(url));
        const pictures = await modelPictures(n, files.map((url) => ({ url, what })), ctx);
        return Promise.all(pictures.map(async ({ url }, i) => {
          const picture = await fitImage(url, ctx, what);
          return files[i] !== picture ? { file: files[i], picture } : picture;
        }));
      },
      stills: (url) => (canPlayInFrame() ? browserStills(url, { signal: ctx.signal }) : videoStills(url, { fetch: ctx.fetch, signal: ctx.signal })),
      open: async (three, size) => (ctx.playGame ? { play: ctx.playGame, close() {} } : openHost(ctx, type === "game" ? "game" : NODE_TYPES[type].title, three, size)),
      kit: async (job) => {
        if (job.code && job.code !== readCircuit(inp.circuit)?.code) { hasCode = true; ctx.wrote?.(job.code); }
        const how = { kit: ctx.circuitKit, signal: ctx.signal, step: NODE_TYPES[type].title }, missing = isReady ? null : await missingKit(type, how);
        if (missing) throw missing;
        isReady = true;
        return askKit(job, how);
      },
      chat: async (messages, { repair, effort }, onText) => {
        if (repair) return ctx.chat(messages, GAME_REPAIR_MODEL, { temperature: 0, reasoning_effort: "none" }, onText);
        const reply = await ctx.chat(messages, model, { ...opts, ...(effort && { reasoning_effort: effort }) }, onText);
        if ((type === "program" || HARDWARE_STEPS.includes(type)) && !hasCode) ctx.wrote?.(reply);
        if (type === "program") hasCode = true; // what follows are diffs
        return reply;
      },
      progress: (message) => ctx.progress?.(message),
      live: (info) => ctx.live?.(info),
      patchling: loadPatchling(ctx),
      train: ctx.train ?? trainInWorkers,
      signal: ctx.signal,
    },
  };
}

/** The code and animation steps share a host. It brings ctx.playGame, ctx.patchling and ctx.circuitKit when it cannot start Chromium, import modules or start a program, as in a page or a downloaded app. */
function runMaker(type, n, inp, ctx) {
  const { job, host } = makerJob(type, n, inp, ctx);
  return make(job, host);
}

/** Circuit, Case and Program: a result that is not finished, not as asked, or not fully checked or compared, is also a warning of the run. */
export function warnUnfinished(out, ctx) {
  const [verdict] = out.report.split("\n");
  if (!verdict.startsWith("finished")) noteChanged(ctx, "not-finished", verdict);
  return out;
}

async function openHost(ctx, step, three, size) {
  if (canPlayInFrame()) return { play: framePlayer({ document, signal: ctx.signal }), close() {} };
  // The driver stays out of the classic browser bundle.
  if (!globalThis.process?.versions?.node) throw new NanoodleError(step + ": this page has no way to run what the model wrote", { code: "missing-tool" });
  return (await import("./game-host.mjs")).openGameHost({ signal: ctx.signal, step, three, size });
}

/**
 * What ctx.image gets for a picture step: its size, how many pictures as `n`, and as `extra` the model knobs, LoRA, seed,
 * AIR and the settings the catalog lists. `source`: the first picture of an edit, which can decide the shape (matchSource).
 */
async function imageRequest(n, ctx, source) {
  const e = { ...imageModelOpts(n.fields.modelOpts), ...loraParams(n) };
  const seed = jsNumber(n.fields.seed);
  if (seed != null) e.seed = seed;
  Object.assign(e, airParams(n));
  const row = catItem(ctx?.catalog, "image", mdl(n));
  let settings = imageSettings(n, row, e);
  if (settings.open) settings = imageSettings(n, row, e, await sourceSize(source, ctx));
  const { size, ...own } = ownSettings(n, ctx, settings);
  return { size, n: picturesAsked(n, row), extra: Object.assign(e, own) };
}

/** The request keys of a Speech or Remix step. */
function soundParams(n, ctx) {
  return ownSettings(n, ctx, audioParams(n, catItem(ctx?.catalog, "audio", mdl(n))));
}

function videoSourceOpts(url) {
  return /^https?:/i.test(url) ? { videoUrl: url } : { videoDataUrl: url };
}

function chatMessages(n, prompt, imgs, clips) {
  const messages = [];
  if ((n.fields.system || "").trim()) messages.push({ role: "system", content: n.fields.system.trim() });
  messages.push(imgs.length || clips.length
    ? {
        role: "user",
        content: [
          { type: "text", text: prompt },
          ...imgs.map((url) => ({ type: "image_url", image_url: { url } })),
          ...clips,
        ],
      }
    : { role: "user", content: prompt });
  return messages;
}

/** Most seconds of mono sound at 24 kHz that ride in one request beside a picture. */
const MAX_TRIM_SECONDS = 60;

/** The first part of a sound, just under the longest that the provider said this model takes. */
async function trimSound(url, cap, trim, ctx) {
  const seconds = Math.min(MAX_TRIM_SECONDS, Math.max(1, cap - 0.1));
  const shown = Math.round(seconds * 10) / 10;
  ctx.progress?.("trimming audio to " + Math.round(seconds) + "s…");
  let out;
  try { out = await trim(url, 0, seconds, 24000); }
  catch (e) {
    // a hosted song's CDN may refuse byte downloads (browser CORS) — surface the model's
    // cap and the way out instead of a bare "Failed to fetch"
    if (/^https?:/i.test(url)) {
      throw new NanoodleError("This avatar model accepts about " + Math.round(seconds) + "s of audio, but the source track can't be downloaded to trim (the provider's audio CDN blocks it). Shorten it at the source — e.g. set the Music node's length to " + Math.round(seconds) + "s or less — or use a Speech node (its audio can be trimmed).", { code: "download", url, cause: e });
    }
    throw e;
  }
  noteChanged(ctx, "audio-trimmed", `only the first ${shown} s of the audio were used: the provider takes at most ${cap} s for this model`
    + (seconds < cap - 0.1 ? `, and about ${MAX_TRIM_SECONDS} s fit into a request` : ""));
  return out;
}

/**
 * S1: shape a video-kind result (string URL, or {url, assets} when the runner
 * asked for companion assets) into the node's output map — primary port plus
 * any role ports the payload's labeled assets earn (matte / cutout / assets).
 */
function videoOut(result) {
  if (typeof result === "string") return { video: result };
  return { video: result.url, ...assetOutputs(result.assets, result.url, "video") };
}

/** The catalog entry of a video step, and its modelOpts with the job that the wires ask for. */
function videoJob(n, inp, ctx) {
  const entry = videoEntry(ctx?.catalog, mdl(n));
  return { entry, saved: videoJobOpts(n.type, entry, modelOpts(n), videoFilled(inp)) };
}

/**
 * The settings of a video request: the step's own, for a host that supplies ctx.video, and in `extra` the same
 * over what is saved. The client copies `extra` into the request as it is.
 */
function videoOpts(n, inp, ctx) {
  const row = catItem(ctx?.catalog, "video", mdl(n)), { entry, saved } = videoJob(n, inp, ctx), job = videoJobRow(n.type, row, saved);
  const kept = jobOptions(row, job, saved);
  const own = ownSettings(n, ctx, videoSettings(withShotSecs(n, entry, saved, inp.multi_prompt), job, kept));
  // An avatar has no ports for the files that can come with a video.
  return { ...own, lora: loraParams(n, row), extra: { ...kept, ...own }, wantAssets: n.type !== "lipsync" };
}

/** The wires that only some models take, as this one takes them. Says what is left out. */
function extraWires(n, inp, ctx) {
  const { entry, saved } = videoJob(n, inp, ctx);
  return videoWires(n.type, entry, saved, inp, { fields: n.fields, note: (message) => noteDropped(ctx, message) });
}

/**
 * Post a video request with its extra wires. All its pictures are made to fit beside its clips and sounds.
 * @param {{ url: string, what: string }} [pictures.image] the picture the step always sends
 */
async function sendVideo(n, inp, ctx, opts, { image, wires = extraWires(n, inp, ctx) } = {}) {
  const none = { url: null, what: "" }, { entry, saved } = videoJob(n, inp, ctx);
  const prompt = shotsForPrompt(n.type, entry, saved, videoFilled(inp)) ? undefined : promptOf(n, inp);
  const stills = wires.filter((wire) => wire.kind === "image"), others = wires.filter((wire) => wire.kind !== "image");
  const pictures = [image ?? none, ...stills.map(({ port, value }) => ({ url: value, what: portName(port) }))];
  const beside = { video: inlineLength(opts.videoDataUrl), audio: 0, text: textLength(prompt) };
  for (const { kind, value } of others) beside[kind] += inlineLength(value);
  return videoOut(await sendPictures(n, pictures, beside, ctx, ([first, ...rest]) => {
    const sent = withVideoWires(entry, opts, [...others, ...stills.map((wire, i) => ({ ...wire, value: rest[i] }))]);
    return ctx.video(mdl(n), prompt, sent, first);
  }));
}

// Article downloads keep same-origin paths to avoid tracking on import. Only
// resolve this narrow set of public samples when a run consumes the input.
function articleMedia(value) {
  return typeof value === "string" && /^examples\/field-notes\/media\/\d{2}-[a-z0-9-]+\.(?:wav|mp3|mp4|jpg|png|webp)$/.test(value)
    ? "https://nanoodle.com/" + value : value;
}

/** An option as the drawing modules spell it. */
const word = (value) => String(value ?? "").trim().toLowerCase();

/** The outputs of a finished 3D job. `returns` and `picture`: what its model gives back (model3d-result.mjs). */
async function model3dFiles(result, ctx, returns, picture) {
  if (typeof result === "string") return { model: result };
  const report = returns?.includes("json");
  const { url, assets, text } = await withKinds(result, async (link, opts) => ctx.fileKind?.(link, { json: !returns || report, ...opts }));
  const out = { ...(url ? { model: url } : {}), ...assetOutputs(assets, url, "model3d", { picture, report }), ...(text ? { text } : {}) };
  if (Object.keys(out).every((port) => port === "assets")) {
    noteChanged(ctx, "output-missing", "the job returned no 3D model. The assets output lists what it did return");
  }
  return out;
}

async function motionFilm(n, inp, ctx) {
  const { drawMotion } = await headless(() => import("./motion-film.mjs"));
  return { video: await drawMotion(n.type, n.fields, inp, { ...mediaOpts(ctx), onProgress: ctx?.progress }) };
}

const STEPS = {
  "slice-3d": slice3d,
  "sprite-stack-render": renderSpriteStack,
  async text(n) { return { text: n.fields.text || "" }; },

  // An empty optional upload yields "", which consumers drop (collectPorts).
  async upload(n, inp, ctx) {
    const recipe = textureRecipe(n.fields.image);
    if (!recipe) return { image: articleMedia(inputMedia("upload", n.fields)) };
    const { drawTexture } = await headless(() => import("./page-drawing.mjs"));
    return { image: await drawTexture(recipe, { signal: ctx?.signal, drawings: ctx?.drawings }) };
  },
  async aupload(n) { return { audio: articleMedia(inputMedia("aupload", n.fields)) }; },
  async vupload(n) { return { video: articleMedia(inputMedia("vupload", n.fields)) }; },
  async mupload(n) { return { model: meshSource(n.fields) }; },
  async dupload(n) {
    const document = String(n.fields.document ?? "").trim(), text = documentText(document);
    return text === undefined ? { document } : { document, text }; // a PDF has no text
  },

  async choice(n) { return { text: chosenOption(n.fields) }; },

  async join(n, inp) {
    const sep = (n.fields.sep != null ? n.fields.sep : " ").replace(/\\n/g, "\n");
    return { text: [inp.a, inp.b].filter((v) => v != null && v !== "").join(sep) };
  },

  async split(n, inp) { return splitText(n.fields, inp.text); },

  async compare(n, inp) { return compareText(n.fields, inp.text); },

  // ---- local media (pure-JS first like the browser; ffmpeg soft fallback) ----

  async resize(n, inp, ctx) {
    const { mode, width, height, focusX, focusY } = n.fields;
    return { image: await resizeCropImage(inp.image, mode || "fit", width, height, { ...mediaOpts(ctx), focusX, focusY }) };
  },

  async vframes(n, inp, ctx) {
    const media = mediaOpts(ctx);
    return extractVideoFrames(inp.video, {
      count: n.fields.frames,
      gap: n.fields.gap,
      dir: n.fields.dir || "end",
      stride: n.fields.stride,
      startSec: n.fields.startSec,
      endSec: n.fields.endSec,
      ...media,
      onProgress: ctx && ctx.progress,
    });
  },

  async composite(n, inp, ctx) {
    // Keep port numbers through empty optional inputs and whole picture lists.
    const entries = Object.keys(inp).filter(port => EDIT_IMG_RE.test(port))
      .flatMap(port => [inp[port]].flat().filter(Boolean).map(url => ({ url, slot: portIdx(port) || 1 })))
      .sort((a, b) => a.slot - b.slot);
    const media = mediaOpts(ctx);
    return {
      image: await compositeImages(entries.map(e => e.url), {
        ...n.fields, gap: jsNumber(n.fields.gap) ?? 0, slots: entries.map(e => e.slot),
      }, media),
    };
  },

  async mask(n, inp, ctx) {
    const { from, level, grow, invert } = n.fields;
    const options = { from, level: jsNumber(level) ?? 50, grow: jsNumber(grow) ?? 0, invert: /^(true|1)$/i.test(String(invert)) };
    return { image: await maskImage(inp.image, options, mediaOpts(ctx)) };
  },

  async render3d(n, inp, ctx) {
    const { render3dMedia } = await headless(() => import("./render3d.mjs"));
    const media = mediaOpts(ctx);
    return render3dMedia(inp.model, n.fields || {}, { ...media, onProgress: ctx && ctx.progress });
  },

  async lettering(n, inp, ctx) {
    const { drawLettering } = await headless(() => import("./page-drawing.mjs"));
    const { text, font, finish, x, y, color, backing, backgroundColor, shape } = n.fields, { material, background } = inp;
    const settings = { text, font: word(font), finish: word(finish), x, y, color, backing: word(backing), backgroundColor, shape: word(shape) };
    return { image: await drawLettering(settings, { material, background }, mediaOpts(ctx)) };
  },

  async vlettering(n, inp, ctx) {
    const { drawFilm } = await headless(() => import("./vlettering.mjs"));
    return { video: await drawFilm(n.fields, inp, { ...mediaOpts(ctx), onProgress: ctx?.progress }) };
  },

  particles: motionFilm,
  animate2d: motionFilm,
  transitionimage: motionFilm,

  async qr(n, inp, ctx) {
    const { text, look, codeTexture, codeColor, backTexture, backColor, place, seed } = n.fields, { image, material, background } = inp;
    const media = mediaOpts(ctx), own = ownSides(n.fields, (port) => inp[port]);
    if (word(look) === "plain" && !own) return { image: await plainQr(text, image, word(place), media) };
    const { drawQr } = await headless(() => import("./page-drawing.mjs"));
    const settings = { text, look: word(look), codeTexture, codeColor, backTexture, backColor, place: word(place), seed };
    try {
      const { picture, note } = await drawQr(settings, { picture: image, material, background }, media);
      if (note) noteChanged(ctx, "qr-colors", note);
      return { image: picture };
    } catch (e) { throw e.code === "missing-tool" && !own ? orPlain(e) : e; }
  },

  async combine(n, inp, ctx) {
    const clips = wiredClips(inp);
    const media = mediaOpts(ctx);
    return { video: await concatVideos(clips, dropsSeam(n.fields.dedup), { ...media, onProgress: ctx && ctx.progress }) };
  },

  async soundtrack(n, inp, ctx) {
    const { loop, keepSound, videoVolume, audioVolume } = n.fields;
    const on = (value) => /^(true|1)$/i.test(String(value));
    const volumes = on(keepSound) ? { video: loudness(videoVolume), audio: loudness(audioVolume) } : null;
    const media = mediaOpts(ctx);
    return { video: await muxSoundtrack(inp.video, inp.audio, on(loop), { ...media, volumes, onProgress: ctx && ctx.progress }) };
  },

  async mixaudio(n, inp, ctx) {
    const sounds = soundPorts(Object.keys(inp)).flatMap((port) => {
      const nth = port.slice("audio".length), volume = loudness(n.fields["volume" + nth]), start = startOf(n.fields["start" + nth]);
      return [inp[port]].flat().filter(Boolean).map((url) => ({ url, volume, start }));
    });
    return { audio: await mixSounds(sounds, n.fields.mode === "sequence", { ...mediaOpts(ctx), onProgress: ctx && ctx.progress }) };
  },

  async depthshift(n, inp, ctx) {
    const media = mediaOpts(ctx);
    const { frames, fps, shiftX, shiftY } = n.fields;
    const video = await depthShiftVideo(inp.image, inp.depth, { frames, fps, shiftX, shiftY },
      { ...media, onProgress: ctx && ctx.progress });
    return { video };
  },

  async trim(n, inp, ctx) {
    return { audio: await trimAudioToWav(inp.audio, n.fields.start, n.fields.length, ctx?.sound, cutOpts(ctx)) };
  },

  async trimvideo(n, inp, ctx) {
    const { start, length, size } = n.fields;
    return { video: await trimVideo(inp.video, { start, length, size }, { ...mediaOpts(ctx), onProgress: ctx && ctx.progress }) };
  },

  async transitionvideo(n, inp, ctx) {
    return { video: await transitionVideo(inp.video, inp.video2, n.fields, { ...mediaOpts(ctx), onProgress: ctx?.progress }) };
  },

  async overlayvideo(n, inp, ctx) {
    return { video: await overlayVideo(inp.video, inp.top, n.fields, { ...mediaOpts(ctx), onProgress: ctx && ctx.progress }) };
  },

  async extractaudio(n, inp, ctx) {
    return { audio: await extractAudioToWav(inp.video, n.fields.start, n.fields.length, ctx?.sound, cutOpts(ctx)) };
  },

  async llm(n, inp, ctx) {
    const { prompt, file } = inp.document ? withDocument(promptOf(n, inp), inp.document) : { prompt: promptOf(n, inp) };
    const pictures = collectPorts(inp, IMG_PORT_RE).map((url) => ({ url, what: "wired image" }));
    const clips = [];
    if (inp.audio) clips.push(await audioInputPart(inp.audio, ctx));
    if (inp.video) clips.push(await videoInputPart(inp.video, ctx));
    const opts = { ...chatOpts(n, ctx), ...ownSettings(n, ctx, chatSettings(n, catItem(ctx.catalog, "chat", mdl(n)))) };
    const beside = { text: textLength(prompt) + textLength(n.fields.system), audio: 0, video: 0, file: file ? file.file.file_data.length : 0 };
    for (const { input_audio: sound, video_url: clip } of clips) {
      if (sound) beside.audio += sound.data.length;
      else beside.video += inlineLength(clip.url);
    }
    let thinking;
    if (opts.showThinking) opts.onThinking = (text) => { thinking = text; };
    if (file) clips.push(file);
    const text = await sendPictures(n, pictures, beside, ctx, (imgs) => {
      const messages = chatMessages(n, prompt, imgs, clips);
      if (inp.document) checkDocumentFits(messages);
      return ctx.chat(messages, mdl(n), opts);
    }, inp.document ? documentTooMuch : undefined);
    return thinking ? { text, thinking } : { text };
  },

  ...Object.fromEntries(GAME_NETWORK_STEPS.map(type => [type, n => gameNetwork(type, n.fields)])),

  /** A model builds a browser game, the host plays it, and the model repairs its page. With a game wired in, the prompt is a change to make to it. */
  game: (n, inp, ctx) => runMaker("game", n, inp, ctx),

  /** A model draws a picture or an animated sprite sheet as code, sees it, and improves it. */
  draw2d: (n, inp, ctx) => runMaker("draw2d", n, inp, ctx),

  /** One Patchling edit directs a 19-joint fit on a standing character. */
  skeleton: (n, inp, ctx) => runMaker("skeleton", n, inp, ctx),
  localskeleton: (n, inp, ctx) => runMaker("localskeleton", n, inp, ctx),
  /** Local neural motion generation needs just the saved character. */
  moveset: (n, inp, ctx) => runMaker("moveset", n, inp, ctx),
  /** A model builds an animated 3D model as code, or adds to a wired one, sees it, and improves it. */
  build3d: (n, inp, ctx) => runMaker("build3d", n, inp, ctx),
  trainnet: (n, inp, ctx) => runMaker("trainnet", n, inp, ctx),
  /** A model edits keyframes for a GLB. Chromium checks the exported clip. */
  artdirector: (n, inp, ctx) => runMaker("artdirector", n, inp, ctx),
  spellforge: (n, inp, ctx) => runMaker("spellforge", n, inp, ctx),
  livingworlds: (n, inp, ctx) => runMaker("livingworlds", n, inp, ctx),
  facerig: (n, inp, ctx) => runMaker("facerig", n, inp, ctx),
  lipsync3d: (n, inp, ctx) => runMaker("lipsync3d", n, inp, ctx),
  animated: (n, inp, ctx) => runMaker("animated", n, inp, ctx),
  circuit: async (n, inp, ctx) => warnUnfinished(await runMaker("circuit", n, inp, ctx), ctx),
  case: async (n, inp, ctx) => warnUnfinished(await runMaker("case", n, inp, ctx), ctx),
  program: async (n, inp, ctx) => warnUnfinished(await runMaker("program", n, inp, ctx), ctx),

  async motiondirector(n, inp, ctx) {
    const { prompt, plan, target } = n.fields;
    return { text: await runDirector({ target, prompt: inp.prompt ?? prompt, plan: inp.plan ?? plan, model: mdl(n) }, { chat: ctx.chat, patchling: loadPatchling(ctx), signal: ctx.signal }) };
  },

  async vision(n, inp, ctx) {
    const q = String(n.fields.q ?? "").trim() || "Describe this image.";
    const text = await sendPictures(n, [{ url: inp.image, what: "image" }], { text: textLength(q) }, ctx, ([url]) => ctx.chat([{
      role: "user",
      content: [{ type: "text", text: q }, { type: "image_url", image_url: { url } }],
    }], mdl(n), {}));
    return { text };
  },

  // ⚖️ Decide: one typed question to a NanoGPT decision model (twin of the editor/play node).
  // A closed yes/no gate throws a NanoodleError with code "decide-gate" — downstream skips, unbilled.
  async decide(n, inp, ctx) {
    const model = mdl(n);
    const lim = decideLimits(ctx.catalog, model);
    const fit = (u, maxDim, budget) => fitImageJpeg(u, maxDim, budget, mediaOpts(ctx));
    return decideRun(n.fields || {}, model, inp.text, collectPorts(inp, IMG_PORT_RE), lim, (body) => ctx.decide(body), fit,
      { stopOnFailure: ctx.paysPerCall === true });
  },

  async image(n, inp, ctx) {
    const urls = await ctx.image({ prompt: promptOf(n, inp), model: mdl(n), ...await imageRequest(n, ctx), multi: true });
    const sel = Math.min(Math.max(0, wholeNumber(n.fields.sel, 0)), urls.length - 1);
    return { image: urls[sel], images: urls };
  },

  async edit(n, inp, ctx) {
    let imgs = collectPorts(takesList(n, "image", ctx.catalog) ? inp : firstOfEach(inp), EDIT_IMG_RE);
    // cap to the model's max_input_images (item present but silent → 1; absent → no cap):
    // a baked graph can carry more refs than a later-swapped model composites
    const m = catItem(ctx.catalog, "image", mdl(n));
    if (m) {
      const mi = m.supported_parameters && m.supported_parameters.max_input_images;
      const cap = mi > 0 ? mi : 1;
      if (imgs.length > cap) {
        noteDropped(ctx, `dropped ${imgs.length - cap} image(s) over this model's limit of ${cap}`);
        imgs = imgs.slice(0, cap);
      }
    }
    const prompt = imagePrompt(n, inp, ctx), request = await imageRequest(n, ctx, imgs[0]);
    return multiOut(await sendPictures(n, imgs.map((url) => ({ url, what: "source image" })), { text: textLength(prompt) }, ctx, (urls) => {
      const src = urls.length > 1 ? urls : urls[0]; // array → multi-image composite; string → single edit
      return ctx.image({ prompt, model: mdl(n), imageDataUrl: src, ...request, multi: true, items: true });
    }), n.fields);
  },

  async inpaint(n, inp, ctx) {
    const original = inp.image ?? n.fields.image;
    const [{ url: source }] = await modelPictures(n, [{ url: original, what: "source image" }], ctx);
    const rawMask = inp.mask != null ? inp.mask : n.fields.mask;
    const prompt = imagePrompt(n, inp, ctx), request = await imageRequest(n, ctx, original);
    // Match play.html maskToSource: composite mask onto black at the source's pixel size.
    // ctx.maskToSource lets a browser host inject its canvas compositor (handles JPEG/WebP
    // sources the pure-PNG path can't, where ffmpeg isn't an option).
    const maskFor = async (picture) => {
      const mask = await (ctx.maskToSource || maskToSource)(rawMask, picture, mediaOpts(ctx));
      return ownMask(mdl(n))?.black ? turnedMask(mask, mediaOpts(ctx)) : mask;
    };
    const mask = await maskFor(source);
    const paint = (image, over) => ctx.image({ prompt, model: mdl(n), imageDataUrl: image, maskDataUrl: over, ...request, multi: true, items: true });
    if (source === original) return multiOut(await paint(source, mask), n.fields);
    // A copy that was drawn for the model can take more room than the file it was drawn from: a small AVIF is a large PNG.
    const drawn = await pictureSize(source);
    return multiOut(await sendPictures(n, [{ url: source, what: "source image" }], { image: inlineLength(mask), text: textLength(prompt) }, ctx, async ([image]) => {
      const sent = image === source ? drawn : await pictureSize(image);
      return paint(image, sent?.w === drawn?.w && sent?.h === drawn?.h ? mask : await maskFor(image));
    }), n.fields);
  },

  async tvideo(n, inp, ctx) {
    return sendVideo(n, inp, ctx, videoOpts(n, inp, ctx));
  },

  async ivideo(n, inp, ctx) {
    return sendVideo(n, inp, ctx, videoOpts(n, inp, ctx), { image: { url: inp.image, what: "source image" } });
  },

  async vedit(n, inp, ctx) {
    const opts = { ...videoOpts(n, inp, ctx), ...videoSourceOpts(inp.video) }, { extra } = opts;
    const item = catItem(ctx && ctx.catalog, "video", n.fields.model);
    const sp = item?.supported_parameters || {};
    if (inp.background) extra.background_image = inp.background;
    else if (item && !(sp.parameters || sp).background_image) delete extra.background_image;
    // A model the catalog KNOWS lacks the keyframes param never receives a
    // stored modelOpts copy from an earlier keyframes model. Catalog miss:
    // unknowable, the blob rides as authored.
    if (catItem(ctx && ctx.catalog, "video", n.fields.model) && !vEditTakesKeyframes(ctx && ctx.catalog, n.fields.model)) delete extra.keyframes;
    // checkRequirements refuses a picture that the model does not take.
    return sendVideo(n, inp, ctx, opts, inp.image ? { image: { url: inp.image, what: "character image" } } : {});
  },

  async lipsync(n, inp, ctx) {
    // Portrait required only for image_to_video avatars. Preset-only talking avatars (audio→video,
    // catalog image_to_video false — e.g. HeyGen Avatar V) run from the preset + audio alone.
    // Catalog miss / no catalog keeps the requirement. Twin of play's built-in lipsync runner (nanoodle #733).
    const needsPortrait = avatarNeedsPortrait(ctx && ctx.catalog, n.fields.model);
    const prompt = promptOf(n, inp);
    // Avatar models cap audio length (LongCat = 30s) and the cap isn't reliably in the catalog,
    // so submit the audio as-is first (a remote song rides full-length as a url). If the model
    // REJECTS the submit (HTTP error — not yet charged) and names its real cap, trim to fit
    // (mono WAV) and retry ONCE. NEVER auto-retry after a post-submit job failure ("video failed:
    // …"): that path already reserved credits, and a second submit would double-charge.
    // ctx.trimAudio lets a browser host inject its Web Audio trimmer so the retry bytes match
    // its built-in runner exactly; default is the local-media trimmer (pure-JS WAV, ffmpeg).
    const trim = ctx.trimAudio || ((url, start, len, rate) => trimAudioToWav(url, start, len, rate, mediaOpts(ctx)));
    if (inp.image && !needsPortrait) noteDropped(ctx, "wired image ignored — this model doesn't take one");
    // Inline sound and picture share one request. The picture gives way; the sound is never cut to
    // make it fit, because the video would end in the middle of a sentence and be paid for.
    const picture = needsPortrait ? inp.image : null;
    const own = videoOpts(n, inp, ctx), wires = extraWires(n, inp, ctx), { entry } = videoJob(n, inp, ctx);
    // Two people: each voice goes out under its own name, and neither is cut.
    if (wires.length) return sendVideo(n, inp, ctx, own, { image: { url: picture, what: "portrait image" }, wires });
    let portrait; // as it went out last
    const post = (sound) => ctx.video(mdl(n), prompt, soundJobOpts(entry, { [soundKey(sound)]: sound, ...own }), portrait);
    const submit = (sound, refused) => sendPictures(n, [{ url: picture, what: "portrait image" }], { audio: inlineLength(sound), text: textLength(prompt) }, ctx, ([image]) => {
      portrait = image;
      return post(sound);
    }, refused);
    try {
      return { video: await submit(inp.audio, (cause) => soundTooLong(picture, mediaOpts(ctx), cause)) };
    } catch (e) {
      if (!submitRefused(e)) throw e; // it may have been accepted, or paid for: no second job
      const msg = e.message || "";
      const cap = AUDIO_CAP_RE.exec(msg);
      if (cap && AUDIO_DURATION_RE.test(msg)) {
        const sound = await trimSound(inp.audio, parseFloat(cap[1]), trim, ctx); // the model told us its real cap
        // The same picture again, unless this sound leaves less room for it than the first did.
        if (inlineLength(portrait) + inlineLength(sound) <= INLINE_IMAGE_BUDGET) return { video: await post(sound) };
        return { video: await submit(sound, () => e) };
      }
      if (TWO_VOICES_RE.test(msg)) {
        throw new NanoodleError("This avatar model needs two separate audio tracks. Wire the second one into the audio2 port (right voice), or pick a single-speaker avatar model.", { code: "unsupported-model-input" });
      }
      throw e;
    }
  },

  async music(n, inp, ctx) {
    const text = promptOf(n, inp), row = catItem(ctx?.catalog, "audio", mdl(n));
    return { audio: await ctx.audio(mdl(n), text, ownSettings(n, ctx, withMusicFiles(inp, audioParams(n, row), row))) };
  },

  async tts(n, inp, ctx) {
    const override = speechOverride(n), text = override ?? promptOf(n, inp);
    const held = catItem(ctx.catalog, "audio", mdl(n));
    const row = !held && ctx.findRow && (text.length > SHORTEST_SPEECH || needsSpeechOptions(n)) ? await ctx.findRow() : held;
    if (row && !held) checkSpeechInstructions(n.fields, row);
    const catalog = { audio: row ? [row] : [] };
    const params = await withVoiceSample(n, inp.audio, ownSettings(n, ctx, audioParams(n, row)), {
      ...mediaOpts(ctx), catalog, trim: ctx.trimAudio,
      onCut: () => noteChanged(ctx, "audio-trimmed", "only the first 30 s of the voice sample were used: that is enough to copy a voice"),
    });
    if (override) delete params.input; // otherwise the full override replaces every part
    const speak = (part, hooks) => ctx.audio(mdl(n), part, params, hooks);
    const texts = textsToSpeak(n, text, { catalog, learned: ctx.promptCaps }, override);
    if (texts && texts.length < 2) return { audio: await speak(texts[0] ?? text) };
    return { audio: await speakInParts(texts, {
      name: [mdl(n), params], row, speak, run: ctx.inParts, signal: ctx.signal,
      open: ctx.openFile ?? ((link) => ctx.fetchMedia(link).catch(() => null)),
      progress: (message) => ctx.progress?.(message), note: (message) => noteChanged(ctx, "text-cut", message),
    }) };
  },

  async remix(n, inp, ctx) {
    const text = promptOf(n, inp);
    const params = soundParams(n, ctx);
    delete params.audio;
    Object.assign(params, remixTrack(n, inp.audio, catItem(ctx?.catalog, "audio", mdl(n))));
    return { audio: await ctx.audio(mdl(n), text, params) };
  },

  async transcribe(n, inp, ctx) {
    const { url, language, output } = n.fields;
    const id = mdl(n), model = catItem(ctx?.catalog, "audio", id);
    const answer = await ctx.transcribe(id, transcriptSource(inp.audio, url), transcriptLanguage(id, language),
      { fields: transcriptFields(output, model, id), link: id !== QWEN_ASR && model?.supported_parameters?.supports_remote_url !== false });
    const { text, missing } = transcriptText(answer, output);
    if (missing) noteChanged(ctx, "output-missing", `the model sent no ${missing}, so this is the plain text`);
    return { text };
  },

  // 🎧 Clean voice: hosted audio or video → voice-only audio. data:/blob: refused before any request.
  async cleanvoice(n, inp, ctx) {
    const model = String((n.fields && n.fields.model) || "").trim() || CLEANVOICE_DEFAULT_MODEL;
    return cleanVoiceRun(model, inp, n.fields, (m, extra) => ctx.audio(m, "", extra));
  },

  async splitsong(n, inp, ctx) {
    return splitSong(inp.audio, (extra) => ctx.audioFiles(mdl(n) || SONG_SPLITTER, "", extra), mediaOpts(ctx));
  },

  async videosound(n, inp, ctx) {
    return videoSound(inp.video, (extra) => ctx.audio(mdl(n) || VIDEO_SOUND_MODEL, String(promptOf(n, inp)).trim(), extra),
      { ...mediaOpts(ctx), open: ctx.openFile, note: (message) => noteChanged(ctx, "output-missing", message) });
  },

  // 🧊 3D model: image and/or text → model asset via the video submit/poll API.
  // Mesh-processing models (e.g. Hyper3D Rigging) instead take an existing
  // model on the `model` wire and receive it as the `model_url` parameter.
  async model3d(n, inp, ctx) {
    const model = String((n.fields && n.fields.model) || "").trim() || MODEL3D_IMAGE_DEFAULT;
    const catalog = ctx?.catalog;
    const mods = model3dInputMods(catalog, model);
    const { returns, picture } = model3dReturns(catalog, model), job = { mediaKind: "model3d", wantAssets: true, returns };
    if (ctx?.resume) return model3dFiles(await ctx.video(model, "", { ...job, resume: ctx.resume }, null), ctx, returns, picture);
    const prompt = promptOf(n, inp);
    const mesh = meshFor(model, inp.model || "");
    if (prompt && !mods.text && ctx && ctx.progress) {
      ctx.progress("This model takes an image only — the prompt stays, but this run ignores it.");
    }
    if (inp.image && !mods.image) noteDropped(ctx, "This model takes a 3D file only — the image wire stays, but this run ignores it.");
    // The pictures at each port. A blank wire counts as none, and one from `images` can bring several.
    const wired = new Map(Object.entries({ image: n.fields.image, ...inp }).filter(([port]) => EDIT_IMG_RE.test(port))
      .map(([port, value]) => [portIdx(port), [value].flat().filter(filledText)]).filter(([, list]) => list.length));
    const plan = planPictures({ catalog, model, counts: new Map([...wired].map(([port, list]) => [port, list.length])), mesh: !!mesh, reference: !!inp.reference });
    if (plan.left) noteDropped(ctx, `dropped ${plan.left} reference image(s) over this model's limit of ${plan.views.length}`);
    const { settings, idle } = settingsInUse(modelOpts(n), { catalog, model, mesh: !!mesh });
    for (const entry of idle) noteChanged(ctx, "setting-dropped", notSentMessage(entry, model));
    if (mesh) settings.model_url = mesh; // the wire wins over a static modelOpts copy
    const readers = ctx?.meshReaders ?? [], unopened = unopenedMesh(settings, model, readers), glb = glbSetting(settings, catalog, model, readers);
    if (unopened) noteChanged(ctx, "file-not-opened", unopened);
    if (glb) {
      const chosen = settings[glb.key] != null && !Array.isArray(glb.was);
      settings[glb.key] = glb.value;
      if (chosen) noteChanged(ctx, "setting-dropped", notSentMessage({ field: glb.key, value: glb.was, used: glb.value, opens: glb.opens }, model));
    }
    checkJsonSettings(placePictures(settings, plan, () => null, null), catalog, model);
    // The wired pictures go out in this order: the single one or the views, then the reference.
    const sent = [...(plan.image == null ? [] : [{ port: plan.image, nth: 0 }]), ...plan.views];
    const pictures = sent.map(({ port, nth }) => ({ url: wired.get(port)[nth], what: plan.views.length ? "view image" : "source image" }));
    if (plan.reference) pictures.push({ url: inp.reference, what: "reference image" });
    const result = await sendPictures(n, pictures, { model: inlineLength(mesh), text: textLength(prompt) }, ctx, (urls) => ctx.video(model, mods.text ? prompt : "", {
      ...job,
      extra: placePictures(settings, plan, (picture) => urls[sent.indexOf(picture)], urls[sent.length]),
    }, plan.image == null ? null : urls[0]));
    return model3dFiles(result, ctx, returns, picture);
  },

  // 🔌 Custom endpoint: POST to the graph's own URL. ctx.fetch so tests can point it at a mock.
  async endpoint(n, inp, ctx) {
    return runEndpoint(n, inp, ctx ?? {});
  },
};

/**
 * Per-node executors. Each: async run(node, inp, ctx) → out map keyed by output port name.
 * `node.fields` already carries wired field overrides + user inputs + settings.
 * ctx = { chat, image, video, audio, transcribe, progress } (cost/poll wired by the engine).
 * Every runner checks its requirements first, so callers that drive one directly are covered too.
 */
export const RUNNERS = Object.fromEntries(Object.entries(STEPS).map(([type, run]) => [type, async (n, inp = {}, ctx) => {
  // A browser host can supply settings on input wires without running the graph scheduler.
  if (DESIGN_STEPS.includes(type) || GAME_NETWORK_STEPS.includes(type)) {
    const fields = { ...n.fields };
    for (const { f } of SETTING_SPECS[type]) if (f !== "target" && inp[f] != null) fields[f] = inp[f];
    if (type === "artdirector" && inp.prompt != null) fields.prompt = inp.prompt;
    // Network steps have settings only. Never coerce an incoming object to
    // a string in deliveredPorts before the settings validator can reject it.
    if (GAME_NETWORK_STEPS.includes(type)) inp = {};
    n = { ...n, fields };
  }
  // A job that is only picked up was checked when it was sent, and a page that was opened again has no more than its id.
  if (type === "model3d" && ctx?.resume) return run(n, inp, ctx);
  const hosted = ctx?.hostMedia ? new Set() : null;
  // Direct callers can give a prompt separately from the fields. Validate the text that promptOf sends.
  if (inp.prompt != null && (type === "tvideo" || type === "ivideo") && mdl(n) === PIXVERSE_V7) {
    n = { ...n, fields: { ...n.fields, prompt: inp.prompt } };
  }
  const link = (port) => n.fields?.model === MAGIXX ? magixxLink(inp[port]) : linkKind(inp[port]);
  checkRequirements(type, n, { ports: deliveredPorts(inp), hostPort: hosted && ((port) => hosted.add(port)), lists: deliveredLists(inp), link, meshes: ctx?.heldMeshes, catalog: ctx?.catalog, promptCaps: ctx?.promptCaps, textWired: ctx?.textWired, taken: ctx?.taken, sources: ctx?.sources });
  if (hosted?.size) {
    // Other consumers and the result keep the original media. A link may be valid for this one call only.
    inp = { ...inp };
    for (const port of hosted) {
      throwIfAborted(ctx.signal);
      const value = await ctx.hostMedia({ nodeId: n.id, type, port, value: inp[port], signal: ctx.signal });
      throwIfAborted(ctx.signal);
      const link = new URL(checkedLink(typeof value === "string" ? value : ""));
      if (link.username || link.password) throw new NanoodleError("Use a public HTTPS link without credentials.", { code: "invalid-input" });
      inp[port] = link.href;
    }
  }
  if (NODE_TYPES[type].network || type === "endpoint") {
    await checkSoundLength(n, inp, ctx?.catalog, mediaOpts(ctx));
    return run(n, await withFittedSounds(n, inp, ctx, (message) => noteChanged(ctx, "sound-reduced", message)), ctx);
  }
  try {
    if (browserLocal(type, n.fields)) {
      const { runLocal } = await import("./browser-local.mjs");
      return await runLocal(n, inp, ctx);
    }
    return await run(n, inp, ctx);
  } catch (e) {
    // The media readers throw plain errors about files they cannot read.
    if (ctx?.signal?.aborted || (e instanceof NanoodleError && typeof e.code === "string")) throw e;
    throw new NanoodleError(e?.message ?? String(e), { code: "media-failed", cause: e });
  }
}]));

/**
 * Does this video-edit model take keyframes? True when its catalog entry
 * declares a `keyframes` array param (LTX-2.5 Shot Edit — the param is REQUIRED there:
 * 1–10 {time, image_url} objects, one per edited frame). Catalog miss → true (a
 * saved list was authored deliberately).
 */
export function vEditTakesKeyframes(catalog, model) {
  const m = catItem(catalog, "video", model);
  if (!m) return true;
  const sp = m.supported_parameters || {};
  const pp = sp.parameters || sp;
  const kf = pp.keyframes;
  return !!(kf && kf.type === "array");
}
