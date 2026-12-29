// Import the package's browser entry as real ES modules on a loopback-only test page.
import { withChromium } from "../../src/chromium.mjs";

const site = {
  assets: new URL("../../src/", import.meta.url), page: "test.html", api: "fixture",
  // Keep 2D painting off the emulated GPU. WebGL still uses SwiftShader.
  cpuCanvas: true,
  files: new Map([["/test.html", { type: "text/html", bytes: '<!doctype html><body><script>window.fixture={ready:true}</script>' }]]),
};

export const withBrowserWorkflow = (name, work) => withChromium(name, undefined, async ({ open, alive }) => {
  const evaluate = await open(site);
  return work((fn, arg) => {
    alive();
    // Simulate the click on Run. AudioContext in the recorder needs a gesture.
    return evaluate(`(${fn})(${JSON.stringify(arg)})`, { awaitPromise: true, userGesture: true });
  });
});
