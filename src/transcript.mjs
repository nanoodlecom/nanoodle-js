/** Transcribe: which sound goes out, what is asked for, and how the answer becomes text. The requests are in client.mjs. */
import { NanoodleError } from "./errors.mjs";
import { isDeep } from "./json-depth.mjs";
import { wiredText } from "./values.mjs";

export const TRANSCRIPT_OUTPUTS = ["text", "times", "srt", "speakers"];
export const QWEN_ASR = "qwen-audio-4-asr";
/** Its list says only JSON, yet its finished job has the times of each word. It needs no key for them. */
const JOB_TIMES = "Elevenlabs-STT";
const outputOf = (value) => String(value ?? "").trim() || "text";

/** This model always detects the language, including when the catalog is unavailable. */
export function transcriptLanguage(model, value) {
  const language = String(value ?? "").trim() || "auto";
  if (model !== QWEN_ASR) return language;
  if (language.toLowerCase() === "auto") return "auto";
  throw new NanoodleError("Qwen Audio 4 ASR detects the language automatically. Set language to auto.", { code: "invalid-setting" });
}

/** The sound to transcribe: the wired one, else the step's public link. */
export function transcriptSource(audio, url) {
  if (audio) return audio;
  const link = String(url ?? "").trim();
  if (!link) throw new NanoodleError("no audio input — wire a sound in, or give a public link to one", { code: "missing-input" });
  if (!/^https:\/\/\S+$/i.test(link)) throw new NanoodleError("the public link must start with https://", { code: "invalid-input" });
  return link;
}

/**
 * The request keys that an output needs. `model` is its catalog row. Without one, allow any output unless the ID rules it out. An output
 * that the row does not list is refused, because the paid answer could not be turned into it.
 */
export function transcriptFields(output, model, id = model?.id) {
  const wanted = outputOf(output);
  if (!TRANSCRIPT_OUTPUTS.includes(wanted)) {
    throw new NanoodleError(`output must be one of ${TRANSCRIPT_OUTPUTS.join(", ")} — got ${JSON.stringify(wanted.slice(0, 40))}`, { code: "invalid-setting" });
  }
  if (wanted === "text") return {};
  const sp = model?.supported_parameters, bySpeaker = wanted === "speakers";
  const timed = !sp || !!sp.response_formats?.includes("verbose_json");
  if (id === QWEN_ASR || (bySpeaker ? model?.capabilities && !model.capabilities.diarization : !timed && model.id !== JOB_TIMES)) {
    const lacking = bySpeaker ? "who speaks" : "times";
    throw new NanoodleError(`this model cannot return ${lacking} — set the output to text, or pick another model`, { code: "invalid-setting" });
  }
  const listed = sp?.timestamp_granularities ?? [];
  const granularities = !bySpeaker && listed.includes("segment") ? ["segment"] : listed;
  return {
    ...(timed ? { response_format: "verbose_json" } : {}),
    ...(granularities.length ? { timestamp_granularities: granularities } : {}),
    ...(bySpeaker ? { diarize: true } : {}),
  };
}

const JOB_KEYS = ["cost", "paymentSource", "isApiRequest", "fileName", "fileSize", "chargedDuration"];

/** The job that an answer names, as the status check wants it, or null when the answer is the transcript. */
export function transcriptJob(answer, { diarize } = {}) {
  const runId = answer.run_id || answer.runId;
  if (!runId || plainText(answer) != null) return null;
  const job = { runId };
  for (const key of JOB_KEYS) if (answer[key] != null) job[key] = answer[key];
  const speakers = answer.diarize ?? diarize;
  if (speakers != null) job.diarize = speakers;
  return job;
}

/** The text of an answer, or null when it has none that can be written out. */
function plainText(answer) {
  const text = answer.transcription ?? answer.text ?? answer.data?.transcription ?? answer.data?.text;
  return text == null || isDeep(text) ? null : Array.isArray(text) ? text.join(",") : wiredText(text);
}

/** The texts of parts in a row. Japanese and Chinese are written without spaces. */
const joinTexts = (texts) => texts.reduce((all, text) => all + (/[\u3040-\u30ff\u3400-\u9fff。！？]$/.test(all) || !all ? "" : " ") + text, "");

/** The words of an answer, or null when it has none. */
function wordsOf(answer) {
  if (!Array.isArray(answer)) return plainText(answer);
  const texts = answer.map(({ reply }) => plainText(reply));
  return texts.every((text) => text == null) ? null : joinTexts(texts.map((text) => text?.trim()).filter(Boolean));
}

/**
 * An answer as the text that a step hands on. `missing` says what was asked for and did not come: the
 * answer is paid for, so its plain text stands in. A recording that went out in parts has a list of answers:
 * { start: where the part begins, in seconds, reply }. `none` is the text of an answer without one. Without it that is an error.
 */
export function transcriptText(answer, output, none = null) {
  if (typeof answer === "string") answer = { text: answer }; // a host's own ctx.transcribe may give the text alone
  const wanted = outputOf(output), bySpeaker = wanted === "speakers";
  if (bySpeaker && answer.length > 1) return speakersByPart(answer, wanted);
  if (wanted !== "text") {
    const lines = spokenLines(answer, bySpeaker);
    if (bySpeaker) {
      if (lines.some((line) => line.who != null)) return { text: withSpeakers(lines) };
    } else if (lines.length && lines.every((line) => Number.isFinite(line.start))) {
      return { text: wanted === "srt" ? subtitles(lines) : withTimes(lines) };
    }
  }
  const own = wordsOf(answer), text = own ?? none;
  if (text == null) throw new NanoodleError("no transcription in response", { code: "empty-result" });
  return own == null || wanted === "text" ? { text } : { text, missing: bySpeaker ? "speakers" : "times" };
}

/** Segments or words in one shape, without the spaces and the empty ones among them. */
function readPieces(list) {
  return (Array.isArray(list) ? list : []).filter((item) => item && item.type !== "spacing" && !isDeep(item)).map((item) => ({
    start: parseFloat(item.start), end: parseFloat(item.end),
    text: String(item.text ?? item.word ?? "").trim(),
    who: item.speaker ?? item.speaker_id ?? item.speaker_label ?? null,
  })).filter((item) => item.text);
}

/** The model tells the speakers apart in each part on its own, so every part has a heading. A part in which nobody speaks costs the others nothing. */
function speakersByPart(parts, output) {
  const isHeard = parts.some(({ reply }) => plainText(reply) != null || spokenLines(reply, true).length);
  const texts = parts.map(({ reply }) => transcriptText(reply, output, isHeard ? "" : null));
  const { missing } = texts.find((part) => part.missing) ?? {};
  return { text: texts.map(({ text }, i) => `[Part ${i + 1}, from ${clockText(Math.floor(parts[i].start))}]\n${text}`).join("\n\n"), ...(missing ? { missing } : {}) };
}

/** The lines of all parts at their place in the recording. A part without times is one line. */
function linesOfParts(parts, bySpeaker) {
  const own = parts.map(({ reply }) => spokenLines(reply, bySpeaker));
  if (!own.some((lines) => lines.length)) return [];
  return parts.flatMap(({ start, reply }, i) => {
    const text = plainText(reply)?.trim(), lines = own[i].length ? own[i] : text ? [{ start: 0, text }] : [];
    return lines.map((line) => ({ ...line, start: line.start + start, end: line.end + start }));
  });
}

/** The lines of an answer: its segments, or else its words put together. A finished job keeps both in `metadata`. */
function spokenLines(answer, bySpeaker) {
  if (Array.isArray(answer)) return linesOfParts(answer, bySpeaker);
  const found = [answer, answer.data, answer.metadata]
    .find((part) => part && (part.segments?.length || part.words?.length || part.diarization)) ?? answer;
  for (const list of [found.diarization?.segments, found.segments]) {
    const segments = readPieces(list);
    if (segments.length && (!bySpeaker || segments.some((segment) => segment.who != null))) return segments;
  }
  const lines = [];
  for (const word of readPieces(found.words)) {
    const line = lines.at(-1);
    if (line && line.who === word.who && !(word.start - line.end > 1) && !(word.end - line.start > 6) && !/[.!?。！？]$/.test(line.text)) {
      // Japanese and Chinese are written without spaces, also around their commas.
      const joined = /^[,.!?;:%)、，。！？]/.test(word.text) || /[、，\u3040-\u30ff\u3400-\u9fff]$/.test(line.text);
      line.text += (joined ? "" : " ") + word.text;
      line.end = word.end;
    } else lines.push(word);
  }
  return lines;
}

/** Speakers are numbered in the order in which they first speak. */
function withSpeakers(lines) {
  const known = [], turns = [];
  for (const { who, text } of lines) {
    if (!known.includes(who)) known.push(who);
    const last = turns.at(-1);
    if (last?.who === who) last.text += " " + text;
    else turns.push({ who, text });
  }
  return turns.map(({ who, text }) => `Speaker ${known.indexOf(who) + 1}: ${text}`).join("\n");
}

const pad = (value, length = 2) => String(value).padStart(length, "0");

function clock(seconds) {
  const ms = Math.round(seconds * 1000);
  return { hours: Math.floor(ms / 3600000), minutes: Math.floor(ms / 60000) % 60, seconds: Math.floor(ms / 1000) % 60, ms: ms % 1000 };
}

/** 14:32, and 1:02:07 from one hour on. */
function clockText(at) {
  const { hours, minutes, seconds } = clock(at);
  return `${hours ? `${hours}:${pad(minutes)}` : minutes}:${pad(seconds)}`;
}

const withTimes = (lines) => lines.map(({ start, text }) => `[${clockText(start)}] ${text}`).join("\n");

/** SubRip. A line without an end lasts until the next one, and the last one for 3 seconds. */
function subtitles(lines) {
  const stamp = (at) => {
    const { hours, minutes, seconds, ms } = clock(at);
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)},${pad(ms, 3)}`;
  };
  return lines.map(({ start, end, text }, i) =>
    `${i + 1}\n${stamp(start)} --> ${stamp(Number.isFinite(end) ? end : lines[i + 1]?.start ?? start + 3)}\n${text}`).join("\n\n") + "\n";
}
