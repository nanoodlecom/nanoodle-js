import { NanoodleError } from "./errors.mjs";
import { ASSET_STEPS, GAME_NETWORKS, INPUT_SPECS, SETTING_SPECS, TRAINED_PORT_RE } from "./io-specs.mjs";
import { RUN_IF, planBranches, takesRunIf } from "./branches.mjs";
import { modelId } from "./catalog.mjs";
import { COMPETING_INPUT_WIRES, competingInputIssues } from "./input-wires.mjs";
import { planAsText, wrongMotionWire } from "./motion-wires.mjs";
import { isDeep, TOO_DEEP } from "./json-depth.mjs";
import { pictureNumber } from "./picture-sets.mjs";
import { isSettingPort } from "./setting-ports.mjs";
import { staticCompetingInputIssues } from "./shared-inputs.mjs";
import { splitNames } from "./split-text.mjs";

/* Dynamic input-port families also used by the runners to collect their values. */
export const IMG_PORT_RE = /^img\d*$/;      // llm vision references, decide candidates
export const EDIT_IMG_RE = /^image\d*$/;    // edit multi-reference: image, image2, ...
export const MESH_PORT_RE = /^mesh\d*$/;    // a game's 3D models: mesh, mesh2, ... (`model` is the chat model)
export const VID_PORT_RE = /^vid\d*$/;
export const CLIP_PORT_RE = /^clip\d*$/;    // combine clips
export const REF_PORT_RE = /^ref\d*$/;      // reference pictures of the video steps
export const REF_VIDEO_PORT_RE = /^refvideo\d*$/;
export const REF_AUDIO_PORT_RE = /^refaudio\d*$/;
export const KEYFRAME_PORT_RE = /^keyframe\d*$/;  // pictures of a Video edit step, each for one moment of the clip
export const MIDDLE_PORT_RE = /^middle\d*$/;  // pictures of an Image to video step between the first and the last one
export const SOUND_PORT_RE = /^audio\d*$/;  // mixaudio sounds
export const FRAME_PORT_RE = /^frame[1-9]\d*$/;  // vframes outputs
export const MAX_FRAMES = 48;

/** The number at the end of a port name, which orders a family. The first port has none. */
export function portIdx(port) {
  const m = /(\d+)$/.exec(port);
  return m ? +m[1] : 1;
}

const inOrder = (family) => (names) => names.filter((name) => family.test(name)).sort((a, b) => portIdx(a) - portIdx(b) || a.length - b.length);
/** The ports of a Mix audio step among these names, in the order their sounds play. */
export const soundPorts = inOrder(SOUND_PORT_RE);
/** The keyframes of a Video edit step among these names, in the order of their numbers. */
export const keyframePorts = inOrder(KEYFRAME_PORT_RE);

const REFERENCES = [REF_PORT_RE, REF_VIDEO_PORT_RE, REF_AUDIO_PORT_RE];
const DYNAMIC_INPUTS = new Map([
  ["llm", [IMG_PORT_RE]],
  ["decide", [IMG_PORT_RE]],
  ["edit", [EDIT_IMG_RE]],
  ["composite", [EDIT_IMG_RE]],
  ["game", [EDIT_IMG_RE, MESH_PORT_RE, VID_PORT_RE, TRAINED_PORT_RE]],
  ["draw2d", [EDIT_IMG_RE]],
  ["build3d", [EDIT_IMG_RE]],
  ["trainnet", [EDIT_IMG_RE]],
  ["animated", [EDIT_IMG_RE]],
  ["circuit", [EDIT_IMG_RE]],
  ["case", [EDIT_IMG_RE]],
  ["program", [EDIT_IMG_RE]],
  ["model3d", [/^image(?:[2-9]|[1-9][0-9]+)$/]],
  ["tvideo", REFERENCES],
  ["ivideo", [...REFERENCES, MIDDLE_PORT_RE]],
  ["vedit", [...REFERENCES, KEYFRAME_PORT_RE]],
  ["combine", [VID_PORT_RE, CLIP_PORT_RE]],
  ["mixaudio", [SOUND_PORT_RE]],
]);

// Runtime-consumed fields that aren't surfaced as workflow inputs or settings.
const LORA_FIELDS = ["loras", "loraUrl", "loraStrength"];
const IMAGE_FIELDS = ["modelOpts", "customCivitaiAir", "negativePrompt", ...LORA_FIELDS];
const VIDEO_FIELDS = ["modelOpts", ...LORA_FIELDS];
const AUDIO_FIELDS = ["response_format", "extraJson"];
const EXTRA_WIRED_FIELDS = new Map([
  ["upload", ["optional"]],
  ["aupload", ["optional"]],
  ["vupload", ["optional"]],
  ["mupload", ["optional"]],
  ["dupload", ["optional"]],
  ["choice", ["options", "selected"]],
  ["image", ["sel", ...IMAGE_FIELDS]],
  ["edit", IMAGE_FIELDS],
  ["inpaint", ["prompt", ...IMAGE_FIELDS]],
  ["tvideo", VIDEO_FIELDS],
  ["ivideo", VIDEO_FIELDS],
  ["vedit", ["size", "aspect", "duration", ...VIDEO_FIELDS]],
  ["lipsync", ["size", "aspect", "duration", "modelOpts"]],
  ["model3d", ["modelOpts"]],
  ["music", AUDIO_FIELDS],
  ["remix", AUDIO_FIELDS],
  ["tts", AUDIO_FIELDS],
  ["endpoint", ["system", "size"]],
  ["animate2d", ["plan", "layout", "clip"]],
]);

/**
 * Highest frameN port wired OUT of a vframes node. fields.frames is shape-affecting:
 * run() emits frame1..frameN and downstream links read fixed frameK ports. A count below
 * the highest wired port starves consumers mid-run (after upstream paid steps). Mirrors
 * play.html wiredFramesFloor — floor is raised at run and in deriveSettings.
 */
export function wiredFramesFloor(graph, nodeId) {
  let floor = 1;
  for (const l of (graph && graph.links) || []) {
    if (l.from.node !== nodeId) continue;
    const port = String(l.from.port);
    // Inspection retains broken wires for repair. Only real ports set a minimum.
    const index = FRAME_PORT_RE.test(port) ? Number(port.slice(5)) : 0;
    if (index <= MAX_FRAMES) floor = Math.max(floor, index);
  }
  return floor;
}

/**
 * Node-type registry (execution-relevant subset of the app's NODE_TYPES).
 * flags: local (pure logic / on-device media) | network (calls NanoGPT) | note.
 * defaultModel: runs without a chosen model; every other network step needs one.
 * extraSourcePorts lists runtime outputs that are absent from the standard port list. The picture steps also have picture1 to
 * picture99 (picture-sets.mjs).
 * A video step lists every input a model can add to it. Which of them a model takes is in video-reference.mjs.
 * Local media: pure-JS first (MP4CAT / PCM-WAV / PNG); ffmpeg on PATH is the heavy fallback.
 */
export const NODE_TYPES = {
  text:    { title: "Text",            inputs: [], outputs: [{ name: "text", type: "text" }], local: true },
  upload:  { title: "Image input",     inputs: [], outputs: [{ name: "image", type: "image" }], local: true },
  aupload: { title: "Audio input",     inputs: [], outputs: [{ name: "audio", type: "audio" }], local: true },
  vupload: { title: "Video input",     inputs: [], outputs: [{ name: "video", type: "video" }], local: true },
  "slice-3d": { title: "Slice 3D", inputs: ["model", "paletteImage"], outputs: [{ name: "sheet", type: "image" }, { name: "layout", type: "text" }, { name: "image", type: "image" }], local: true },
  "sprite-stack-render": { title: "Sprite stack render", inputs: ["sheet"], outputs: [{ name: "image", type: "image" }, { name: "video", type: "video" }], local: true },
  mupload: { title: "3D input",        inputs: [], outputs: [{ name: "model", type: "model3d" }], local: true },
  dupload: { title: "Document input",  inputs: [], outputs: [{ name: "document", type: "document" }, { name: "text", type: "text" }], local: true },
  choice:  { title: "Choice",          inputs: [], outputs: [{ name: "text", type: "text" }], local: true },
  join:    { title: "Join",            inputs: ["a", "b"], outputs: [{ name: "text", type: "text" }], local: true },
  split:   { title: "Split text",      inputs: ["text"], outputs: [], local: true }, // an output for each of its names (outputPorts)
  compare: { title: "Compare",         inputs: ["text"], outputs: [{ name: "yes", type: "text" }, { name: "no", type: "text" }], local: true }, // the text comes out of one of the two
  llm:     { title: "LLM",             inputs: ["audio", "video", "document"], outputs: [{ name: "text", type: "text" }], network: true },
  collisionnet: { title: "Collision Network", inputs: [], outputs: [{ name: "network", type: "text" }], local: true },
  effectsnet: { title: "Effects Network", inputs: [], outputs: [{ name: "network", type: "text" }], local: true },
  steeringnet: { title: "Steering Network", inputs: [], outputs: [{ name: "network", type: "text" }], local: true },
  voicenet: { title: "Voice Network", inputs: [], outputs: [{ name: "network", type: "text" }], local: true },
  game:    { title: "Game",            inputs: ["game", "audio", ...Object.keys(GAME_NETWORKS)], outputs: [{ name: "game", type: "game" }, { name: "image", type: "image" }, { name: "map", type: "image" }, { name: "cast", type: "image" }, { name: "report", type: "text" }], network: true }, // image, image2, … pictures to use (EDIT_IMG_RE), mesh, mesh2, … 3D models (MESH_PORT_RE), vid1, vid2, … videos (VID_PORT_RE)
  draw2d:  { title: "Draw 2D",         inputs: ["drawing"], outputs: [{ name: "image", type: "image" }, { name: "sheet", type: "image" }, { name: "layout", type: "text" }, { name: "report", type: "text" }], network: true }, // image, image2, … what it should look like (EDIT_IMG_RE)
  skeleton: { title: "Skeleton",       inputs: ["mesh"], outputs: [{ name: "model", type: "model3d" }, { name: "image", type: "image" }, { name: "sheet", type: "image" }, { name: "report", type: "text" }], network: true },
  localskeleton: { title: "Local Skeleton", inputs: ["mesh"], outputs: [{ name: "model", type: "model3d" }, { name: "image", type: "image" }, { name: "sheet", type: "image" }, { name: "report", type: "text" }], local: true },
  moveset: { title: "Moveset",         inputs: ["mesh"], outputs: [{ name: "model", type: "model3d" }, { name: "image", type: "image" }, { name: "sheet", type: "image" }, { name: "report", type: "text" }], local: true },
  build3d: { title: "Build 3D",        inputs: ["mesh"], outputs: [{ name: "model", type: "model3d" }, { name: "image", type: "image" }, { name: "sheet", type: "image" }, { name: "report", type: "text" }], network: true }, // image, image2, … what it should look like (EDIT_IMG_RE)
  trainnet: { title: "Train Network", inputs: ["network"], outputs: [{ name: "network", type: "text" }, { name: "preview", type: "game" }, { name: "image", type: "image" }, { name: "sheet", type: "image" }, { name: "guide", type: "text" }, { name: "report", type: "text" }], network: true }, // image, image2, … what it should look like (EDIT_IMG_RE)
  artdirector: { title: "Art Director", inputs: [], outputs: [{ name: "plan", type: "text" }], network: true },
  spellforge: { title: "Spell Forge", inputs: ["image"], outputs: [{ name: "image", type: "image" }, { name: "sheet", type: "image" }, { name: "layout", type: "text" }, { name: "plan", type: "text" }, { name: "report", type: "text" }], local: true },
  livingworlds: { title: "Living Worlds", inputs: ["image"], outputs: [{ name: "model", type: "model3d" }, { name: "image", type: "image" }, { name: "sheet", type: "image" }, { name: "map", type: "text" }, { name: "plan", type: "text" }, { name: "report", type: "text" }], local: true },
  facerig: { title: "Face Rig",        inputs: ["mesh"], outputs: [{ name: "model", type: "model3d" }, { name: "image", type: "image" }, { name: "sheet", type: "image" }, { name: "controls", type: "text" }, { name: "report", type: "text" }], network: true },
  lipsync3d: { title: "Lip Sync 3D",    inputs: ["mesh", "audio"], outputs: [{ name: "model", type: "model3d" }, { name: "image", type: "image" }, { name: "sheet", type: "image" }, { name: "controls", type: "text" }, { name: "report", type: "text" }, { name: "audio", type: "audio" }, { name: "cues", type: "text" }], local: true },
  animated: { title: "Animated",       inputs: ["mesh"], outputs: [{ name: "model", type: "model3d" }, { name: "image", type: "image" }, { name: "sheet", type: "image" }, { name: "report", type: "text" }], network: true },
  // A model writes a circuit board as code, and the printable parts around one. image, image2, … a sketch, a schematic or a photo (EDIT_IMG_RE)
  circuit: { title: "Circuit",         inputs: ["circuit"], outputs: [{ name: "board", type: "image" }, { name: "schematic", type: "image" }, { name: "model", type: "model3d" }, { name: "files", type: "document" }, { name: "parts", type: "text" }, { name: "netlist", type: "text" }, { name: "circuit", type: "text" }, { name: "report", type: "text" }], network: true },
  case:    { title: "Case",            inputs: ["circuit", "mesh"], outputs: [{ name: "model", type: "model3d" }, { name: "image", type: "image" }, { name: "files", type: "document" }, { name: "report", type: "text" }], network: true },
  // And the program for the module on such a board, which is read against its wires and never run
  program: { title: "Program",         inputs: ["circuit"], outputs: [{ name: "program", type: "text" }, { name: "report", type: "text" }], network: true },
  image:   { title: "Image",           inputs: [], outputs: [{ name: "image", type: "image" }], extraSourcePorts: ["images"], network: true },
  edit:    { title: "Edit",            inputs: [], outputs: [{ name: "image", type: "image" }], extraSourcePorts: ["images", "layers"], network: true },
  inpaint: { title: "Inpaint",         inputs: ["image", "mask"], outputs: [{ name: "image", type: "image" }], extraSourcePorts: ["images", "layers"], network: true },
  resize:  { title: "Resize / crop",   inputs: ["image"], outputs: [{ name: "image", type: "image" }], local: true },
  vision:  { title: "Vision",          inputs: ["image"], outputs: [{ name: "text", type: "text" }], network: true },
  decide:  { title: "Decide",          inputs: ["text"], outputs: [{ name: "text", type: "text" }, { name: "image", type: "image" }], extraSourcePorts: ["yes", "no", "decision"], network: true }, // img1… candidates (IMG_PORT_RE)
  tvideo:  { title: "Text→Video",      inputs: ["presenter_image", "presenter_audio", "guest_image", "guest_audio", "background_music", "multi_prompt", "keyframes"], outputs: [{ name: "video", type: "video" }, { name: "matte", type: "video" }, { name: "cutout", type: "video" }, { name: "assets", type: "text" }], network: true },
  ivideo:  { title: "Image→Video",     inputs: ["image", "endframe", "multi_prompt", "element_list", "keyframes"], outputs: [{ name: "video", type: "video" }, { name: "matte", type: "video" }, { name: "cutout", type: "video" }, { name: "assets", type: "text" }], network: true },
  model3d: { title: "3D model",        inputs: ["image", "model", "reference"], outputs: [{ name: "model", type: "model3d" }, { name: "depth", type: "image" }, { name: "normals", type: "image" }, { name: "mask", type: "image" }, { name: "points", type: "model3d" }, { name: "text", type: "text" }, { name: "assets", type: "text" }], network: true, defaultModel: true },
  vedit:   { title: "Video edit",      inputs: ["video", "image", "background", "endframe", "audio", "look", "presenter_image", "presenter_audio", "guest_image", "guest_audio", "background_music"], outputs: [{ name: "video", type: "video" }, { name: "matte", type: "video" }, { name: "cutout", type: "video" }, { name: "assets", type: "text" }], network: true },
  vframes: { title: "Video → frames",  inputs: ["video"], outputs: [{ name: "frame1", type: "image" }], local: true, framesOut: true }, // dynamic frame1..N
  render3d: { title: "Render 3D",      inputs: ["model"], outputs: [{ name: "image", type: "image" }, { name: "video", type: "video" }], local: true },
  combine: { title: "Combine videos",  inputs: [], outputs: [{ name: "video", type: "video" }], local: true },
  composite: { title: "Composite images", inputs: [], outputs: [{ name: "image", type: "image" }], local: true }, // image, image2, … (EDIT_IMG_RE)
  mask:    { title: "Mask",            inputs: ["image"], outputs: [{ name: "image", type: "image" }], local: true },
  qr:      { title: "QR code",         inputs: ["image", "material", "background"], outputs: [{ name: "image", type: "image" }], local: true },
  lettering: { title: "Lettering",     inputs: ["material", "background"], outputs: [{ name: "image", type: "image" }], local: true },
  particles: { title: "Particle backdrop", inputs: ["background"], outputs: [{ name: "video", type: "video" }], local: true },
  animate2d: { title: "Animate 2D",    inputs: ["image", "background"], outputs: [{ name: "video", type: "video" }], local: true },
  transitionimage: { title: "Transition image", inputs: ["image", "image2"], outputs: [{ name: "video", type: "video" }], local: true },
  motiondirector: { title: "Motion director", inputs: [], outputs: [{ name: "text", type: "text" }], network: true },
  vlettering: { title: "Video lettering", inputs: ["video", "background", "audio", "material"], outputs: [{ name: "video", type: "video" }], local: true },
  soundtrack: { title: "Soundtrack",   inputs: ["video", "audio"], outputs: [{ name: "video", type: "video" }], local: true },
  depthshift: { title: "Depth Shift",   inputs: ["image", "depth"], outputs: [{ name: "video", type: "video" }], local: true },
  lipsync: { title: "Avatar / lipsync", inputs: ["image", "audio", "audio2"], outputs: [{ name: "video", type: "video" }], network: true },
  music:   { title: "Music",           inputs: ["image", "video"], outputs: [{ name: "audio", type: "audio" }], network: true },
  remix:   { title: "Remix audio",     inputs: ["audio"], outputs: [{ name: "audio", type: "audio" }], network: true },
  tts:     { title: "Speech",          inputs: ["audio"], outputs: [{ name: "audio", type: "audio" }], network: true },
  trim:    { title: "Trim audio",      inputs: ["audio"], outputs: [{ name: "audio", type: "audio" }], local: true },
  mixaudio: { title: "Mix audio",      inputs: [], outputs: [{ name: "audio", type: "audio" }], local: true }, // audio, audio2, … (SOUND_PORT_RE)
  trimvideo: { title: "Trim video",    inputs: ["video"], outputs: [{ name: "video", type: "video" }], local: true },
  transitionvideo: { title: "Transition video", inputs: ["video", "video2"], outputs: [{ name: "video", type: "video" }], local: true },
  overlayvideo: { title: "Overlay video", inputs: ["video", "top"], outputs: [{ name: "video", type: "video" }], local: true },
  extractaudio: { title: "Extract audio", inputs: ["video"], outputs: [{ name: "audio", type: "audio" }], local: true },
  transcribe: { title: "Transcribe",   inputs: ["audio"], outputs: [{ name: "text", type: "text" }], network: true },
  cleanvoice: { title: "Clean voice", inputs: ["audio", "video"], outputs: [{ name: "audio", type: "audio" }], network: true, defaultModel: true },
  splitsong: { title: "Split song",    inputs: ["audio"], outputs: ["vocals", "drums", "bass", "guitar", "piano", "other"].map((name) => ({ name, type: "audio" })), network: true, defaultModel: true },
  videosound: { title: "Sound for video", inputs: ["video"], outputs: [{ name: "video", type: "video" }, { name: "audio", type: "audio" }], network: true, defaultModel: true },
  // Custom URL — not a NanoGPT call, so `network` stays unset (no API key required).
  // Output port follows the selected route mode (see deriveOutputs / endpointOutPort).
  endpoint: { title: "Custom endpoint", inputs: ["text", "image", "audio", "video"], outputs: [{ name: "text", type: "text" }], extraSourcePorts: ["image", "audio", "video", "images"] },
  comment: { title: "Comment",         inputs: [], outputs: [], note: true, local: true },
};

/** The author's own name for a node, trimmed. "" when it has none. */
export function nodeName(node) {
  return typeof node.name === "string" ? node.name.trim() : "";
}

/** Display name: node.name (trimmed) → type title → type → "?". */
export function displayName(node) {
  const nm = nodeName(node);
  if (nm) return nm;
  const t = NODE_TYPES[node.type];
  return (t && t.title) || node.type || "?";
}

/**
 * Author-marked optional node: fields.optional (the editor's "optional" checkbox on
 * input nodes) makes every input this node surfaces skippable — the run proceeds and
 * the node yields an empty value instead of failing. Serialized inside fields so it
 * survives save/share/materialize with zero format changes.
 */
export function optionalNode(node) {
  const v = node && node.fields && node.fields.optional;
  return v === true || v === "true";
}

/** Author-locked node: fields.locked keeps every field at its stored value (no inputs derived). */
export function lockedNode(node) {
  const v = node && node.fields && node.fields.locked;
  return v === true || v === "true";
}

/** Is a wire landing on `port` of `node` a data input (vs a field override)? */
export function isInputPort(node, port) {
  const t = NODE_TYPES[node.type];
  return t?.inputs?.includes(port) || DYNAMIC_INPUTS.get(node.type)?.some((re) => re.test(port));
}

/** Does this wire set a field of its target, rather than supply one of its data inputs? */
export function isFieldWire(target, { from, to }, source) {
  if (!isInputPort(target, to.port)) return true;
  // The editor uses the same name for a mesh input and the model picker.
  // A text/Choice wire selects a generator, a 3D output supplies geometry.
  // Every output of these three is text, whatever it is called.
  return target.type === "model3d" && to.port === "model" && (from.port === "text" || ["split", "decide", "compare"].includes(source?.type));
}

/** The outputs of a step, its main one first. Those of a Split text step are called like what it takes. */
export function outputPorts(node) {
  return node.type === "split" ? splitNames(node.fields).map((name) => ({ name, type: "text" })) : NODE_TYPES[node.type]?.outputs ?? [];
}

/** Check the possible source ports without depending on what a particular run emits. */
function isSourcePort(source, port) {
  const type = NODE_TYPES[source.type];
  return outputPorts(source).some(output => output.name === port) || type?.extraSourcePorts?.includes(port) || pictureNumber(source.type, port) > 0 ||
    (source.type === "model3d" && /^model(?:[2-9]|[1-9]\d+)$/.test(port)) ||
    (type?.framesOut && FRAME_PORT_RE.test(port) && Number(port.slice(5)) <= MAX_FRAMES);
}

/** Outputs wired to this port. A director's effective target is known even before a run, but its branch might not run. */
export function sourcesOf(links, port, stepOf, fieldsOf, isCertain = () => true) {
  return links.filter(({ to }) => to.port === port).map(({ from }) => {
    const step = stepOf(from.node);
    const source = { ...from, type: step.type };
    if (step.type === "motiondirector" || step.type === "artdirector") {
      if (isCertain(step)) source.target = fieldsOf(from.node).target;
      else source.conditional = true;
    } else if (ASSET_STEPS.includes(step.type) && !isCertain(step)) {
      source.conditional = true;
    }
    return source;
  });
}

function isTargetPort(target, port) {
  if (target.type === "compare" && port === "op") return false; // a text that names none of the ways would count as "at least"
  return isInputPort(target, port) ||
    INPUT_SPECS[target.type]?.some(spec => spec.f === port) ||
    SETTING_SPECS[target.type]?.some(spec => spec.f === port) ||
    EXTRA_WIRED_FIELDS.get(target.type)?.includes(port) || isSettingPort(target.type, port) ||
    (port === "timeoutMs" && !NODE_TYPES[target.type].note) || (port === RUN_IF && takesRunIf(target.type));
}

/** Report the first problem with a link, using the same checks on load and before a run. */
export function wireIssue({ from, to }, byId) {
  const source = byId.get(from.node);
  const target = byId.get(to.node);
  const src = from.node ?? "(missing)", dst = to.node ?? "(missing)", wire = `wire ${src}.${from.port} → ${dst}.${to.port}`;
  if (!source) return { code: "missing-wire-node", message: `Wire to node "${dst}" references missing source node "${src}". Reconnect or remove the wire.` };
  if (!target) return { code: "missing-wire-node", message: `Wire from node "${src}" references missing target node "${dst}". Reconnect or remove the wire.` };
  if (!source.unknown && !isSourcePort(source, from.port)) {
    return { code: "invalid-source-port", message: `Node "${src}" has no output port "${from.port || "(missing)"}". Reconnect its wire to node "${dst}".` };
  }
  // Planning needs these settings before any wire has delivered.
  if (!target.unknown && (to.port === "onError" || (to.port === "branch" && target.type === "decide") ||
    (to.port === "target" && (target.type === "motiondirector" || target.type === "artdirector")))) {
    return { code: "unsupported-target-port", message: `${wire} uses unsupported target port "${to.port}" — it has to be fixed in the graph and cannot come from a wire` };
  }
  if (!target.unknown && !isTargetPort(target, to.port)) {
    return { code: "invalid-target-port", message: `Node "${dst}" has no input port "${to.port || "(missing)"}". Reconnect its wire from node "${src}".` };
  }
  if (!source.unknown && target.type === "game" && Object.hasOwn(GAME_NETWORKS, to.port)) {
    const step = GAME_NETWORKS[to.port];
    if (source.type !== step || from.port !== "network")
      return { code: "invalid-target-port", message: `${wire}: ${to.port} takes only the network output of ${NODE_TYPES[step].title}` };
  }
  if (target.type === "game" && from.port === "network" && Object.values(GAME_NETWORKS).includes(source.type) &&
      (to.port === "audio" || to.port === "game" || /^(?:image|mesh|vid)\d*$/.test(to.port)))
    return { code: "invalid-target-port", message: wire + ": connect this network to Network on Game." };
  const trained = source.type === "trainnet" && from.port === "network", learns = target.type === "trainnet" && to.port === "network", plays = target.type === "game" && TRAINED_PORT_RE.test(to.port);
  if (!source.unknown && !target.unknown) {
    if ((learns || plays) && !trained && source.type !== "text") return { code: "invalid-target-port", message: `${wire}: ${to.port} takes only the network output of ${NODE_TYPES.trainnet.title}` };
    if (target.type === "game" && source.type === "trainnet" && !(trained && plays) && (trained || from.port === "preview")) return { code: "invalid-target-port", message: `${wire}: connect the network output of ${NODE_TYPES.trainnet.title} to trained on Game.` };
  }
  const wrong = !source.unknown && !target.unknown && wrongMotionWire({ from, to }, source, target, outputPorts(source));
  if (wrong) return { code: "invalid-target-port", message: `${wire}: ${wrong}` };
  if (!source.unknown && !target.unknown) {
    if (["circuit", "case"].includes(source.type) && from.port === "files") return { code: "invalid-target-port", message: `${wire}: the files of ${NODE_TYPES[source.type].title} are for you to save. No step takes them` };
    // Only the kit's own text has the board in it. Any other result would be paid for and then refused.
    if (["circuit", "case", "program"].includes(target.type) && to.port === "circuit" && (source.type === "circuit" ? from.port !== "circuit" : NODE_TYPES[source.type].network)) {
      return { code: "invalid-target-port", message: `${wire}: the “circuit” port takes only the “circuit” output of a Circuit step` };
    }
  }
  // Anywhere else the file would go out as megabytes of base64 in a paid prompt.
  const brings = source.type === "dupload" && from.port === "document", takes = target.type === "llm" && to.port === "document";
  if (!source.unknown && !target.unknown && (brings ? to.port !== "document" : takes)) {
    return { code: "invalid-target-port", message: brings ? `Node "${src}" gives a document, and "${to.port}" of node "${dst}" takes none. Use its text output, or a "document" port.`
      : `${wire}: the “document” port takes only the “document” output of a Document input` };
  }
}

/**
 * Media fields (upload image, inpaint image/mask, audio/video clips) hold a data: or
 * http(s) URL — the editor writes data: URLs, hand-authored graphs may inline either.
 * Agents authoring graphs sometimes leave a prose placeholder instead ("[image will be
 * provided at run time]") or a bare file path: those LOOK filled (inspect prints a
 * default, run() skips the required-input check) but post garbage to the API. Anything
 * that isn't a real media URL is treated as EMPTY at load, with a warning that says how
 * to actually supply the media.
 */
const MEDIA_FIELD_KEYS = ["image", "mask", "audio", "video"];
const MEDIA_URL_RE = /^(data:|https?:)/i;
const isStoredFile = (key, v) => (key === "document" ? /^data:/i.test(v) : MEDIA_URL_RE.test(v.trim())); // a document is never a link

function scrubMediaPlaceholders(n, warn) {
  // mupload stores the .glb on fields.model. That key is an AI model id on every
  // other node, so it is only treated as media here.
  const own = { mupload: ["model"], dupload: ["document"] }[n.type];
  const keys = own ? MEDIA_FIELD_KEYS.concat(own) : MEDIA_FIELD_KEYS;
  for (const k of keys) {
    const v = n.fields[k];
    // Built-in editor examples store their same-origin assets as relative paths.
    if (k !== "document" && typeof v === "string" && /^examples\/[A-Za-z0-9_./-]+$/.test(v) && !v.includes("..")) {
      const origin = globalThis.location?.origin;
      n.fields[k] = (/^https?:\/\//.test(origin || "") ? origin : "https://nanoodle.com") + "/" + v;
      continue;
    }
    if (v == null || v === "" || (typeof v === "string" && isStoredFile(k, v))) continue;
    const shown = typeof v === "string"
      ? `"${v.length > 60 ? v.slice(0, 57) + "…" : v}"`
      : Array.isArray(v) ? "an array" : typeof v === "object" ? "an object" : `a ${typeof v}`;
    n.fields[k] = "";
    warn("media-placeholder",
      `node ${n.id} (${displayName(n)}): fields.${k} held ${shown} — not a data: ${k === "document" ? "" : "or http(s) "}URL, so it was ` +
      `treated as empty. Leave media fields "" in the graph and supply the ${k} at run time ` +
      `(CLI: --input "<key>=@file", library: run({ "<key>": mediaFromFile(path) }), key from inspect/wf.inputs), ` +
      `or inline a data: URL.`, n.id);
  }
}

function nonblankString(value) {
  return typeof value === "string" && value.trim() !== "";
}

/** Reject structurally invalid records before normalizing their IDs or types. */
export function assertNodeRecord(node, index) {
  let issue;
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    issue = "must be an object";
  } else if (!Object.hasOwn(node, "id") || !(nonblankString(node.id) || Number.isFinite(node.id))) {
    issue = "has a missing or invalid id (expected a non-empty string or finite number)";
  } else if (!Object.hasOwn(node, "type") || !nonblankString(node.type)) {
    issue = "has a missing or invalid type (expected a non-empty string)";
  } else if (node.fields != null && (typeof node.fields !== "object" || Array.isArray(node.fields))) {
    issue = "has invalid fields (expected an object)";
  }
  if (issue) throw new NanoodleError(`node at position ${index + 1} ${issue}`, { code: "invalid-node-record" });
}

// Inspection may read a model or route hint from malformed JSON. Preserve
// ordinary list coercion but never call a saved object's own toString.
// Only the hint uses this copy. The original field stays available for repair.
export function inspectionHint(value) {
  if (Array.isArray(value)) return value.map(inspectionHint);
  return value !== null && typeof value === "object" ? "[object Object]" : value;
}

/**
 * Load raw parsed graph JSON into an executable graph (mirrors the app's applyGraphData):
 * - a links value that is not an array is rejected; missing or null means no wires
 * - malformed node records are rejected with their position in the nodes array
 * - `audio` type aliases to `tts` (legacy saves)
 * - unknown node types are KEPT but flagged (`unknown: true`) + a warning; run() fails fast on them
 * - media fields that aren't a data:/http(s) URL (prose placeholders, file paths) are blanked + a warning
 * - links into music/tts port "text" migrate to "prompt"
 * - links with missing nodes or undeclared ports are kept with a warning so they can be repaired
 * - a cycle is a warning, so that the graph can still be inspected; run() refuses it
 * @returns {{ nodes, links, warnings: string[], issues: { code: string, message: string, nodeId?: string }[] }}
 *   issues are the warnings with a code to branch on. A cycle is only there: hosts read `warnings`
 *   as reasons of their own, and run() already refuses the graph for it.
 */
export function materialize(data) {
  if (isDeep(data)) throw new NanoodleError(`not a nanoodle graph: ${TOO_DEEP}`, { code: "invalid-json" });
  if (!data || typeof data !== "object" || !Array.isArray(data.nodes)) {
    throw new NanoodleError("not a nanoodle graph: expected an object with a nodes array (the noodle-graph.json save)", { code: "invalid-graph" });
  }
  // Treating a keyed or broken list as "no wires" would run, and bill, disconnected steps.
  if (data.links != null && !Array.isArray(data.links)) {
    throw new NanoodleError("not a nanoodle graph: links must be an array", { code: "invalid-graph" });
  }
  const issues = [];
  const warn = (code, message, nodeId) => issues.push({ code, message, ...(nodeId == null ? {} : { nodeId }) });
  const nodes = [];
  const seenIds = new Set(), legacyMorphs = new Set(), previewVoices = new Set();
  for (const [index, raw] of data.nodes.entries()) {
    assertNodeRecord(raw, index);
    const id = String(raw.id);
    if (seenIds.has(id)) throw new NanoodleError(`duplicate node id "${id}" — every node must have a unique id`, { code: "invalid-graph" });
    seenIds.add(id);
    const oldEffect = raw.type === "particlemorph" || raw.type === "inktransition";
    // Normalize the private preview once. Only the four Network producers enter the graph.
    if (raw.type === "voicenetwork") previewVoices.add(id);
    const type = previewVoices.has(id) ? "voicenet" : oldEffect ? "transitionimage" : raw.type === "audio" ? "tts" : raw.type === "decide-branch" ? "decide" : raw.type;
    // A numeric name is a name someone typed. Nothing else but text is one.
    const name = Number.isFinite(raw.name) ? String(raw.name) : typeof raw.name === "string" ? raw.name : undefined;
    const n = { id, type, name, fields: { ...(raw.fields || {}) } };
    if (raw.type === "decide-branch") n.fields.branch = true;
    if (oldEffect) {
      n.fields.effect = raw.type;
      // Both old nodes called their independent picture fitting control "fit".
      if (raw.type === "particlemorph") legacyMorphs.add(id);
      if (raw.type === "particlemorph" && n.fields.fit != null) {
        n.fields.morphFit ??= n.fields.fit;
        delete n.fields.fit;
      }
      // Keep the implicit output key of a graph that predates the menu.
      if (!nodeName(n)) n.name = raw.type === "inktransition" ? "Ink transition" : "Particle morph";
    }
    if (type === "decide") {
      const model = String(inspectionHint(n.fields.model) ?? "").trim();
      const current = modelId({ type, fields: { model } });
      if (current !== model) n.fields.model = current; // it was retired
    }
    if (!Object.hasOwn(NODE_TYPES, type)) {
      n.unknown = true;
      warn("unknown-node-type", `unknown node type "${raw.type}" (node ${n.id}) — kept, but running this workflow will fail; you may need a newer nanoodle library`, n.id);
    } else {
      scrubMediaPlaceholders(n, warn);
      planAsText(n);
    }
    nodes.push(n);
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const links = [];
  const validLinks = [];
  for (const l of data.links || []) {
    const from = normalizeEndpoint(l?.from);
    const to = normalizeEndpoint(l?.to);
    const toNode = byId.get(to.node);
    if (previewVoices.has(from.node) && from.port === "voice" && toNode?.type === "game" && to.port === "voice") from.port = "network";
    if (to.port === "fit" && legacyMorphs.has(to.node)) to.port = "morphFit";
    if ((toNode?.type === "music" || toNode?.type === "tts") && to.port === "text") to.port = "prompt"; // legacy port migration
    const link = { id: l?.id, from, to };
    const issue = wireIssue(link, byId);
    if (issue) warn(issue.code, issue.message);
    else validLinks.push(link);
    links.push(link);
  }
  const validGraph = { nodes, links: validLinks };
  try {
    const order = topoSort(validGraph);
    if (competingInputIssues(validLinks).length) {
      const branches = planBranches(validGraph, order.map(node => node.id));
      for (const message of staticCompetingInputIssues(validGraph, order, branches)) warn(COMPETING_INPUT_WIRES, message);
    }
  } catch (error) {
    if (!(error instanceof NanoodleError)) throw error;
    // Invalid routing is reported by run's graph preflight.
    if (error.code === "cycle") warn("cycle", error.message);
  }
  return { nodes, links, warnings: issues.filter((issue) => issue.code !== "cycle").map((issue) => issue.message), issues };
}

function normalizeEndpoint(endpoint) {
  return { node: endpoint?.node == null ? null : String(endpoint.node), port: String(endpoint?.port ?? "") };
}

/**
 * Kahn topological sort. Throws naming the cyclic nodes.
 * @returns node array in dependency order
 */
export function topoSort(graph) {
  const indeg = new Map(graph.nodes.map((n) => [n.id, 0]));
  const outAdj = new Map(graph.nodes.map((n) => [n.id, []]));
  for (const l of graph.links) {
    // Inspection still sorts the existing nodes when a retained wire dangles.
    if (!indeg.has(l.from.node) || !indeg.has(l.to.node)) continue;
    indeg.set(l.to.node, indeg.get(l.to.node) + 1);
    outAdj.get(l.from.node).push(l.to.node);
  }
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const queue = graph.nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  const order = [];
  // Read the queue by index: shift() and includes() made large graphs quadratic.
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head];
    order.push(byId.get(id));
    for (const next of outAdj.get(id)) {
      indeg.set(next, indeg.get(next) - 1);
      if (indeg.get(next) === 0) queue.push(next);
    }
  }
  if (order.length !== graph.nodes.length) {
    const sorted = new Set(order);
    const cyclic = graph.nodes.filter((n) => !sorted.has(n)).map((n) => `${displayName(n)} (${n.id})`);
    throw new NanoodleError("workflow has a cycle involving: " + cyclic.join(", "), { code: "cycle" });
  }
  return order;
}
