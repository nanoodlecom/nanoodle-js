/** Split text: takes fields out of a JSON answer, or lines out of a list. The rules are in SPEC-engine, "Split text". */
import { NanoodleError } from "./errors.mjs";

/** What a step takes when its file does not say, and how many things at most. */
export const SPLIT_NAMES = "title\nprompt";
export const SPLIT_MAX = 8;
/** An answer never holds JSON as deep as this. Reading deeper text ends in a stack overflow somewhere. */
const DEEPEST = 100;
/** Brackets of a text that may be the start of JSON. */
const MAX_TRIES = 100;

/** What the step takes, which is also what its outputs are called. */
export function splitNames(fields) {
  const names = String(fields?.names ?? SPLIT_NAMES).split("\n").map((line) => line.replace(/["\\]/g, "").trim()).filter(Boolean);
  return [...new Set(names)].slice(0, SPLIT_MAX);
}

const stop = (message, code = "invalid-input") => new NanoodleError(message, { code });

const isWhole = (name) => /^\d+$/.test(name);
const FENCE = /^\s*`{3,}[^`{[]*$/;
const MARKER = /^\s*(?:[-*•]|\d{1,3}[.)])\s+/;
const filled = (rows) => rows.filter((row) => row.trim() && !FENCE.test(row));

/** The row without the three or more backticks at its end, or null. No pattern: it would try a long row of them from each one on. */
function beforeClosing(row) {
  const end = row.trimEnd().length;
  let at = end;
  while (row[at - 1] === "`") at--;
  return end - at >= 3 ? row.slice(0, at) : null;
}

/** The rows that hold the answer: those between the fences, when there are any. */
function answerRows(all) {
  const fence = all.findIndex((row) => FENCE.test(row));
  if (fence < 0 || all.slice(0, fence).some((row) => MARKER.test(row))) return all;
  const inside = [];
  for (const row of all.slice(fence + 1)) {
    const last = beforeClosing(row);
    inside.push(last ?? row);
    if (last !== null) break;
  }
  return filled(inside).length ? inside : all;
}

const [QUOTE, ESCAPE] = [34, 92], opens = (c) => c === 123 || c === 91, closes = (c) => c === 125 || c === 93;

/** Where the bracket that opens at `i` is closed, 0 when it never is. Brackets in strings do not count. */
function jsonEnd(text, i) {
  for (let depth = 0, quoted = false; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (quoted) {
      if (c === ESCAPE) i++;
      else if (c === QUOTE) quoted = false;
    } else if (c === QUOTE) quoted = true;
    else if (opens(c)) depth++;
    else if (closes(c) && --depth === 0) return i + 1;
  }
  return 0;
}

const JSON_START = /^[[\s]{0,99}(?:["']|\/[/*]|\{\s{0,99}(?:["']|\/[/*]|[\w$-]{1,99}\s{0,9}:))/;
const isObject = (value) => value !== null && typeof value === "object";
const isDeep = (value, levels = DEEPEST) => isObject(value) && (levels === 0 || Object.values(value).some((item) => isDeep(item, levels - 1)));
const holdsData = (value) => (Array.isArray(value) ? value.some((item) => isObject(item) || typeof item === "string") : Object.keys(value).length > 0);

function parsed(text) {
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch { return null; }
}

/**
 * The first JSON in a text: { value } or { broken }. `whole`: there is nothing else in the text. `ownLine`: it starts a line.
 * Null when there is none.
 */
function findJson(text) {
  const all = parsed(text);
  if (all) return isDeep(all) ? { broken: true, ownLine: true } : { value: all, whole: true };
  const brackets = /[{[]/g;
  for (let tries = 0, at = brackets.exec(text); at && tries < MAX_TRIES; tries++, at = brackets.exec(text)) {
    const i = at.index, end = jsonEnd(text, i), value = end ? parsed(text.slice(i, end)) : null;
    const ownLine = !text.slice(text.lastIndexOf("\n", i) + 1, i).trim();
    if (value ? isDeep(value) : JSON_START.test(text.slice(i, i + 400))) return { broken: true, ownLine };
    if (value && holdsData(value)) return { value, ownLine };
  }
  return null;
}

/** The names of what a JSON answer holds, one more than a message shows. */
function jsonPaths(value, at = "", out = []) {
  for (const key of Object.keys(value)) {
    if (out.length > 12) break;
    const item = value[key];
    if (isObject(item)) jsonPaths(item, at + key + ".", out);
    else if (item != null) out.push(at || !Array.isArray(value) ? at + key : String(+key + 1));
  }
  return out;
}

const own = (value, key) => (isObject(value) && (!Array.isArray(value) || isWhole(key)) && Object.hasOwn(value, key) ? value[key] : null);

/** What the text has under this name. A number counts the items of a list, or the lines when there is none. */
function find(json, lines, name) {
  const list = !isWhole(name) ? null : !json ? lines : Array.isArray(json.value) ? json.value : json.whole || own(json.value, name) != null ? null : lines;
  const value = list ? list[name - 1] : json && (own(json.value, name) ?? name.split(".").reduce(own, json.value));
  if (value != null) return isObject(value) ? JSON.stringify(value) : String(value);
  if (list) throw stop(`There is no line ${name} in this list of ${list.length}.`);
  if (!json) throw stop(`This text has no JSON in it, so there is no “${name}”. Set the LLM’s output format to JSON, or type line numbers.`);
  const has = jsonPaths(json.value);
  throw stop(`There is no “${name}” in this text. It has: ${has.length ? has.slice(0, 12).join(", ") + (has.length > 12 ? " …" : "") : "{}"}`);
}

/** The outputs of the step by name. Throws when the text does not hold one, unless the step gives an empty text for it. */
export function splitText(fields, text) {
  const names = splitNames(fields), leavesEmpty = fields.missing === "empty";
  checkNames(fields);
  const all = String(text ?? "").split(/\r?\n/);
  if (!filled(all).length && !leavesEmpty) throw stop("There is no text to split.", "missing-input");
  const rows = answerRows(all), marked = filled(rows).filter((row) => MARKER.test(row));
  const lines = (marked.length > 1 ? marked : filled(rows)).map((row) => row.replace(MARKER, "").trim());
  const near = findJson(rows.join("\n").trim()), json = near ?? (rows === all ? null : findJson(all.join("\n")));
  // A list that quotes some JSON in its items is still a list.
  const inItem = near && !near.whole && !near.ownLine && marked.length > 1 && (near.broken || Array.isArray(near.value));
  return Object.fromEntries(names.map((name) => {
    const from = !isWhole(name) ? json : inItem ? null : near;
    if (from?.broken) throw stop("The JSON in this text is cut off or broken. Run the step it comes from again, or ask for a shorter answer.");
    try { return [name, find(from, lines, name)]; }
    catch (e) {
      if (leavesEmpty) return [name, ""];
      throw e;
    }
  }));
}

/** Refuse a step that has nothing to take. */
export function checkNames(fields) {
  if (!splitNames(fields).length) throw stop("Type at least one name.", "invalid-setting");
}
