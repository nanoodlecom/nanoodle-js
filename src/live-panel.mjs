/**
 * Shows in a web page how a step is coming along in which a model writes code: the stage, a bar with
 * the time so far and the usual time, the code as it grows, and what a playtest sees. The editor and the
 * app player both use it. A model wrote the code and the names of the plays, so they go in as text only.
 */
import { liveFraction } from "./live.mjs";

const STYLE = `.nn-live{display:grid;gap:.5em;font-size:.8rem;line-height:1.4;text-align:left;--nn-soft:color-mix(in srgb,currentColor 16%,transparent);--nn-ink:var(--accent,#7c8cff)}
.nn-live>*{min-width:0;margin:0}.nn-live [hidden]{display:none!important}
.nn-live-head{display:flex;gap:.6em;align-items:baseline;justify-content:space-between}.nn-live-head b{font-weight:600;overflow-wrap:anywhere}
.nn-live-clock{font-variant-numeric:tabular-nums;white-space:nowrap}
.nn-live-bar{height:.5em;border-radius:1em;background:var(--nn-soft);overflow:hidden}.nn-live-bar i{display:block;height:100%;width:0;border-radius:inherit;background:var(--nn-ink);transition:width 1s linear}
.nn-live-steps{display:flex;gap:.3em .9em;flex-wrap:wrap;padding:0;list-style:none;opacity:.6}.nn-live-steps li::before{content:"○ "}.nn-live-steps li[data-at=done]::before{content:"✓ "}.nn-live-steps li[data-at=now]{font-weight:600}.nn-live-steps li[data-at=now]::before{content:"● ";color:var(--nn-ink)}
.nn-live-text{height:9.8em;overflow:hidden;display:flex;flex-direction:column;justify-content:flex-end;padding:.5em .6em;border-radius:.5em;background:var(--nn-soft);font:.68rem/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre;direction:ltr}
.nn-live-pics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.4em;padding:0;list-style:none}.nn-live-pics img{display:block;width:100%;aspect-ratio:16/9;object-fit:contain;border-radius:.35em;background:#0006}.nn-live-pics span{display:block;font-size:.65rem;opacity:.7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nn-live-pics[data-wide]{grid-template-columns:minmax(0,1fr)}.nn-live-pics[data-wide] img{aspect-ratio:auto;max-height:16em}
.nn-live-note{opacity:.7}
@media (prefers-reduced-motion:reduce){.nn-live-bar i{transition:none}}`;

const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/** What a step is doing, in one line. t translates a text that may hold {places}. */
export function liveLine(info, type, t = (text) => text) {
  const game = type === "game", { stage, round, rounds, passed, checks, lines, thinking } = info;
  const put = (text, values = {}) => t(text).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all);
  const doing = stage === "look" ? put(game ? "Playing the game to test it" : "Looking at the result")
    : stage === "again" ? put(game ? "Playing it again" : "Looking at it again")
    : stage === "change" ? put("Making the change")
    : stage === "compare" ? put("Comparing it with the request")
    : stage === "repair" ? put(game || ["animated", "circuit", "case", "program"].includes(type) ? "Repair {n} of {m}" : "Improvement {n} of {m}", { n: round, m: rounds }) + (checks ? " · " + put("{n} of {m} checks hold", { n: passed, m: checks }) : "")
    : type === "animated" ? put("Planning the motion") : lines ? put("Writing the code") : put("Planning");
  return doing + (lines ? " · " + put("{n} lines", { n: lines }) : thinking ? " · " + put("{n} words of thought", { n: thinking }) : "");
}

/** → { update(info), close() }. host: an empty element. It keeps its own time until it is closed or taken out of the page. */
export function livePanel(host, { type = "game", t = (text) => text, since = Date.now() } = {}) {
  const doc = host.ownerDocument, view = doc.defaultView, make = (tag, name, text) => { const el = doc.createElement(tag); if (name) el.className = name; if (text) el.textContent = text; return el; };
  if (!doc.getElementById("nn-live-style")) { const style = make("style"); style.id = "nn-live-style"; style.textContent = STYLE; doc.head.append(style); }
  const box = make("div", "nn-live"), head = make("div", "nn-live-head"), title = make("b"), time = make("span", "nn-live-clock"), bar = make("div", "nn-live-bar"), fill = make("i");
  const steps = make("ol", "nn-live-steps"), text = make("pre", "nn-live-text"), pics = make("ul", "nn-live-pics"), note = make("p", "nn-live-note");
  const names = type === "animated" ? { write: t("Plan"), look: t("Test"), repair: t("Repair") } : { write: t("Write"), look: t("Test"), repair: t("Improve") }, stops = {};
  for (const key in names) steps.append(stops[key] = make("li", "", names[key]));
  bar.setAttribute("role", "progressbar"); bar.setAttribute("aria-label", t("Progress")); bar.append(fill); text.setAttribute("aria-hidden", "true"); text.hidden = pics.hidden = true;
  title.setAttribute("aria-live", "polite"); if (type !== "game") pics.dataset.wide = ""; head.append(title, time); box.append(head, bar, steps, text, pics, note); host.replaceChildren(box);
  let now = { stage: "write" }, began = Date.now(), high = 0, fresh = false;
  function tick() {
    if (!box.isConnected) return close();
    const passed = Date.now() - since, [from, to] = now.usual || [];
    high = Math.max(high, liveFraction(now, Date.now() - began)); fill.style.width = (high * 100).toFixed(1) + "%"; bar.setAttribute("aria-valuenow", Math.round(high * 100));
    time.textContent = clock(passed);
    note.textContent = (to && passed > to * 1000 ? t("This one takes longer than usual.") : to ? t("Usually {n} to {m} minutes.").replace("{n}", Math.max(1, Math.round(from / 60))).replace("{m}", Math.ceil(to / 60)) : "") + " " + t("Keep this page open.");
  }
  function update(info) {
    if (info.stage !== now.stage || info.round !== now.round) { began = Date.now(); fresh = info.stage === "look" || info.stage === "again"; if (fresh) text.hidden = true; else text.textContent = ""; }
    now = info;
    const line = liveLine({ ...info, lines: 0, thinking: 0 }, type, t), whole = liveLine(info, type, t);
    if (title.dataset.line !== line) { title.dataset.line = line; title.setAttribute("aria-live", "polite"); } else title.setAttribute("aria-live", "off"); // read the stages out, not each line
    title.textContent = whole;
    const order = ["write", "look", "repair"], at = order.indexOf({ plan: "write", change: "write", compare: "look", again: "repair" }[info.stage] || info.stage);
    order.forEach((key, i) => { stops[key].dataset.at = i < at ? "done" : i === at ? "now" : "next"; });
    if (info.code) { text.hidden = false; text.textContent = info.code; }
    if (/^data:image\/(?:jpeg|png);base64,/.test(info.picture || "")) {
      if (fresh) { pics.replaceChildren(); fresh = false; }
      const item = make("li"), image = make("img"); image.src = info.picture; image.alt = String(info.label || ""); item.append(image); if (type === "game") item.append(make("span", "", String(info.label || "")));
      pics.append(item); pics.hidden = false;
    }
    tick();
  }
  const timer = view.setInterval(tick, 1000), close = () => view.clearInterval(timer);
  return { update, close };
}
