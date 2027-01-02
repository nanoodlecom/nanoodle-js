/**
 * Runs Game, Draw 2D and Build 3D as nanoodle-py and nanoodle-rs run them: the loop page in a Chromium of its own,
 * and this driver answering its questions (src/page-assets/makers/README.md). It is the model for the drivers there.
 * The answers come from the same functions that nanoodle-js uses without the page, so what differs is the page.
 */
import { readFileSync, rmSync } from "node:fs";
import { abortReason } from "../../src/deadline.mjs";
import { NanoodleError } from "../../src/errors.mjs";
import { HARDWARE_STEPS } from "../../src/hardware.mjs";
import { chatLimit, pickedEffort } from "../../src/makers.mjs";
import { makerJob } from "../../src/nodes.mjs";
import { Cdp, chromiumProfile, findChromium, launchChromium, REMOVE_PROFILE, waitForDevTools } from "../../src/chromium.mjs";

export const LOOP_PAGE = readFileSync(new URL("../../src/page-assets/makers/page.html", import.meta.url), "utf8");
const ADDRESS = "http://makers.invalid/";
/** Characters of an answer in one message, and of all that is taken as one text. */
const PIECE = 16 * 1024 * 1024, MOST_TEXT = 512 * 1024 * 1024;
const MOST_MESSAGES = 100_000, HEAR_EVERY_MS = 200;

const OUTPUTS = {
  circuit: ["board", "schematic", "model", "files", "parts", "netlist", "circuit", "report"], case: ["model", "image", "files", "report"], program: ["program", "report"],
  artdirector: ["plan"],
  livingworlds: ["model", "image", "sheet", "map", "plan", "report"],
  spellforge: ["image", "sheet", "layout", "plan", "report"],
  game: ["game", "image", "map", "cast", "report"], draw2d: ["image", "sheet", "layout", "report"], build3d: ["model", "image", "sheet", "report"], animated: ["model", "image", "sheet", "report"], trainnet: ["network", "preview", "image", "sheet", "guide", "report"],
  facerig: ["model", "image", "sheet", "controls", "report"], lipsync3d: ["model", "image", "sheet", "controls", "report", "audio", "cues"] };
const FILE_OUTPUT = { audio: /^data:audio\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]+=*$/, game: /^data:text\/html;base64,[A-Za-z0-9+/]+=*$/, preview: /^data:text\/html;base64,[A-Za-z0-9+/]+=*$/, files: /^data:application\/zip;base64,[A-Za-z0-9+/]+=*$/, model: /^data:model\/gltf-binary;base64,[A-Za-z0-9+/]+=*$/, image: /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/ };
const METHODS = {
  circuit: [], case: [], program: [], artdirector: [], livingworlds: ["palette", "preview"], spellforge: ["palette", "preview"],
  game: ["info", "basics", "view", "play", "replay", "sheet", "survey"], draw2d: ["drawing", "survey"], build3d: ["sculpture", "survey"], trainnet: ["examples", "dataset", "survey"], animated: ["survey", "animate"], facerig: ["preview"], lipsync3d: ["decode", "preview"] };
const LIVE = { stage: "string", round: "number", rounds: "number", passed: "number", checks: "number", thinking: "number", lines: "number", code: "string", picture: "string", label: "string", step: "number", steps: "number", examples: "number", closeness: "number", fight: "boolean", training: "boolean" };

/** The loop page itself went wrong. That ends the step, also when it comes up in the middle of an answer. */
class LoopError extends NanoodleError {}
const isNumbers = (value) => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const only = (value, keys) => isRecord(value) && Object.keys(value).every((key) => keys.includes(key));

/** The loop page in a Chromium that reaches nothing. → evaluate(expression), and close() */
export async function openLoop(html, signal, { exposeGc = false } = {}) {
  const profile = await chromiumProfile("nanoodle-loop-");
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/key|token|secret|passw|credential/i.test(name)));
  env.TMPDIR = profile;
  const browser = launchChromium(await findChromium(), [
    ...(exposeGc ? ["--js-flags=--expose-gc"] : []),
    ...(process.env.NANOODLE_CHROME_NO_SANDBOX === "1" ? ["--no-sandbox"] : []), "--no-first-run", "--disable-background-networking", "--disable-gpu",
    "--host-resolver-rules=MAP * ~NOTFOUND", "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "about:blank"], env, signal);
  const { child } = browser;
  let ws, closing, said = "";
  child.stderr.on("data", (chunk) => { said = (said + chunk).slice(-4000); });
  const close = () => closing ??= (async () => {
    ws?.close();
    await browser.stop();
    rmSync(profile, REMOVE_PROFILE);
  })();
  try {
    ws = new WebSocket(await waitForDevTools(child, signal, "loop"));
    await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("close", () => reject(new Error("could not connect to Chromium"))); });
    let sessionId, served = false;
    const cdp = new Cdp(ws, "loop", ({ method, params }) => {
      if (method !== "Fetch.requestPaused") return;
      // The page itself, once. Whatever else it asks for is refused.
      const own = !served && params.request.url === ADDRESS;
      served = true;
      cdp.send(...(own ? ["Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }], body: Buffer.from(html).toString("base64") }]
        : ["Fetch.failRequest", { requestId: params.requestId, errorReason: "BlockedByClient" }]), sessionId).catch(() => {});
    });
    const { browserContextId } = await cdp.send("Target.createBrowserContext");
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", browserContextId });
    ({ sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true }));
    await cdp.send("Fetch.enable", {}, sessionId);
    await cdp.send("Page.navigate", { url: ADDRESS }, sessionId);
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: false }, sessionId);
      if (exceptionDetails) throw new LoopError("the loop page failed: " + (exceptionDetails.exception?.description || exceptionDetails.text).slice(0, 400));
      return result.value;
    };
    while (!await evaluate(`location.href === ${JSON.stringify(ADDRESS)} && !!window.__makers`)) { signal.throwIfAborted(); await new Promise((resolve) => setTimeout(resolve, 20)); }
    signal.throwIfAborted();
    return { evaluate, close };
  } catch (error) {
    await close();
    throw signal.aborted ? abortReason(signal) : /sandbox/i.test(said) ? new NanoodleError("Chromium could not start its sandbox on this computer", { code: "missing-tool" }) : error;
  }
}

/** The messages of a chat request, or a reason to refuse them. Pictures are data, never an address. own: the effort that the step asks for */
function chatFault({ model, effort, stream, messages }, own) {
  if (model !== "step" && model !== "repair") return "a chat with another model";
  if (effort !== null && effort !== own && !/^[\w-]{1,20}$/.test(effort)) return "an effort that is no word";
  if (typeof stream !== "boolean" || !Array.isArray(messages) || !messages.length) return "a chat without messages";
  const part = (p) => (p?.type === "text" ? only(p, ["type", "text"]) && typeof p.text === "string"
    : p?.type === "image_url" && only(p, ["type", "image_url"]) && only(p.image_url, ["url"]) && /^data:/i.test(p.image_url.url));
  const good = messages.every((m) => only(m, ["role", "content"]) && ["system", "user", "assistant"].includes(m.role) && (typeof m.content === "string" || Array.isArray(m.content) && m.content.every(part)));
  return good ? "" : "a chat message of another shape";
}

/** One step, with the loop page asking. The arguments of a runner in nodes.mjs, and what the tests change. */
export async function runInLoop(type, n, inp, ctx, { html = LOOP_PAGE, computeMs = 60_000, wrapHost = (host) => host } = {}) {
  const { job, host: plain } = makerJob(type, n, inp, ctx), host = wrapHost(plain);
  const { signal = new AbortController().signal } = ctx, limit = chatLimit(job);
  signal.throwIfAborted();
  const loop = await openLoop(html, signal);
  const given = new Set(), failures = new Map(), pages = new Map();
  let plays, opened = false, chats = 0, contracts = 0, searches = 0, checks = 0, chatting = false, messages = 0, working = 0;

  let fail;
  const broken = new Promise((_, reject) => { fail = reject; });
  broken.catch(() => {});
  const stop = () => fail(abortReason(signal));
  signal.addEventListener("abort", stop, { once: true });
  const refuse = (why) => { throw new LoopError("the loop page asked for what it may not have: " + why); };

  /** Call the page. It only computes then, and that has a limit. next() also waits for what is being worked on. */
  const evaluate = async (expression, waits = false) => {
    let timer;
    const late = new Promise((_, reject) => {
      const check = () => { if (waits && working) timer = setTimeout(check, computeMs); else reject(new LoopError("the loop page stopped answering")); };
      timer = setTimeout(check, computeMs);
    });
    try { return await Promise.race([loop.evaluate(expression), late, broken]); } finally { clearTimeout(timer); }
  };
  /** A long text of the page, piece by piece. */
  const count = (more) => { if ((messages += more) > MOST_MESSAGES) refuse("too much"); };
  const take = async (text) => {
    if (!only(text, ["text", "length"]) || !Number.isSafeInteger(text.text) || !Number.isSafeInteger(text.length) || text.length < 0 || text.length > MOST_TEXT) refuse("a text of another shape");
    const parts = [];
    for (let at = 0; at < text.length;) {
      count(1);
      const part = await evaluate(`__makers.take(${text.text}, ${at})`);
      if (typeof part !== "string" || !part || at + part.length > text.length) refuse("a text of another length");
      parts.push(part);
      at += part.length;
    }
    return parts.join("");
  };
  const answer = async (id, value) => {
    const json = JSON.stringify(value);
    for (let at = 0; at < json.length; at += PIECE) await evaluate(`__makers.answer(${id}, ${JSON.stringify(json.slice(at, at + PIECE))}, ${at + PIECE >= json.length})`);
  };
  /** A page to play. The two newest are kept, as in the loop page. */
  const pageOf = (page) => {
    if (!pages.has(page?.text)) {
      pages.set(page?.text, take(page).then((base64) => Buffer.from(base64, "base64").toString()));
      if (pages.size > 2) pages.delete(pages.keys().next().value);
    }
    return pages.get(page?.text);
  };

  const questions = {
    async file({ port, type }) {
      if (!job.ports.includes(port) || given.has(port) || type === "picture" && !/^image\d*$/.test(port)) refuse(`the port ${port}`);
      given.add(port);
      return host[type](port);
    },
    async stills({ video }) {
      const url = await take(video);
      if (!/^data:/i.test(url)) refuse("stills of something that is no file");
      return host.stills(url);
    },
    async open({ three, size }) {
      if (["artdirector", "program"].includes(job.type) || plays || typeof three !== "boolean" || !Number.isSafeInteger(size)) refuse("another browser");
      plays = host.open(three, size);
      await plays;
      opened = true;
      return null;
    },
    async kit({ job: wanted, mesh }) {
      const fits = only(wanted, ["do", "step", "code", "circuit", "queries"]) && HARDWARE_STEPS.includes(type) && (wanted.do === "contract" ? wanted.step === type && ++contracts === 1
        : wanted.do === "parts" ? type === "circuit" && only(wanted, ["do", "queries"]) && ++searches === 1 && Array.isArray(wanted.queries) && wanted.queries.length <= 8 && wanted.queries.every((query) => typeof query === "string" && query.length <= 60)
          : wanted.do === type && typeof wanted.code === "string" && wanted.queries === undefined && ++checks <= 2 * (limit + 1));
      if (!fits || wanted.circuit !== undefined && wanted.circuit !== job.circuit || mesh && type !== "case") refuse("another job for the circuit kit");
      const answer = await host.kit({ ...wanted, ...(mesh && { mesh: await take(mesh) }) });
      opened = true;
      return answer;
    },
    async play({ page, method, args }) {
      if (!opened || !METHODS[type].includes(method) || !Array.isArray(args)) refuse("a play of another kind");
      const { play } = await plays;
      const value = await play(await pageOf(page), method, args);
      return value === undefined ? null : JSON.stringify(value);
    },
    async chat(message) {
      if (job.type === "artdirector" && (message.effort !== "low" || message.stream || !message.messages?.every((m) => typeof m.content === "string"))) refuse("a chat of another kind");
      const fault = (["animated", "facerig", "artdirector"].includes(job.type) && message.model !== "step" ? "a chat with another model" : chatFault(message, pickedEffort(job.effort)))
        || (chatting ? "two chats at once" : !opened && !["artdirector", "program"].includes(job.type) ? "a chat before a browser" : ++chats > limit ? `more than ${limit} chats` : "");
      if (fault) refuse(fault);
      chatting = true;
      const { id, model, effort, stream } = message;
      let last = 0, telling = null, over = false;
      const hear = ({ text, reasoning }) => {
        if (telling || over || Date.now() - last < HEAR_EVERY_MS) return;
        last = Date.now();
        telling = evaluate(`__makers.hear(${id}, ${JSON.stringify(text)}, ${JSON.stringify(reasoning)})`).catch(fail).finally(() => { telling = null; });
      };
      try { return await host.chat(message.messages, { repair: model === "repair", effort }, stream ? hear : undefined); }
      finally { over = true; chatting = false; await telling; }
    },
  };
  questions.picture = questions.file;

  const handle = async (message) => {
    const { type: kind, id } = message;
    if (!Number.isSafeInteger(id) || !Object.hasOwn(questions, kind)) refuse("something unknown");
    let value;
    working++;
    try { value = { value: await questions[kind](message) }; }
    catch (error) {
      if (error instanceof LoopError || signal.aborted) throw error;
      failures.set(id, error);
      value = { error: { code: typeof error.code === "string" ? error.code : null, ...(["play", "kit"].includes(kind) && { message: String(error.message ?? error) }) } };
    } finally { working--; }
    await answer(id, value);
  };
  /** The page does not know what an error said. It leaves a mark at the end of the text. Anywhere else, a model wrote it. */
  const withWords = (text, before, most) => text.replace(new RegExp(`(${before})\\[\\[error (\\d+)\\]\\]$`), (all, start, id) => (failures.has(+id) ? start + String(failures.get(+id).message).slice(0, most) : all));
  const finish = async ({ outputs, error }) => {
    if (error) {
      if (!only(error, ["message", "code", "from", "text"]) || typeof error.message !== "string" || !["undefined", "string"].includes(typeof error.text)) refuse("an error of another shape");
      // The executor's own error knows more: a status, an address, a price. What it says is what the page says of it.
      const own = failures.get(error.from) ?? new NanoodleError("", typeof error.code === "string" ? { code: error.code } : {});
      own.message = withWords(error.message, "^");
      if (error.text !== undefined) own.text = error.text;
      throw own;
    }
    const out = {};
    if (!only(outputs, OUTPUTS[type])) refuse("other outputs");
    for (const [port, value] of Object.entries(outputs)) {
      if (["report", "layout", "controls", "cues", "plan", "network", "guide", "parts", "netlist", "circuit", "program"].includes(port) || (type === "livingworlds" && port === "map")) { if (typeof value !== "string") refuse("an output of another kind"); out[port] = withWords(value, "\nstopped early: ", 240); continue; }
      if (value === null) continue; // a picture that did not come out
      out[port] = await take(value);
      if (!(FILE_OUTPUT[port] ?? FILE_OUTPUT.image).test(out[port])) refuse("an output that is no file");
    }
    return out;
  };

  try {
    await evaluate(`__makers.start(${JSON.stringify(job)})`);
    for (;;) {
      const list = JSON.parse(await evaluate("__makers.next()", true));
      if (!Array.isArray(list) || !list.length) refuse("nothing, although it was waited for");
      count(list.length);
      for (const message of list) {
        if (message.type === "progress") { if (typeof message.message !== "string") refuse("a remark of another shape"); host.progress(message.message); }
        else if (message.type === "live") {
          if (typeof message.info?.stage !== "string") refuse("a live report of nothing");
          host.live(Object.fromEntries(Object.entries(message.info).filter(([key, value]) => (key === "usual" ? isNumbers(value) : typeof value === LIVE[key] && (key !== "picture" || /^data:image\//.test(value))))));
        }
        else if (message.type === "end") return await finish(message);
        else handle(message).catch(fail);
      }
    }
  } finally {
    signal.removeEventListener("abort", stop);
    await loop.close();
    await plays?.then(({ close }) => close(), () => {});
  }
}
