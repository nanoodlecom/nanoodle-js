/** Only these functions travel to the sandbox. The host passes files and numbers
 * as play arguments, so neither a design brief nor a file becomes executable code. */
import { GAME_CSP } from "../game-kit.mjs";
import { stageKit } from "../stage-kit.mjs";

function install(method, run) {
  window.__kit = { [method]: run };
  if (parent === window) return;
  addEventListener("message", async (event) => {
    if (event.source !== parent || event.data?.kit !== method) return;
    try { parent.postMessage({ kit: "done", value: await run(...event.data.args) }, "*"); }
    catch (error) { parent.postMessage({ kit: "failed", message: String(error) }, "*"); }
  });
  parent.postMessage({ kit: "ready" }, "*");
}

function page(method, source) {
  return '<!doctype html><meta http-equiv="Content-Security-Policy" content="' + GAME_CSP +
    '"><script>(' + install + ')("' + method + '", ' + source + ')<\/script>';
}

// Bright, saturated colors count most, but an achromatic picture still returns
// a real swatch. Only a 64 x 64 sample is read. Transparent pixels get no vote.
async function swatch(url) {
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch { return ""; }
  if (!img.naturalWidth || !img.naturalHeight) return "";
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, 64, 64);
  const pixels = ctx.getImageData(0, 0, 64, 64).data;
  const bins = new Map();
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2], a = pixels[i + 3];
    if (a < 16) continue;
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    const row = bins.get(key) ?? [0, 0, 0, 0];
    const w = a * (12 + Math.max(r, g, b) - Math.min(r, g, b));
    row[0] += r * w; row[1] += g * w; row[2] += b * w; row[3] += w;
    bins.set(key, row);
  }
  const best = [...bins.values()].sort((a, b) => b[3] - a[3])[0];
  return best ? "#" + best.slice(0, 3).map((n) => Math.round(n / best[3]).toString(16).padStart(2, "0")).join("") : "";
}

/** Fit each angle to the posed geometry. A long tail should neither get cut
 * off nor force the front view to show an empty border twice its size. */
function modelPictures(url, island) {
  const k = window.kit3d;
  const m = k.model(url);
  const view = k.view(1024, 1024);
  const how = { clip: island ? "Breeze" : "Idle", time: island ? 0.8 : 0.15 };
  const pose = k.pose(m, how);
  const reach = Math.hypot(...m.size);
  const angle = ([a, e]) => {
    // Orthographic axes match stageKit.camera, including the overhead view.
    a *= Math.PI / 180; e *= Math.PI / 180;
    const ca = Math.cos(a), sa = Math.sin(a), ce = Math.cos(e), se = Math.sin(e);
    const axis = [sa * ce, se, ca * ce];
    let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
    for (const [x, y, z] of k.points(m, pose)) {
      const horizontal = ca * x - sa * z;
      const vertical = ce * y - se * (sa * x + ca * z);
      left = Math.min(left, horizontal); right = Math.max(right, horizontal);
      low = Math.min(low, vertical); high = Math.max(high, vertical);
    }
    const u = (left + right) / 2, v = (low + high) / 2;
    const look = [ca * u - se * sa * v, ce * v, -sa * u - se * ca * v];
    const eye = look.map((n, i) => n + 2 * reach * axis[i]);
    return view.draw({
      eye, look, near: reach / 100, far: reach * 4, flat: Math.max(right - left, high - low) * 1.1,
      shadowSize: island ? 8 : reach * .68,
      light: island ? ["#a8bfce", "#97827e"] : ["#e2eafa", "#b79d9d"],
      sun: { from: [Math.sin(a + .65) * 5, 7, Math.cos(a + .65) * 5], power: island ? 1.6 : 1.55 },
      things: [{ model: m, ...how }],
    });
  };
  try {
    const image = angle(island ? [20, 30] : [24, 10]).toDataURL("image/png");
    // The top of the island map is -Z. Use a steep elevation with the usual
    // up vector to keep +X on the right. The last view is overhead.
    const angles = island ? [[0, 25], [90, 32], [180, 32], [0, 87]] : [[0, 5], [90, 5], [180, 5], [-90, 5]];
    const sheet = document.createElement("canvas");
    sheet.width = sheet.height = 1024;
    const pen = sheet.getContext("2d");
    view.canvas.width = view.canvas.height = 512;
    angles.forEach((pair, i) => pen.drawImage(angle(pair), (i % 2) * 512, (i >> 1) * 512));
    return { image, sheet: sheet.toDataURL("image/png") };
  } finally { view.close(); }
}

function sprites(draw, data, frames) {
  const canvas = (w, h) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    return c;
  };
  const hero = canvas(768, 768), cell = canvas(256, 256), sheet = canvas(256 * frames, 256);
  draw(hero.getContext("2d", { willReadFrequently: true }), 0.5, data);
  const pen = sheet.getContext("2d", { willReadFrequently: true });
  for (let i = 0; i < frames; i++) {
    // Start each frame with the same canvas state, including compositing and transforms.
    cell.width = 256;
    draw(cell.getContext("2d", { willReadFrequently: true }), i / frames, data);
    pen.drawImage(cell, i * 256, 0);
  }
  return { image: hero.toDataURL("image/png"), sheet: sheet.toDataURL("image/png") };
}

export const readPalette = (play, url) => play(page("palette", swatch), "palette", [url]);
export const renderModel = (play, url, island) => play(page("preview", "(() => { (" + stageKit + ")(); return " + modelPictures + "; })()"), "preview", [url, island]);
export const renderSpell = (play, draw, data, frames) => play(page("preview", "(" + sprites + ").bind(null, " + draw + ")"), "preview", [data, frames]);
