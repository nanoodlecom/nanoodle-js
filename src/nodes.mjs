import { slice3d, renderSpriteStack } from "./sprite-stack.mjs";
import { imageModelOpts } from "./image-options.mjs";
import { isUnset } from "./unset.mjs";
import { NanoodleError } from "./errors.mjs";
import { airParams } from "./air.mjs";
import { audioParams, extraParams, filledText, speechLanguage } from "./audio-params.mjs";
import { catItem, chatModelCan, frameRateKey, listsAspectRatio, modelId as mdl, pricingAdvertisesRefs, model3dInputMods, MODEL3D_IMAGE_DEFAULT, vEditTakesImage } from "./catalog.mjs";
import { loraParams } from "./lora.mjs";
import { ASPECT_RATIO_MODELS, AUDIO_URL_MODELS, CRAFT_EFFORT, CRAFT_ROUNDS, GAME_BUILDERS, GAME_ROUNDS, ruleFor } from "./model-rules.mjs";
import { NODE_TYPES, IMG_PORT_RE, EDIT_IMG_RE, MESH_PORT_RE, REF_PORT_RE, CLIP_PORT_RE, VID_PORT_RE } from "./graph.mjs";
import { avatarNeedsPortrait, checkRequirements, decideLimits, deliveredPorts, soundTooLong } from "./requirements.mjs";
import { choiceOptions, jsNumber, wholeNumber } from "./values.mjs";
import { bytesToDataUrl, dataUrlBytes, isDataUrl, MEDIA_INLINE_MAX } from "./media.mjs";
import {
  resizeCropImage, trimAudioToWav, extractAudioToWav,
  extractVideoFrames, concatVideos, muxSoundtrack, maskToSource, fitImageInline, fitImageJpeg, INLINE_IMAGE_BUDGET,
  compositeImages, depthShiftVideo, videoStills,
} from "./local-media.mjs";
import { dropsSeam } from "./video-ops.mjs";
import { assetOutputs } from "./job-status.mjs";
import { decideRun } from "./decide.mjs";
import { cleanVoiceRun, CLEANVOICE_DEFAULT_MODEL } from "./cleanvoice.mjs";
import { runEndpoint } from "./endpoint.mjs";
import { framePlayer } from "./game-frame.mjs";
import { buildGame, GAME_ROUNDS_MAX, gameFinished, gameReport } from "./game.mjs";
import { gamePage, modelNames, unpackGame, videoNames } from "./game-kit.mjs";
import { browserStills } from "./browser-media.mjs";
import { craft, craftFinished, craftReport, CRAFT_ROUNDS_MAX } from "./craft.mjs";
import { craftPage } from "./craft-kit.mjs";
import { readNote, writeNote } from "./png-note.mjs";
import { unpackGlb } from "./gltf-scene.mjs";

export { IMG_INPUT_ROLES } from "./model-rules.mjs";
export { loraParams } from "./lora.mjs";
export { vEditTakesImage } from "./catalog.mjs";

/**
 * Did the provider turn the request down before taking it on? Only then may it be sent again.
 * A gateway's 5xx, a lost connection, a timeout, a redirect, a job id or a payment leave that open,
 * whatever they say, and a refusal with a price was billed.
 */
function submitRefused(e) {
  if (!e || e.runId != null || e.paymentId != null || e.redirected || e.costUsd > 0) return false;
  return [400, 413, 415, 422].includes(e.status);
}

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

function portIdx(name) {
  const m = /(\d+)$/.exec(name);
  return m ? +m[1] : 1;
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

const filesTooLarge = (cause) => new NanoodleError("the files of this step are too large to send in one request (~4 MB limit) — "
  + "use fewer, smaller or shorter ones, or hosted links", { code: "body-too-large", ...(cause ? { cause } : {}) });

/**
 * Send a request with pictures in it. They go out as they are when everything fits. Otherwise the originals are
 * made to fit into the room that the rest of the request leaves, each into the same share of it.
 * @param {{ url: string|null, what: string }[]} pictures
 * @param {number} other characters of the sound, clips and long texts beside them, which are never made smaller
 * @param {(urls: string[]) => Promise} send posts the request
 * @param {(cause?: Error) => Promise<Error>} [refused] the error when it cannot be made to fit
 */
async function sendPictures(pictures, other, ctx, send, refused) {
  const inline = pictures.some((p) => inlineLength(p.url) > 0);
  const share = equalShare(pictures.map((p) => inlineLength(p.url)), INLINE_IMAGE_BUDGET - other);
  const fit = (budget) => Promise.all(pictures.map((p) => fitImage(p.url, ctx, p.what, budget)));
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
  if (share < MIN_PICTURE) throw (await refused?.(cause)) ?? (inline ? filesTooLarge(cause) : cause);
  let urls;
  try { urls = await fit(Math.min(share, INLINE_IMAGE_BUDGET)); }
  catch (e) {
    if (e?.code !== "body-too-large" || share >= INLINE_IMAGE_BUDGET) throw e;
    // One that could not be redrawn at all has a cause, and says so itself.
    throw (await refused?.(e)) ?? (e.cause ? e : filesTooLarge(e));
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
 * edit/inpaint surface EVERY image a model returns. `image` stays the first — the
 * long-standing single-output contract, unchanged for existing graphs — `images`
 * carries them all in response order (mirroring the image node's variations
 * output), and when response items carry layer metadata (layer-decomposition
 * models), `layers` carries it aligned by index with `images`. Fixed-batch
 * models (midjourney fixed_image_count: 4) surface their variants the same way;
 * nothing a model returns is dropped silently anymore.
 */
function multiOut(res) {
  if (typeof res === "string") return { image: res, images: [res] }; // a host-injected ctx.image that ignores multi/items → already one url
  const urls = Array.isArray(res) ? res : res.urls; // …or one that honors multi but not `items` → bare urls
  const out = { image: urls[0], images: urls };
  if (!Array.isArray(res) && res.layers) out.layers = res.layers;
  return out;
}

function promptOf(n, inp) {
  return String(inp.prompt ?? n.fields.prompt ?? "").trim();
}

/**
 * Wired audio data: URL → OpenAI-style inline input_audio part (base64 body, no data: prefix).
 * Callers must inline https URLs first (ctx.fetchMedia) — the spec mandates base64 bytes, and
 * shipping a raw URL string as "base64 data" makes a paid call with garbage audio.
 */
function audioInputPart(url) {
  if (typeof url !== "string" || !url) return null;
  if (!isDataUrl(url)) {
    throw new NanoodleError("audio input must be a data: URL — download the clip and inline it before building the chat part", { code: "invalid-input" });
  }
  if (url.length > MEDIA_INLINE_MAX) {
    throw new NanoodleError("audio clip is too large to inline (~4 MB send limit) — use a shorter clip", { code: "body-too-large" });
  }
  const comma = url.indexOf(",");
  const head = comma >= 0 ? url.slice(0, comma) : "";
  const data = comma >= 0 ? url.slice(comma + 1) : url;
  const mt = head.match(/data:([^;]+)/i);
  let fmt = ((mt && mt[1] ? mt[1].split("/")[1] : "") || "wav").toLowerCase();
  if (fmt === "mpeg" || fmt === "mp3") fmt = "mp3";
  else if (fmt === "x-wav" || fmt === "wave") fmt = "wav";
  return { type: "input_audio", input_audio: { data, format: fmt } };
}

function llmOpts(n) {
  const f = n.fields, o = {};
  o.temperature = jsNumber(f.temperature);
  // maxTokens is opt-in (D1 ruling, 2026-11-18): absent by default, honored
  // exactly when the node sets it — twin of nanoodle-py _run_llm (truthy +
  // numeric → int(float(v)); non-numeric degrades gracefully, sends nothing).
  // A blank or zero cap (" ", "0") is no cap, as the estimate prices it (isUnset).
  if (!isUnset(f.maxTokens) && Number.isFinite(+f.maxTokens)) o.max_tokens = Math.trunc(+f.maxTokens);
  if (f.format === "JSON") o.response_format = { type: "json_object" };
  const effort = f.reasoningEffort == null || typeof f.reasoningEffort === "object" ? "" : String(f.reasoningEffort);
  if (effort && effort !== "default") o.reasoning_effort = effort;
  if (f.showThinking === true || f.showThinking === "true") o.showThinking = true;
  return o;
}

/** Bytes of 3D files that one page can carry. */
const MESH_MAX = 30 * 1024 * 1024, VIDEO_MAX = 60 * 1024 * 1024;

/** Wired 3D files as data: URLs, checked before anything is paid for. */
async function meshes(urls, ctx) {
  const files = [];
  let total = 0;
  for (const url of urls) {
    const { bytes } = dataUrlBytes(isDataUrl(url) ? url : await ctx.fetchMedia(url));
    try { unpackGlb(bytes); } catch (cause) { throw new NanoodleError("the wired 3D model is not a GLB file. Convert it to .glb first", { code: "invalid-input", cause }); }
    total += bytes.length;
    if (total > MESH_MAX) throw new NanoodleError(`the wired 3D models are too large (${Math.ceil(total / 1048576)} MB, 30 MB fit). Use smaller textures or fewer triangles`, { code: "body-too-large" });
    files.push({ bytes, url: bytesToDataUrl(bytes, "model/gltf-binary") });
  }
  return files;
}

/** What the game's videos are, with still pictures of each, and one labelled sheet of them for the model. */
async function surveyVideos(host, art, names, ctx, sees) {
  const videos = {}, clips = [], inPage = typeof document === "object" && document.body;
  for (const name of names) {
    ctx.signal?.throwIfAborted();
    videos[name] = inPage ? await browserStills(art[name], { signal: ctx.signal }) : await videoStills(art[name], { fetch: ctx.fetch, signal: ctx.signal });
    if (!sees) continue;
    const { stills, seconds } = videos[name], every = Math.max(1, Math.ceil(stills.length / 6));
    const tiles = stills.map((src, i) => [`art.${name} at ${(seconds * i / stills.length).toFixed(1)} s`, src]).filter((_, i) => i % every === 0);
    const sheet = await host.play(gamePage("", { playtest: true }), "sheet", [tiles, 340]);
    if (sheet) clips.push(sheet);
  }
  return { videos, clips };
}

/** ctx.live for one step. Nothing follows once the step has ended. */
function liveOf(ctx) {
  let over = false;
  return { live: (info) => { if (!over) ctx.live?.(info); }, hush: () => { over = true; } };
}

/** What is in the 3D files, in words and as a picture for the model. */
async function surveyMeshes(host, art, names, sees) {
  const { models = {}, look, errors = [] } = (await host.play(craftPage("", { art: Object.fromEntries(names.map((n) => [n, art[n]])), three: true }), "survey", [names])) || {};
  const broken = names.find((name) => !models[name]);
  if (broken) throw new NanoodleError("the wired 3D model could not be read: " + (errors[0] || "no answer"), { code: "invalid-input" });
  return { look: sees && /^data:image\/jpeg;base64,/.test(look) ? look : null, words: names.map((name) => {
    const m = models[name];
    return `- art.${name}: ${m.size.join(" × ")} units (width, height, depth), its lowest point at y = ${m.floor}, ${m.triangles} triangles. Clips: ${m.clips.map((c) => `"${c.name}" (${c.seconds} s)`).join(", ") || "none"}. Parts: ${m.parts.map((p) => JSON.stringify(p)).join(", ") || "without names"}`;
  }).join("\n") };
}

/** Draw 2D and Build 3D (craft.mjs). A finished file carries its code, so a later step can change it. */
async function runCraft(kind, n, inp, ctx) {
  const model = mdl(n), say = (message) => ctx.progress?.(message), three = kind === "build3d", art = {};
  const inline = async (url) => (isDataUrl(url) ? url : ctx.fetchMedia(url));
  let start, about = "", base = false;
  if (!three && inp.drawing) {
    const kept = readNote(dataUrlBytes(await inline(inp.drawing)).bytes, "nanoodle");
    try { ({ code: start } = JSON.parse(kept)); Object.assign(art, JSON.parse(kept).art); } catch { /* said below */ }
    if (typeof start !== "string") throw new NanoodleError("the wired drawing holds no code to change. Wire the image of a Draw 2D step here, and any other picture into image", { code: "invalid-input" });
  }
  if (three && inp.mesh) {
    const [file] = await meshes([inp.mesh], ctx), kept = unpackGlb(file.bytes).json.asset?.extras?.nanoodle?.code;
    if (typeof kept === "string") start = kept; else { base = true; art.model = file.url; }
  }
  const images = await Promise.all(collectPorts(inp, EDIT_IMG_RE).map(async (url) => inline(await fitImage(url, ctx, "reference picture"))));
  let slot = 1;
  if (!three) for (const url of images) { while (Object.hasOwn(art, slot === 1 ? "image" : "image" + slot)) slot++; art[slot === 1 ? "image" : "image" + slot] = url; }
  const asked = jsNumber(n.fields.rounds), opts = llmOpts(n), sees = chatModelCan(ctx.catalog, model, "vision");
  if (isUnset(n.fields.reasoningEffort)) opts.reasoning_effort = CRAFT_EFFORT;
  const { live, hush } = liveOf(ctx), host = ctx.playGame ? { play: ctx.playGame, close() {} } : await openHost(ctx, NODE_TYPES[n.type].title, three);
  try {
    const looks = [...images];
    if (base) {
      const { words, look } = await surveyMeshes(host, art, ["model"], sees);
      about = "\n\nTHE WIRED MODEL\nbase() is a finished model. Put base() into your group, keep its size and place, and add to it. Do not build it again.\n" + words +
        '\nA new part whose how has on: "part name" follows that part of base(): { on: "head", at: [x, y, z] }. Its place is still given in the space of the whole model at rest. Clips can move the named parts of base() and your own. The clips it has stay.' +
        (look ? "\nThe last attached picture shows it from the front, from the side, and in its clips." : "");
      if (look) looks.push(look);
    }
    const keep = (code) => (three ? { nanoodle: base ? null : { code } } : undefined);
    const { code, result, stopped } = await craft({
      kind, brief: promptOf(n, inp), start, about, art, images: looks, pictures: images.length, sees, signal: ctx.signal, progress: say, live, play: host.play, extras: keep,
      rounds: asked == null ? CRAFT_ROUNDS : Math.max(start ? 1 : 0, Math.min(CRAFT_ROUNDS_MAX, Math.trunc(asked))),
      chat: (messages, other, onText) => ctx.chat(messages, other || model, other ? { temperature: 0, reasoning_effort: "none" } : opts, onText),
      patchling: ctx.patchling || (() => import("./patchling/index.js")),
    });
    const report = (craftFinished(result) ? "finished: every check holds\n" : "not finished\n") + craftReport(result, kind) + (stopped ? "\nstopped early: " + stopped : "");
    if (three) return { model: "data:model/gltf-binary;base64," + result.model, image: result.image, sheet: result.sheet, report };
    const used = Object.fromEntries(Object.entries(art).filter(([name]) => new RegExp(`\\b${name}\\b`).test(code)));
    const image = bytesToDataUrl(writeNote(dataUrlBytes(result.image).bytes, "nanoodle", JSON.stringify({ code, ...(Object.keys(used).length && { art: used }) })), "image/png");
    return { image, sheet: result.sheet, layout: JSON.stringify(result.layout), report };
  } finally { hush(); await host.close(); }
}

async function openHost(ctx, step = "game", three = false) {
  if (typeof document === "object" && document.body) return { play: framePlayer({ document, signal: ctx.signal }), close() {} };
  // The driver stays out of the classic browser bundle.
  if (!globalThis.process?.versions?.node) throw new NanoodleError(step + ": this page has no way to run what the model wrote", { code: "missing-tool" });
  return (await import("./game-host.mjs")).openGameHost({ signal: ctx.signal, step, three });
}

/** The model's own keys. Only an object has any: spreading text would send each character as a key. */
function modelOpts(n) {
  const opts = n.fields.modelOpts;
  return opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {};
}

/** The size an image request sends: the node's, else 1024x1024 when it is blank or zero (isUnset), as the estimate prices it. */
function imageSize(n) { return isUnset(n.fields.size) ? "1024x1024" : n.fields.size; }

/** Per-call image extras: model knobs, LoRA, seed, AIR and shape. A shape in the knobs wins over the step's. */
function imgExtra(n, ctx) {
  const e = { ...imageModelOpts(n.fields.modelOpts), ...loraParams(n) };
  const seed = jsNumber(n.fields.seed);
  if (seed != null) e.seed = seed;
  Object.assign(e, airParams(n));
  const standard = ruleFor(ASPECT_RATIO_MODELS, mdl(n));
  if (!filledText(e.aspect_ratio) && (standard || listsAspectRatio(ctx?.catalog, mdl(n)))) {
    const shape = isUnset(n.fields.aspect) ? standard : String(n.fields.aspect);
    if (shape) e.aspect_ratio = shape;
  }
  return e;
}

/**
 * Video dims. Standard wire names by default; with a catalog, the chosen model's
 * declared param names win (aspect → aspect_ratio | orientation | resolution_ratio,
 * duration → duration | seconds, fps → fps | frames_per_second) and a blank aspect or
 * duration backfills from the catalog default — mirrors play's videoDimParams so
 * Sora/WAN-style models honour the chosen dims.
 */
function videoDims(n, ctx) {
  const out = {};
  const f = n.fields;
  const m = catItem(ctx && ctx.catalog, "video", f.model);
  const p = (m && m.supported_parameters && m.supported_parameters.parameters) || {};
  const aP = p.aspect_ratio || p.orientation || p.resolution_ratio;
  const aWire = p.aspect_ratio ? "aspect_ratio" : p.orientation ? "orientation" : p.resolution_ratio ? "resolution_ratio" : "aspect_ratio";
  const dP = p.duration || p.seconds;
  const dWire = p.duration ? "duration" : p.seconds ? "seconds" : "duration";
  // tvideo/ivideo soft-send aspect+duration (those nodes always show the knobs).
  // vedit/lipsync, resolution and fps never forward a leftover the model did not list.
  // Gallery: Omni v1 has duration+aspect only; leftover 720p/4k from v1.1 must not POST.
  // Matches play videoDimParams (pack.resolution / dimDefs) — including catalog-miss omit.
  const soft = n.type !== "vedit" && n.type !== "lipsync";
  // An empty, false or zero dim (isUnset: 0, "0", " ", …) is no setting: it backfills the
  // catalog default like a blank one, and never goes out. The estimate prices it the same way.
  let asp = f.aspect, dur = f.duration;
  if (isUnset(asp) && aP && !isUnset(aP.default)) asp = aP.default;
  if (isUnset(dur) && dP && !isUnset(dP.default)) dur = dP.default;
  if (p.resolution && !isUnset(f.resolution)) out.resolution = f.resolution;
  if ((aP || soft) && !isUnset(asp)) out[aWire] = asp;
  if ((dP || soft) && !isUnset(dur)) out[dWire] = dur;
  const fWire = frameRateKey(p);
  if (fWire && !isUnset(f.fps)) out[fWire] = f.fps;
  return out;
}

/* ---------- reference-image wire key + cap (mirrors play's modelAllowsRefs) ----------
   Video models disagree on the ref-array param name AND its size limit; sending the wrong
   key silently degrades to a plain video, sending too many can over-bill. Resolve the
   model's REAL key from the catalog and clamp to its declared max. */
function refMaxFor(model, pricing) {
  const id = String(model || "");
  if (/seedance/i.test(id)) return 9;
  if (/minimax-h3/i.test(id)) return 9; // upstream cap; the first 5 are included, 6-9 bill extra_reference_image each
  if (/gemini-omni-flash\/v1\.2/i.test(id)) return 6;
  if (/luma|ray/i.test(id)) return 4;
  const inc = pricing && +pricing.included_reference_images;
  if (inc > 0) return inc; // no family entry: the included count is the only number the catalog gives us
  return 4;
}

/**
 * {key, cap} for the model's reference-image param, or null when the model is KNOWN
 * not to take refs. Catalog-absent / no-catalog models honor authored wires under the
 * most common spelling (a wrong guess degrades the render, it never double-charges).
 */
function modelRefSpec(model, ctx) {
  const keys = ["reference_images", "reference_image_urls", "referenceImages"];
  const m = catItem(ctx && ctx.catalog, "video", model);
  if (!m) return { key: "reference_images", cap: refMaxFor(model) };
  const sp = m.supported_parameters || {}, pp = sp.parameters || sp;
  const modeOptions = pp.mode && pp.mode.options;
  const referenceMode = Array.isArray(modeOptions) && modeOptions.some((o) =>
    o && /^reference\b/i.test(String(o.value != null ? o.value : "")));
  const key = keys.find((k) => k in pp) ||
    (referenceMode || pricingAdvertisesRefs(m.pricing) ? "reference_images" : null);
  if (!key) return null; // known model with no ref-image param, reference mode, or ref pricing
  const d = pp[key];
  let cap = null;
  if (d && typeof d === "object") {
    const mx = d.max != null ? d.max : d.maxItems != null ? d.maxItems : d.max_items;
    if (mx != null && +mx > 0) cap = +mx;
  }
  return { key, cap: cap != null ? cap : refMaxFor(model, m.pricing) };
}

/**
 * Multi-view spec for a 3D model: {key, cap, min} or null. Catalog-driven
 * like modelRefSpec — Tripo's line declares `images` (array, 2–4, "use
 * instead of image_url", ordered front/left/back/right), Hyper3D declares
 * `image_urls` (1–5). No catalog entry or no declared array param → null:
 * for 3D we never guess a param name.
 */
function model3dViewSpec(model, ctx) {
  const m = catItem(ctx && ctx.catalog, "model3d", model);
  if (!m) return null;
  const sp = m.supported_parameters || {}, pp = sp.parameters || sp;
  const key = ["images", "image_urls"].find((k) => pp[k]?.type === "array");
  if (!key) return null;
  const d = pp[key];
  const cap = Number.isSafeInteger(d.maxItems) ? d.maxItems : 4;
  const min = Number.isSafeInteger(d.minItems) ? Math.max(1, d.minItems) : 2;
  return cap >= Math.max(2, min) ? { key, cap, min } : null;
}

/** Attach wired refs to video opts under the model's real key, clamped to its cap (twin of the app runtimes: say so, never silently discard). */
function applyRefs(opts, refs, n, ctx) {
  if (!refs.length) return;
  const spec = modelRefSpec(mdl(n), ctx);
  if (!spec?.key) return noteDropped(ctx, "reference image(s) ignored — this model doesn't support them");
  opts.refImages = refs.slice(0, spec.cap);
  opts.refKey = spec.key;
  if (refs.length > spec.cap) {
    noteDropped(ctx, "dropped " + (refs.length - spec.cap) + " reference image(s) over this model's limit of " + spec.cap);
  }
}

function videoSourceOpts(url) {
  return /^https?:/i.test(url) ? { videoUrl: url } : { videoDataUrl: url };
}

function audioSourceOpts(url) {
  return /^https?:/i.test(url) ? { audioUrl: url } : { audioDataUrl: url };
}

function chatMessages(n, prompt, imgs, audioPart) {
  const messages = [];
  if ((n.fields.system || "").trim()) messages.push({ role: "system", content: n.fields.system.trim() });
  messages.push(imgs.length || audioPart
    ? {
        role: "user",
        content: [
          { type: "text", text: prompt },
          ...imgs.map((url) => ({ type: "image_url", image_url: { url } })),
          ...(audioPart ? [audioPart] : []),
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

// Article downloads keep same-origin paths to avoid tracking on import. Only
// resolve this narrow set of public samples when a run consumes the input.
function articleMedia(value) {
  return typeof value === "string" && /^examples\/field-notes\/media\/\d{2}-[a-z0-9-]+\.(?:wav|mp3|mp4|jpg|png|webp)$/.test(value)
    ? "https://nanoodle.com/" + value : value;
}

const STEPS = {
  "slice-3d": slice3d,
  "sprite-stack-render": renderSpriteStack,
  async text(n) { return { text: n.fields.text || "" }; },

  // An empty optional upload yields "", which consumers drop (collectPorts).
  async upload(n) { return { image: articleMedia(n.fields.image || "") }; },
  async aupload(n) { return { audio: articleMedia(n.fields.audio || "") }; },
  async vupload(n) { return { video: articleMedia(n.fields.video || "") }; },
  async mupload(n) { return { model: n.fields.model || "" }; },

  async choice(n) {
    const options = choiceOptions(n.fields), selected = String(n.fields.selected ?? "");
    return { text: options.includes(selected) ? selected : options[0] };
  },

  async join(n, inp) {
    const sep = (n.fields.sep != null ? n.fields.sep : " ").replace(/\\n/g, "\n");
    return { text: [inp.a, inp.b].filter((v) => v != null && v !== "").join(sep) };
  },

  // ---- local media (pure-JS first like the browser; ffmpeg soft fallback) ----

  async resize(n, inp, ctx) {
    const media = mediaOpts(ctx);
    return {
      image: await resizeCropImage(inp.image, n.fields.mode || "fit", n.fields.width, n.fields.height, media),
    };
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
    const urls = collectPorts(inp, EDIT_IMG_RE);
    const media = mediaOpts(ctx);
    return {
      image: await compositeImages(urls, {
        layout: n.fields.layout || "over",
        gap: jsNumber(n.fields.gap) ?? 0,
        background: n.fields.background || "transparent",
      }, media),
    };
  },

  async render3d(n, inp, ctx) {
    // Keep the headless driver and its module-relative assets out of the classic browser bundle.
    if (!globalThis.process?.versions?.node) throw new NanoodleError("render3d requires a Node.js executor with Chromium", { code: "missing-tool" });
    const { render3dMedia } = await import("./render3d.mjs");
    const media = mediaOpts(ctx);
    return render3dMedia(inp.model, n.fields || {}, { ...media, onProgress: ctx && ctx.progress });
  },

  async combine(n, inp, ctx) {
    // Browser wires vid1..; some docs/saves use clip1.. — accept both, ordered by port number
    // (not CLIP-then-VID, which reorders mixed graphs).
    const keys = Object.keys(inp)
      .filter((k) => CLIP_PORT_RE.test(k) || VID_PORT_RE.test(k))
      .sort((a, b) => portIdx(a) - portIdx(b) || a.localeCompare(b));
    // Repeating a take on a later port is an edit. Keep every wired clip.
    const clips = keys.map(k => inp[k]).filter(Boolean);
    const media = mediaOpts(ctx);
    return { video: await concatVideos(clips, dropsSeam(n.fields.dedup), { ...media, onProgress: ctx && ctx.progress }) };
  },

  async soundtrack(n, inp, ctx) {
    const loop = /^(true|1)$/i.test(String(n.fields.loop));
    const media = mediaOpts(ctx);
    return { video: await muxSoundtrack(inp.video, inp.audio, loop, { ...media, onProgress: ctx && ctx.progress }) };
  },

  async depthshift(n, inp, ctx) {
    const media = mediaOpts(ctx);
    const { frames, fps, shiftX, shiftY } = n.fields;
    const video = await depthShiftVideo(inp.image, inp.depth, { frames, fps, shiftX, shiftY },
      { ...media, onProgress: ctx && ctx.progress });
    return { video };
  },

  async trim(n, inp, ctx) {
    return { audio: await trimAudioToWav(inp.audio, n.fields.start, n.fields.length, 16000, mediaOpts(ctx)) };
  },

  async extractaudio(n, inp, ctx) {
    return { audio: await extractAudioToWav(inp.video, n.fields.start, n.fields.length, 16000, mediaOpts(ctx)) };
  },

  async llm(n, inp, ctx) {
    const prompt = promptOf(n, inp);
    const pictures = collectPorts(inp, IMG_PORT_RE).map((url) => ({ url, what: "wired image" }));
    // The chat input_audio part carries bytes, never a URL, so a hosted track is downloaded first.
    const audioPart = inp.audio
      ? audioInputPart(/^https?:/i.test(inp.audio) ? await ctx.fetchMedia(inp.audio) : inp.audio) : null;
    // JSON response_format on a non-structured_output model bills but returns empty — strip it
    const opts = llmOpts(n);
    if (opts.response_format && !chatModelCan(ctx.catalog, mdl(n), "structured_output")) delete opts.response_format;
    // A chat model reads whole documents, so here the text needs room of its own.
    const other = (audioPart?.input_audio.data.length ?? 0) + textLength(prompt) + textLength(n.fields.system);
    const text = await sendPictures(pictures, other, ctx,
      (imgs) => ctx.chat(chatMessages(n, prompt, imgs, audioPart), mdl(n), opts));
    return { text };
  },

  /**
   * A model builds a browser game, the host plays it, and the model repairs its page (game.mjs).
   * With a game wired in or kept in fields.game, the prompt is a change to make to it. A host brings ctx.playGame
   * and ctx.patchling when it cannot start Chromium or import modules, as in a downloaded app.
   */
  async game(n, inp, ctx) {
    const model = mdl(n), say = (message) => ctx.progress?.(message);
    const inline = async (url) => (isDataUrl(url) ? url : ctx.fetchMedia(url));
    // The game to change is wired in, or kept in the step: as a data URL, or as the text of a saved page.
    const start = inp.game || (filledText(n.fields.game) ? String(n.fields.game) : "");
    const page = /^\s*</.test(start) ? start : start && new TextDecoder().decode(dataUrlBytes(await inline(start)).bytes);
    const before = page ? unpackGame(page) : null;
    const images = await Promise.all(collectPorts(inp, EDIT_IMG_RE).map(async (url) => inline(await fitImage(url, ctx, "game picture"))));
    const art = { ...before?.art };
    // A change may bring new files. They must not take the names that the page already uses.
    let slot = 1;
    for (const url of images) { while (Object.hasOwn(art, slot === 1 ? "image" : "image" + slot)) slot++; art[slot === 1 ? "image" : "image" + slot] = url; }
    if (inp.audio) art.audio = await inline(inp.audio);
    const wired = await meshes(collectPorts(inp, MESH_PORT_RE), ctx);
    let place = 1;
    for (const { url } of wired) { while (Object.hasOwn(art, place === 1 ? "model" : "model" + place)) place++; art[place === 1 ? "model" : "model" + place] = url; }
    const films = await Promise.all(collectPorts(inp, VID_PORT_RE).map(inline)), size = films.reduce((sum, url) => sum + url.length * 0.75, 0);
    if (size > VIDEO_MAX) throw new NanoodleError(`the wired videos are too large (${Math.ceil(size / 1048576)} MB, 60 MB fit in a game). Trim them or make them smaller first`, { code: "body-too-large" });
    let reel = 1;
    for (const url of films) { while (Object.hasOwn(art, reel === 1 ? "video" : "video" + reel)) reel++; art[reel === 1 ? "video" : "video" + reel] = url; }
    const models = modelNames(art), sees = chatModelCan(ctx.catalog, model, "vision");
    const known = Object.hasOwn(GAME_BUILDERS, model) ? GAME_BUILDERS[model] : null;
    if (!known) say(`${model} is not on the list of models that finish a game on their own`);
    const asked = jsNumber(n.fields.rounds);
    const opts = llmOpts(n);
    if (known?.effort) opts.reasoning_effort ??= known.effort;
    const { live, hush } = liveOf(ctx), host = ctx.playGame ? { play: ctx.playGame, close() {} } : await openHost(ctx, "game", models.length > 0);
    try {
      if (films.length) say("looking at the videos…");
      const { videos, clips } = await surveyVideos(host, art, videoNames(art), ctx, sees);
      const three = models.length ? await surveyMeshes(host, art, models, sees) : null;
      const { html, result, stopped } = await buildGame({
        brief: promptOf(n, inp), start: before?.html, art, images, three, videos, clips, signal: ctx.signal, progress: say, live, play: host.play,
        rounds: asked == null ? GAME_ROUNDS : Math.max(before ? 1 : 0, Math.min(GAME_ROUNDS_MAX, Math.trunc(asked))),
        sees,
        chat: (messages, other, onText) => ctx.chat(messages, other || model, other ? { temperature: 0, reasoning_effort: "none" } : opts, onText),
        patchling: ctx.patchling || (() => import("./patchling/index.js")),
      });
      return {
        game: bytesToDataUrl(new TextEncoder().encode(gamePage(html, { art, videos })), "text/html"),
        image: result.basics.start || result.basics.title, map: result.map.picture, cast: result.cast.picture,
        report: (gameFinished(result) ? "finished: every check holds\n" : "not finished\n") + gameReport(result) + (stopped ? "\nstopped early: " + stopped : ""),
      };
    } finally { hush(); await host.close(); }
  },

  /** A model draws a picture or an animated sprite sheet as code, sees it, and improves it. */
  draw2d: (n, inp, ctx) => runCraft("draw2d", n, inp, ctx),

  /** A model builds an animated 3D model as code, or adds to a wired one, sees it, and improves it. */
  build3d: (n, inp, ctx) => runCraft("build3d", n, inp, ctx),

  async vision(n, inp, ctx) {
    const q = String(n.fields.q ?? "").trim() || "Describe this image.";
    const text = await sendPictures([{ url: inp.image, what: "image" }], textLength(q), ctx, ([url]) => ctx.chat([{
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
    const prompt = promptOf(n, inp);
    let want = Math.max(1, wholeNumber(n.fields.variations, 1));
    // clamp to the model's real max output (catalog item present but silent → 1, the
    // conservative default; absent → unclamped) so we never bill for surplus images
    const catIt = catItem(ctx.catalog, "image", mdl(n));
    if (catIt) want = Math.min(want, (catIt.supported_parameters && catIt.supported_parameters.max_output_images) || 1);
    const urls = await ctx.image({ prompt, model: mdl(n), size: imageSize(n), extra: imgExtra(n, ctx), n: want, multi: true });
    const sel = Math.min(Math.max(0, wholeNumber(n.fields.sel, 0)), urls.length - 1);
    return { image: urls[sel], images: urls };
  },

  async edit(n, inp, ctx) {
    let imgs = collectPorts(inp, EDIT_IMG_RE);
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
    const prompt = promptOf(n, inp);
    return multiOut(await sendPictures(imgs.map((url) => ({ url, what: "source image" })), 0, ctx, (urls) => {
      const src = urls.length > 1 ? urls : urls[0]; // array → multi-image composite; string → single edit
      return ctx.image({ prompt, model: mdl(n), size: imageSize(n), imageDataUrl: src, extra: imgExtra(n, ctx), multi: true, items: true });
    }));
  },

  async inpaint(n, inp, ctx) {
    const source = inp.image != null ? inp.image : n.fields.image;
    const rawMask = inp.mask != null ? inp.mask : n.fields.mask;
    const prompt = promptOf(n, inp);
    // Match play.html maskToSource: composite mask onto black at the source's pixel size.
    // ctx.maskToSource lets a browser host inject its canvas compositor (handles JPEG/WebP
    // sources the pure-PNG path can't, where ffmpeg isn't an option).
    const mask = await (ctx.maskToSource || maskToSource)(rawMask, source, mediaOpts(ctx));
    return multiOut(await ctx.image({ prompt, model: mdl(n), size: imageSize(n), imageDataUrl: source, maskDataUrl: mask, extra: imgExtra(n, ctx), multi: true, items: true }));
  },

  async tvideo(n, inp, ctx) {
    const prompt = promptOf(n, inp);
    const opts = { ...videoDims(n, ctx), lora: loraParams(n), extra: modelOpts(n), wantAssets: true };
    applyRefs(opts, collectPorts(inp, REF_PORT_RE), n, ctx);
    return videoOut(await ctx.video(mdl(n), prompt, opts, null));
  },

  async ivideo(n, inp, ctx) {
    const prompt = promptOf(n, inp);
    const opts = { ...videoDims(n, ctx), lora: loraParams(n), extra: modelOpts(n), wantAssets: true };
    const pictures = [{ url: inp.image, what: "source image" }, { url: inp.endframe || null, what: "end frame" }];
    return videoOut(await sendPictures(pictures, 0, ctx, ([image, end]) =>
      ctx.video(mdl(n), prompt, end ? { ...opts, last_image: end } : opts, image)));
  },

  async vedit(n, inp, ctx) {
    const prompt = promptOf(n, inp);
    const extra = { ...modelOpts(n) };
    const item = catItem(ctx && ctx.catalog, "video", n.fields.model);
    const sp = item?.supported_parameters || {};
    if (item && !(sp.parameters || sp).background_image) {
      delete extra.background_image;
      if (inp.background) noteDropped(ctx, "background image ignored — this model doesn't take one");
    } else if (inp.background) {
      if ((extra.output_format || "mp4") !== "mp4") throw new NanoodleError("Choose MP4 to use a background image.", { code: "invalid-setting" });
      if (!/^https:\/\/\S+$/i.test(inp.background)) throw new NanoodleError("Use the sample background or connect an image with a public HTTPS URL.", { code: "invalid-input" });
      extra.background_image = inp.background;
    }
    // A model the catalog KNOWS lacks the keyframes param never receives one —
    // neither the wire (below) nor a stored modelOpts copy from an earlier
    // keyframes model. Catalog miss: unknowable, the blob rides as authored.
    if (catItem(ctx && ctx.catalog, "video", n.fields.model) && !vEditTakesKeyframes(ctx && ctx.catalog, n.fields.model)) delete extra.keyframes;
    const opts = { ...videoSourceOpts(inp.video), ...videoDims(n, ctx), lora: loraParams(n), extra };
    applyRefs(opts, collectPorts(inp, REF_PORT_RE), n, ctx); // ref wires (seedance video-edit family) — same key/cap resolution as tvideo
    // Character image (image+video->video motion-control / replace models, e.g. Wan 2.2 Animate):
    // the wired still rides as imageDataUrl next to the driver video. A model the catalog says
    // takes no image was refused by checkRequirements; catalog miss → send.
    const character = { url: null, what: "character image" }, still = { url: null, what: "keyframe image" };
    if (inp.image) {
      if (vEditTakesImage(ctx && ctx.catalog, n.fields.model)) character.url = inp.image;
      else noteDropped(ctx, "character image ignored — this model would make a new video from it instead of editing the clip");
    }
    // Keyframe still (models whose catalog declares a `keyframes` array param — LTX-2.5
    // Shot Edit REQUIRES one): the wired still and the node's keyframeTime field become
    // keyframes:[{time, image_url}] on the request; client.video applies them after
    // modelOpts, so the wire wins over any stored copy. Gated on the catalog so a stale
    // wire left after a swap to a model without the param is never sent; catalog miss →
    // send (the wire was authored deliberately, same stance as the character still).
    if (inp.keyframe) {
      if (vEditTakesKeyframes(ctx && ctx.catalog, n.fields.model)) still.url = inp.keyframe;
      else noteDropped(ctx, "keyframe image ignored — this model doesn't take keyframes");
    }
    opts.wantAssets = true;
    const other = [inp.video, ...(opts.refImages ?? [])].reduce((sum, url) => sum + inlineLength(url), 0);
    return videoOut(await sendPictures([character, still], other, ctx, ([image, keyframe]) =>
      ctx.video(mdl(n), prompt, keyframe ? { ...opts, keyframes: [{ time: keyframeTimeOf(n), image_url: keyframe }] } : opts, image)));
  },

  async lipsync(n, inp, ctx) {
    // Portrait required only for image_to_video avatars. Preset-only talking avatars (audio→video,
    // catalog image_to_video false — e.g. HeyGen Avatar V) run from the preset + audio alone, and
    // checkRequirements refuses a wired image. Catalog miss / no catalog keeps the requirement.
    // Twin of play's built-in lipsync runner (nanoodle #733).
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
    if (inp.image && !needsPortrait) noteDropped(ctx, "portrait image ignored — the catalog doesn't say this model animates one");

    // Inline sound and picture share one request. The picture gives way; the sound is never cut to
    // make it fit, because the video would end in the middle of a sentence and be paid for.
    const picture = needsPortrait ? inp.image : null;
    let portrait; // as it went out last
    const post = (sound) => ctx.video(mdl(n), prompt, { ...audioSourceOpts(sound), ...videoDims(n, ctx), extra: modelOpts(n) }, portrait);
    const submit = (sound, refused) => sendPictures([{ url: picture, what: "portrait image" }], inlineLength(sound), ctx, ([image]) => {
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
        throw new NanoodleError("This avatar model needs two separate audio tracks (multi-speaker). Pick a single-speaker avatar model.", { code: "unsupported-model-input" });
      }
      throw e;
    }
  },

  async music(n, inp, ctx) {
    const text = promptOf(n, inp);
    return { audio: await ctx.audio(mdl(n), text, audioParams(n, ctx?.catalog)) };
  },

  async tts(n, inp, ctx) {
    const text = promptOf(n, inp);
    const { ignored } = speechLanguage(n.fields, ctx?.catalog);
    if (ignored && !Object.hasOwn(extraParams(n.fields), "language")) noteChanged(ctx, "setting-dropped", ignored);
    return { audio: await ctx.audio(mdl(n), text, audioParams(n, ctx?.catalog)) };
  },

  async remix(n, inp, ctx) {
    const text = promptOf(n, inp);
    const model = mdl(n);
    const params = audioParams(n, ctx?.catalog);
    const hosted = /^https?:/i.test(inp.audio);
    if (AUDIO_URL_MODELS.has(model.toLowerCase()) && (hosted || filledText(params.audio_url))) {
      // MiniMax Cover takes a hosted source in audio_url. Keep the manual
      // override used by saved graphs and avoid sending competing sources.
      if (!filledText(params.audio_url)) params.audio_url = inp.audio;
      delete params.audio;
    } else {
      // Leave the generic Remix/inline-audio transport unchanged.
      if (!hosted && inp.audio.length > MEDIA_INLINE_MAX) {
        throw new NanoodleError("source audio is too large to inline (~4 MB send limit) — use a shorter clip", { code: "body-too-large" });
      }
      params.audio = inp.audio;
    }
    return { audio: await ctx.audio(model, text, params) };
  },

  async transcribe(n, inp, ctx) {
    return { text: await ctx.transcribe(mdl(n), inp.audio, String(n.fields.language ?? "").trim() || "auto") };
  },

  // 🎧 Clean voice: hosted audio or video → voice-only audio. data:/blob: refused before any request.
  async cleanvoice(n, inp, ctx) {
    const model = String((n.fields && n.fields.model) || "").trim() || CLEANVOICE_DEFAULT_MODEL;
    return cleanVoiceRun(model, inp, n.fields, (m, extra) => ctx.audio(m, "", extra));
  },

  // 🧊 3D model: image and/or text → model asset via the video submit/poll API.
  // Mesh-processing models (e.g. Hyper3D Rigging) instead take an existing
  // model on the `model` wire and receive it as the `model_url` parameter.
  async model3d(n, inp, ctx) {
    const model = String((n.fields && n.fields.model) || "").trim() || MODEL3D_IMAGE_DEFAULT;
    const mods = model3dInputMods(ctx && ctx.catalog, model);
    const prompt = promptOf(n, inp);
    const image = mods.image ? (inp.image || n.fields.image || "") : "";
    const mesh = mods.mesh ? (inp.model || "") : "";
    if (inp.model && !mods.mesh) {
      noteDropped(ctx, "This model generates from scratch — the model wire stays, but this run ignores it.");
    }
    if (prompt && !mods.text && ctx && ctx.progress) {
      ctx.progress("This model takes an image only — the prompt stays, but this run ignores it.");
    }
    const extra = { ...modelOpts(n) };
    if (mesh) extra.model_url = mesh; // the wire wins over a static modelOpts copy
    // Multi-view (Edge Styles S4): image2… wires are ordered views for the
    // models whose catalog declares an images/image_urls array. The array
    // REPLACES the single image (the catalog's own "use instead of"
    // wording; verified live on tripo3d/v2.5). Below the declared minimum
    // or on a single-image model the extra wires are ignored, with a note.
    let pictures = [{ url: image || null, what: "source image" }], viewKey = null;
    const views = collectPorts(inp, EDIT_IMG_RE);
    if (!mesh && mods.image && views.length > 1) {
      const spec = model3dViewSpec(model, ctx);
      if (spec && views.length >= spec.min) {
        // Do not mix wired views with a stale input saved under another model.
        for (const key of ["images", "image_urls", "imageDataUrl", "image_url"]) delete extra[key];
        viewKey = spec.key;
        pictures = views.slice(0, spec.cap).map((url) => ({ url, what: "view image" }));
        if (views.length > spec.cap) {
          noteDropped(ctx, "dropped " + (views.length - spec.cap) + " view image(s) over this model's limit of " + spec.cap);
        }
      } else {
        noteDropped(ctx, spec
          ? "this model needs at least " + spec.min + " views for multi-view — using the first image only"
          : "extra view image(s) ignored — this model takes a single image");
      }
    }
    const result = await sendPictures(pictures, inlineLength(mesh), ctx, (urls) => ctx.video(model, mods.text ? prompt : "", {
      extra: viewKey ? { ...extra, [viewKey]: urls } : extra,
      mediaKind: "model3d",
      wantAssets: true,
    }, viewKey ? null : urls[0]));
    if (typeof result === "string") return { model: result };
    return { model: result.url, ...assetOutputs(result.assets, result.url, "model3d") };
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
  checkRequirements(type, n, { ports: deliveredPorts(inp), catalog: ctx?.catalog });
  if (NODE_TYPES[type].network || type === "endpoint") return run(n, inp, ctx);
  try {
    return await run(n, inp, ctx);
  } catch (e) {
    // The media readers throw plain errors about files they cannot read.
    if (ctx?.signal?.aborted || (e instanceof NanoodleError && typeof e.code === "string")) throw e;
    throw new NanoodleError(e?.message ?? String(e), { code: "media-failed", cause: e });
  }
}]));

/**
 * Does this video-edit model take a wired keyframe still? True when its catalog entry
 * declares a `keyframes` array param (LTX-2.5 Shot Edit — the param is REQUIRED there:
 * 1–10 {time, image_url} objects, one per edited frame). Catalog miss → true (the
 * long-standing stance for wired media on this node: the wire was authored deliberately).
 */
export function vEditTakesKeyframes(catalog, model) {
  const m = catItem(catalog, "video", model);
  if (!m) return true;
  const sp = m.supported_parameters || {};
  const pp = sp.parameters || sp;
  const kf = pp.keyframes;
  return !!(kf && kf.type === "array");
}

/** The node's keyframe timestamp in seconds (fields.keyframeTime; default 0). */
export function keyframeTimeOf(n) {
  const t = Number(n && n.fields && n.fields.keyframeTime);
  return Number.isFinite(t) && t > 0 ? t : 0;
}
