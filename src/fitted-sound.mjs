/**
 * The sounds of a request, made small enough to go out. What a Trim or Extract audio step cut has the full sound, and a
 * step that hears speech gets a copy in mono at 16 kHz. All other steps get the best copies that fit into one request
 * together, next to their pictures.
 */
import { cutInPage, soundCopies, soundSeconds, soundThatFits, SPEECH_RATE, trimAudioToWav } from "./audio-ops.mjs";
import { remixTrack } from "./audio-params.mjs";
import { catItem, modelId, modelOpts } from "./catalog.mjs";
import { isNode } from "./http.mjs";
import { INLINE_IMAGE_BUDGET } from "./image-fit.mjs";
import { checkHeldRecording } from "./long-recording.mjs";
import { dataUrlBytes, isDataUrl, MEDIA_INLINE_MAX, requestTooLarge, sniffMime, TRANSCRIBE_MAX_BYTES } from "./media.mjs";
import { fitsAlone, leastSound, LONGEST_SOUND } from "./sound-files.mjs";
import { parseWav } from "./sound-length.mjs";
import { QWEN_ASR } from "./transcript.mjs";
import { videoEntry, videoFilled, videoJobOpts, videoWires } from "./video-reference.mjs";

const HEARS_SPEECH = /^(?:transcribe|llm|lipsync)$/, SENDS_SOUND = /^(?:remix|tvideo|ivideo|vedit|endpoint)$/;
/** A Transcribe step sends a longer cut in parts, from its full sound (long-recording.mjs). */
const PARTS_SECONDS = TRANSCRIBE_MAX_BYTES / (SPEECH_RATE * 2) - 1;
/** Enough characters for one sharp picture. Asking for less gains nothing worth having. */
const SHARP_PICTURE = 400000;

const sum = (list) => list.reduce((all, one) => all + one, 0);
const inline = (url) => (isDataUrl(url) ? url.length : 0);

/** The pictures and the sounds that a step sends, and the characters of the other files in its request. */
function filesOf(n, inp, ctx) {
  if (n.type === "remix") { // a link in its extraJson can take the place of the sound
    return { sounds: isDataUrl(inp.audio) && remixTrack(n, "data:audio/wav,", catItem(ctx?.catalog, "audio", modelId(n))).audio ? ["audio"] : [], pictures: [], others: 0 };
  }
  if (n.type === "endpoint") return { sounds: ["audio"], pictures: [], others: sum(["image", "video"].flatMap((port) => inp[port] ?? []).map(inline)) };
  const entry = videoEntry(ctx?.catalog, modelId(n)), wires = videoWires(n.type, entry, videoJobOpts(n.type, entry, modelOpts(n), videoFilled(inp)), inp);
  const of = (kind) => wires.filter((wire) => wire.kind === kind);
  return {
    sounds: of("audio").map(({ port }) => port),
    pictures: [...(n.type === "tvideo" ? [] : [inp.image]), ...of("image").map(({ value }) => value)].map(inline).filter(Boolean),
    others: sum([...(n.type === "vedit" ? [inp.video] : []), ...of("video").map(({ value }) => value)].map(inline)),
  };
}

/** The ports of a video step whose sound goes out. */
export const soundPorts = (n, inp, catalog) => filesOf(n, inp, { catalog }).sounds;

/**
 * What a step holds when that is too large for its request and has a sound that only ffmpeg reads, which is any but a WAV:
 * { sounds, others: the characters of its other files }, or null.
 * @param {Map<string, string>} media what the wires bring, where that is known
 */
export function heldTooLarge(n, media, catalog) {
  const held = Object.fromEntries([...media ?? []].filter(([, url]) => isDataUrl(url))), hears = n.type === "transcribe";
  if (!hears && (n.type === "endpoint" || !SENDS_SOUND.test(n.type))) return null;
  const files = hears ? { sounds: ["audio"], others: 0 } : filesOf(n, held, { catalog }), sounds = files.sounds.map((port) => held[port]).filter(Boolean);
  if (hears && modelId(n) === QWEN_ASR && sounds.length) {
    // A compressed WAV needs a decoder too. Check for one before any earlier paid step.
    const { bytes } = dataUrlBytes(sounds[0]);
    return sniffMime(bytes) === "audio/wav" && parseWav(bytes) ? null : { sounds, others: 0 };
  }
  if (sum(sounds.map(inline)) + files.others <= (hears ? TRANSCRIBE_MAX_BYTES * 4 / 3 : MEDIA_INLINE_MAX)) return null;
  const isWav = (url) => sniffMime(dataUrlBytes(url.slice(0, url.indexOf(",") + 89)).bytes) === "audio/wav";
  return sounds.every(isWav) ? null : { sounds, others: files.others };
}

/** Refuse it when its sounds cannot be made small enough. Their bytes do not always say how long they are, so they are measured. */
export async function checkHeld(n, { sounds, others }, catalog, signal) {
  const sizes = { audio: 0, video: others };
  for (const url of sounds) {
    const seconds = await soundSeconds(dataUrlBytes(url).bytes, url, signal);
    if (n.type === "transcribe") return checkHeldRecording(url, { model: modelId(n), row: catItem(catalog, "audio", modelId(n)), seconds });
    sizes.audio += leastSound(url, seconds);
  }
  if (sizes.audio + others > MEDIA_INLINE_MAX) throw requestTooLarge(sizes);
}

/** The characters of the step's own texts. A picture that is saved in it counts as a picture. */
const textWeight = (fields) => JSON.stringify(fields, (key, value) => (/^(?:image|mask|endframe)$/.test(key) && isDataUrl(value) ? "" : value)).length;

/**
 * The rate in mono for each sound, or 0 for as it is. A sound that fits alone keeps its size and any other starts at the
 * smallest. When that is too much, all of them start there. The pictures come next, and what they leave is shared by the
 * sounds, so a better sound never costs a picture its detail.
 */
export function shareRoom(sounds, room, pictures) {
  const least = (sound) => (fitsAlone(sound.seconds) ? Math.min(sound.full, soundCopies(sound.seconds, sound).at(-1).chars) : sound.full);
  let need = sounds.map((sound) => (sound.full <= INLINE_IMAGE_BUDGET ? sound.full : least(sound)));
  if (sum(need) + Math.min(sum(pictures), pictures.length * SHARP_PICTURE / 4) > room) need = sounds.map(least);
  let spare = Math.max(0, room - sum(need));
  spare -= Math.min(spare, sum(pictures));
  return sounds.map((sound, i) => {
    const share = need[i] + spare / (sounds.length - i);
    if (sound.full <= share || !fitsAlone(sound.seconds)) {
      spare -= sound.full - need[i];
      return 0;
    }
    const { rate, chars } = soundThatFits(sound.seconds, sound, share);
    spare -= chars - need[i];
    return rate;
  });
}

/**
 * The step's inputs with every sound it sends made small enough. What cannot get that small stays as it is, and the step says so.
 * @param {{ cuts?: Set<string>, catalog?: object, fetch?: typeof fetch, signal?: AbortSignal }} ctx cuts: the ports whose sound a Trim or Extract audio step cut
 * @param {(message: string) => void} note told when a sound goes out with less than it has
 */
export async function withFittedSounds(n, inp, ctx, note) {
  const speech = HEARS_SPEECH.test(n.type), cuts = ctx?.cuts ?? new Set();
  if (!speech && !SENDS_SOUND.test(n.type)) return inp;
  const isMine = (port) => /audio/.test(port) && isDataUrl(inp[port]) && (cuts.has(port) || (!speech && n.type !== "endpoint"));
  let ports = Object.keys(inp).filter(isMine);
  if (!ports.length) return inp;
  const { signal } = ctx ?? {}, out = { ...inp };
  const reduce = async (port, rate) => {
    const make = isNode() ? trimAudioToWav(out[port], 0, null, rate, { wholeIfBlank: true, signal }) : cutInPage(out[port], 0, Infinity, rate);
    out[port] = await make.catch((e) => {
      if (e?.code !== "missing-tool" || out[port].length > MEDIA_INLINE_MAX) throw e;
      return out[port]; // it goes out as it is
    });
  };
  const files = speech ? null : filesOf(n, inp, ctx), sounds = [];
  if (files) ports = ports.filter((port) => files.sounds.includes(port));
  for (const port of ports) {
    const { bytes } = dataUrlBytes(inp[port]), wav = sniffMime(bytes) === "audio/wav" ? parseWav(bytes) : null, own = wav && { rate: wav.sampleRate, channels: wav.channels };
    const seconds = await soundSeconds(bytes, inp[port], signal);
    if (n.type === "transcribe" && seconds > PARTS_SECONDS) continue;
    if (speech) {
      if (!(own?.rate <= SPEECH_RATE && own.channels === 1)) await reduce(port, SPEECH_RATE);
    } else if (cuts.has(port) && seconds > LONGEST_SOUND) await reduce(port, SPEECH_RATE); // a server of your own may take it
    else sounds.push({ port, seconds, rate: 48000, channels: 2, ...own, full: inp[port].length });
  }
  if (!sounds.length) return out;
  const beside = files.others + sum(ports.filter((port) => !sounds.some((sound) => sound.port === port)).map((port) => inline(out[port])));
  const rates = shareRoom(sounds, INLINE_IMAGE_BUDGET - textWeight(n.fields ?? {}) - beside, files.pictures);
  for (const [i, { port }] of sounds.entries()) if (rates[i]) await reduce(port, rates[i]);
  const told = [...new Set(rates.filter(Boolean))].map((rate) => rate / 1000);
  if (told.length) note(`Sound sent in mono at ${told.join(" / ")} kHz to fit the size limit.`);
  return out;
}
