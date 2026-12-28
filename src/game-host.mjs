/**
 * Plays game pages in a local Chromium, for the executor. The page is code that a model wrote, so
 * Chromium's own sandbox stays on, every request is refused, and each play gets a fresh profile.
 */
import { availableParallelism, tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { abortReason } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { Cdp, chromiumClosed, ENDS_WITH_US, findChromium, lockIn, missingChromium, REMOVE_PROFILE, waitForDevTools } from "./chromium.mjs";

const ADDRESS = "http://game.invalid/", PLAY_TIMEOUT_MS = 120_000;
/** Characters of the files in one page. Chromium drops the connection at a message of 100 MB, and the page goes out in base64: 78.6 million characters, with the game itself. */
const FILES_MAX = 78_000_000;
/** Nothing else stops WebRTC, which does not ask for its packets. Full Chrome knows the first name, the headless shell the second. */
const WEBRTC_OFF = ["--webrtc-ip-handling-policy=disable_non_proxied_udp", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"];

/** The environment for a program that runs what a model wrote. */
const withoutKeys = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => !/key|token|secret|passw|credential/i.test(name)));

/**
 * three: the pages draw in 3D. Chromium then does that on the processor, which it does not offer by itself.
 * size: the characters of the files in a page.
 */
export async function openGameHost({ signal = new AbortController().signal, step = "game", three = false, size = 0 } = {}) {
  if (size > FILES_MAX) throw new NanoodleError(`${step}: the wired files are too large to be tried out in a page (${Math.ceil(size * 0.75 / 1048576)} MB, 55 MB fit). Use a shorter sound, as MP3, or smaller files`, { code: "body-too-large" });
  const missing = await missingChromium();
  if (missing) throw new NanoodleError(missing.message.replace(/^this step needs/, step + " needs"), { code: "missing-tool" });
  const profile = await mkdtemp(join(tmpdir(), "nanoodle-game-"));
  const env = { ...withoutKeys(process.env), ...lockIn(profile) };
  const unsandboxed = process.env.NANOODLE_CHROME_NO_SANDBOX === "1";
  let child, exited, ws, closing, said = "";
  const close = () => closing ??= (async () => {
    signal.removeEventListener("abort", close);
    try { ws?.close(); } catch { /* gone */ }
    try { child?.kill("SIGKILL"); } catch { /* gone */ }
    await exited;
    await rm(profile, REMOVE_PROFILE).catch(() => {});
  })();
  const pages = new Map(); // session → its page
  let cdp;
  try {
    child = spawn(await findChromium(), ["--headless=new", ...ENDS_WITH_US.flags, "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", `--user-data-dir=${profile}`,
      ...(unsandboxed ? ["--no-sandbox"] : []), "--no-first-run", "--disable-background-networking", ...(three ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : ["--disable-gpu"]), "--mute-audio",
      "--host-resolver-rules=MAP * ~NOTFOUND", ...WEBRTC_OFF, "about:blank"], { env, stdio: ["ignore", "ignore", "pipe", ...ENDS_WITH_US.pipes] });
    exited = chromiumClosed(child, signal);
    child.stderr.on("data", (chunk) => { said = (said + chunk).slice(-4000); });
    signal.addEventListener("abort", close, { once: true });
    ws = new WebSocket(await waitForDevTools(child, signal, step));
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      for (const end of ["error", "close"]) ws.addEventListener(end, () => reject(new NanoodleError(step + ": could not connect to Chromium", { code: "missing-tool" })), { once: true });
    });
    cdp = new Cdp(ws, step, ({ method, params, sessionId }) => {
      if (method !== "Fetch.requestPaused") return;
      const html = params.request.url === ADDRESS ? pages.get(sessionId) : undefined;
      const answer = html === undefined ? ["Fetch.failRequest", { requestId: params.requestId, errorReason: "BlockedByClient" }]
        : ["Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }], body: Buffer.from(html).toString("base64") }];
      cdp.send(...answer, sessionId).catch(() => {});
    });
  } catch (error) {
    await close();
    if (signal.aborted) throw abortReason(signal);
    if (/sandbox/i.test(said)) {
      throw new NanoodleError(step + ": Chromium could not start its sandbox on this computer. The page is code that a model wrote, so it is not run without one. " +
        "Allow unprivileged user namespaces, or set NANOODLE_CHROME_NO_SANDBOX=1 if this already runs in a container of its own.", { code: "missing-tool" });
    }
    throw error;
  }

  const slots = Math.max(2, Math.min(4, availableParallelism() - 1)), waiting = [];
  let busy = 0;
  const enter = () => (busy < slots ? (busy++, Promise.resolve()) : new Promise((go) => waiting.push(go)));
  const leave = () => { const next = waiting.shift(); if (next) next(); else busy--; };

  /** Open the page fresh and answer window.__kit[method](...args). */
  async function play(html, method, args) {
    await enter();
    let browserContextId, sessionId, timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("the page stopped answering (an endless loop?)")), PLAY_TIMEOUT_MS); });
    const run = async () => {
      ({ browserContextId } = await cdp.send("Target.createBrowserContext"));
      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", browserContextId });
      ({ sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true }));
      pages.set(sessionId, html);
      // In full Chrome the window has bars, which take their part of the 700.
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 700, deviceScaleFactor: 1, mobile: false }, sessionId);
      await cdp.send("Fetch.enable", {}, sessionId);
      await cdp.send("Page.navigate", { url: ADDRESS }, sessionId);
      const expression = `window.__kit && location.href === ${JSON.stringify(ADDRESS)} ? window.__kit[${JSON.stringify(method)}](...${JSON.stringify(args)}) : "loading"`;
      for (;;) {
        const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
        if (result.value !== "loading") return result.value;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    try { return await Promise.race([run(), late]); }
    catch (error) { if (signal.aborted) throw abortReason(signal); throw error; }
    finally {
      clearTimeout(timer);
      pages.delete(sessionId);
      if (browserContextId) cdp.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
      leave();
    }
  }
  return { play, close };
}
