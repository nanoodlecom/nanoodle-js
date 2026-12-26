/**
 * Documents: a PDF, which goes to the model as a file, or a text file, whose words go into the prompt. A graph keeps
 * one as a data: URL with its file name: data:text/plain;name=notes.txt;base64,… The rules are in SPEC-engine.
 */
import { NanoodleError } from "./errors.mjs";
import { base64ToBytes, bytesToBase64, MEDIA_INLINE_MAX, MediaRef } from "./media.mjs";

/** Ending of the file name → media type. */
const TYPES = { pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv" };
/** The most characters that a stored document may have. The rest of a request is for the prompt. */
const DOCUMENT_ROOM = MEDIA_INLINE_MAX - 128 * 1024;

const invalid = (message) => new NanoodleError(message, { code: "invalid-input" });
const tooLarge = (bytes) => new NanoodleError(`This document is too large to send: ${(bytes / 1048576).toFixed(1)} MB, and the limit is about 3 MB. Use a smaller file.`, { code: "body-too-large" });
const unreadable = () => invalid("Couldn’t read this document. Choose the file again.");
const wrongKind = () => invalid("Choose a PDF, .txt, .md or .csv file.");

/** The name of a document as others may see it: without the folders that it was in. */
const fileName = (name) => [...String(name ?? "").split(/[\\/]/).pop().replace(/\p{C}/gu, "").trim()].slice(-100).join("");

function kindOf(name, type) {
  const ending = String(name ?? "").toLowerCase().split(".").pop();
  return Object.hasOwn(TYPES, ending) ? ending : Object.keys(TYPES).find((kind) => TYPES[kind] === type);
}

/** The text of a file, whatever program wrote it. */
function decodeText(bytes) {
  const [a, b] = bytes, encoding = a === 0xff && b === 0xfe ? "utf-16le" : a === 0xfe && b === 0xff ? "utf-16be" : "utf-8";
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("windows-1252").decode(bytes); }
}

/** A file as a graph keeps it. A text file is kept as UTF-8. */
function storeDocument(bytes, name, type) {
  const kind = kindOf(name, type);
  if (!kind) throw wrongKind();
  if (bytes.length * 4 / 3 > DOCUMENT_ROOM) throw tooLarge(bytes.length);
  if (kind === "pdf") {
    if (!String.fromCharCode(...bytes.subarray(0, 1024)).includes("%PDF-")) throw wrongKind();
  } else {
    const text = decodeText(bytes);
    if (text.includes("\0")) throw wrongKind();
    if (!text.trim()) throw invalid("This file is empty.");
    bytes = new TextEncoder().encode(text);
  }
  const url = `data:${TYPES[kind]};name=${encodeURIComponent(fileName(name))};base64,${bytesToBase64(bytes)}`;
  if (url.length > DOCUMENT_ROOM) throw tooLarge(bytes.length);
  return url;
}

/** What a stored document holds: { kind, name, data }, its bytes as base64. Null when it cannot be read. */
function readDocument(url) {
  const comma = typeof url === "string" && /^data:/i.test(url) ? url.indexOf(",") : -1;
  if (comma < 0) return null;
  const [type, ...rest] = url.slice(5, comma).split(";"), kind = kindOf("", type.toLowerCase()), data = url.slice(comma + 1);
  if (!kind || rest.pop()?.toLowerCase() !== "base64") return null;
  // Other decoders skip what is no base64, and a damaged file would be paid for.
  try { if (!atob(data)) return null; } catch { return null; }
  let name = rest.find((part) => /^name=/i.test(part))?.slice(5) ?? "";
  try { name = decodeURIComponent(name); } catch { name = ""; }
  return { kind, name: fileName(name) || "document." + kind, data };
}

const textOf = ({ kind, data }) => (kind === "pdf" ? undefined : new TextDecoder().decode(base64ToBytes(data)));

/** Refuse a stored document that no step can use. `textWired`: something is wired to its text. */
export function checkDocument(url, textWired = false) {
  const document = readDocument(url);
  if (!document) throw unreadable();
  if (url.length > DOCUMENT_ROOM) throw tooLarge(document.data.length * 0.75);
  if (textWired && document.kind === "pdf") throw invalid("A PDF has no text output. Wire “document” to an LLM step, or use a .txt, .md or .csv file.");
}

/** The text of a stored document: "" without a document, undefined when it has none. */
export function documentText(url) {
  if (!url) return "";
  const document = readDocument(url);
  return document ? textOf(document) : undefined;
}

/** A supplied document as a graph keeps it: a file as mediaFromFile() reads it, or a data: URL that the editor made. */
export function coerceDocument(value, what) {
  const url = value instanceof MediaRef ? value.url : value;
  const file = url?.data == null ? null : typeof url.data === "string" ? base64ToBytes(url.data) : new Uint8Array(url.data);
  if (!file && !(typeof url === "string" && /^data:/i.test(url))) {
    throw invalid(`${what}: expected a file with its name, as mediaFromFile("report.pdf") or { data, name } gives it, or --input KEY=@report.pdf does`);
  }
  try {
    if (file) return storeDocument(file, url.name, url.mime);
    checkDocument(url);
    return url;
  } catch (e) {
    throw new NanoodleError(`${what}: ${e.message}`, { code: e.code, cause: e });
  }
}

/** The prompt with the words of a text file after it, or the part of the message that carries a PDF. */
export function withDocument(prompt, url) {
  const document = readDocument(url);
  if (!document) throw unreadable();
  const { kind, name, data } = document;
  if (kind !== "pdf") return { prompt: `${prompt}\n\n${name}:\n${textOf(document)}`, file: null };
  return { prompt, file: { type: "file", file: { filename: name, file_data: `data:${TYPES.pdf};base64,${data}` } } };
}

export const documentTooMuch = () => new NanoodleError("This step would send more than about 4 MB. Use a smaller document, or fewer files next to it.", { code: "body-too-large" });

/** Refuse messages with a document in them that no request can carry. */
export function checkDocumentFits(messages) {
  if (new TextEncoder().encode(JSON.stringify(messages)).length > MEDIA_INLINE_MAX) throw documentTooMuch();
}

/** The same before the run, by the least that the request will hold. What is wrong with the document itself, its own step says. */
export function checkKnownRequest(url, prompt, others) {
  if (!readDocument(url) || url.length > DOCUMENT_ROOM) return;
  const { prompt: text, file } = withDocument(prompt, url);
  checkDocumentFits([text, file, ...others]);
}
