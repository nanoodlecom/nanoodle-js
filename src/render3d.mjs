/**
 * render3d — local 3D rendering node support (Edge Styles S2).
 *
 * ONE scene implementation (render3d-assets/scene.html, three.js) renders a
 * GLB with the node's fields: camera azimuth/elevation/distance, a clip
 * plane (slice-3D), explode over the GLB's scene-graph parts, part
 * isolation, animation-clip stepping, turntable. In the browser app the
 * same module runs in-page; headless, this driver serves it to a local
 * Chromium (SwiftShader) and drives it over CDP with Node's built-in
 * WebSocket — no new dependencies. Chromium discovery mirrors the ffmpeg
 * contract: NANOODLE_CHROME / CHROME_PATH, the Playwright browser cache,
 * then PATH. Video mode assembles frames with ffmpeg (the local-media
 * heavy fallback, same as combine).
 */
import { NanoodleError } from "./errors.mjs";
import { abortReason, throwIfAborted } from "./deadline.mjs";
import { unpackGlb } from "./gltf-scene.mjs";
import { ffmpeg, h264Args, readOutput, withTemp } from "./ffmpeg.mjs";
import { mediaBytes, sniffMime } from "./media.mjs";
import { render3dPlan } from "./render3d-plan.mjs";

export { render3dSceneFields } from "./render3d-plan.mjs";

let cp, fsp, os, path, http, loading;
function builtins() {
  return loading ??= Promise.all([
    import("node:child_process"), import("node:fs/promises"),
    import("node:os"), import("node:path"), import("node:http"),
  ]).then(modules => { [cp, fsp, os, path, http] = modules; });
}

const ASSET_DIR = new URL("./render3d-assets/", import.meta.url);
const SCENE_ASSETS = new Map([
  ["/scene.html", "text/html; charset=utf-8"],
  ["/three.module.js", "text/javascript"],
  ["/addons/loaders/GLTFLoader.js", "text/javascript"],
  ["/addons/environments/RoomEnvironment.js", "text/javascript"],
  ["/addons/utils/BufferGeometryUtils.js", "text/javascript"],
]);
const MAX_MODEL_BYTES = 64 * 1024 * 1024;
const RENDER_TIMEOUT_MS = 120_000;

export async function findChromium() {
  await builtins();
  const { accessSync, constants, readdirSync, statSync } = await import("node:fs");
  // A folder or a file that cannot be started would fail only after the steps before it were paid for.
  const isProgram = (file) => { try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; } };
  const env = process.env.NANOODLE_CHROME || process.env.CHROME_PATH;
  if (env && isProgram(env)) return env;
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

function noChromiumError() {
  return new NanoodleError(
    "render3d needs a Chromium binary (not found). Set NANOODLE_CHROME to one, " +
    "install Playwright's Chromium (npx playwright install chromium), or run this graph in the nanoodle browser app.", { code: "missing-tool" });
}

/** The error a run would end in without Chromium, or null when there is one. */
export async function missingChromium() {
  return (await findChromium()) ? null : noChromiumError();
}

function checkModelAssets(bytes) {
  let model;
  try {
    model = sniffMime(bytes) === "model/gltf-binary"
      ? unpackGlb(bytes).json
      : JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    // Let the scene loader report invalid models.
    return;
  }
  for (const assets of [model?.buffers, model?.images]) {
    if (Array.isArray(assets) && assets.some(asset => typeof asset?.uri === "string" && !/^data:/i.test(asset.uri))) {
      throw new NanoodleError("render3d needs a self-contained model without external assets");
    }
  }
}

function serveScene(glbBytes) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const p = req.url === "/" ? "/scene.html" : req.url;
        const type = p === "/model.glb" ? "model/gltf-binary" : SCENE_ASSETS.get(p);
        if (req.method !== "GET" || !type) { res.writeHead(404); res.end(); return; }
        const body = p === "/model.glb" ? glbBytes : await fsp.readFile(new URL(p.slice(1), ASSET_DIR));
        res.writeHead(200, { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "no-store" });
        res.end(body);
      } catch { res.writeHead(404); res.end(); }
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.removeListener("error", reject); resolve(server); });
  });
}

/** Minimal CDP client over the built-in WebSocket. `onEvent` gets what Chromium says unasked. */
export class Cdp {
  constructor(ws, onEvent) { this.ws = ws; this.id = 0; this.pending = new Map();
    const disconnect = () => {
      for (const { rej } of this.pending.values()) rej(new NanoodleError("render3d: Chromium disconnected"));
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
  send(method, params = {}, sessionId) {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new NanoodleError("render3d: Chromium disconnected"));
    const id = ++this.id;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify(msg)); });
  }
}

export function waitForDevTools(child, signal) {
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
    child.once("exit", () => fail(new NanoodleError("render3d: Chromium exited during startup")));
    child.once("error", () => fail(new NanoodleError("render3d: could not launch Chromium")));
    if (signal.aborted) onAbort();
  });
}

async function launchScene(glbBytes, signal) {
  const exe = await findChromium();
  if (!exe) throw noChromiumError();
  throwIfAborted(signal);
  const profile = await fsp.mkdtemp(path.join(os.tmpdir(), "nanoodle-render3d-profile-"));
  let server, child, exited, ws;
  let cleaning;
  const cleanup = () => cleaning ??= (async () => {
    signal.removeEventListener("abort", cleanup);
    try { ws?.close(); } catch { /* gone */ }
    try { child?.kill("SIGKILL"); } catch { /* gone */ }
    server?.close();
    server?.closeAllConnections();
    await exited;
    await fsp.rm(profile, { recursive: true, force: true }).catch(() => {});
  })();
  try {
    server = await serveScene(glbBytes);
    throwIfAborted(signal);
    const url = `http://127.0.0.1:${server.address().port}/scene.html`;
    child = cp.spawn(exe, [
      "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${profile}`,
      "--no-sandbox", "--incognito", "--no-first-run", "--no-proxy-server", "--disable-background-networking",
      "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"] });
    exited = new Promise(resolve => child.once("close", resolve));
    signal.addEventListener("abort", cleanup, { once: true });
    const wsUrl = await waitForDevTools(child, signal);
    throwIfAborted(signal);
    ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener("open", res, { once: true });
      const fail = () => rej(new NanoodleError("render3d: could not connect to Chromium"));
      ws.addEventListener("error", fail, { once: true });
      ws.addEventListener("close", fail, { once: true });
    });
    throwIfAborted(signal);
    const cdp = new Cdp(ws);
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
    const navigation = await cdp.send("Page.navigate", { url }, sessionId);
    if (navigation.errorText || navigation.isDownload) {
      throw new NanoodleError("render3d: scene navigation failed: " + (navigation.errorText || "unexpected download"));
    }
    const evaluate = async (expression) => {
      throwIfAborted(signal);
      const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true }, sessionId);
      throwIfAborted(signal);
      if (!r.exceptionDetails) return r.result?.value;
      const desc = r.exceptionDetails.exception?.description || r.exceptionDetails.text || "unknown";
      throw new NanoodleError("render3d scene error: " + desc);
    };
    // CDP can still evaluate in the old document while navigation commits.
    // Probe synchronously so a discarded document cannot strand an awaited
    // browser-side promise, and accept only the document we asked to load.
    const probe = `(() => {
      if (location.href !== ${JSON.stringify(url)}) return null;
      const scene = window.__render3d;
      const loaded = document.readyState === "complete";
      return { loaded, initialized: !!scene, ready: scene?.ready, error: scene?.error };
    })()`;
    for (;;) {
      let state;
      try { state = await evaluate(probe); }
      catch (error) {
        if (!/Execution context was destroyed|Cannot find context/i.test(error.message)) throw error;
      }
      if (state?.error) throw new NanoodleError("render3d: " + state.error);
      if (state?.loaded && !state.initialized) throw new NanoodleError("render3d: scene did not initialize");
      if (state?.loaded && state.ready) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return { evaluate, cleanup };
  } catch (e) {
    await cleanup();
    throw e;
  }
}

async function renderFrame(evaluate, sceneFields) {
  await evaluate(`window.__render3d.apply(${JSON.stringify(sceneFields)})`);
  const dataUrl = await evaluate(`document.getElementById("c").toDataURL("image/png")`);
  return Buffer.from(String(dataUrl).split(",")[1], "base64");
}

/**
 * Render a model. fields.mode "image" (default) → { image } PNG data URL.
 * fields.mode "video" → { video } MP4 data URL: frames sweep the turntable
 * (fields.turntable degrees, default 360) or the named clip's timeline,
 * at fields.fps over fields.duration seconds rounded to whole frames.
 * The requested duration must fit at least one frame at that frame rate.
 */
export async function render3dMedia(modelUrl, fields = {}, { fetch: fetchFn, signal, onProgress } = {}) {
  if (!modelUrl) throw new NanoodleError("render3d: no model input", { code: "missing-input" });
  const plan = render3dPlan(fields);
  const { scene } = plan;
  const deadline = AbortSignal.timeout(RENDER_TIMEOUT_MS);
  const renderSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let close;
  try {
    throwIfAborted(renderSignal);
    const bytes = await mediaBytes(modelUrl, { fetch: fetchFn, signal: renderSignal, what: "render3d model", maxBytes: MAX_MODEL_BYTES });
    throwIfAborted(renderSignal);
    checkModelAssets(bytes);
    const { evaluate, cleanup } = await launchScene(bytes, renderSignal);
    close = cleanup;
    if (plan.mode === "image") {
      const png = await renderFrame(evaluate, scene);
      return { image: "data:image/png;base64," + png.toString("base64") };
    }
    const { frames, fps, duration, turntable, clipSweep } = plan;
    return await withTemp(async (dir) => {
      for (let i = 0; i < frames; i++) {
        throwIfAborted(renderSignal);
        const t = frames === 1 ? 0 : i / (frames - 1);
        const f = { ...scene };
        if (turntable) f.azimuth = scene.azimuth + turntable * t;
        if (scene.animClip !== undefined) f.animTime = duration * t;
        if (clipSweep) f.clipPos = 1.05 - 2.1 * t;
        if (onProgress && (i === 0 || i === frames - 1)) onProgress(`rendering frame ${i + 1}/${frames}…`);
        await fsp.writeFile(path.join(dir, `frame-${String(i).padStart(3, "0")}.png`), await renderFrame(evaluate, f));
      }
      const out = path.join(dir, "out.mp4");
      const encoder = await h264Args({ crf: 20, width: scene.width, height: scene.height, fps }, { signal: renderSignal });
      await ffmpeg(["-framerate", String(fps), "-i", path.join(dir, "frame-%03d.png"), ...encoder, "-pix_fmt", "yuv420p", out],
        { signal: renderSignal });
      return { video: "data:video/mp4;base64," + (await readOutput(out)).toString("base64") };
    });
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal);
    if (deadline.aborted) throw new NanoodleError("render3d exceeded the two-minute limit", { code: "timeout" });
    throw error;
  } finally { await close?.(); }
}
