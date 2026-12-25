import { slice3d, renderSpriteStack } from "./sprite-stack.mjs";
import { imageModelOpts } from "./image-options.mjs";
import { isUnset } from "./unset.mjs";
import { NanoodleError } from "./errors.mjs";
import { airParams } from "./air.mjs";
import { audioParams, filledText } from "./audio-params.mjs";
import { catItem, chatModelCan, modelId as mdl, pricingAdvertisesRefs, model3dInputMods, MODEL3D_IMAGE_DEFAULT, vEditTakesImage } from "./catalog.mjs";
import { loraParams } from "./lora.mjs";
import { ASPECT_RATIO_MODELS, AUDIO_URL_MODELS, GAME_BUILDERS, GAME_ROUNDS, ruleFor } from "./model-rules.mjs";
import { NODE_TYPES, IMG_PORT_RE, EDIT_IMG_RE, REF_PORT_RE, CLIP_PORT_RE, VID_PORT_RE } from "./graph.mjs";
import { avatarNeedsPortrait, checkRequirements, decideLimits, deliveredPorts } from "./requirements.mjs";
import { choiceOptions, jsNumber, wholeNumber } from "./values.mjs";
import { bytesToDataUrl, dataUrlBytes, isDataUrl, MEDIA_INLINE_MAX } from "./media.mjs";
import {
  resizeCropImage, trimAudioToWav, extractAudioToWav,
  extractVideoFrames, concatVideos, muxSoundtrack, maskToSource, fitImageInline, fitImageJpeg,
  compositeImages, depthShiftVideo,
} from "./local-media.mjs";
import { dropsSeam } from "./video-ops.mjs";
import { assetOutputs } from "./job-status.mjs";
import { decideRun } from "./decide.mjs";
import { cleanVoiceRun, CLEANVOICE_DEFAULT_MODEL } from "./cleanvoice.mjs";
import { runEndpoint } from "./endpoint.mjs";
import { framePlayer } from "./game-frame.mjs";
import { buildGame, GAME_ROUNDS_MAX, gameFinished, gameReport } from "./game.mjs";
import { gamePage, unpackGame } from "./game-kit.mjs";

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
  return e.code === "body-too-large" || [400, 413, 415, 422].includes(e.status);
}

/** Match a refusal's words whole: "enlarge" is not "large". The words of an ERROR_CODE count too. */
const words = (source) => new RegExp(`(?<![a-z0-9])(?:${source})(?![a-z0-9])`, "i");
const AUDIO_CAP_RE = words("up to\\s+(\\d+(?:\\.\\d+)?)\\s*seconds?");
const AUDIO_DURATION_RE = words("audio.{0,15}duration");
const TOO_LARGE_RE = words("large|inline|4 MB");
const TWO_VOICES_RE = words("left.{0,6}audio|right.{0,6}audio|left and right");

/** Say that a wired extra was left out. A run also reports it as a warning; other hosts may only show progress. */
function noteDropped(ctx, message) {
  if (ctx?.inputDropped) ctx.inputDropped(message);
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
 * Browser hosts may inject ctx.fitImage (canvas path); default is local-media's
 * (pure-JS for PNG, ffmpeg otherwise). http(s) URLs and already-fitting images pass
 * through untouched.
 */
async function fitImage(url, ctx, what) {
  if (url == null) return url;
  const fit = (ctx && ctx.fitImage) || fitImageInline;
  const out = await fit(url, mediaOpts(ctx));
  if (out !== url && ctx && ctx.progress) ctx.progress(what + " resized to fit the ~4 MB send limit");
  return out;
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

async function openHost(ctx) {
  if (typeof document === "object" && document.body) return { play: framePlayer({ document, signal: ctx.signal }), close() {} };
  // The driver stays out of the classic browser bundle.
  if (!globalThis.process?.versions?.node) throw new NanoodleError("game: this page has no way to play a game", { code: "missing-tool" });
  return (await import("./game-host.mjs")).openGameHost({ signal: ctx.signal });
}

/** The model's own keys. Only an object has any: spreading text would send each character as a key. */
function modelOpts(n) {
  const opts = n.fields.modelOpts;
  return opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {};
}

/** The size an image request sends: the node's, else 1024x1024 when it is blank or zero (isUnset), as the estimate prices it. */
function imageSize(n) { return isUnset(n.fields.size) ? "1024x1024" : n.fields.size; }

/** Per-call image extras: model knobs, LoRA, seed, AIR and shape. */
function imgExtra(n) {
  const e = { ...imageModelOpts(n.fields.modelOpts), ...loraParams(n) };
  const seed = jsNumber(n.fields.seed);
  if (seed != null) e.seed = seed;
  Object.assign(e, airParams(n));
  const shape = ruleFor(ASPECT_RATIO_MODELS, mdl(n));
  if (shape) e.aspect_ratio = filledText(n.fields.aspect) ? String(n.fields.aspect) : shape;
  return e;
}

/**
 * Video dims. Standard wire names by default; with a catalog, the chosen model's
 * declared param names win (aspect → aspect_ratio | orientation | resolution_ratio,
 * duration → duration | seconds) and blank fields backfill from the catalog default —
 * mirrors play's videoDimParams so Sora/WAN-style models honour the chosen dims.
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
  // vedit/lipsync and resolution never forward a leftover the model did not list.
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

function guardRefsSize(imgs) {
  if (imgs.reduce((s, u) => s + (u ? u.length : 0), 0) > MEDIA_INLINE_MAX) {
    throw new NanoodleError("reference images too large (~4 MB combined limit) — use fewer or smaller images", { code: "body-too-large" });
  }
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
    const imgs = await Promise.all(collectPorts(inp, IMG_PORT_RE).map((u) => fitImage(u, ctx, "wired image")));
    // The chat input_audio part carries bytes, never a URL, so a hosted track is downloaded first.
    const audioPart = inp.audio
      ? audioInputPart(/^https?:/i.test(inp.audio) ? await ctx.fetchMedia(inp.audio) : inp.audio) : null;
    const messages = chatMessages(n, prompt, imgs, audioPart);
    // JSON response_format on a non-structured_output model bills but returns empty — strip it
    const opts = llmOpts(n);
    if (opts.response_format && !chatModelCan(ctx.catalog, mdl(n), "structured_output")) delete opts.response_format;
    return { text: await ctx.chat(messages, mdl(n), opts) };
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
    // A change may bring new pictures. They must not take the names that the page already uses.
    let slot = 1;
    for (const url of images) { while (Object.hasOwn(art, slot === 1 ? "image" : "image" + slot)) slot++; art[slot === 1 ? "image" : "image" + slot] = url; }
    if (inp.audio) art.audio = await inline(inp.audio);
    const known = Object.hasOwn(GAME_BUILDERS, model) ? GAME_BUILDERS[model] : null;
    if (!known) say(`${model} is not on the list of models that finish a game on their own`);
    const asked = jsNumber(n.fields.rounds);
    const opts = llmOpts(n);
    if (known?.effort) opts.reasoning_effort ??= known.effort;
    const host = ctx.playGame ? { play: ctx.playGame, close() {} } : await openHost(ctx);
    try {
      const { html, result, stopped } = await buildGame({
        brief: promptOf(n, inp), start: before?.html, art, images, signal: ctx.signal, progress: say, play: host.play,
        rounds: asked == null ? GAME_ROUNDS : Math.max(before ? 1 : 0, Math.min(GAME_ROUNDS_MAX, Math.trunc(asked))),
        sees: chatModelCan(ctx.catalog, model, "vision"),
        chat: (messages, other) => ctx.chat(messages, other || model, other ? { temperature: 0, reasoning_effort: "none" } : opts),
        patchling: ctx.patchling || (() => import("./patchling/index.js")),
      });
      return {
        game: bytesToDataUrl(new TextEncoder().encode(gamePage(html, { art })), "text/html"),
        image: result.basics.start || result.basics.title, map: result.map.picture, cast: result.cast.picture,
        report: (gameFinished(result) ? "finished: every check holds\n" : "not finished\n") + gameReport(result) + (stopped ? "\nstopped early: " + stopped : ""),
      };
    } finally { await host.close(); }
  },

  async vision(n, inp, ctx) {
    const q = String(n.fields.q ?? "").trim() || "Describe this image.";
    const img = await fitImage(inp.image, ctx, "image");
    const messages = [{
      role: "user",
      content: [{ type: "text", text: q }, { type: "image_url", image_url: { url: img } }],
    }];
    return { text: await ctx.chat(messages, mdl(n), {}) };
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
    const urls = await ctx.image({ prompt, model: mdl(n), size: imageSize(n), extra: imgExtra(n), n: want, multi: true });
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
    imgs = await Promise.all(imgs.map((u) => fitImage(u, ctx, "source image")));
    guardRefsSize(imgs);
    const src = imgs.length > 1 ? imgs : imgs[0]; // array → multi-image composite; string → single edit
    return multiOut(await ctx.image({ prompt, model: mdl(n), size: imageSize(n), imageDataUrl: src, extra: imgExtra(n), multi: true, items: true }));
  },

  async inpaint(n, inp, ctx) {
    const source = inp.image != null ? inp.image : n.fields.image;
    const rawMask = inp.mask != null ? inp.mask : n.fields.mask;
    const prompt = promptOf(n, inp);
    // Match play.html maskToSource: composite mask onto black at the source's pixel size.
    // ctx.maskToSource lets a browser host inject its canvas compositor (handles JPEG/WebP
    // sources the pure-PNG path can't, where ffmpeg isn't an option).
    const mask = await (ctx.maskToSource || maskToSource)(rawMask, source, mediaOpts(ctx));
    return multiOut(await ctx.image({ prompt, model: mdl(n), size: imageSize(n), imageDataUrl: source, maskDataUrl: mask, extra: imgExtra(n), multi: true, items: true }));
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
    if (inp.endframe) opts.last_image = await fitImage(inp.endframe, ctx, "end frame");
    return videoOut(await ctx.video(mdl(n), prompt, opts, await fitImage(inp.image, ctx, "source image")));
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
    let image = null;
    if (inp.image) {
      if (vEditTakesImage(ctx && ctx.catalog, n.fields.model)) image = await fitImage(inp.image, ctx, "character image");
      else noteDropped(ctx, "character image ignored — this model would make a new video from it instead of editing the clip");
    }
    // Keyframe still (models whose catalog declares a `keyframes` array param — LTX-2.5
    // Shot Edit REQUIRES one): the wired still and the node's keyframeTime field become
    // keyframes:[{time, image_url}] on the request; client.video applies them after
    // modelOpts, so the wire wins over any stored copy. Gated on the catalog so a stale
    // wire left after a swap to a model without the param is never sent; catalog miss →
    // send (the wire was authored deliberately, same stance as the character still).
    if (inp.keyframe) {
      if (vEditTakesKeyframes(ctx && ctx.catalog, n.fields.model)) {
        opts.keyframes = [{ time: keyframeTimeOf(n), image_url: await fitImage(inp.keyframe, ctx, "keyframe image") }];
      } else noteDropped(ctx, "keyframe image ignored — this model doesn't take keyframes");
    }
    opts.wantAssets = true;
    return videoOut(await ctx.video(mdl(n), prompt, opts, image));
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
    // REJECTS the submit (HTTP error — not yet charged), read its real cap from the error, trim
    // to fit (mono WAV) and retry ONCE; an oversize local clip that can't inline trims to 15s.
    // NEVER auto-retry after a post-submit job failure ("video failed: …"): that path already
    // reserved credits, and a second submit would double-charge. (Twin of the app runtimes.)
    // ctx.trimAudio lets a browser host inject its Web Audio trimmer so the retry bytes match
    // its built-in runner exactly; default is the local-media trimmer (pure-JS WAV, ffmpeg).
    const trim = ctx.trimAudio || ((url, start, len, rate) => trimAudioToWav(url, start, len, rate, mediaOpts(ctx)));
    const img = needsPortrait ? await fitImage(inp.image, ctx, "portrait image") : null;
    if (inp.image && !needsPortrait) noteDropped(ctx, "portrait image ignored — the catalog doesn't say this model animates one");
    let trimSec = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      let opts;
      if (trimSec != null) {
        if (ctx.progress) ctx.progress("trimming audio to " + Math.round(trimSec) + "s…");
        let trimmed;
        try { trimmed = await trim(inp.audio, 0, trimSec, 24000); }
        catch (e) {
          // a hosted song's CDN may refuse byte downloads (browser CORS) — surface the model's
          // cap and the way out instead of a bare "Failed to fetch"
          if (/^https?:/i.test(inp.audio)) {
            throw new NanoodleError("This avatar model accepts about " + Math.round(trimSec) + "s of audio, but the source track can't be downloaded to trim (the provider's audio CDN blocks it). Shorten it at the source — e.g. set the Music node's length to " + Math.round(trimSec) + "s or less — or use a Speech node (its audio can be trimmed).", { code: "download", url: inp.audio, cause: e });
          }
          throw e;
        }
        opts = { audioDataUrl: trimmed };
      } else {
        opts = audioSourceOpts(inp.audio);
      }
      Object.assign(opts, videoDims(n, ctx));
      opts.extra = modelOpts(n);
      try {
        return { video: await ctx.video(mdl(n), prompt, opts, img) };
      } catch (e) {
        if (attempt > 0) throw e;
        if (!submitRefused(e)) throw e; // it may have been accepted, or paid for: no second job
        const msg = e.message || "";
        const cap = AUDIO_CAP_RE.exec(msg);
        if (cap && AUDIO_DURATION_RE.test(msg)) {
          trimSec = Math.min(60, Math.max(1, parseFloat(cap[1]) - 0.1)); // the model told us its real cap
        } else if (TOO_LARGE_RE.test(msg)) {
          trimSec = 15; // oversize local clip → safe default (a 30s guess can re-trip a 30s-cap avatar)
        } else if (TWO_VOICES_RE.test(msg)) {
          throw new NanoodleError("This avatar model needs two separate audio tracks (multi-speaker). Pick a single-speaker avatar model.", { code: "unsupported-model-input" });
        } else throw e;
      }
    }
  },

  async music(n, inp, ctx) {
    const text = promptOf(n, inp);
    return { audio: await ctx.audio(mdl(n), text, audioParams(n, ctx?.catalog)) };
  },

  async tts(n, inp, ctx) {
    const text = promptOf(n, inp);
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
    let singleImage = image || null;
    const views = collectPorts(inp, EDIT_IMG_RE);
    if (!mesh && mods.image && views.length > 1) {
      const spec = model3dViewSpec(model, ctx);
      if (spec && views.length >= spec.min) {
        const fitted = [];
        for (const v of views.slice(0, spec.cap)) fitted.push(await fitImage(v, ctx, "view image"));
        guardRefsSize(fitted);
        // Do not mix wired views with a stale input saved under another model.
        for (const key of ["images", "image_urls", "imageDataUrl", "image_url"]) delete extra[key];
        extra[spec.key] = fitted;
        singleImage = null;
        if (views.length > spec.cap) {
          noteDropped(ctx, "dropped " + (views.length - spec.cap) + " view image(s) over this model's limit of " + spec.cap);
        }
      } else {
        noteDropped(ctx, spec
          ? "this model needs at least " + spec.min + " views for multi-view — using the first image only"
          : "extra view image(s) ignored — this model takes a single image");
      }
    }
    if (singleImage) singleImage = await fitImage(singleImage, ctx, "source image");
    const result = await ctx.video(model, mods.text ? prompt : "", {
      extra,
      mediaKind: "model3d",
      wantAssets: true,
    }, singleImage);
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
