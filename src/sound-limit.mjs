/** The longest sound that a video model takes. A longer one is refused by the provider, so it is not sent. */
import { soundSeconds } from "./audio-ops.mjs";
import { catItem, modelId, modelOpts } from "./catalog.mjs";
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { fabricLimit } from "./fabric.mjs";
import { soundPorts } from "./fitted-sound.mjs";
import { linkedSeconds } from "./linked-sound.mjs";
import { dataUrlBytes, isDataUrl } from "./media.mjs";
import { statedSeconds } from "./sound-length.mjs";
import { isSoundJob, paramsOf, videoJobRow } from "./video-jobs.mjs";

/** Encoders round a length up a little. */
const SPARE_SECONDS = 0.2;

/** The lengths in seconds that a text names as an upper limit. */
const lengthsIn = (text) => [...String(text || "").matchAll(/(?:up to|at most|\d\s*[–-]|\bto)\s*(\d+)\s*(second|minute)s?\b/gi)]
  .map(([, count, unit]) => count * (/^m/i.test(unit) ? 60 : 1));

/**
 * The limit in seconds that a catalog row states, or null. maximum_billable_duration is none for a plain avatar: a longer
 * sound runs and costs no more. A model that also makes plain clips refuses it.
 */
function longestSound(row) {
  if (!row?.capabilities?.audio_input) return null;
  const listed = row.supported_parameters || {}, params = paramsOf(row), job = videoJobRow("lipsync", row);
  if (job !== row && job.pricing.maximum_billable_duration > 0) return +job.pricing.maximum_billable_duration;
  for (const [key, value] of [row.pricing, listed].flatMap((list) => Object.entries(list || {}))) {
    if (/^max(?:imum)?_.*audio.*(?:seconds|duration)$/i.test(key) && +value > 0) return +value;
  }
  const { description } = params.audio || params.audio_url || params.audioUrl || {};
  const inputLimit = lengthsIn(description)[0];
  if (inputLimit != null) return inputLimit;
  const about = String(row.description || "").replace(/\.\s+/g, ".\n").split("\n").filter((line) => /audio|voice/i.test(line));
  const billed = row.pricing?.maximum_billable_duration;
  // LongCat clips the output at the billable length. That sentence does not limit uploads.
  const trimmed = row.id === "longcat-avatar-1.6" && Number.isFinite(billed) && billed > 0
    && /longer audio is trimmed/i.test(`${row.description} ${row.pricing?.billing}`);
  // One sentence can name a length for a clip and a greater one for the sound.
  return about.flatMap(lengthsIn).filter(seconds => !trimmed || seconds !== billed).reduce((most, one) => Math.max(most, one), null);
}

/**
 * The limit for this step, and the sounds that it holds for: the voices of an avatar and the sound of a video, but no
 * references. New lips for a clip end with the shorter of the two, so their sound can be longer.
 */
function limited(n, inp, catalog, versionKnown = true) {
  const row = /^(?:tvideo|ivideo|vedit|lipsync)$/.test(n.type) ? catItem(catalog, "video", modelId(n)) : null;
  if (!row || (n.type === "vedit" && isSoundJob(modelOpts(n), { params: paramsOf(row) }))) return { sounds: [] };
  const versionMax = fabricLimit(n.type, row, modelOpts(n), versionKnown);
  const max = versionMax === undefined ? longestSound(row) : versionMax;
  if (!max) return { sounds: [] };
  const ports = new Set([...(n.type === "lipsync" ? ["audio"] : []), ...soundPorts(n, inp, catalog)]);
  return { max, sounds: [...ports].filter((port) => /^audio2?$/.test(port) && inp[port]).map((port) => inp[port]) };
}

function check(seconds, max) {
  if (seconds > max + SPARE_SECONDS) {
    throw new NanoodleError(`This audio is ${Math.ceil(seconds)} s long. The model takes up to ${max} s. Trim the audio or pick another model.`, { code: "unsupported-model-input" });
  }
}

/** Before the run: the files that the graph holds, as long as their bytes say. */
export function checkHeldLength(n, media, catalog, versionKnown = true) {
  const held = Object.fromEntries([...media].filter(([, url]) => isDataUrl(url))), { max, sounds } = limited(n, held, catalog, versionKnown);
  for (const url of sounds) check(statedSeconds(dataUrlBytes(url).bytes), max);
}

async function secondsOf(url, io) {
  if (!isDataUrl(url)) return linkedSeconds(url, false, "", io);
  return soundSeconds(dataUrlBytes(url).bytes, url, io.signal);
}

/** In the step: all of them. One that cannot be measured goes out, and the provider decides. */
export async function checkSoundLength(n, inp, catalog, io) {
  const { max, sounds } = limited(n, inp, catalog);
  for (const url of sounds) {
    const seconds = await secondsOf(url, io).catch(() => null);
    throwIfAborted(io.signal);
    check(seconds, max);
  }
}
