/**
 * Runs one of our own pages in a local headless Chromium, for the steps that draw there: render3d,
 * lettering, vlettering and Texture maker recipes. The page and what it loads come from a server on this
 * computer, and the driver talks to it over CDP with Node's built-in WebSocket.
 */
import { NanoodleError } from "./errors.mjs";
import { abortReason, throwIfAborted } from "./deadline.mjs";

let cp, fs, fsp, os, path, http, loading;
function builtins() {
  return loading ??= Promise.all([
    import("node:child_process"), import("node:fs"), import("node:fs/promises"),
    import("node:os"), import("node:path"), import("node:http"),
  ]).then(modules => { [cp, fs, fsp, os, path, http] = modules; });
}

const TIME_LIMIT_MS = 120_000;
const FILE_TYPES = {
  html: "text/html; charset=utf-8", js: "text/javascript", mjs: "text/javascript",
  json: "application/json", woff2: "font/woff2",
};

export async function findChromium() {
  await builtins();
  const { accessSync, constants, readdirSync, statSync } = fs;
  const isProgram = (file) => { try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; } };
  const named = process.env.NANOODLE_CHROME;
  if (named) return isProgram(named) ? named : null;
  if (process.env.CHROME_PATH && isProgram(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  // Linux can allow the installed Chrome's sandbox while refusing a browser
  // downloaded by Playwright. In that case Game needs the installed browser.
  if (process.platform === "linux") {
    const chrome = ["/opt/google/chrome/chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"].find(isProgram);
    if (chrome) return chrome;
  }
  const cache = path.join(os.homedir(), ".cache", "ms-playwright");
  try {
    for (const d of readdirSync(cache).sort().reverse()) {
      for (const sub of ["chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux64/chrome", "chrome-mac/Chromium.app/Contents/MacOS/Chromium"]) {
        const p = path.join(cache, d, sub);
        if (isProgram(p)) return p;
      }
    }
  } catch { /* no cache */ }
  for (const name of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"]) {
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
      const p = path.join(dir, name);
      if (isProgram(p)) return p;
    }
  }
  return null;
}

// The preflight asks once for all steps, so this names none of them.
function noChromiumError() {
  return new NanoodleError(
    "this step needs a Chromium binary (not found). Set NANOODLE_CHROME to one, " +
    "install Playwright's Chromium (npx playwright install chromium), or run this graph in the nanoodle browser app.", { code: "missing-tool" });
}

/** The error a run would end in without Chromium, or null when there is one. */
export async function missingChromium() {
  return (await findChromium()) ? null : noChromiumError();
}

function serve({ assets, files, post }) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const [p, query] = req.url.split("?");
        // Any website on this computer can send something here. A browser names the sender, so only our page is answered.
        if (req.method === "POST" && post?.[p] && req.headers.origin === `http://127.0.0.1:${server.address().port}`) {
          await post[p]({ query: new URLSearchParams(query), req, res });
          if (!res.headersSent) { res.writeHead(204); res.end(); }
          return;
        }
        const file = files.get(p);
        const type = file ? file.type : /^(\/[\w-][\w.-]*)+$/.test(p) && FILE_TYPES[p.split(".").pop()];
        if (req.method !== "GET" || !type) { res.writeHead(404); res.end(); return; }
        const body = file ? file.bytes : await fsp.readFile(new URL(p.slice(1), assets));
        res.writeHead(200, { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "no-store" });
        res.end(body);
      } catch {
        if (!res.headersSent) res.writeHead(404);
        res.end();
      }
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.removeListener("error", reject); resolve(server); });
  });
}

/** Minimal CDP client over the built-in WebSocket. `onEvent` gets what Chromium says unasked. */
export class Cdp {
  constructor(ws, step, onEvent) { this.ws = ws; this.step = step; this.id = 0; this.pending = new Map();
    const disconnect = () => {
      for (const { rej } of this.pending.values()) rej(this.disconnected());
      this.pending.clear();
    };
    ws.addEventListener("close", disconnect);
    ws.addEventListener("error", disconnect);
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) { const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
      else if (m.method) onEvent?.(m);
    });
  }
  disconnected() { return new NanoodleError(`${this.step}: Chromium disconnected`, { code: "media-failed" }); }
  send(method, params = {}, sessionId) {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(this.disconnected());
    const id = ++this.id;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify(msg)); });
  }
}

export function waitForDevTools(child, signal, step) {
  return new Promise((res, rej) => {
    let buf = "";
    const fail = error => { signal.removeEventListener("abort", onAbort); rej(error); };
    const onAbort = () => fail(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    child.stderr.on("data", (d) => {
      if (buf === null) return;
      buf += d;
      const m = /DevTools listening on (ws:\/\/\S+)\s/.exec(buf);
      if (m) { buf = null; signal.removeEventListener("abort", onAbort); res(m[1]); }
      // Arbitrary stderr chunk boundaries can put the readiness line before a
      // large burst of diagnostics. Scan first and retain only the trailing bytes.
      else buf = buf.slice(-8192);
    });
    child.once("exit", () => fail(new NanoodleError(`${step}: Chromium exited during startup`, { code: "missing-tool" })));
    child.once("error", () => fail(new NanoodleError(`${step}: could not launch Chromium`, { code: "missing-tool" })));
    if (signal.aborted) onAbort();
  });
}

/** Keep Chrome's socket inside its private profile, so killing Chrome leaves no locks behind.
 * Unix counts bytes in socket paths. Inheriting a long TMPDIR instead would fail at startup too. */
export async function chromiumProfile(prefix) {
  await builtins();
  const base = path.join(os.tmpdir(), prefix);
  const bytes = Buffer.byteLength(base + "XXXXXX/org.chromium.Chromium.XXXXXX/SingletonSocket");
  const limit = process.platform === "darwin" ? 103 : 107;
  return fsp.mkdtemp(process.platform !== "win32" && bytes > limit ? path.join("/tmp", prefix) : base);
}

const ABORT_DRAIN_MS = 1000;

// A Linux helper can keep using the profile after it has closed all of our pipes.
// Only signal the group we started, while our child is still its session leader.
function stopChromium(child, withHelpers) {
  if (child.killed || child.exitCode != null || child.signalCode != null) return;
  const pid = child.pid;
  if (withHelpers && pid > 1) {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const [, parent, group, session] = stat.slice(stat.lastIndexOf(") ") + 2).split(" ");
      if (+parent !== process.pid) return;
      if (+group === pid && +session === pid) {
        process.kill(-pid, "SIGKILL");
        return pid;
      }
    } catch { /* no process group available */ }
  }
  try { child.kill("SIGKILL"); } catch { /* gone */ }
}

/** The debugging pipes on fds 3 and 4 tell Chrome to quit if this process dies. */
export function launchChromium(exe, args, env, signal) {
  const detached = process.platform === "linux";
  const child = cp.spawn(exe, ["--headless=new", "--remote-debugging-pipe", "--remote-debugging-port=0",
    "--remote-debugging-address=127.0.0.1", `--user-data-dir=${env.TMPDIR}`, ...args],
    { env, detached, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  const exited = chromiumClosed(child, signal);
  const stop = async () => {
    const until = performance.now() + ABORT_DRAIN_MS;
    const group = stopChromium(child, detached && signal?.aborted);
    await exited;
    // Group members can exit after the browser. Share the pipe drain budget.
    while (group && performance.now() < until) {
      try { process.kill(-group, 0); } catch { break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  return { child, stop };
}

// A helper can still write a file between reading the directory and removing
// it. Retry transient errors after 50, 100 and 150 ms. Success adds no delay.
export const REMOVE_PROFILE = { recursive: true, force: true, maxRetries: 3, retryDelay: 50 };

/**
 * Node waits for every pipe to close before emitting "close". A Chrome helper
 * can inherit stderr or a debugging pipe and outlive the browser. Only after
 * the browser exits, give its final diagnostics time to drain, then close our
 * ends of any pipes still open. A failed spawn emits "close" without "exit".
 */
function chromiumClosed(child, signal) {
  return new Promise(resolve => {
    let drain;
    child.once("exit", () => {
      // A timeout can interrupt startup while a helper is still opening the
      // profile. Let it finish before removing the folder it would recreate.
      drain = setTimeout(() => {
        for (const pipe of child.stdio) pipe?.destroy();
      }, signal?.aborted ? ABORT_DRAIN_MS : 100);
    });
    child.once("close", () => { clearTimeout(drain); resolve(); });
  });
}

async function openPage(step, site, signal) {
  const exe = await findChromium();
  if (!exe) throw noChromiumError();
  throwIfAborted(signal);
  const profile = await chromiumProfile("nanoodle-page-");
  const env = { ...process.env, TMPDIR: profile };
  let server, browser, ws;
  let cleaning;
  const close = () => cleaning ??= (async () => {
    signal.removeEventListener("abort", close);
    try { ws?.close(); } catch { /* gone */ }
    const exited = browser?.stop();
    server?.close();
    server?.closeAllConnections();
    await exited;
    await fsp.rm(profile, REMOVE_PROFILE).catch(() => {});
  })();
  try {
    server = await serve(site);
    throwIfAborted(signal);
    const url = `http://127.0.0.1:${server.address().port}/${site.page}`;
    browser = launchChromium(exe, [
      "--no-sandbox", "--incognito", "--no-first-run", "--no-proxy-server", "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", // full Chrome still calls its maker otherwise
      "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
      ...(site.cpuCanvas ? ["--disable-accelerated-2d-canvas"] : []), "about:blank",
    ], env, signal);
    const { child } = browser;
    signal.addEventListener("abort", close, { once: true });
    const wsUrl = await waitForDevTools(child, signal, step);
    throwIfAborted(signal);
    ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener("open", res, { once: true });
      const fail = () => rej(new NanoodleError(`${step}: could not connect to Chromium`, { code: "missing-tool" }));
      ws.addEventListener("error", fail, { once: true });
      ws.addEventListener("close", fail, { once: true });
    });
    throwIfAborted(signal);
    const cdp = new Cdp(ws, step);
    // The process's initial tab belongs to the incognito context. Creating a
    // CDP target without a context instead uses the default profile, where
    // full Chrome can stall on the first navigation.
    let target;
    while (!target) {
      throwIfAborted(signal);
      const { targetInfos } = await cdp.send("Target.getTargets");
      target = targetInfos.find(info => info.type === "page" && info.url === "about:blank");
      if (!target) await new Promise(resolve => setTimeout(resolve, 50));
    }
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    // Chromium drops what it loads, also from this computer, when a network comes or goes, such as that of a container.
    let navigation;
    do navigation = await cdp.send("Page.navigate", { url }, sessionId);
    while (navigation.errorText === "net::ERR_NETWORK_CHANGED");
    if (navigation.errorText || navigation.isDownload) {
      throw new NanoodleError(`${step}: page navigation failed: ` + (navigation.errorText || "unexpected download"));
    }
    const evaluate = async (expression, { awaitPromise = false, userGesture = false } = {}) => {
      throwIfAborted(signal);
      const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise, userGesture }, sessionId);
      throwIfAborted(signal);
      if (!r.exceptionDetails) return r.result?.value;
      const desc = r.exceptionDetails.exception?.description || r.exceptionDetails.text || "unknown";
      throw new NanoodleError(`${step} page error: ` + desc);
    };
    // CDP can still evaluate in the old document while navigation commits.
    // Probe synchronously so a discarded document cannot strand an awaited
    // browser-side promise, and accept only the document we asked to load.
    const probe = `(() => {
      if (location.href !== ${JSON.stringify(url)}) return null;
      const page = window.${site.api};
      const loaded = document.readyState === "complete";
      return { loaded, initialized: !!page, ready: page?.ready, error: page?.error };
    })()`;
    for (;;) {
      let state;
      try { state = await evaluate(probe); }
      catch (error) {
        if (!/Execution context was destroyed|Cannot find context/i.test(error.message)) throw error;
      }
      if (state?.error) throw new NanoodleError(`${step}: ` + state.error);
      if (state?.loaded && !state.initialized) throw new NanoodleError(`${step}: the page did not start`);
      if (state?.loaded && state.ready) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return { evaluate, close };
  } catch (e) {
    await close();
    throw e;
  }
}

/**
 * Do a step's work in Chromium within two minutes, everything it reads first included, and leave
 * nothing running or on disk, however it ends. Work that shows it goes on, with alive(), gets two more
 * minutes each time.
 * @param {string} step what messages call the step
 * @param {AbortSignal | undefined} signal the caller's own
 * @param {(tools: { signal: AbortSignal, alive: () => void, open: (site: { assets: URL, page: string, api: string,
 *   files: Map<string, { type: string, bytes: Uint8Array }>, post?: Record<string, Function>, cpuCanvas?: boolean }) => Promise<Function> }) => Promise<any>} work
 *   open() loads `page` from the folder `assets`, next to `files` by path, waits until `window[api].ready`
 *   and resolves to evaluate(expression, { awaitPromise }). `post` holds what answers a POST of the page, by
 *   path: it gets { query, req, res }, and when it resolves without an answer that is 204.
 */
export async function withChromium(step, signal, work) {
  const late = new AbortController(), either = signal ? AbortSignal.any([signal, late.signal]) : late.signal;
  let page, timer, message = `${step} exceeded the two-minute limit`;
  const wait = () => { clearTimeout(timer); timer = setTimeout(() => late.abort(), TIME_LIMIT_MS); };
  const alive = () => { message = `${step}: no new picture for two minutes`; wait(); };
  wait();
  try {
    throwIfAborted(either);
    return await work({ signal: either, alive, open: async (site) => (page = await openPage(step, site, either)).evaluate });
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal);
    if (late.signal.aborted) throw new NanoodleError(message, { code: "timeout" });
    throw error;
  } finally {
    clearTimeout(timer);
    await page?.close();
  }
}
