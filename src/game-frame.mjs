/**
 * Plays a game inside a web page, for the editor and the app player. A model wrote the game, so every
 * play gets a frame of its own that may run scripts and nothing else: no access to this page, its
 * storage or its key, and GAME_CSP keeps it off the network. It answers over postMessage.
 *
 * A frame cannot be stopped from outside while it is busy. In a browser that runs it in this page's
 * own process, a game with an endless loop holds the page up, as any such script does.
 */
import { inBrowserPage } from "./browser-host.mjs";
import { abortReason } from "./deadline.mjs";

const PLAY_TIMEOUT_MS = 120_000;

/** The page can play code in an isolated frame and sample video without starting desktop programs. */
export function canPlayInFrame() {
  const frame = globalThis.document?.defaultView?.HTMLIFrameElement?.prototype;
  return inBrowserPage() && !!frame && "sandbox" in frame && "srcdoc" in frame;
}

/** → play(html, method, args) for playtestGame(). The frames are drawn, but off the screen. */
export function framePlayer({ document, signal }) {
  const view = document.defaultView;
  let last = Promise.resolve();
  const one = (html, method, args) => new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    const finish = (settle, value) => {
      view.clearTimeout(timer);
      view.removeEventListener("message", hear);
      signal?.removeEventListener("abort", stop);
      frame.remove();
      settle(value);
    };
    const hear = ({ source, data }) => {
      if (source !== frame.contentWindow || !data) return;
      if (data.kit === "ready") frame.contentWindow.postMessage({ kit: method, args }, "*");
      else if (data.kit === "done") finish(resolve, data.value);
      else if (data.kit === "failed") finish(reject, new Error(String(data.message).slice(0, 400)));
    };
    const stop = () => finish(reject, abortReason(signal));
    const timer = view.setTimeout(() => finish(reject, new Error("the page stopped answering (an endless loop?)")), PLAY_TIMEOUT_MS);
    if (signal?.aborted) return stop();
    signal?.addEventListener("abort", stop, { once: true });
    view.addEventListener("message", hear);
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = "position:fixed;left:-20000px;top:0;width:1100px;height:700px;border:0;pointer-events:none";
    frame.srcdoc = html;
    document.body.append(frame);
  });
  // One after another: the frames may share this page's thread, where side by side is no faster.
  return (html, method, args) => {
    const run = last.then(() => one(html, method, args));
    last = run.catch(() => {});
    return run;
  };
}
