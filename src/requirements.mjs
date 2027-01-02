/**
 * What each step must be given before it can work. One set of rules, asked twice: by the preflight,
 * before a run sends anything, and by the step itself once its wires have delivered.
 */
import { checkGameWires, faceSettings, lipSettings } from "./face/settings.mjs";
import { animationSettings } from "./animation-settings.mjs";
import { airParams } from "./air.mjs";
import { LONGEST_MIX, MIX_TOO_LONG, NO_SOUND, startOf } from "./audio-mix.mjs";
import { checkSpeechInstructions, extraParams, remixTrack } from "./audio-params.mjs";
import { readCircuit, refuseFailedBoard } from "./circuit-text.mjs";
import { catItem, chatModelCan, model3dInputMods, modelId, modelOpts, MODEL3D_IMAGE_DEFAULT, takesNoPrompt } from "./catalog.mjs";
import { cleanVoiceSource } from "./cleanvoice.mjs";
import { checkCompareValue, compareText } from "./compare.mjs";
import { decideImageLimits, decideQuestionFor, decideMode } from "./decide.mjs";
import { checkDocument, checkKnownRequest } from "./documents.mjs";
import { endpointResolveTarget, endpointUrlOk } from "./endpoint.mjs";
import { NanoodleError } from "./errors.mjs";
import { fabricProblem, fabricVersion } from "./fabric.mjs";
import { EDIT_IMG_RE, CLIP_PORT_RE, IMG_PORT_RE, NODE_TYPES, SOUND_PORT_RE, VID_PORT_RE, optionalNode, portIdx } from "./graph.mjs";
import { checkFilmWords, checkFinish, checkWords } from "./lettering.mjs";
import { NO_CLIP, NO_SONG, NO_WISH } from "./linked-sound.mjs";
import { checkHeldRecording } from "./long-recording.mjs";
import { loraParams } from "./lora.mjs";
import { INLINE_IMAGE_BUDGET, smallestInline } from "./image-fit.mjs";
import { checkLinks, checkVideoLinks, textKind } from "./link-only.mjs";
import { checkInlineClip, isDataUrl, MEDIA_INLINE_MAX } from "./media.mjs";
import { checkJsonSettings, checkMeshes, checkPaintModel, placePictures, planPictures, settingsInUse } from "./model3d-request.mjs";
import { noEntry } from "./model-lists.mjs";
import { checkNeeds, checkPortCap } from "./model-needs.mjs";
import { videoSettings } from "./model-settings.mjs";
import { AUDIO_LYRICS_MODEL_RE, IMG_INPUT_ROLES, MESH_MODE_MODELS, PROMPT_OPTIONAL_RE, ruleFor } from "./model-rules.mjs";
import { checkMotion } from "./motion.mjs";
import { DESIGN_STEPS, checkDesignSources, designSettings } from "./atelier/settings.mjs";
import { checkDirector } from "./motion-director.mjs";
import { checkFitFields, moveOptions } from "./humanoid/catalog.mjs";
import { checkMotionTargets } from "./motion-wires.mjs";
import { checkMusicFiles } from "./music-files.mjs";
import { checkMaskSource } from "./mask.mjs";
import { checkEachJob, checkEachOption } from "./open-options.mjs";
import { countPictures } from "./picture-sets.mjs";
import { inputMedia } from "./public-link.mjs";
import { checkQrPicture, checkSides, qrContents } from "./qr-code.mjs";
import { boardOf } from "./program-check.mjs";
import { resizeTarget } from "./image-ops.mjs";
import { networkSettings } from "./game-network-settings.mjs";
import { GAME_NETWORK_STEPS, MOTION_FILMS, MOTION_STEPS, SETTING_SPECS } from "./io-specs.mjs";
import { checkHeldLength } from "./sound-limit.mjs";
import { render3dPlan, RENDER3D_CHECKED } from "./render3d-plan.mjs";
import { leastSound } from "./sound-files.mjs";
import { BAD_SPEECH_INPUT, checkSpeechTexts, plannedSpeech, speechOverride } from "./speech-parts.mjs";
import { checkNames, splitText } from "./split-text.mjs";
import { flag, slicePlan, startYaw, turntablePlan, viewSettings } from "./sprite-projection.mjs";
import { transcriptFields, transcriptLanguage, transcriptSource } from "./transcript.mjs";
import { savedDrawing } from "./saved-drawing.mjs";
import { choiceOptions, jsNumber } from "./values.mjs";
import { depthShiftPlan, frameRequest } from "./video-ops.mjs";
import { needsVideoList, voicePairRow } from "./video-jobs.mjs";
import { videoTransitionEffect, videoOverlap } from "./video-transition-options.mjs";
import { checkOverlayStart, NO_LOWER, NO_UPPER } from "./video-overlay.mjs";
import { JSON_PORTS, checkFixedVideoInputs, checkQuote, checkVideoPorts, checkVideoWires, shotsForPrompt, videoEntry } from "./video-reference.mjs";
import { checkVoiceSample, sampleKey } from "./voice-sample.mjs";

const IMAGE = "no image input", VIDEO = "no video input", AUDIO = "no audio input";

/** Ports that must carry a value, with the message when one does not. */
const REQUIRED_PORTS = {
  skeleton: { mesh: "Connect a standing character GLB to Skeleton." },
  localskeleton: { mesh: "Connect a standing character GLB to Skeleton." },
  moveset: { mesh: "Connect the model from Skeleton to Moveset." },
  resize: { image: IMAGE },
  mask: { image: IMAGE },
  vision: { image: IMAGE },
  ivideo: { image: IMAGE },
  vedit: { video: VIDEO },
  vframes: { video: VIDEO },
  trimvideo: { video: VIDEO },
  transitionvideo: { video: "Connect the first clip.", video2: "Connect the second clip." },
  overlayvideo: { video: NO_LOWER, top: NO_UPPER },
  extractaudio: { video: VIDEO },
  soundtrack: { video: VIDEO, audio: AUDIO },
  trim: { audio: AUDIO },
  lipsync: { audio: AUDIO },
  remix: { audio: "no audio — wire a source track into the audio port" },
  splitsong: { audio: NO_SONG },
  videosound: { video: NO_CLIP },
  depthshift: { image: IMAGE, depth: "no depth input — wire a depth map (e.g. model3d's depth port from MoGe)" },
  render3d: { model: "render3d: connect a model first" },
  facerig: { mesh: "Connect a GLB model to Face Rig." },
  lipsync3d: { mesh: "Connect a face rig to Lip Sync 3D." },
  animated: { mesh: "Connect a GLB model to Animated." },
  case: { circuit: "no circuit — wire the circuit output of a Circuit step" },
  program: { circuit: "no circuit — wire the circuit output of a Circuit step" },
  "slice-3d": { model: "Wire a 3D model into Slice 3D." },
  "sprite-stack-render": { sheet: "Wire the Slice 3D sheet into Sprite stack render." },
};

/** Fields that must hold a value unless the author marked the node optional. */
export const REQUIRED_MEDIA_FIELD = {
  upload: ["image", "no image — this Image input has no image"],
  aupload: ["audio", "no audio — this Audio input has no clip"],
  vupload: ["video", "no video — this Video input has no clip"],
  mupload: ["model", "no 3D file — add one, or a public link to it"],
  dupload: ["document", "no document — this Document input has no file"],
};

const NO_PROMPT = {
  game: "no game idea — describe the game to build, or the change to make",
  draw2d: "nothing to draw — describe the drawing, or the change to make",
  build3d: "nothing to build — describe the 3D model, or the change to make",
  trainnet: "nothing to learn — describe what the network should make, or the change to it",
  animated: "Describe how the 3D model should move.",
  circuit: "nothing to build — describe what the circuit should do, or the change to make",
  case: "nothing to build — describe the case",
  program: "nothing to write — describe what the finished thing should do",
  tvideo: "no prompt — describe the video to generate",
  inpaint: "no prompt — say what to paint into the masked area",
  music: "no prompt — describe the track",
  tts: "no text — give the Speech node something to say",
  remix: "no prompt — describe the cover / extension first",
  videosound: NO_WISH,
};
const VIDEO_STEPS = new Set(["tvideo", "ivideo", "vedit", "lipsync"]);
const IMAGE_STEPS = new Set(["image", "edit", "inpaint"]);
const EXTRA_JSON_STEPS = new Set(["music", "tts", "remix"]);
const PROMPT_STEPS = new Set(["llm", "game", "image", ...Object.keys(NO_PROMPT)]);

/** Local steps that can tell from their settings alone that they will fail: the fields, and the check. */
const SETTINGS_CHECK = {
  resize: [["width", "height"], (f) => resizeTarget(f.width, f.height)],
  vframes: [["stride", "startSec", "endSec"], frameRequest],
  depthshift: [["shiftX", "shiftY"], depthShiftPlan],
  render3d: [RENDER3D_CHECKED, render3dPlan],
  lettering: [["text"], (f) => checkWords(f.text)],
  qr: [["text"], (f) => qrContents(f.text)],
  "slice-3d": [["preset", "resolution", "slices", "palette", "frames"], slicePlan],
  "sprite-stack-render": [["yaw", "pitch", "scale", "spacing", "turntable", "fps", "duration", "yawStart", "yawEnd"], (f) => {
    startYaw(f);
    viewSettings(f);
    if (flag(f.turntable, false)) turntablePlan(f);
  }],
};

const imgSlot = (i) => (i === 1 ? "image" : "image" + i); // slot index → EDIT_IMG_RE port name

const filled = (value) => value != null && String(value).trim() !== "";
const missing = (message) => new NanoodleError(message, { code: "missing-input" });
const unsupported = (message) => new NanoodleError(message, { code: "unsupported-model-input" });

/** The file of a 3D input: the uploaded one, else its public link, else "". Whether the link works shows when a step opens it. */
export function meshSource({ model, url }) {
  if (filled(model)) return model;
  const link = String(url ?? "").trim();
  if (link && !/^https:\/\//i.test(link)) throw new NanoodleError("the link to the 3D file must start with https://", { code: "invalid-input" });
  return link;
}

/**
 * Does this avatar/lipsync model need a portrait image? True unless the model is in the
 * opt-in catalog and is preset-only (no image_to_video — audio→video talking avatars such as
 * HeyGen Avatar V). Catalog miss → true (the long-standing portrait requirement).
 * Mirrors play's built-in lipsync runner: raw `capabilities.image_to_video` or a normalized `i2v`.
 */
export function avatarNeedsPortrait(catalog, model) {
  const m = catItem(catalog, "video", String(model ?? "").trim());
  return !m || !!((m.capabilities || {}).image_to_video) || !!m.i2v;
}

/** Characters of a request that are kept free for an avatar's picture. Enough for any JPEG at its smallest. */
const PORTRAIT_SHARE = 512 * 1024;
/** Characters that a second of sound takes as a Trim step makes it: 16-bit mono WAV at 16 kHz, in base64. */
const TRIMMED_SECOND = 16000 * 2 * 4 / 3;
/** More than the characters before the first sample. */
const WAV_HEAD = 100;

/**
 * The error for an avatar whose sound cannot go out, not even with the picture as small as it gets. It says how
 * much of the sound would fit, and that much then does.
 * @param {string|null|undefined} picture null when there is none, undefined when it is not known yet
 */
export async function soundTooLong(picture, media, cause) {
  let taken = picture === undefined ? PORTRAIT_SHARE : isDataUrl(picture) ? picture.length : 0;
  // A see-through picture stays a PNG, and may need more than that share.
  if (taken > PORTRAIT_SHARE) taken = Math.max(PORTRAIT_SHARE, await smallestInline(picture, media));
  const seconds = Math.floor((INLINE_IMAGE_BUDGET - WAV_HEAD - taken) / TRIMMED_SECOND);
  if (seconds < 1) return cause ?? new NanoodleError("the picture leaves no room for sound (~4 MB limit of one request) — use a smaller picture", { code: "body-too-large" });
  return new NanoodleError(`the audio is too long to send${taken ? " together with the picture" : ""} (~4 MB limit of one request). `
    + `About ${seconds} seconds fit: put a Trim audio step with a length of ${seconds} or less before this one, or use a hosted link`,
    { code: "body-too-large", ...(cause ? { cause } : {}) });
}

/** The image limits of a Decide model, or null when the catalog says it takes none. */
export function decideLimits(catalog, model) {
  const input = catItem(catalog, "decision", model)?.decision_input ?? catItem(catalog, "chat", model)?.decision_input;
  // a catalog row WITHOUT decision_input (e.g. the non-detailed /api/v1/models list) is "unknown", not text-only
  return decideImageLimits(input, !!input);
}

/** The ports a run delivered, for checkRequirements: port → whether its value is usable. */
export function deliveredPorts(inp) {
  return new Map(Object.entries(inp || {}).filter(([, value]) => value != null).map(([port, value]) => [port, filled(value)]));
}

/** The ports that a run delivered several pictures to, for checkRequirements: port → how many. */
export function deliveredLists(inp) {
  return new Map(Object.entries(inp || {}).filter(([, value]) => Array.isArray(value) && value.length > 1).map(([port, value]) => [port, value.length]));
}

/** Check a known circuit before any step can spend money. A Circuit can still repair a failed board. */
export function checkCircuitInput(type, text) {
  if (typeof text !== "string" || !filled(text)) return;
  if (type === "program") {
    refuseFailedBoard(boardOf(text).circuit, "Its wires can change with the repair");
  } else if (type === "circuit" || type === "case") {
    const circuit = readCircuit(text);
    if (!circuit) throw new NanoodleError("the text on the circuit port is not a circuit. Wire the circuit output of a Circuit step there", { code: "invalid-input" });
    if (type === "case") refuseFailedBoard(circuit, "A case around it would not fit the next one");
  }
}

/**
 * Throw when a step cannot work with what it has.
 * @param {string} type node type
 * @param {object} node its `fields` as they will run
 * @param {{ ports: Map<string, boolean>, lists?: Map<string, number>, media?: Map<string, string>, link?: (port: string) => string|undefined, hostPort?: (port: string) => void, meshes?: (port: string) => string[], picture?: () => object, surePicture?: (port: string) => boolean, spoken?: string, promptCaps?: Map<string, number>, pending?: Set<string>, wiredOptions?: object, catalog?: object, textWired?: boolean, taken?: Set<string>, sources?: (port: string) => object[] }} given
 *   media: what a port will carry, where the graph already holds it.
 *   link: whether a port brings a "file", a "drawn" picture, an "http" or an "https" link or "words", where that is known (link-only.mjs).
 *   hostPort: note which wires the caller must give a public link before this step sends its request.
 *   meshes: the kinds of 3D file that input steps bring to a port, "" where nobody knows.
 *   picture: what is known of the picture on the port `image` (known-picture.mjs).
 *   surePicture: whether an input is certain to receive a picture, even before the run.
 *   spoken: the text of a Speech step that is known although a wire brings it.
 *   textWired: whether a wire takes the text of a Document input.
 *   sources: the outputs that bring something to a port, before the run all that are wired to it (sourcesOf in graph.mjs).
 *   lists: the ports that bring a list of pictures, with their number, or 0 as long as nobody knows it.
 *   ports: which data ports carry a value. pending: fields a wire will decide later, so nothing
 *   about them is known yet.
 */
export function checkRequirements(type, node, { ports, lists = new Map(), media = new Map(), link = () => undefined, hostPort, meshes = () => [], picture = () => ({}), surePicture, spoken, promptCaps, pending = new Set(), wiredOptions, catalog = null, textWired = false, taken, sources = () => [] }) {
  const f = node.fields || {};
  const known = (...fields) => fields.every((field) => !pending.has(field));
  const has = (port) => ports.get(port) === true;
  // Only the checks for ports whose model needs a public link ask for one. Never publish a setting or JSON text.
  const requiredLink = (port) => {
    if (!hostPort || !has(port) || port === "url" || JSON_PORTS.includes(port)) return link(port);
    hostPort(port);
    return "https";
  };
  const count = (...families) => [...ports].filter(([port, ok]) => ok && families.some((re) => re.test(port))).length;
  // A wire decides the value even when it delivers a blank; only an unwired port falls back to the field.
  const hasPortOrField = (name) => !known(name) || (ports.get(name) ?? filled(f[name]));

  if (type === "skeleton" || type === "localskeleton") checkFitFields(f, known);
  if (type === "moveset") moveOptions(f, known);
  if (MOTION_STEPS.includes(type)) checkMotionTargets(type, f, sources, known("effect"));
  if (type === "motiondirector") checkDirector(f, (field) => known(field) && !ports.has(field));
  if (DESIGN_STEPS.includes(type)) {
    checkDesignSources(type, f, sources);
    const writers = known("plan") ? [] : sources("plan");
    const full = type !== "artdirector" && writers.length && writers.every((s) => DESIGN_STEPS.includes(s.type) && s.port === "plan");
    designSettings(type, f, (key) => !full && known(key) && !ports.has(key));
  }
  if (GAME_NETWORK_STEPS.includes(type)) networkSettings(type, f, known);
  if (type === "game" && f.voice != null && (typeof f.voice !== "string" || f.voice.trim() !== ""))
    throw new NanoodleError("Connect Voice Network to Network on Game.", { code: "invalid-setting" });
  if (type === "facerig") faceSettings(f, known);
  if (type === "lipsync3d") {
    const { mode } = lipSettings(f, known);
    if (mode === "game") checkGameWires(["audio", "dialogue", "cues"].some((p) => has(p) || sources(p).length), taken);
    else if (known("mode") && has("mesh") && !has("audio")) throw missing("Connect a voice to Lip Sync 3D or choose Game dialogue.");
  }
  if (type === "animated") animationSettings(f, known);
  const spec = NODE_TYPES[type];
  if (spec?.network && !spec.defaultModel && known("model") && !filled(f.model)) {
    throw new NanoodleError(`pick a model first (node ${node.id})`, { code: "no-model" });
  }

  const field = REQUIRED_MEDIA_FIELD[type];
  if (field && known("optional", field[0]) && !filled(type === "mupload" ? meshSource(f) : f[field[0]]) && !optionalNode(node)) throw missing(field[1]);
  if (type === "dupload" && known("document")) {
    if (filled(f.document)) checkDocument(f.document, textWired);
  } else if (field && known(field[0])) {
    inputMedia(type, f);
    if (/^\s*data:[^,]*(?:,\s*)?$/i.test(f[field[0]] ?? "")) throw new NanoodleError("the saved file is cut off — choose it again", { code: "invalid-input" });
  }

  if (type === "split") checkSplit(f, { ports, media, known });
  if (type === "compare") checkCompare(f, { ports, media, known });
  if (type === "game" && known("game") && !has("game") && filled(f.game) && !/^\s*(?:<|data:|https?:)/i.test(f.game)) {
    throw new NanoodleError("the saved game is neither a page nor a link to one — choose the .html file again", { code: "invalid-input" });
  }
  checkCircuitInput(type, media.get("circuit"));
  if (type === "draw2d" && isDataUrl(media.get("drawing"))) savedDrawing(media.get("drawing"));

  if (type === "lipsync" && known("model") && avatarNeedsPortrait(catalog, f.model) && !has("image")) throw missing(IMAGE);
  const row = known("model") && (IMAGE_STEPS.has(type) || VIDEO_STEPS.has(type)) ? catItem(catalog, VIDEO_STEPS.has(type) ? "video" : "image", modelId(node)) : null;
  if (row && type === "image") checkNeeds(type, row);
  if (type === "edit") checkEditImages(node, { known, has, ports, pending, catalog, row });
  for (const [port, message] of Object.entries(REQUIRED_PORTS[type] || {})) if (!has(port)) throw missing(message);
  let shots = type === "tvideo" && has("multi_prompt"); // some models take them in place of the prompt
  const entry = VIDEO_STEPS.has(type) && known("model") ? videoEntry(catalog, modelId(node)) : null, wired = entry ? [...ports.keys()].filter(has) : [];
  if (entry) checkFixedVideoInputs(type, entry, wired, {
    hasPrompt: hasPortOrField("prompt"), prompt: known("prompt") ? f.prompt : undefined,
    opts: known("modelOpts", "modelOpts.provider") ? modelOpts(node) : wiredOptions ?? {},
  });
  if (row && type === "lipsync") {
    const opts = known("modelOpts", "modelOpts.version") ? modelOpts(node) : wiredOptions;
    const version = opts ? fabricVersion(type, row, opts) : undefined;
    if (version !== undefined) {
      const resolution = known("resolution") ? videoSettings({ type, fields: f }, row, opts).send.resolution ?? opts.resolution : undefined;
      const issue = fabricProblem(version, resolution);
      if (issue) throw new NanoodleError(issue, { code: "invalid-setting" });
    }
  }
  if (entry && !known("modelOpts")) {
    // A fixed speaker wire still wins when a writer supplies the rest of the options.
    const fixed = type === "lipsync" && wiredOptions && voicePairRow(row);
    checkEachJob(entry, (opts) => checkVideoPorts(type, entry, fixed ? { ...opts, ...wiredOptions } : opts, wired));
    if (row) checkNeeds(type, row); // no setting can supply a port that the step lacks
  }
  if (entry && known("modelOpts")) {
    shots &&= shotsForPrompt(type, entry, modelOpts(node), wired);
    checkEachOption(node, pending, catalog, (opts) => {
      if (!row && needsVideoList(type, modelId(node), opts)) throw noEntry("video", catalog?.video, modelId(node));
      checkVideoPorts(type, entry, opts, wired);
      if (row) checkNeeds(type, row);
      checkQuote(entry, opts);
      checkVideoWires(type, entry, opts, wired, { values: media, lists, fields: f, hasPrompt: hasPortOrField("prompt") });
      checkVideoLinks(type, entry, opts, wired, requiredLink, link);
    });
  }
  checkLinks(type, node, { has, known, link: requiredLink, catalog });
  if (type === "music" && known("model")) checkMusicFiles(node, { has, known, link: (port) => requiredLink(port) ?? textKind(media.get(port)), catalog });
  if (type !== "model3d" || known("model")) checkMeshes({ type, name: node.name }, modelId({ type, fields: f }), { ports: ports.keys(), meshes, link: requiredLink, catalog });
  if (type === "tts" && known("model")) {
    const model = modelId(node), row = catItem(catalog, "audio", model);
    if (known("extraJson")) {
      const text = spoken ?? (known("prompt") ? f.prompt : null), override = speechOverride({ ...node, type });
      if (override === null) throw new NanoodleError(BAD_SPEECH_INPUT, { code: "invalid-setting" });
      const texts = plannedSpeech({ ...node, type }, String(text ?? ""), catalog, promptCaps, override);
      checkSpeechTexts(texts, row);
      checkSpeechInstructions(known("instructions") ? f : { extraJson: f.extraJson }, row);
    }
    const hosted = hostPort && has("audio") && sampleKey(model, row)?.link;
    checkVoiceSample(model, { wired: has("audio"), link: hosted ? requiredLink("audio") : link("audio"), fields: known("extraJson") ? f : undefined, catalog });
  }
  if (type === "composite" && countPictures(count(EDIT_IMG_RE), lists).likely < 2) throw missing("Connect at least two pictures.");
  if (type === "combine" && count(CLIP_PORT_RE, VID_PORT_RE) < 2) throw missing("wire at least two clips to combine");
  if (type === "mixaudio") {
    if (!count(SOUND_PORT_RE)) throw missing(NO_SOUND);
    const together = known("mode") && f.mode !== "sequence";
    const late = [...ports].some(([port, ok]) => ok && SOUND_PORT_RE.test(port) && startOf(f[port.replace("audio", "start")]) >= LONGEST_MIX);
    if (together && late) throw new NanoodleError(MIX_TOO_LONG, { code: "invalid-setting" });
  }
  if (type === "inpaint") {
    if (!hasPortOrField("image")) throw missing("no image — supply the image to repaint");
    if (!hasPortOrField("mask")) throw missing("no mask — supply a B/W mask (white = repaint)");
  }
  if (type === "choice" && known("options") && !choiceOptions(f).length) {
    throw missing("no options — this Choice has no options to pick from");
  }
  // A wired address is checked when it arrives.
  if (type === "endpoint" && known("url", "mode") && !ports.has("url") && !ports.has("mode")) {
    const ok = endpointUrlOk(endpointResolveTarget({ ...node, fields: f }).url);
    if (ok !== true) throw new NanoodleError(ok, { code: "invalid-setting" });
  }
  if (type === "cleanvoice" && !has("audio") && !has("video") && known("url")) cleanVoiceSource({}, f);
  if (type === "transcribe") {
    if (!has("audio") && known("url")) transcriptSource(null, f.url);
    if (known("model", "output")) transcriptFields(f.output, catItem(catalog, "audio", f.model), modelId(node));
    if (known("model", "language")) transcriptLanguage(modelId(node), f.language);
  }
  checkHeldMedia(type, f, { media, ports, known, catalog, wiredOptions });
  if (type === "mask" && known("from")) checkMaskSource(picture(), f.from);
  if (type === "decide") checkDecide(f, { known, has, images: countPictures(count(IMG_PORT_RE), lists), limits: decideLimits(catalog, modelId({ type, fields: f })) });
  if (type === "model3d" && known("model")) checkModel3d(f, { known, has, ports, lists, count, hasPortOrField, catalog });
  const alone = shots || (type === "inpaint" && known("model") && takesNoPrompt(catalog, f.model));
  if (PROMPT_STEPS.has(type) && !alone && !hasPortOrField("prompt")) throw missing(NO_PROMPT[type] || "no prompt");

  const step = { ...node, type, fields: f };
  // A chat model that cannot see or hear would be paid for an answer about nothing.
  if (known("model") && (type === "vision" || (type === "llm" && count(IMG_PORT_RE)) || (["game", "draw2d", "build3d", "animated", "trainnet", "circuit", "case", "program"].includes(type) && count(EDIT_IMG_RE))) && !chatModelCan(catalog, f.model, "vision")) {
    throw unsupported(`${modelId(step)} cannot see images — pick a model that can, or remove the image wire`);
  }
  if (known("model") && type === "llm" && has("audio") && !chatModelCan(catalog, f.model, "audio_input")) {
    throw unsupported(`${modelId(step)} cannot hear audio — pick a model that can, or remove the audio wire`);
  }
  if (known("model") && type === "llm" && has("video") && !chatModelCan(catalog, f.model, "video_input")) {
    throw unsupported(`${modelId(step)} cannot watch video — pick a model that can, or remove the video wire`);
  }

  if (type === "llm" && known("model") && has("document")) checkReadsDocuments(catItem(catalog, "chat", modelId(node)));

  // Building these keys refuses values that no request can carry.
  if (known("model", "loras", "loraUrl", "loraStrength")) loraParams(step, catItem(catalog, "video", f.model));
  if (IMAGE_STEPS.has(type) && known("model", "customCivitaiAir")) airParams(step);
  if (EXTRA_JSON_STEPS.has(type) && known("extraJson")) {
    const { lyrics = f.lyrics } = extraParams(f);
    if (known("model", "lyrics") && !filled(lyrics) && AUDIO_LYRICS_MODEL_RE.test(modelId(step))) {
      throw missing(/\/extend-song$/i.test(modelId(step)) ? "This model needs lyrics. Type them in the Lyrics box or connect a text." : `${modelId(step)} needs Lyrics — fill the Lyrics field of this step`);
    }
  }

  if (type === "vlettering") {
    if (known("text")) checkFilmWords(f.text);
    if (known("finish")) checkFinish(f.finish);
  }
  if (MOTION_FILMS.includes(type)) checkMotion(type, f, { known, has, sources, surePicture });
  else if (!DESIGN_STEPS.includes(type)) checkLimits(type, f, known);
  const [fields, check] = SETTINGS_CHECK[type] || [];
  if (check && known(...fields)) check(f);
  if (type === "qr") {
    checkSides(f, has);
    if (known("text")) checkQrPicture(f.text, picture());
  }
}

/**
 * The clips and pictures the graph itself holds that no request can carry. The steps refuse them too,
 * but by then an earlier step may have been paid for.
 */
function checkHeldMedia(type, f, { media, ports, known, catalog, wiredOptions }) {
  const held = (port) => { const v = media.get(port); return typeof v === "string" && /^data:/i.test(v) ? v : ""; };
  const tooLarge = (message) => new NanoodleError(message, { code: "body-too-large" });
  // A sound can go out in a smaller copy.
  const track = type === "remix" && held("audio");
  if (track && known("model", "extraJson")) remixTrack({ type, fields: f }, leastSound(track) < track.length ? "data:audio/wav," : track, catItem(catalog, "audio", f.model));
  if (type === "llm") for (const port of ["audio", "video"]) if (held(port)) checkInlineClip(held(port), port);
  if (type === "llm" && held("document")) {
    const typed = (field) => (known(field) ? String(f[field] ?? "").trim() : "");
    checkKnownRequest(held("document"), typed("prompt"), [typed("system"), ...["audio", "video"].map((port) => held(port).slice(held(port).indexOf(",") + 1))]);
  }
  if (type === "transitionvideo") {
    if (known("effect")) videoTransitionEffect(f.effect);
    if (known("duration")) videoOverlap(f.duration);
  }
  if (type === "overlayvideo" && known("start")) checkOverlayStart(f.start, held("video"));
  if (known("model")) checkHeldLength({ type, fields: f }, media, catalog, known("modelOpts", "modelOpts.version") || wiredOptions?.version !== undefined);
  if (type === "transcribe" && known("model")) checkHeldRecording(held("audio"), { model: modelId({ fields: f }), row: catItem(catalog, "audio", f.model) });
  // Other steps make a picture smaller. This one's has to keep the size of its mask.
  const source = ports.has("image") ? held("image") : known("image") && /^data:/i.test(f.image) ? f.image : "";
  if (type === "inpaint" && source.length > MEDIA_INLINE_MAX) throw tooLarge("the image to repaint is too large to inline (~4 MB send limit) — use a smaller image");
}

/** Split text fails for sure without names, and with a text that is known by now and lacks one of them. Without a wire there is none. */
function checkSplit(f, { ports, media, known }) {
  checkNames(f);
  const text = ports.has("text") ? media.get("text") : "";
  if (text !== undefined && known("missing")) splitText(f, text);
}

/** Compare fails for sure without a text, with a value that fits none, and with a text that is known by now and can't be compared. */
function checkCompare(f, { ports, media, known }) {
  if (!ports.has("text")) throw missing("There is no text to compare.");
  if (!known("value")) return;
  checkCompareValue(f);
  if (media.get("text") !== undefined) compareText(f, media.get("text") ?? "");
}

/** A document needs a model that the catalog says reads one. Others would be paid for an answer about nothing. */
function checkReadsDocuments(row) {
  if (row && !row.capabilities?.pdf_upload) throw unsupported(`${row.name || row.id} can’t read documents. Pick another model.`);
}

/** The limits every reader of the node table is told about. */
function checkLimits(type, f, known) {
  for (const { f: field, kind, min = -Infinity, max = Infinity } of SETTING_SPECS[type] || []) {
    if (kind !== "number" || !known(field)) continue;
    const value = jsNumber(f[field]);
    if (value == null || (value >= min && value <= max)) continue;
    const range = max === Infinity ? `at least ${min}` : `between ${min} and ${max}`;
    throw new NanoodleError(`${field} must be ${range} — got ${value}`, { code: "invalid-setting" });
  }
}

function checkEditImages(node, { known, has, ports, pending, catalog, row }) {
  const f = node.fields, wired = [...ports.keys()].filter((port) => EDIT_IMG_RE.test(port) && has(port));
  const cap = row?.supported_parameters?.max_input_images > 0 ? row.supported_parameters.max_input_images : 1;
  if (row) checkPortCap(wired, { cap, model: row.name || row.id, nameOf: (port) => port.replace(/(?=\d)/, " "), kind: "image" });
  if (row) checkNeeds("edit", row);
  // Read the slots themselves: compacting them would promote a lone `image2` garment into the
  // person slot and buy a silently wrong result.
  const roles = known("model") && ruleFor(IMG_INPUT_ROLES, String(f.model || "").trim());
  if (roles) {
    const holes = roles.filter((_, i) => !has(imgSlot(i + 1)));
    if (holes.length) {
      const slots = roles.map((role, i) => `${role} (${imgSlot(i + 1)})`).join(", ");
      throw missing(`${f.model} needs ${roles.length} images: ${slots} — ${roles.length - holes.length} wired (missing: ${holes.join(", ")})`);
    }
  }
  if (!wired.length) throw missing(IMAGE);
  const optional = !known("model", "modelOpts", "prompt") || has("prompt") || filled(f.prompt) || takesNoPrompt(catalog, modelId(node)) || PROMPT_OPTIONAL_RE.test(modelId(node));
  if (!optional) checkEachOption(node, pending, catalog, (opts) => {
    if (modelId(node) !== "ideogram/vector" || opts.vector_operation !== "convert") throw missing("no edit instruction");
  });
}

function checkDecide(f, { known, has, images: { least: images, likely }, limits }) {
  if (images && known("model")) {
    if (!limits) throw unsupported("this decision model can’t see images — pick one that can (e.g. PPLX Decider or Clef)");
    if (images > limits.maxImages) throw unsupported("this decision model takes at most " + limits.maxImages + " images — unwire the extras");
  }
  // The question builder already knows which setups cannot be asked.
  const mode = decideMode(f), reads = { choose: "options", score: "levels" }[mode];
  if (known("mode", "branch", ...(reads ? [reads] : []))) decideQuestionFor(mode, f, likely);
  if (known("question") && !has("text") && !images && !filled(f.question)) {
    throw missing("nothing to judge — wire text or an image into Decide");
  }
}

function checkModel3d(f, { known, has, ports, lists, count, hasPortOrField, catalog }) {
  const model = String(f.model || "").trim() || MODEL3D_IMAGE_DEFAULT;
  const takes = model3dInputMods(catalog, model), opts = settingsInUse(modelOpts({ fields: f }), { catalog, model, mesh: has("model") }).settings;
  if (!takes.image && !takes.mesh && count(EDIT_IMG_RE)) {
    throw unsupported("this 3D model takes text only — remove the image wire, or pick a model that takes pictures");
  }
  const wired = [...ports.keys()].filter((port) => EDIT_IMG_RE.test(port) && has(port)).map(portIdx);
  if (!ports.has("image") && filled(f.image)) wired.push(1);
  const counts = new Map(wired.map((port) => [port, lists.get(port === 1 ? "image" : `image${port}`) ?? 1]));
  const plan = planPictures({ catalog, model, counts, mesh: has("model"), reference: has("reference") });
  if (known("modelOpts")) {
    checkJsonSettings(placePictures(opts, plan, () => null, null), catalog, model);
    checkPaintModel(opts, wired.length > 0 || has("reference"), catalog, model);
  }
  if (has("model")) return;
  const fromScratch = MESH_MODE_MODELS.has(model) && !(known("modelOpts") && opts.input_mode === "mesh");
  if (takes.mesh && !fromScratch) throw missing("Connect a 3D file first.");
  const image = takes.image && wired.length > 0, prompt = takes.text && hasPortOrField("prompt");
  if (!image && !prompt) {
    throw missing(!takes.text ? "Connect an image first." : !takes.image ? "Add a prompt first." : "Add a prompt or connect an image first.");
  }
}
