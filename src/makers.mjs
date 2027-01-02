/**
 * The shared runner for Game, Draw 2D, Build 3D, Animated, Face Rig, Lip Sync 3D, Circuit, Case and Program, from their wired files to
 * their outputs. It needs neither Node nor a network, and runs nothing that a model wrote. What it wants from
 * outside it asks of a small host. In Node that is nodes.mjs. nanoodle-py and nanoodle-rs run this same file in
 * a page of its own and answer for the host there (makers-page.mjs, page-assets/makers/README.md).
 *
 * @typedef {object} Job
 * @property {"game"|"draw2d"|"build3d"|"animated"|"facerig"|"lipsync3d"|"skeleton"|"localskeleton"|"moveset"|"artdirector"|"livingworlds"|"spellforge"|"trainnet"|"circuit"|"case"|"program"} type
 * @property {string} model the step's chat model
 * @property {string} prompt
 * @property {string} [clip] name for the new animation
 * @property {number|string} [duration] seconds
 * @property {boolean|string} [loop] whether the end meets the start
 * @property {"game"|"recording"} [mode] prepare a speaker or animate one recording
 * @property {string} [moves] pack or comma-separated motion names
 * @property {number|string} [take] Moveset variant or Face Rig gesture set
 * @property {number|string} [speed] playback multiplier
 * @property {number|string} [strength] speech movement scale
 * @property {string} [expression] background expression for speech
 * @property {boolean|string} [blink] add blinking during speech
 * @property {string} [dialogue] spoken English line
 * @property {string} [cues] edited cue tracks, taking precedence over dialogue
 * @property {number|null} rounds the setting, null when it is empty
 * @property {unknown} effort the setting reasoningEffort, as it stands in the step
 * @property {boolean} sees the model takes pictures
 * @property {Record<string, string>} [networks] Game's local recipes, keyed by input name
 * @property {string} [circuit] the text on the circuit port of Circuit, Case and Program
 * @property {boolean} [pasted] Case and Program: that text does not come straight from a Circuit step
 * @property {"quick"|"normal"|"long"} [training] how long a Train Network step trains
 * @property {string[]} ports the ports that bring something. `game` is also there for a game kept in the step
 *
 * @typedef {object} Host
 * @property {(port: string) => Promise<string|string[]>} file what came in there, as a data: URL. A network comes as its text. A saved game can also be the text of its page
 * @property {(port: string) => Promise<string|Array<string|{file:string,picture:string}>>} picture a model-ready copy. also keep the original if different
 * @property {(video: string) => Promise<object>} stills { width, height, seconds, sound, stills } of a data: URL
 * @property {(three: boolean, size: number) => Promise<{ play: Function, close: Function }>} open gets ready to play pages with files of so many characters, or fails before anything is paid for
 * @property {(job: object) => Promise<object>} [kit] Circuit and Case: an answer of the circuit kit, a program of its own that runs what a model wrote
 * @property {(messages: object[], how: { repair: boolean, effort?: string }, onText?: Function) => Promise<string>} chat repair: ask the small model for repairs, not the step's own
 * @property {(message: string) => void} progress
 * @property {(info: object) => void} live
 * @property {() => Promise<object>} patchling
 * @property {(job: object, tell: Function, how: { signal?: AbortSignal }) => Promise<object|null>} [train] trains a network, in workers where there are some. Without it the page does it itself
 * @property {AbortSignal} [signal]
 */
import { ASSET_STEPS } from "./io-specs.mjs";
import { directDesign } from "./atelier/director.mjs";
import { makeAsset } from "./atelier/maker.mjs";
import { animateModel, animationSource } from "./animated.mjs";
import { animationSettings } from "./animation-settings.mjs";
import { makeHumanoid } from "./humanoid/maker.mjs";
import { craft, craftFinished, craftReport, CRAFT_ROUNDS_MAX } from "./craft.mjs";
import { craftPage } from "./craft-kit.mjs";
import { bytesToBase64, dataUrlBytes, isDataUrl } from "./data-url.mjs";
import { NanoodleError } from "./errors.mjs";
import { design, HARDWARE_STEPS } from "./hardware.mjs";
import { makeFace } from "./face/maker.mjs";
import { faceInterface } from "./face/sync.mjs";
import { readNetworks } from "./game-network-settings.mjs";
import { buildGame, GAME_ROUNDS_MAX, gameFinished, gameReport } from "./game.mjs";
import { GAME_FILES_MAX, gamePage, modelNames, unpackGame, videoNames } from "./game-kit.mjs";
import { describeModel, pictureReferences } from "./asset-references.mjs";
import { previewSheet } from "./game-references.mjs";
import { unpackGlb } from "./gltf-scene.mjs";
import { CRAFT_EFFORT, CRAFT_ROUNDS, GAME_BUILDERS, GAME_ROUNDS, HARDWARE_LOOKS, HARDWARE_ROUNDS, HARDWARE_ROUNDS_MAX } from "./model-rules.mjs";
import { writeNote } from "./png-note.mjs";
import { writeProgram } from "./program.mjs";
import { boardOf } from "./program-check.mjs";
import { savedDrawing, withDrawing } from "./saved-drawing.mjs";
import { makeNetwork } from "./trainnet/maker.mjs";
import { sourceOf } from "./trainnet/network.mjs";
import { isUnset } from "./unset.mjs";

/** Bytes of wired files that one page can carry. */
const MESH_MAX = 30 * 1024 * 1024, VIDEO_MAX = 60 * 1024 * 1024;

/** The reasoning effort that a setting asks for, "" when it leaves that open. */
export function pickedEffort(value) {
  const effort = value == null || typeof value === "object" ? "" : String(value);
  return effort === "default" ? "" : effort;
}

/** How many repairs or looks at most. A change needs one. */
function roundsOf({ type, rounds }, changes) {
  const [usual, most] = type === "game" ? [GAME_ROUNDS, GAME_ROUNDS_MAX] : type === "program" || HARDWARE_STEPS.includes(type) ? [HARDWARE_ROUNDS, HARDWARE_ROUNDS_MAX] : [CRAFT_ROUNDS, CRAFT_ROUNDS_MAX];
  return rounds == null ? usual : Math.max(changes ? 1 : 0, Math.min(most, Math.trunc(rounds)));
}

/** One build followed by a diff and possible repair per round.
 * Animated only corrects failed edits, once per round on its own model. */
export function chatLimit(job) {
  if (["localskeleton", "moveset", "lipsync3d"].includes(job.type) || ASSET_STEPS.includes(job.type)) return 0;
  if (["skeleton", "facerig", "artdirector"].includes(job.type)) return 1;
  // Circuit and Case also ask for a list of what is wanted, and go through it with the result.
  return 1 + (HARDWARE_STEPS.includes(job.type) ? 1 + HARDWARE_LOOKS : 0) + (job.type === "animated" ? roundsOf(job, false) : 2 * roundsOf(job, true));
}

/** The ports of a family that bring something, in the order of their numbers: image, image2, … */
function portsOf({ ports }, family) {
  const number = (port) => +(port.slice(family.length) || 1);
  return ports.filter((port) => port.replace(/\d+$/, "") === family).sort((a, b) => number(a) - number(b));
}

/** The files that a finished game or drawing brings. Anybody may have made it, so nothing else counts: no address that a step would load, and no name that is no word. */
const filesIn = (art) => Object.fromEntries(Object.entries(art ?? {}).filter(([name, url]) => /^\w+$/.test(name) && isDataUrl(url)));

/** Characters of the files in a page while it is played. Still pictures stand in for its videos then. */
const playedSize = (art) => Object.keys(art).reduce((sum, name) => sum + (/^video\d*$/.test(name) ? 0 : art[name].length), 0);

const all = async (ports, read) => (await Promise.all(ports.map((port) => read(port)))).flat();

/** Give files the first free names. A change may bring new ones, and they must not take the names that the page already uses. */
function nameFiles(art, family, files) {
  let slot = 1;
  return files.map((url) => {
    while (Object.hasOwn(art, slot === 1 ? family : family + slot)) slot++;
    const name = slot === 1 ? family : family + slot;
    art[name] = url;
    return name;
  });
}

/** Keep originals in a drawing or game within the play host's page limit.
 * A purely visual reference can be surveyed in a separate page. */
async function wiredPictures(job, host, art, inPage = true) {
  const pictures = await all(portsOf(job, "image"), host.picture);
  const ready = pictures.map((p) => p.picture ?? p);
  const names = nameFiles(art, "image", ready);
  const images = Object.fromEntries(names.map((name, i) => [name, ready[i]]));
  let room = inPage ? GAME_FILES_MAX - playedSize(art) : Infinity;
  pictures.forEach(({ file }, i) => {
    if (file && /^data:image\/(?:png|apng|gif|webp|jpe?g)[;,]/i.test(file) && file.length - ready[i].length <= room) {
      room -= file.length - ready[i].length;
      art[names[i]] = file;
    }
  });
  return images;
}

/** Wired 3D files as data: URLs, checked before anything is paid for. */
async function meshes(ports, host) {
  const files = [];
  let total = 0;
  for (const port of ports) for (const url of [await host.file(port)].flat()) {
    const { bytes } = dataUrlBytes(url);
    let contents;
    try {
      if (new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(0, true) !== 0x46546c67) throw new Error("Invalid GLB signature.");
      contents = unpackGlb(bytes);
    } catch (cause) {
      throw new NanoodleError("the wired 3D model is not a GLB file. Convert it to .glb first", { code: "invalid-input", cause });
    }
    total += bytes.length;
    if (total > MESH_MAX) throw new NanoodleError(`the wired 3D models are too large (${Math.ceil(total / 1048576)} MB, 30 MB fit). Use smaller textures or fewer triangles`, { code: "body-too-large" });
    files.push({ contents, url: "data:model/gltf-binary;base64," + bytesToBase64(bytes) });
  }
  return files;
}

/** What the game's videos are, with still pictures of each, and one labelled sheet of them for the model. */
async function surveyVideos(play, art, fresh, host, sees) {
  const videos = {}, clips = {};
  for (const name of videoNames(art)) {
    host.signal?.throwIfAborted();
    videos[name] = await host.stills(art[name]);
    if (!sees || !fresh.includes(name)) continue;
    const { stills, seconds } = videos[name], every = Math.max(1, Math.ceil(stills.length / 6));
    const tiles = stills.map((src, i) => [`art.${name} at ${(seconds * i / stills.length).toFixed(1)} s`, src]).filter((_, i) => i % every === 0);
    const sheet = await previewSheet(play, tiles, host.signal, 340);
    if (sheet) clips[name] = sheet;
  }
  return { videos, clips };
}

/** What is in the 3D files, in words and as a picture for the model. */
async function surveyMeshes(play, art, names, show, game = false) {
  const files = Object.fromEntries(names.map((n) => [n, art[n]]));
  const faces = new Map();
  if (game) for (const name of names) {
    const rig = unpackGlb(dataUrlBytes(art[name]).bytes).json.asset?.extras?.nanoodleFace;
    if (rig != null) faces.set(name, faceInterface(rig));
  }
  // Use the local reader's public interface even if a page echoes a model's
  // private part names in the survey. A game with a rig has no photo calls.
  const visible = faces.size ? [] : show;
  const { models = {}, look, errors = [] } = (await play(craftPage("", { art: files, three: true }), "survey", [names, visible, [...faces.keys()]])) || {};
  const broken = names.find((name) => !models[name]);
  if (broken) throw new NanoodleError("the wired 3D model could not be read: " + (errors[0] || "no answer"), { code: "invalid-input" });
  const info = Object.fromEntries(names.map((name) => [name, faces.has(name) ? { face: faces.get(name) } : models[name]]));
  const moveset = names.find((name) => info[name].clips?.some((clip) => clip.moveset));
  return { info, moveset, face: faces.size > 0, speech: [...faces.values()].some((f) => f.clip),
    look: visible.length && /^data:image\/jpeg;base64,/.test(look) ? look : null,
    words: names.map((name) => describeModel(name, info[name])).join("\n") };
}

/** Live reports of one step. Nothing follows once the step has ended. */
function liveOf(host) {
  let over = false;
  return { live: (info) => { if (!over) host.live(info); }, hush: () => { over = true; } };
}

const reportOf = (finished, words, stopped) => (finished ? "finished: every check holds\n" : "not finished\n") + words + (stopped ? "\nstopped early: " + stopped : "");

/** A model builds a browser game, the host plays it, and the model repairs its page (game.mjs). With a game wired in, the prompt is a change to make to it. */
async function makeGame(job, host) {
  const { model, prompt, sees, ports } = job;
  const start = ports.includes("game") ? [await host.file("game")].flat()[0] : "";
  const page = /^\s*</.test(start) ? start : start && new TextDecoder().decode(dataUrlBytes(start).bytes);
  const before = page ? unpackGame(page) : null, art = filesIn(before?.art);
  const networks = { ...before?.networks, ...job.networks };
  readNetworks(networks);
  // A truncated or hand-edited export can leave the asset block behind.
  // Never present raw embedded models or the generated file table as code.
  if (before && /<script\b[^>]*\bid\s*=\s*["']?nanoodle-files-networks\b|window\s*\.\s*kitNetwork\s*=\s*\(\s*\(\s*\)\s*=>\s*\{\s*const\s+settings\b|"rows"\s*:\s*\d+\s*,\s*"data"\s*:\s*"[A-Za-z0-9+/]{1024}/i.test(before.html))
    throw new NanoodleError("Connect the original Game page with its network settings.", { code: "invalid-input" });
  if (before && /<script\b[^>]*\bid\s*=\s*["']?nanoodle-(?:files|voice)\b|data:model\/gltf-binary[;,]/i.test(before.html))
    throw new NanoodleError("Connect the original Game page and wire 3D models to its mesh input.", { code: "invalid-input" });
  if (ports.includes("audio")) [art.audio] = [await host.file("audio")].flat();
  const newModels = nameFiles(art, "model", (await meshes(portsOf(job, "mesh"), host)).map(({ url }) => url));
  const images = await wiredPictures(job, host, art);
  const films = await all(portsOf(job, "vid"), host.file), size = films.reduce((sum, url) => sum + url.length * 0.75, 0);
  if (size > VIDEO_MAX) throw new NanoodleError(`the wired videos are too large (${Math.ceil(size / 1048576)} MB, 60 MB fit in a game). Trim them or make them smaller first`, { code: "body-too-large" });
  const newVideos = nameFiles(art, "video", films);
  const models = modelNames(art), known = Object.hasOwn(GAME_BUILDERS, model) ? GAME_BUILDERS[model] : null;
  if (!known) host.progress(`${model} is not on the list of models that finish a game on their own`);
  const effort = pickedEffort(job.effort) || known?.effort;
  const { live, hush } = liveOf(host), { play, close } = await host.open(models.length > 0, playedSize(art));
  try {
    if (films.length) host.progress("looking at the videos…");
    const three = models.length ? await surveyMeshes(play, art, models, sees ? newModels : [], true) : null;
    const { videos, clips } = await surveyVideos(play, art, newVideos, host, sees);
    const { html, result, stopped, sprites, artInfo } = await buildGame({
      brief: prompt, start: before?.html, art, images, three, videos, clips, networks, signal: host.signal, progress: host.progress, live, play, sees, rounds: roundsOf(job, !!before),
      chat: (messages, other, onText) => host.chat(messages, { repair: !!other, effort }, onText), patchling: host.patchling,
    });
    return {
      game: "data:text/html;base64," + bytesToBase64(new TextEncoder().encode(gamePage(html, { art, videos, sprites, artInfo, networks }))),
      image: result.basics.start || result.basics.title, map: result.map.picture, cast: result.cast.picture,
      report: reportOf(gameFinished(result), gameReport(result), stopped),
    };
  } finally { hush(); await close(); }
}

/** Draw 2D and Build 3D (craft.mjs). A finished file carries its code, so a later step can change it. */
async function makeCraft(job, host) {
  const { type, prompt, sees, ports } = job, three = type === "build3d", art = {};
  let start, about = "", base = false;
  if (!three && ports.includes("drawing")) {
    const kept = savedDrawing([await host.file("drawing")].flat()[0]);
    start = kept.code;
    Object.assign(art, filesIn(kept.art));
  }
  if (three && ports.includes("mesh")) {
    const [file] = await meshes(["mesh"], host);
    const { json } = file.contents;
    // The saved build script predates any clips added by Animated. Keep those by using the GLB as a base.
    const kept = json.asset?.extras?.nanoodleFace || json.animations?.some((clip) => clip.extras?.nanoodleAnimated) ? null : json.asset?.extras?.nanoodle?.code;
    if (typeof kept === "string") start = kept; else { base = true; art.model = file.url; }
  }
  const files = three ? {} : art;
  const images = await wiredPictures(job, host, files, !three);
  const effort = isUnset(job.effort) ? CRAFT_EFFORT : pickedEffort(job.effort);
  const { live, hush } = liveOf(host), { play, close } = await host.open(three, playedSize(art));
  try {
    const references = await pictureReferences(files, sees ? images : {}, play, host.signal);
    let baseLook;
    if (base) {
      const { words, look } = await surveyMeshes(play, art, ["model"], sees ? ["model"] : []);
      about = "\n\nTHE WIRED MODEL\nbase() is a finished model. Put base() into your group, keep its size and place, and add to it. Do not build it again.\n" + words +
        '\nA new part whose how has on: "part name" follows that part of base(): { on: "head", at: [x, y, z] }. Its place is still given in the space of the whole model at rest. Clips can move the named parts of base() and your own. The clips it has stay.';
      baseLook = look;
    }
    const keep = (code) => (three ? { nanoodle: base ? null : { code } } : undefined);
    const { code, result, stopped } = await craft({
      kind: type, brief: prompt, start, about, art, references, baseLook, sees, signal: host.signal, progress: host.progress, live, play, extras: keep, rounds: roundsOf(job, !!start),
      chat: (messages, other, onText) => host.chat(messages, { repair: !!other, effort }, onText), patchling: host.patchling,
    });
    const report = reportOf(craftFinished(result), craftReport(result, type), stopped);
    if (three) return { model: "data:model/gltf-binary;base64," + result.model, image: result.image, sheet: result.sheet, report };
    const used = Object.fromEntries(Object.entries(art).filter(([name]) => new RegExp(`\\b${name}\\b`).test(code)));
    const image = "data:image/png;base64," + bytesToBase64(withDrawing(dataUrlBytes(result.image).bytes, { code, ...(Object.keys(used).length && { art: used }) }));
    const layout = JSON.stringify(result.layout);
    const sheet = "data:image/png;base64," + bytesToBase64(writeNote(dataUrlBytes(result.sheet).bytes, "nanoodle.sheet", layout));
    return { image, sheet, layout, report };
  } finally { hush(); await close(); }
}

/** Circuit and Case (hardware.mjs). A result with a failed check comes with pictures that say so, and without files to order or print from. What was asked for and is missing stands in the report. */
async function makeHardware(job, host) {
  const { type, prompt, sees, ports, circuit } = job;
  const pictures = (await all(portsOf(job, "image"), host.picture)).map((p) => p.picture ?? p);
  const [mesh] = type === "case" && ports.includes("mesh") ? await meshes(["mesh"], host) : [];
  const effort = isUnset(job.effort) ? CRAFT_EFFORT : pickedEffort(job.effort), { live, hush } = liveOf(host);
  try {
    const { outputs, report } = await design({
      kind: type, brief: prompt, circuit, pasted: !!job.pasted, pictures, mesh: mesh?.url, sees, signal: host.signal, progress: host.progress, live, kit: host.kit, rounds: roundsOf(job, type === "circuit" && !!circuit),
      chat: (messages, other, onText) => host.chat(messages, { repair: !!other, effort }, onText), patchling: host.patchling,
    });
    return { ...outputs, report };
  } finally { hush(); }
}

/** Program (program.mjs). Nothing runs here, and nobody else ran it either: the report says so. */
async function makeProgram(job, host) {
  const { prompt, ports, circuit } = job;
  boardOf(circuit); // before pictures are fetched
  const pictures = (await all(portsOf(job, "image"), host.picture)).map((p) => p.picture ?? p), { live, hush } = liveOf(host);
  const effort = isUnset(job.effort) ? CRAFT_EFFORT : pickedEffort(job.effort);
  try {
    return await writeProgram({
      brief: prompt, circuit, pasted: !!job.pasted, pictures, signal: host.signal, progress: host.progress, live, rounds: roundsOf(job, false),
      chat: (messages, other, onText) => host.chat(messages, { repair: !!other, effort }, onText), patchling: host.patchling,
    });
  } finally { hush(); }
}

/** Train Network (trainnet/maker.mjs). A wired network brings the program that made its examples, and the prompt is a change to it. */
async function makeTraining(job, host) {
  const art = {};
  let start;
  if (job.ports.includes("network")) ({ source: start } = sourceOf([await host.file("network")].flat()[0]));
  const images = await wiredPictures(job, host, art, false);
  const effort = isUnset(job.effort) ? CRAFT_EFFORT : pickedEffort(job.effort);
  const { live, hush } = liveOf(host), { play, close } = await host.open(false, playedSize(art));
  try {
    const references = await pictureReferences(art, job.sees ? images : {}, play, host.signal);
    return await makeNetwork(job, { ...host, live }, { references, effort, start, play, rounds: roundsOf(job, !!start) });
  } finally { hush(); await close(); }
}

async function makeAnimation(job, host) {
  const settings = animationSettings(job);
  if (!job.ports.includes("mesh") || !job.prompt?.trim())
    throw new NanoodleError("Connect a GLB model and describe how it should move.", { code: "missing-input" });
  const files = await meshes(["mesh"], host);
  if (files.length !== 1) throw new NanoodleError("Connect one GLB to Animated.", { code: "invalid-input" });
  const [{ contents, url }] = files;
  animationSource(contents);
  const poses = {}, images = await wiredPictures(job, host, poses, false);
  const effort = isUnset(job.effort) ? CRAFT_EFFORT : pickedEffort(job.effort);
  const { play, close } = await host.open(true, url.length);
  try {
    const references = await pictureReferences(poses, job.sees ? images : {}, play, host.signal);
    return await animateModel({ ...job, url, settings, references, effort, rounds: roundsOf(job, false) }, host, play);
  } finally { await close(); }
}

/** @param {Job} job @param {Host} host → the outputs by port */
export function make(job, host) {
  switch (job.type) {
    case "artdirector": return directDesign(job, host);
    case "livingworlds":
    case "spellforge": return makeAsset(job, host);
    case "skeleton":
    case "localskeleton":
    case "moveset": return makeHumanoid(job, host);
    case "game": return makeGame(job, host);
    case "trainnet": return makeTraining(job, host);
    case "animated": return makeAnimation(job, host);
    case "circuit":
    case "case": return makeHardware(job, host);
    case "program": return makeProgram(job, host);
    case "facerig":
    case "lipsync3d": return makeFace(job, host);
    default: return makeCraft(job, host);
  }
}
