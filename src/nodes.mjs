import { slice3d, renderSpriteStack } from "./sprite-stack.mjs";
import { imageModelOpts } from "./image-options.mjs";
import { isUnset } from "./unset.mjs";
import { NanoodleError } from "./errors.mjs";
import { catItem, chatModelCan, pricingAdvertisesRefs, model3dInputMods, MODEL3D_IMAGE_DEFAULT } from "./catalog.mjs";
import { IMG_PORT_RE, EDIT_IMG_RE, REF_PORT_RE, CLIP_PORT_RE, VID_PORT_RE, optionalNode } from "./graph.mjs";
import { MEDIA_INLINE_MAX } from "./media.mjs";
import {
  resizeCropImage, trimAudioToWav, extractAudioToWav,
  extractVideoFrames, concatVideos, muxSoundtrack, maskToSource, fitImageInline, fitImageJpeg,
  compositeImages, depthShiftVideo,
} from "./local-media.mjs";
import { assetOutputs } from "./client.mjs";
import { decideRun, decideImageLimits } from "./decide.mjs";
import { cleanVoiceRun, CLEANVOICE_DEFAULT_MODEL } from "./cleanvoice.mjs";
import { runEndpoint } from "./endpoint.mjs";

function mdl(n) {
  const m = String((n.fields && n.fields.model) || "").trim();
  if (!m) throw new NanoodleError(`pick a model first (node ${n.id})`);
  return m; // model strings pass through VERBATIM — endpoint choice is by node TYPE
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
    .map((k) => inp[k])
    .filter(Boolean);
}

/**
 * Edit models that demand a FIXED, ORDERED set of input images. Nothing in the live catalog
 * declares a minimum — a full 215-model scan (2026-07-31) found no min_items/min_input_images
 * field, only free text — so the roles live here. The order IS the slot order: role 1 = the
 * `image` port, role 2 = `image2`, … (flux vto auto-detects the wearer either way, but a
 * garment-first send drifts the identity toward the garment photo's model).
 */
export const IMG_INPUT_ROLES = {
  "flux-pro/v1/vto": ["person", "garment"],
};

const imgSlot = (i) => (i === 1 ? "image" : "image" + i); // slot index → EDIT_IMG_RE port name

/**
 * Refuse a role-model edit BEFORE the paid call unless every slot is wired. Read the RAW inp
 * keys, never collectPorts: that compacts (.filter(Boolean)), so wiring only `image2` promotes
 * the garment into the person slot and buys a silently wrong result.
 */
function guardInputRoles(model, inp) {
  const roles = IMG_INPUT_ROLES[String(model || "").trim()];
  if (!roles) return;
  const missing = roles.filter((r, i) => !inp[imgSlot(i + 1)]);
  if (!missing.length) return;
  const slots = roles.map((r, i) => `${r} (${imgSlot(i + 1)})`).join(", ");
  throw new NanoodleError(
    `${model} needs ${roles.length} images: ${slots} — ${roles.length - missing.length} wired (missing: ${missing.join(", ")})`,
  );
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

function promptOf(n, inp, errMsg) {
  const raw = inp.prompt != null ? inp.prompt : n.fields.prompt != null ? n.fields.prompt : "";
  const p = String(raw).trim();
  if (!p && errMsg) throw new NanoodleError(errMsg);
  return p;
}

/**
 * Wired audio data: URL → OpenAI-style inline input_audio part (base64 body, no data: prefix).
 * Callers must inline https URLs first (ctx.fetchMedia) — the spec mandates base64 bytes, and
 * shipping a raw URL string as "base64 data" makes a paid call with garbage audio.
 */
function audioInputPart(url) {
  if (typeof url !== "string" || !url) return null;
  if (!/^data:/i.test(url)) {
    throw new NanoodleError("audio input must be a data: URL — download the clip and inline it before building the chat part");
  }
  if (url.length > MEDIA_INLINE_MAX) {
    throw new NanoodleError("audio clip is too large to inline (~4 MB send limit) — use a shorter clip");
  }
  const comma = url.indexOf(",");
  const head = comma >= 0 ? url.slice(0, comma) : "";
  const data = comma >= 0 ? url.slice(comma + 1) : url;
  const mt = head.match(/data:([^;]+)/);
  let fmt = ((mt && mt[1] ? mt[1].split("/")[1] : "") || "wav").toLowerCase();
  if (fmt === "mpeg" || fmt === "mp3") fmt = "mp3";
  else if (fmt === "x-wav" || fmt === "wave") fmt = "wav";
  return { type: "input_audio", input_audio: { data, format: fmt } };
}

function llmOpts(n) {
  const f = n.fields, o = {};
  if (f.temperature != null && f.temperature !== "") o.temperature = +f.temperature;
  // maxTokens is opt-in (D1 ruling, 2026-11-18): absent by default, honored
  // exactly when the node sets it — twin of nanoodle-py _run_llm (truthy +
  // numeric → int(float(v)); non-numeric degrades gracefully, sends nothing).
  // A blank or zero cap (" ", "0") is no cap, as the estimate prices it (isUnset).
  if (!isUnset(f.maxTokens) && Number.isFinite(+f.maxTokens)) o.max_tokens = Math.trunc(+f.maxTokens);
  if (f.format === "JSON") o.response_format = { type: "json_object" };
  if (f.reasoningEffort && f.reasoningEffort !== "default") o.reasoning_effort = f.reasoningEffort;
  if (f.showThinking === true || f.showThinking === "true") o.showThinking = true;
  return o;
}

/* ---------- LoRA (image/video style adapters) — verbatim behavior from the app runtime ----------
   HuggingFace + any direct .safetensors URL; the URL is forwarded to NanoGPT and pulled
   server-side. CivitAI links are signed/login-gated, so we reject them with guidance BEFORE
   the paid call instead of eating a charged 422. */
function normalizeLoraUrl(raw) {
  let u = String(raw || "").trim();
  if (!u) return "";
  if (/\b(civitai\.com|civitai\.red|civit\.ai)\b/i.test(u)) {
    throw new NanoodleError("CivitAI links can't be fetched directly — download the .safetensors and re-host it (e.g. on HuggingFace), then paste that URL.");
  }
  if (/(^|\/\/|\.)huggingface\.co\//i.test(u)) {
    u = u.replace("/blob/", "/resolve/");
    if (!/\/resolve\/.+\.safetensors(\?|$)/i.test(u)) {
      throw new NanoodleError("Link the .safetensors file on HuggingFace: open it and use Copy download link (…/resolve/main/your-lora.safetensors).");
    }
    return u;
  }
  if (/^[\w.-]+\/[\w.-]+$/.test(u)) {
    throw new NanoodleError("That looks like a HuggingFace repo id — open the .safetensors file and copy its download link (…/resolve/main/your-lora.safetensors).");
  }
  if (!/^https?:\/\//i.test(u)) {
    throw new NanoodleError("LoRA must be a direct https URL to a .safetensors file (HuggingFace or any host).");
  }
  return u;
}

function loraFamily(model) {
  const m = String(model || "");
  if (/spicy/i.test(m)) return null;
  if (/p-h3-image/i.test(m)) return "ph3"; // wavespeed p-h3-image: lora_url_1..3 (ids lack "lora")
  if (/p-image/i.test(m)) return "pimage";
  if (/klein/i.test(m)) return "flux2klein";
  if (/flux-2/i.test(m)) return "flux2dev";
  if (/z-image/i.test(m)) return "zimage";
  if (/ltx/i.test(m)) return "ltx";
  if (/minimax-h3/i.test(m)) return "h3";
  if (/anima/i.test(m) && /lora/i.test(m)) return "anima";
  if (/qwen-image-2\.1/i.test(m) && /lora/i.test(m)) return "qwen21";
  if (/lora/i.test(m)) return /krea/i.test(m) ? "krea" : "flux";
  return null;
}

function loraKind(type) { return (type === "image" || type === "edit" || type === "inpaint") ? "image" : "video"; }

function imageTakesLora(id) {
  id = String(id || "");
  if (/inpaint/i.test(id)) return false;
  // twin of the app's imageTakesLora (nanoodle #732, #764): flux-2-klein-* is lora-capable;
  // FLUX.3 Klein text-to-image (base + distilled) gained lora_url_1..3 in the catalog on
  // 2026-10-27, but FLUX.3 Klein edit-image still takes no lora_url
  if (/flux-2-klein/i.test(id)) return true;
  if (/flux-3\/klein\/(base\/)?text-to-image/i.test(id)) return true;
  if (/minimax-h3\/(text-to-image|image-edit)/i.test(id)) return true;
  if (/p-h3-image/i.test(id)) return true; // Pruna P-H3 Image (2026-11-05): lora_url_1..3
  return /(^|[-\/])lora($|[-\/])/i.test(id);
}

// name-based check (video by family, image by allow-list) — the editor already gated LoRA
// input to truly lora-capable models, so this stays in lockstep without a live catalog
function modelTakesLora(kind, id) {
  if (!id || loraFamily(id) == null) return false;
  return kind === "video" ? true : imageTakesLora(id);
}

function loraCap(model) {
  switch (loraFamily(model)) {
    case "flux2dev": return 4;
    case "flux2klein": case "zimage": case "ltx": case "krea": case "h3": case "anima": case "qwen21": case "ph3": return 3;
    default: return 1; // flux-lora, pimage — single slot
  }
}

function nodeLoras(n) {
  if (Array.isArray(n.fields.loras)) return n.fields.loras;
  if ((n.fields.loraUrl || "").trim() || (n.fields.loraStrength || "") !== "") {
    return [{ url: n.fields.loraUrl || "", strength: n.fields.loraStrength || "" }]; // legacy single-slot fields
  }
  return [];
}

function loraBodyFor(model, items) {
  const fam = loraFamily(model), sc = (v) => (isNaN(v) ? 1 : v);
  if (fam === "pimage") return { lora_weights: items[0].url, lora_scale: sc(items[0].scale) };
  if (fam === "flux2dev" || fam === "flux2klein" || fam === "zimage" || fam === "ltx" || fam === "krea" || fam === "h3" || fam === "anima" || fam === "qwen21" || fam === "ph3") {
    const b = {};
    items.forEach((it, i) => { b["lora_url_" + (i + 1)] = it.url; b["lora_scale_" + (i + 1)] = sc(it.scale); });
    return b;
  }
  if (items.length === 1) return { lora_url: items[0].url, lora_strength: sc(items[0].scale) };
  return { loras: items.map((it) => ({ path: it.url, scale: sc(it.scale) })) };
}

/** LoRA body params for a node (SPEC-engine "+ LoRA params"): {} when the model takes none. */
export function loraParams(n) {
  if (!modelTakesLora(loraKind(n.type), n.fields.model)) return {};
  const rows = nodeLoras(n).filter((r) => r && (r.url || "").trim());
  if (!rows.length) return {};
  const items = rows.slice(0, loraCap(n.fields.model)).map((r) => ({
    url: normalizeLoraUrl(r.url),
    scale: (r.strength == null || r.strength === "") ? 1 : Number(r.strength),
  }));
  return loraBodyFor(n.fields.model, items);
}

/* ---------- custom-civitai AIR normalization/validation (pre-charge, mirrors the app) ---------- */
function normalizeCustomCivitaiAir(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^civitai:\d+@\d+/i.test(s)) return s.replace(/^civitai:/i, "civitai:");
  if (/^persona:\d+@\d+/i.test(s)) return s.replace(/^persona:/i, "persona:");
  if (/^runware:[^\s@]+@[^\s@]+$/i.test(s)) return s.replace(/^runware:/i, "runware:");
  const bare = /^(\d+)@(\d+)$/.exec(s);
  if (bare) return "civitai:" + bare[1] + "@" + bare[2];
  const mid = /civitai\.com\/models\/(\d+)/i.exec(s);
  const vid = /[?&]modelVersionId=(\d+)/i.exec(s);
  if (mid && vid) return "civitai:" + mid[1] + "@" + vid[1];
  return s;
}

function isValidCustomAir(air) {
  return /^(civitai:\d+@\d+|persona:\d+@\d+|runware:[^\s@]+@[^\s@]+)$/i.test(air);
}

// FLUX-family platform AIRs are guidance-distilled (CFG=1) — a negative prompt has no effect, so
// omit it. Ids: 100/101 FLUX.1, 103/104 depth/canny, 106 kontext, 107 krea, 111 SRPO, 160 Flex.1,
// 400 FLUX.2/klein. Mirrors the app.
function airTakesNegative(air) { return !/^runware:(100|101|103|104|106|107|111|160|400)@/i.test(String(air || "")); }

// The NanoGPT catalog also lists AIR-style ids as DIRECT models (e.g. persona:376130@2456367) —
// same Runware path, same negative_prompt support, same FLUX gate.
function airModelTakesNegative(model) {
  const m = String(model || "");
  return /^(persona:|civitai:|runware:)/i.test(m) && airTakesNegative(m);
}

/** The size an image request sends: the node's, else 1024x1024 when it is blank or zero (isUnset), as the estimate prices it. */
function imageSize(n) { return isUnset(n.fields.size) ? "1024x1024" : n.fields.size; }

/** Per-call image extras: LoRA params + fixed seed (when numeric) + custom-civitai AIR. */
function imgExtra(n) {
  const e = { ...imageModelOpts(n.fields.modelOpts), ...loraParams(n) };
  const s = n.fields.seed;
  if (s != null && String(s).trim() !== "" && !isNaN(Number(s))) e.seed = Number(s);
  if (n.fields.model === "custom-civitai") {
    const air = normalizeCustomCivitaiAir(n.fields.customCivitaiAir);
    if (!air) throw new NanoodleError("select a CivitAI model — pick a preset or paste an AIR (civitai:/runware:/persona:…)");
    if (!isValidCustomAir(air)) {
      throw new NanoodleError("AIR must look like civitai:MODEL@VERSION, runware:id@rev, or persona:MODEL@VERSION");
    }
    e.customCivitaiAir = air;
    // snake_case only — negativePrompt (camelCase) is silently dropped by the API; same-seed
    // probe on persona:376130@2456367 confirmed negative_prompt reaches the sampler (2026-07-18)
    const np = String(n.fields.negativePrompt || "").trim();
    if (np && airTakesNegative(air)) e.negative_prompt = np;
  } else if (airModelTakesNegative(n.fields.model)) {
    const np = String(n.fields.negativePrompt || "").trim();
    if (np) e.negative_prompt = np;
  }
  // FIBO 1.5: size is 1mp/4mp; shape rides as aspect_ratio. Only this advertised id —
  // leftover fields.aspect after a model swap must not go out on Muse/Recraft/etc.
  // Marketing /api/models additionalParams.aspect_ratio (v1 image-models still omits it).
  if (n.fields.model === "bria/fibo-generate-1.5/text-to-image") {
    const av = (n.fields.aspect != null && n.fields.aspect !== "") ? n.fields.aspect : "1:1";
    if (av !== "") e.aspect_ratio = String(av);
  }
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
  if (spec && spec.key) {
    opts.refImages = refs.slice(0, spec.cap);
    opts.refKey = spec.key;
    if (refs.length > spec.cap && ctx && ctx.progress) {
      ctx.progress("dropped " + (refs.length - spec.cap) + " reference image(s) over this model's limit of " + spec.cap);
    }
  } else if (ctx && ctx.progress) {
    ctx.progress("reference image(s) ignored — this model doesn't support them");
  }
}

function videoSourceOpts(url) {
  return /^https?:/i.test(url) ? { videoUrl: url } : { videoDataUrl: url };
}

function audioSourceOpts(url) {
  return /^https?:/i.test(url) ? { audioUrl: url } : { audioDataUrl: url };
}

const nonEmpty = (v) => v != null && String(v).trim() !== "";

/**
 * Faithful to the app's collectAudioParams: only-when-nonempty, defaults omitted,
 * then fields.extraJson merged verbatim last. With an opt-in catalog, the cat:*
 * applies gates match play: a param is dropped only when the chosen model is IN
 * the catalog and doesn't advertise it (duration needs a min/max_duration range;
 * remix duration additionally needs per-second pricing; tts voice needs a voice
 * list). No catalog → send-everything fallback, exactly like an offline export.
 */
function audioParams(n, ctx) {
  const f = n.fields, body = {};
  const num = (v) => { const x = Number(v); return isNaN(x) ? null : x; };
  const m = catItem(ctx && ctx.catalog, "audio", f.model);
  const sp = (m && m.supported_parameters) || null;
  const durOk = !sp || (sp.min_duration != null && sp.max_duration != null);                                     // cat:duration
  const secDurOk = !sp || (sp.min_duration != null && sp.max_duration != null && +((m.pricing || {}).per_second) > 0); // cat:secduration
  const voiceOk = !sp || (Array.isArray(sp.voices) && sp.voices.length > 0);                                     // cat:voices
  // Yue2 catalogs the file type as output_format (mp3/wav/flac). The OpenAI response_format
  // key is ignored, so a wav/flac choice came back as mp3. No output_format in the catalog
  // (or no catalog) keeps the old response_format send.
  const putFormat = (fmt) => {
    if (!nonEmpty(fmt)) return;
    const of = sp && sp.output_format;
    const values = of && Array.isArray(of.values) ? of.values : null;
    if (values) {
      if (values.indexOf(fmt) < 0) return;
      const def = of.default != null ? of.default : "mp3";
      if (fmt === def) return;
      body.output_format = fmt;
      return;
    }
    if (fmt !== "mp3") body.response_format = fmt;
  };
  if (n.type === "music") {
    if (nonEmpty(f.lyrics)) body.lyrics = f.lyrics;
    if (f.instrumental === true || f.instrumental === "true") body.instrumental = true;
    // A zero or false length (isUnset) is no length: left out, as the estimate prices it.
    if (!isUnset(f.duration) && num(f.duration) != null && durOk) body.duration = num(f.duration);
    if (nonEmpty(f.negative_prompt)) body.negative_prompt = f.negative_prompt;
    if (nonEmpty(f.seed) && num(f.seed) != null) body.seed = num(f.seed);
    putFormat(f.response_format);
  } else if (n.type === "tts") {
    if (nonEmpty(f.voice) && voiceOk) body.voice = f.voice;
    if (nonEmpty(f.speed) && num(f.speed) != null && num(f.speed) !== 1) body.speed = num(f.speed); // omit when 1
    if (nonEmpty(f.instructions)) body.instructions = f.instructions;
    putFormat(f.response_format);
  } else if (n.type === "remix") {
    if (nonEmpty(f.lyrics)) body.lyrics = f.lyrics;
    if (!isUnset(f.duration) && num(f.duration) != null && secDurOk) body.duration = num(f.duration);
    // Format is a remix knob only when the catalog lists output_format (Yue2 music-to-music).
    // A cover model with no such key must not receive a stale response_format.
    const of = sp && sp.output_format;
    const fmtListed = !!(of && Array.isArray(of.values) && of.values.length);
    if (!sp || fmtListed) putFormat(f.response_format);
  }
  if ((f.extraJson || "").trim()) {
    try { Object.assign(body, JSON.parse(f.extraJson)); }
    catch { throw new NanoodleError("advanced params: invalid JSON in extraJson"); }
  }
  // Re-enforce the surface-one-track contract AFTER extraJson (twin of the app runtime): advanced
  // params can reintroduce number_of_songs / generation_count / n and bill N songs while the runner
  // only keeps the single returned URL. Drop every song-count key (omit = one track at the model
  // default). remix shares the extraJson escape hatch and surfaces one URL too — same clamp.
  if (n.type === "music" || n.type === "remix") {
    for (const k of Object.keys(body)) {
      if (/^(number_of_songs|n|num_songs|song_count|generation_count|generation_count_parameter)$/i.test(k)
        || /generation_count|num_?songs|song_?count/i.test(k)) delete body[k];
    }
  }
  return body;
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
    throw new NanoodleError("reference images too large (~4 MB combined limit) — use fewer or smaller images");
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

/**
 * Per-node executors. Each: async run(node, inp, ctx) → out map keyed by output port name.
 * `node.fields` already carries wired field overrides + user inputs + settings.
 * ctx = { chat, image, video, audio, transcribe, progress } (cost/poll wired by the engine).
 */
export const RUNNERS = {
  "slice-3d": slice3d,
  "sprite-stack-render": renderSpriteStack,
  async text(n) { return { text: n.fields.text || "" }; },

  async upload(n) {
    if (!n.fields.image) {
      if (optionalNode(n)) return { image: "" }; // skipped optional input — consumers drop empty media (collectPorts)
      throw new NanoodleError("no image — this Image input has no image");
    }
    return { image: articleMedia(n.fields.image) };
  },
  async aupload(n) {
    if (!n.fields.audio) {
      if (optionalNode(n)) return { audio: "" };
      throw new NanoodleError("no audio — this Audio input has no clip");
    }
    return { audio: articleMedia(n.fields.audio) };
  },
  async vupload(n) {
    if (!n.fields.video) {
      if (optionalNode(n)) return { video: "" };
      throw new NanoodleError("no video — this Video input has no clip");
    }
    return { video: articleMedia(n.fields.video) };
  },
  async mupload(n) {
    if (!n.fields.model) {
      if (optionalNode(n)) return { model: "" };
      throw new NanoodleError("no 3D file — drop a .glb first");
    }
    return { model: n.fields.model };
  },

  async choice(n) {
    const opts = String(n.fields.options || "").split("\n").map((s) => s.trim()).filter(Boolean);
    const sel = n.fields.selected;
    const val = sel != null && opts.indexOf(sel) >= 0 ? sel : opts[0] || "";
    if (!val) throw new NanoodleError("no options — this Choice has no options to pick from");
    return { text: val };
  },

  async join(n, inp) {
    const sep = (n.fields.sep != null ? n.fields.sep : " ").replace(/\\n/g, "\n");
    return { text: [inp.a, inp.b].filter((v) => v != null && v !== "").join(sep) };
  },

  // ---- local media (pure-JS first like the browser; ffmpeg soft fallback) ----

  async resize(n, inp, ctx) {
    if (!inp.image) throw new NanoodleError("no image input");
    const media = mediaOpts(ctx);
    return {
      image: await resizeCropImage(inp.image, n.fields.mode || "fit", n.fields.width, n.fields.height, media),
    };
  },

  async vframes(n, inp, ctx) {
    if (!inp.video) throw new NanoodleError("no video input");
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
    if (urls.length < 2) throw new NanoodleError("composite: wire at least two images");
    const media = mediaOpts(ctx);
    return {
      image: await compositeImages(urls, {
        layout: n.fields.layout || "over",
        gap: parseFloat(n.fields.gap) || 0,
        background: n.fields.background || "transparent",
      }, media),
    };
  },

  async render3d(n, inp, ctx) {
    if (!inp.model) throw new NanoodleError("render3d: connect a model first");
    // Keep the headless driver and its module-relative assets out of the classic browser bundle.
    if (!globalThis.process?.versions?.node) throw new NanoodleError("render3d requires a Node.js executor with Chromium");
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
    if (clips.length < 2) throw new NanoodleError("wire at least two clips to combine");
    const dedup = n.fields.dedup == null || /^(true|1)$/i.test(String(n.fields.dedup));
    const media = mediaOpts(ctx);
    return { video: await concatVideos(clips, dedup, { ...media, onProgress: ctx && ctx.progress }) };
  },

  async soundtrack(n, inp, ctx) {
    if (!inp.video) throw new NanoodleError("no video input");
    if (!inp.audio) throw new NanoodleError("no audio input");
    const loop = /^(true|1)$/i.test(String(n.fields.loop));
    const media = mediaOpts(ctx);
    return { video: await muxSoundtrack(inp.video, inp.audio, loop, { ...media, onProgress: ctx && ctx.progress }) };
  },

  async depthshift(n, inp, ctx) {
    if (!inp.image) throw new NanoodleError("no image input");
    if (!inp.depth) throw new NanoodleError("no depth input — wire a depth map (e.g. model3d's depth port from MoGe)");
    const media = mediaOpts(ctx);
    const video = await depthShiftVideo(inp.image, inp.depth, {
      frames: +n.fields.frames || 24,
      shiftX: n.fields.shiftX ?? 24,
      shiftY: +n.fields.shiftY || 0,
      fps: +n.fields.fps || 24,
    }, { ...media, onProgress: ctx && ctx.progress });
    return { video };
  },

  async trim(n, inp, ctx) {
    if (!inp.audio) throw new NanoodleError("no audio input");
    const start = parseFloat(n.fields.start) || 0;
    const length = parseFloat(n.fields.length);
    return { audio: await trimAudioToWav(inp.audio, start, Number.isFinite(length) ? length : 30, 16000, mediaOpts(ctx)) };
  },

  async extractaudio(n, inp, ctx) {
    if (!inp.video) throw new NanoodleError("no video input");
    const start = parseFloat(n.fields.start) || 0;
    const lenRaw = parseFloat(n.fields.length);
    const length = (Number.isFinite(lenRaw) && lenRaw > 0) ? lenRaw : 0;
    return { audio: await extractAudioToWav(inp.video, start, length, 16000, mediaOpts(ctx)) };
  },

  async llm(n, inp, ctx) {
    const prompt = promptOf(n, inp, "no prompt");
    // Wired image ports: a text-only chat model can't see the pictures and NanoGPT still
    // bills the image tokens, so drop them for a KNOWN text-only model and note it —
    // mirrors play's chatModelCan("vision") / editor modelSupportsImages gate (permissive
    // for catalog-absent models; twin of the audio gate below).
    const allImgs = collectPorts(inp, IMG_PORT_RE);
    const seesImages = chatModelCan(ctx.catalog, mdl(n), "vision");
    const imgs = seesImages
      ? await Promise.all(allImgs.map((u) => fitImage(u, ctx, "wired image")))
      : [];
    if (allImgs.length && !seesImages) ctx.progress("image(s) ignored — this model is text-only");
    // hosted audio (music/tts nodes return https CDN URLs verbatim) → download + inline as base64:
    // the chat input_audio part carries bytes, never a URL
    let audioPart = null;
    if (inp.audio) {
      // a KNOWN text-only model can't hear the (large, still-billed) input_audio part — drop it
      // and note it; permissive for catalog-absent models (mirrors play's chatModelCan gate)
      if (chatModelCan(ctx.catalog, mdl(n), "audio_input")) {
        const audioSrc = /^https?:/i.test(inp.audio) ? await ctx.fetchMedia(inp.audio) : inp.audio;
        audioPart = audioInputPart(audioSrc);
      } else {
        ctx.progress("audio ignored — this model is text-only");
      }
    }
    const messages = chatMessages(n, prompt, imgs, audioPart);
    // JSON response_format on a non-structured_output model bills but returns empty — strip it
    const opts = llmOpts(n);
    if (opts.response_format && !chatModelCan(ctx.catalog, mdl(n), "structured_output")) delete opts.response_format;
    return { text: await ctx.chat(messages, mdl(n), opts) };
  },

  async vision(n, inp, ctx) {
    if (!inp.image) throw new NanoodleError("no image input");
    const q = (n.fields.q || "Describe this image.").trim();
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
    const it = catItem(ctx.catalog, "chat", model);
    // a catalog row WITHOUT decision_input (e.g. the non-detailed /api/v1/models list) is "unknown", not text-only
    const lim = decideImageLimits(it && it.decision_input, !!(it && it.decision_input));
    const fit = (u, maxDim, budget) => fitImageJpeg(u, maxDim, budget, mediaOpts(ctx));
    return decideRun(n.fields || {}, model, inp.text, collectPorts(inp, IMG_PORT_RE), lim, (body) => ctx.decide(body), fit);
  },

  async image(n, inp, ctx) {
    const prompt = promptOf(n, inp, "no prompt");
    let want = Math.max(1, parseInt(n.fields.variations, 10) || 1);
    // clamp to the model's real max output (catalog item present but silent → 1, the
    // conservative default; absent → unclamped) so we never bill for surplus images
    const catIt = catItem(ctx.catalog, "image", mdl(n));
    if (catIt) want = Math.min(want, (catIt.supported_parameters && catIt.supported_parameters.max_output_images) || 1);
    const urls = await ctx.image({ prompt, model: mdl(n), size: imageSize(n), extra: imgExtra(n), n: want, multi: true });
    const sel = Math.min(Math.max(0, parseInt(n.fields.sel, 10) || 0), urls.length - 1);
    return { image: urls[sel], images: urls };
  },

  async edit(n, inp, ctx) {
    guardInputRoles(n.fields.model, inp); // role models: refuse holes before spending
    let imgs = collectPorts(inp, EDIT_IMG_RE);
    if (!imgs.length) throw new NanoodleError("no image input");
    // cap to the model's max_input_images (item present but silent → 1; absent → no cap):
    // a baked graph can carry more refs than a later-swapped model composites
    const m = catItem(ctx.catalog, "image", n.fields.model);
    if (m) {
      const mi = m.supported_parameters && m.supported_parameters.max_input_images;
      const cap = mi > 0 ? mi : 1;
      if (imgs.length > cap) {
        ctx.progress(`dropped ${imgs.length - cap} image(s) over this model's limit`);
        imgs = imgs.slice(0, cap);
      }
    }
    const prompt = promptOf(n, inp);
    if (!prompt && !/upscal/i.test(n.fields.model || "")
        && !(n.fields.model === "ideogram/vector" && n.fields.modelOpts?.vector_operation === "convert")) throw new NanoodleError("no edit instruction");
    imgs = await Promise.all(imgs.map((u) => fitImage(u, ctx, "source image")));
    guardRefsSize(imgs);
    const src = imgs.length > 1 ? imgs : imgs[0]; // array → multi-image composite; string → single edit
    return multiOut(await ctx.image({ prompt, model: mdl(n), size: imageSize(n), imageDataUrl: src, extra: imgExtra(n), multi: true, items: true }));
  },

  async inpaint(n, inp, ctx) {
    const source = inp.image != null ? inp.image : n.fields.image;
    const rawMask = inp.mask != null ? inp.mask : n.fields.mask;
    if (!source) throw new NanoodleError("no image — supply the image to repaint");
    if (!rawMask) throw new NanoodleError("no mask — supply a B/W mask (white = repaint)");
    const prompt = promptOf(n, inp, "no prompt — say what to paint into the masked area");
    // Match play.html maskToSource: composite mask onto black at the source's pixel size.
    // ctx.maskToSource lets a browser host inject its canvas compositor (handles JPEG/WebP
    // sources the pure-PNG path can't, where ffmpeg isn't an option).
    const mask = await (ctx.maskToSource || maskToSource)(rawMask, source, mediaOpts(ctx));
    return multiOut(await ctx.image({ prompt, model: mdl(n), size: imageSize(n), imageDataUrl: source, maskDataUrl: mask, extra: imgExtra(n), multi: true, items: true }));
  },

  async tvideo(n, inp, ctx) {
    const prompt = promptOf(n, inp, "no prompt");
    const opts = { ...videoDims(n, ctx), lora: loraParams(n), extra: n.fields.modelOpts || {}, wantAssets: true };
    applyRefs(opts, collectPorts(inp, REF_PORT_RE), n, ctx);
    return videoOut(await ctx.video(mdl(n), prompt, opts, null));
  },

  async ivideo(n, inp, ctx) {
    if (!inp.image) throw new NanoodleError("no image input");
    const prompt = promptOf(n, inp);
    const opts = { ...videoDims(n, ctx), lora: loraParams(n), extra: n.fields.modelOpts || {}, wantAssets: true };
    if (inp.endframe) opts.last_image = await fitImage(inp.endframe, ctx, "end frame");
    return videoOut(await ctx.video(mdl(n), prompt, opts, await fitImage(inp.image, ctx, "source image")));
  },

  async vedit(n, inp, ctx) {
    if (!inp.video) throw new NanoodleError("no video input");
    const prompt = promptOf(n, inp);
    const extra = { ...(n.fields.modelOpts || {}) };
    const item = catItem(ctx && ctx.catalog, "video", n.fields.model);
    const sp = item?.supported_parameters || {};
    if (item && !(sp.parameters || sp).background_image) delete extra.background_image;
    else if (inp.background) {
      if ((extra.output_format || "mp4") !== "mp4") throw new NanoodleError("Choose MP4 to use a background image.");
      if (!/^https:\/\/\S+$/i.test(inp.background)) throw new NanoodleError("Use the sample background or connect an image with a public HTTPS URL.");
      extra.background_image = inp.background;
    }
    // A model the catalog KNOWS lacks the keyframes param never receives one —
    // neither the wire (below) nor a stored modelOpts copy from an earlier
    // keyframes model. Catalog miss: unknowable, the blob rides as authored.
    if (catItem(ctx && ctx.catalog, "video", n.fields.model) && !vEditTakesKeyframes(ctx && ctx.catalog, n.fields.model)) delete extra.keyframes;
    const opts = { ...videoSourceOpts(inp.video), ...videoDims(n, ctx), lora: loraParams(n), extra };
    applyRefs(opts, collectPorts(inp, REF_PORT_RE), n, ctx); // ref wires (seedance video-edit family) — same key/cap resolution as tvideo
    // Character image (image+video->video motion-control / replace models, e.g. Wan 2.2 Animate):
    // the wired still rides as imageDataUrl next to the driver video. Gated on the catalog so a
    // stale wire left after a swap to a plain v2v model is never sent; catalog miss → send (the
    // wire was authored deliberately, same permissive-ON stance as ivideo's endframe).
    const image = inp.image && vEditTakesImage(ctx && ctx.catalog, n.fields.model) ? await fitImage(inp.image, ctx, "character image") : null;
    // Keyframe still (models whose catalog declares a `keyframes` array param — LTX-2.5
    // Shot Edit REQUIRES one): the wired still and the node's keyframeTime field become
    // keyframes:[{time, image_url}] on the request; client.video applies them after
    // modelOpts, so the wire wins over any stored copy. Gated on the catalog so a stale
    // wire left after a swap to a model without the param is never sent; catalog miss →
    // send (the wire was authored deliberately, same stance as the character still).
    if (inp.keyframe && vEditTakesKeyframes(ctx && ctx.catalog, n.fields.model)) {
      opts.keyframes = [{ time: keyframeTimeOf(n), image_url: await fitImage(inp.keyframe, ctx, "keyframe image") }];
    }
    opts.wantAssets = true;
    return videoOut(await ctx.video(mdl(n), prompt, opts, image));
  },

  async lipsync(n, inp, ctx) {
    // Portrait required only for image_to_video avatars. Preset-only talking avatars (audio→video,
    // catalog image_to_video false — e.g. HeyGen Avatar V) run from the preset + audio alone, and a
    // wired image is NOT forwarded. Catalog miss / no catalog keeps the portrait requirement.
    // Twin of play's built-in lipsync runner (nanoodle #733).
    const needsPortrait = avatarNeedsPortrait(ctx && ctx.catalog, String((n.fields && n.fields.model) || "").trim());
    if (needsPortrait && !inp.image) throw new NanoodleError("no image input");
    if (!inp.audio) throw new NanoodleError("no audio input");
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
            throw new NanoodleError("This avatar model accepts about " + Math.round(trimSec) + "s of audio, but the source track can't be downloaded to trim (the provider's audio CDN blocks it). Shorten it at the source — e.g. set the Music node's length to " + Math.round(trimSec) + "s or less — or use a Speech node (its audio can be trimmed).");
          }
          throw e;
        }
        opts = { audioDataUrl: trimmed };
      } else {
        opts = audioSourceOpts(inp.audio);
      }
      Object.assign(opts, videoDims(n, ctx));
      opts.extra = n.fields.modelOpts || {};
      try {
        return { video: await ctx.video(mdl(n), prompt, opts, img) };
      } catch (e) {
        if (attempt > 0) throw e;
        const msg = (e && e.message) || "";
        if ((e && e.runId != null) || /^video failed:/i.test(msg)) throw e; // post-submit poll failure: already charged — no second job
        const cap = /up to\s+(\d+(?:\.\d+)?)\s*second/i.exec(msg);
        if (cap && /INVALID_AUDIO_DURATION|audio.{0,15}duration/i.test(msg)) {
          trimSec = Math.min(60, Math.max(1, parseFloat(cap[1]) - 0.1)); // the model told us its real cap
        } else if (/\blarge\b|MEDIA_INLINE|~4 MB|inline/i.test(msg)) {
          trimSec = 15; // oversize local clip → safe default (a 30s guess can re-trip a 30s-cap avatar)
        } else if (/left.{0,6}audio|right.{0,6}audio|left and right/i.test(msg)) {
          throw new NanoodleError("This avatar model needs two separate audio tracks (multi-speaker). Pick a single-speaker avatar model.");
        } else throw e;
      }
    }
  },

  async music(n, inp, ctx) {
    const text = promptOf(n, inp, "no prompt — describe the track");
    return { audio: await ctx.audio(mdl(n), text, audioParams(n, ctx)) };
  },

  async tts(n, inp, ctx) {
    const text = promptOf(n, inp, "no text — give the Speech node something to say");
    return { audio: await ctx.audio(mdl(n), text, audioParams(n, ctx)) };
  },

  async remix(n, inp, ctx) {
    if (!inp.audio) throw new NanoodleError("no audio — wire a source track into the audio port");
    const text = promptOf(n, inp, "no prompt — describe the cover / extension first");
    const model = mdl(n);
    const params = audioParams(n, ctx);
    const hosted = /^https?:/i.test(inp.audio);
    if (/^minimax\/music-cover$/i.test(model) && (hosted || nonEmpty(params.audio_url))) {
      // MiniMax Cover takes a hosted source in audio_url. Keep the manual
      // override used by saved graphs and avoid sending competing sources.
      if (!nonEmpty(params.audio_url)) params.audio_url = inp.audio;
      delete params.audio;
    } else {
      // Leave the generic Remix/inline-audio transport unchanged.
      if (!hosted && inp.audio.length > MEDIA_INLINE_MAX) {
        throw new NanoodleError("source audio is too large to inline (~4 MB send limit) — use a shorter clip");
      }
      params.audio = inp.audio;
    }
    return { audio: await ctx.audio(model, text, params) };
  },

  async transcribe(n, inp, ctx) {
    if (!inp.audio) throw new NanoodleError("no audio input");
    return { text: await ctx.transcribe(mdl(n), inp.audio, (n.fields.language || "auto").trim()) };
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
    if (inp.image && !mods.image && ctx && ctx.progress) {
      ctx.progress("This model takes text only — the image wire stays, but this run ignores it.");
    }
    if (inp.model && !mods.mesh && ctx && ctx.progress) {
      ctx.progress("This model generates from scratch — the model wire stays, but this run ignores it.");
    }
    if (prompt && !mods.text && ctx && ctx.progress) {
      ctx.progress("This model takes an image only — the prompt stays, but this run ignores it.");
    }
    if (mods.mesh && !mesh) throw new NanoodleError("Connect a model first.");
    if (!mods.mesh && mods.image && !mods.text && !image) throw new NanoodleError("Connect an image first.");
    if (!mods.mesh && mods.text && !mods.image && !prompt) throw new NanoodleError("Add a prompt first.");
    if (!mods.mesh && mods.image && mods.text && !image && !prompt) throw new NanoodleError("Add a prompt or connect an image first.");
    const extra = { ...(n.fields.modelOpts || {}) };
    if (mesh) extra.model_url = mesh; // the wire wins over a static modelOpts copy
    // Multi-view (Edge Styles S4): image2… wires are ordered views for the
    // models whose catalog declares an images/image_urls array. The array
    // REPLACES the single image (the catalog's own "use instead of"
    // wording; verified live on tripo3d/v2.5). Below the declared minimum
    // or on a single-image model the extra wires are ignored, with a note.
    let singleImage = image || null;
    const views = collectPorts(inp, EDIT_IMG_RE);
    if (!mesh && mods.image && views.length && !image) {
      throw new NanoodleError("connect the first view to the image port before adding other views");
    }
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
        if (views.length > spec.cap && ctx?.progress) {
          ctx.progress("dropped " + (views.length - spec.cap) + " view image(s) over this model's limit of " + spec.cap);
        }
      } else if (ctx?.progress) {
        ctx.progress(spec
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
    return runEndpoint(n, inp, { fetch: ctx && ctx.fetch, signal: ctx && ctx.signal });
  },
};

/**
 * Does this avatar/lipsync model need a portrait image? True unless the model is in the
 * opt-in catalog and is preset-only (no image_to_video — audio→video talking avatars such as
 * HeyGen Avatar V). Catalog miss → true (the long-standing portrait requirement).
 * Mirrors play's built-in lipsync runner: raw `capabilities.image_to_video` or a normalized `i2v`.
 */
// Video-edit models that take a character/reference still AND a driver video but no text prompt
// (architecture image+video->video: Wan 2.2 Animate replace/animate, Kling / PixVerse motion
// control, P-Video Animate). Text+image+video "unified" models are excluded: for them an image
// usually switches the job to image→video and drops the source clip. Catalog miss → true.
export function vEditTakesImage(catalog, model) {
  const m = catItem(catalog, "video", model);
  if (!m) return true;
  const a = m.architecture || {};
  const mods = Array.isArray(a.input_modalities) ? a.input_modalities : String(a.modality || "").split("->")[0].split("+");
  return mods.includes("image") && mods.includes("video") && !mods.includes("text");
}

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

function avatarNeedsPortrait(catalog, model) {
  const m = catItem(catalog, "video", model);
  return !m || !!((m.capabilities || {}).image_to_video) || !!m.i2v;
}
