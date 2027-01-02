/**
 * How many paid requests a Speech or Transcribe step makes of a long text or recording (speech-parts.mjs, long-recording.mjs),
 * as far as the graph tells it before a run. Opus is taken for granted: a computer whose ffmpeg cannot write it needs more.
 */
import { modelId } from "./catalog.mjs";
import { cutLength } from "./audio-ops.mjs";
import { checkCount, recordingPlan, soundType } from "./long-recording.mjs";
import { dataUrlBytes, isDataUrl, TRANSCRIBE_MAX_BYTES } from "./media.mjs";
import { MOST_PARTS } from "./paid-parts.mjs";
import { broughtTo, sureText } from "./planned-settings.mjs";
import { statedSeconds } from "./sound-length.mjs";
import { BAD_SPEECH_INPUT, BYTE_TOO_WIDE, checkSpeechTexts, HAN_TOO_WIDE, speechOverride, takesSpeechInput, textsToSpeak, utf8Speech } from "./speech-parts.mjs";
import { QWEN_ASR } from "./transcript.mjs";
import { isUnset } from "./unset.mjs";

const isCut = (source) => /^(?:trim|extractaudio)$/.test(source?.type);
const wiresInto = (graph, id, port) => (graph?.links ?? []).filter((l) => l?.to?.node === id && (port === undefined || l.to.port === port));

/** The text that wires are sure to bring to this port, as broughtTo says it. */
export const knownText = (node, graph, port) => broughtTo(port, wiresInto(graph, node.id, port), ({ from }) => {
  const source = graph.nodes.find((n) => n.id === from?.node);
  return sureText(source, from?.port, source?.fields ?? {}, wiresInto(graph, from?.node).length > 0);
});

// Internal single-request quotes can measure a large synthetic prompt once,
// without allocating that many letters. A workflow's JSON cannot mint one.
const measuredSpeech = new WeakSet();
export function speechMeasure(length) {
  if (!Number.isSafeInteger(length) || length < 0) throw new RangeError("Speech length must be a nonnegative safe integer.");
  const marker = Object.freeze({ length });
  measuredSpeech.add(marker);
  return marker;
}

/** The texts that a Speech step sends, or a note when the step cannot run. */
export function spokenTexts(node, row, graph) {
  if (measuredSpeech.has(node.fields?.prompt)) return { texts: [], measured: node.fields.prompt.length, extraJson: node.fields.extraJson };
  const held = knownText(node, graph, "prompt"), text = held === null ? node.fields?.prompt : held; // null: the step's own text
  const wired = knownText(node, graph, "extraJson");
  if (wired === undefined && takesSpeechInput(node)) return { texts: [], unknown: true };
  const step = wired === null ? node : { ...node, fields: { ...node.fields, extraJson: wired } };
  const override = speechOverride(step);
  if (override === null) return { note: BAD_SPEECH_INPUT };
  const texts = textsToSpeak(step, String(text ?? ""), { catalog: { audio: [row] } }, override);
  if (!texts) return { note: utf8Speech(row) ? BYTE_TOO_WIDE : HAN_TOO_WIDE };
  return { texts, override, extraJson: step.fields?.extraJson, unknown: !override && held === undefined };
}

/** The step behind the first of these ports that has a wire. */
export function stepBefore(node, graph, ...ports) {
  const wire = ports.map((port) => wiresInto(graph, node.id, port)[0]).find(Boolean);
  return wire && graph.nodes.find((n) => n.id === wire.from?.node);
}

/**
 * The length of what a step hands on: { seconds, known }, `seconds` being null when nothing tells it. It is as long as its
 * `duration` says, a file as its bytes say, and a cut as long as it is set to, if its source is not shorter.
 * @param {Set<string>} graph.ofKnownLength the steps whose `duration` is sure to be right
 * @param {Function} readDuration how to read a hint when the file gives no length
 * @param {object} [videoInfo] replace a size hint with the direct upload's display size, or null if ambiguous
 */
export function lengthOf(source, graph, readDuration = parseFloat, seen = [], videoInfo) {
  const fields = source?.fields ?? {};
  if (isCut(source) && !seen.includes(source)) {
    const whole = lengthOf(stepBefore(source, graph, "audio", "video"), graph, readDuration, [...seen, source]);
    const seconds = cutLength(source.type, fields, whole.seconds ?? Infinity);
    return { seconds: seconds > 0 && seconds < Infinity ? seconds : null, known: whole.known && ["start", "length"].every((port) => knownText(source, graph, port) !== undefined) };
  }
  const file = fields[{ aupload: "audio", vupload: "video" }[source?.type]];
  if (isDataUrl(file) && !wiresInto(graph, source.id).length) {
    if (videoInfo) videoInfo.size = null;
    const held = statedSeconds(dataUrlBytes(file).bytes, { videoInfo });
    if (held) return { seconds: held, known: true };
  }
  const seconds = isUnset(fields.duration) ? 0 : readDuration(fields.duration);
  return seconds > 0 ? { seconds, known: graph.ofKnownLength.has(source.id) } : { seconds: null, known: false };
}

/** What a Transcribe step sends: { seconds, known, count, most }: `most` requests when NanoGPT cannot open the link. */
export function recordingParts(node, row, graph) {
  const source = stepBefore(node, graph, "audio"), length = lengthOf(source, graph), { seconds } = length, model = modelId(node);
  const { audio, url } = { url: node.fields?.url, ...source?.fields }, link = source ? audio : url, isFile = isDataUrl(audio);
  if (seconds == null) return { ...length, count: 1 };
  const count = (type, bytes, data) => {
    try { return recordingPlan({ model, row, type, bytes, seconds, data })?.count ?? 1; }
    catch (e) {
      if (e.code === "unsupported-model-input") return 0; // an impossible upload has no price
      throw e;
    }
  };
  if (isCut(source)) return { ...length, count: count("", seconds * 32000 + (model === QWEN_ASR ? 44 : 0)) };
  if (isFile) {
    const { bytes, mime } = dataUrlBytes(audio);
    return { ...length, count: count(soundType(bytes, mime), bytes.length, bytes) };
  }
  if (model === QWEN_ASR) return { ...length, count: count("", 0) }; // the file will be uploaded, but its size is unknown
  const goesAsLink = /^https:/i.test(link ?? "") && row?.supported_parameters?.supports_remote_url !== false;
  return { ...length, count: 1, ...(goesAsLink ? { most: count("", Infinity) } : {}) };
}

/** What to say about it: { requests?, requestsAtMost?, note }, or nothing for a step that sends one request. */
export function partsNote(node, row, graph) {
  if (node.type === "tts") {
    const { texts, note } = spokenTexts(node, row, graph);
    if (note) return { note };
    return told(texts.length, `This text goes in ${texts.length} parts, one paid request each.`, () => checkSpeechTexts(texts, row));
  }
  if (node.type !== "transcribe") return {};
  const { seconds, count, most } = recordingParts(node, row, graph);
  if (most > 1 && most <= MOST_PARTS) {
    return { requestsAtMost: most, note: `NanoGPT opens this link itself, in one request. If it can’t, the recording goes in up to ${most} parts, one paid request each.` };
  }
  return told(count, `This recording goes in ${count} parts, one paid request each.`, () => checkCount({ count }, seconds));
}

function told(count, note, check) {
  if (!(count > 1)) return {};
  try { check(); } catch (e) { return { requests: count, note: e.message }; } // the run refuses it before the first request
  return { requests: count, note };
}
