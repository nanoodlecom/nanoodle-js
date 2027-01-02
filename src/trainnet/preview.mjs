/**
 * The small live preview of a trained network: a page of its own that fits into the card of a step, about 260 x 300
 * pixels, and into any other frame. It is ours, not a model's, and holds the network as data only.
 */
import { GAME_CSP } from "../game-kit.mjs";
import { readTrained } from "./network.mjs";
import { trainedKit } from "./player.mjs";

function previewKit(net, trainedKit, words) {
  const kit = trainedKit(net), $ = (id) => document.getElementById(id), canvas = $("view"), ctx = canvas.getContext("2d"), tiles = net.wrap.every(Boolean) ? 2 : 1, still = matchMedia("(prefers-reduced-motion: reduce)");
  let seed = 1, want = {}, one = kit.make({ seed }), from = null, since = 0, playing = !still.matches, clock = 0, last = 0, queued = 0;
  const show = (now) => {
    queued = 0;
    if (playing) clock += Math.min(100, now - last) / 1000;
    last = now;
    const w = canvas.width, part = w / tiles, blend = from ? Math.min(1, (now - since) / 350) : 1, t = net.loop ? clock / net.seconds % 1 : Math.min(1, clock % (net.seconds + .6) / net.seconds);
    ctx.clearRect(0, 0, w, w); ctx.imageSmoothingEnabled = net.smooth;
    for (const [sample, alpha] of blend < 1 ? [[from, 1], [one, blend]] : [[one, 1]]) { ctx.globalAlpha = alpha; const p = sample.picture(t, { size: net.smooth ? 128 : 64 }); for (let y = 0; y < tiles; y++) for (let x = 0; x < tiles; x++) ctx.drawImage(p, x * part, y * part, part, part); }
    ctx.globalAlpha = 1; if (blend === 1) from = null;
    if (from || (net.frames > 1 && playing)) ask();
  };
  const ask = () => { queued ||= requestAnimationFrame(show); };
  const renew = () => { from = one; since = last = performance.now(); one = kit.make({ seed, ...want }); ask(); };
  $("next").textContent = words.another; $("next").onclick = () => { seed++; renew(); };
  const play = $("play"), name = () => { play.textContent = playing ? "❚❚" : "►"; play.setAttribute("aria-label", playing ? words.pause : words.play); };
  if (net.frames > 1) { name(); play.onclick = () => { playing = !playing; last = performance.now(); name(); ask(); }; } else play.remove();
  canvas.setAttribute("aria-label", net.title + ". " + net.summary);
  for (const trait of net.traits) {
    const label = document.createElement("label"), text = document.createElement("span"), input = document.createElement("input");
    text.textContent = trait.name.replace(/_/g, " "); label.title = trait.about; input.type = "range"; input.min = 0; input.max = 100; input.value = Math.round(one.traits[trait.name] * 100);
    input.oninput = () => { want[trait.name] = input.value / 100; renew(); }; label.append(text, input); $("traits").append(label);
  }
  ask();
}

/** net: what readTrained gives. words: the few words on it, translated, and scheme: "dark" or "light" for the page around it. Without one it follows the computer. */
export function previewPage(net, { scheme, ...words } = {}) {
  const text = (value) => JSON.stringify(value).replace(/</g, "\\u003c"), { title, summary, values, colors, frames, seconds, loop, size, wrap, smooth, traits, widths, code, rows, layers, particles, known } = net;
  const own = { title, summary, values, colors, frames, seconds, loop, size, wrap, smooth, traits, widths, code, rows, layers, particles, known };
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${GAME_CSP}"><meta name="viewport" content="width=device-width"><title>${title.replace(/&/g, "&amp;")}</title><style>
:root{color-scheme:${/^(light|dark)$/.test(scheme) ? scheme : "light dark"}}*{box-sizing:border-box}html,body{height:100%;margin:0}
body{display:grid;grid-template-rows:minmax(0,1fr) auto auto;gap:6px;padding:6px;font:12px/1.3 system-ui,sans-serif;background:transparent;color:CanvasText;overflow:hidden}
#stage{display:grid;place-items:center;min-height:0;container-type:size}#view{display:block;width:min(100cqw,100cqh);aspect-ratio:1;border-radius:6px;background:repeating-conic-gradient(#8883 0 25%,transparent 0 50%) 0 0/16px 16px}
#traits{display:grid;gap:2px}label{display:grid;grid-template-columns:minmax(0,6em) minmax(0,1fr);gap:6px;align-items:center}label span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}input{width:100%;margin:0;min-height:20px}
#bar{display:flex;gap:6px}button{font:inherit;min-height:28px;padding:2px 10px;border-radius:6px;border:1px solid color-mix(in srgb,CanvasText 30%,transparent);background:color-mix(in srgb,CanvasText 8%,transparent);color:inherit;cursor:pointer}#next{flex:1}
</style><div id="stage"><canvas id="view" width="384" height="384" role="img"></canvas></div><div id="traits"></div><div id="bar"><button id="play" type="button"></button><button id="next" type="button"></button></div><script>(${previewKit})(${text(own)},${trainedKit},${text({ another: "Another one", play: "Play", pause: "Pause", ...words })})</script>`;
}

/** The same from the text of a network, for a host that shows it in a card. */
export const networkPreview = (network, words) => previewPage(readTrained(network), words);
