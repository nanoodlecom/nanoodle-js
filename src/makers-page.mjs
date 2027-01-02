/**
 * The loop page: makers.mjs in a page of its own, for executors that are not written in JavaScript. The page has
 * no way out. It writes down what it needs, the executor reads that with next(), and answers. The protocol is in
 * page-assets/makers/README.md, and scripts/makers-page.mjs makes the page from this file and what it imports.
 */
import { bytesToBase64 } from "./data-url.mjs";
import { NanoodleError } from "./errors.mjs";
import { checkGameNetworks } from "./game-kit.mjs";
import { make } from "./makers.mjs";
import * as patchling from "./patchling/index.js";

/** Characters that take() hands out at once. Chromium drops a connection that gets more than 100 MB in one message. */
const PIECE = 4 * 1024 * 1024;

const news = [], asked = new Map(), texts = new Map(), pages = [];
let wake = null, ids = 0, numbers = 0, given = null;

const tell = (message) => { news.push(message); wake?.(); };
const ask = (question, onText) => new Promise((resolve, reject) => {
  const id = ++ids;
  asked.set(id, { resolve, reject, onText, parts: [] });
  tell({ ...question, id });
});

/** A long text stays here until it is taken. It holds only ASCII, so it can be cut anywhere. */
function shelve(text) {
  texts.set(++numbers, text);
  return { text: numbers, length: text.length };
}

/** One page is played many times and travels once. The two newest are kept: the game, and the sheet of its pictures. */
function pageOf(html) {
  let page = pages.find((p) => p.html === html);
  if (!page) {
    page = { html, at: shelve(bytesToBase64(new TextEncoder().encode(html))) };
    if (pages.push(page) > 2) texts.delete(pages.shift().at.text);
  }
  return page.at;
}

const host = {
  file: (port) => ask({ type: "file", port }),
  picture: (port) => ask({ type: "picture", port }),
  async stills(url) {
    const video = shelve(url);
    try { return await ask({ type: "stills", video }); } finally { texts.delete(video.text); }
  },
  async open(three, size) {
    await ask({ type: "open", three, size });
    return { play, close() {} };
  },
  async kit({ mesh, ...job }) {
    const file = mesh && shelve(mesh);
    try { return await ask({ type: "kit", job, ...(file && { mesh: file }) }); } finally { if (file) texts.delete(file.text); }
  },
  chat: (messages, { repair, effort }, onText) => ask({ type: "chat", model: repair ? "repair" : "step", effort: effort || null, stream: !!onText, messages }, onText),
  progress: (message) => tell({ type: "progress", message }),
  live: (info) => tell({ type: "live", info }),
  patchling: async () => patchling,
};

async function play(html, method, args) {
  const answer = await ask({ type: "play", page: pageOf(html), method, args });
  return answer == null ? undefined : JSON.parse(answer);
}

async function hearNews(wait) {
  if (!news.length && wait) await new Promise((resolve) => { wake = resolve; });
  wake = null;
  return JSON.stringify(news.splice(0));
}

window.__makers = {
  /** Preflight only. Read a held page as data, without opening it or starting the maker. */
  checkGameNetworks(start, ports) {
    try { checkGameNetworks(start, ports); return {}; }
    catch (e) { return { error: { code: "invalid-input", message: e instanceof NanoodleError ? e.message : "Connect the original Game page with its network settings." } }; }
  },
  /** Begin. job: see makers.mjs. */
  start(job) {
    make(job, host).then(
      (outputs) => tell({ type: "end", outputs: Object.fromEntries(Object.entries(outputs).map(([port, value]) => [port, /^data:/.test(value) ? shelve(value) : value])) }),
      (error) => {
        const said = { message: String(error?.message ?? error), code: error?.code ?? null, from: error?.from ?? error?.cause?.from ?? null, ...(typeof error?.text === "string" && { text: error.text }) };
        tell({ type: "end", error: said });
      });
  },
  /**
   * What is new since the last call, as the text of a JSON list. Waits for the first, unless told not to.
   * The page keeps the promise until the next call. Chrome 151 loses an answer ("Promise was collected") when it
   * frees memory between the moment the promise settles and the moment the DevTools client hears of it.
   */
  next: (wait = true) => (given = hearNews(wait)),
  /** A piece of a long text, "" after its end. */
  take: (number, from) => texts.get(number).slice(from, from + PIECE),
  /**
   * The answer to question id: { value } or { error: { code } } as JSON text, in one part or several. The words of an
   * error can hold an address, so the page never hears them. Where it would repeat them it says [[error id]], and the
   * executor puts them there. Only a play that failed says why, because the model is told: { error: { code, message } }.
   */
  answer(id, part, last) {
    const question = asked.get(id);
    question.parts.push(part);
    if (!last) return;
    asked.delete(id);
    const { value, error } = JSON.parse(question.parts.join(""));
    if (error) question.reject(new NanoodleError(error.message ?? `[[error ${id}]]`, { ...(error.code && { code: error.code }), from: id }));
    else question.resolve(value);
  },
  /** How far a streamed answer has come: all of its text, and of the model's thinking, so far. */
  hear(id, text, reasoning) { asked.get(id)?.onText?.({ text, reasoning }); },
};
