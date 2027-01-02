/**
 * Train Network: a chat model writes a program that makes examples, the host runs and repairs it as it does for Build 3D
 * (craft.mjs), and then a small network learns from hundreds of those examples right here. Training asks no model and
 * costs nothing. The result is one text with the network, its description and the program, so that a Game can use it
 * and a later step can change it.
 */
import { bytesToBase64 } from "../data-url.mjs";
import { NanoodleError } from "../errors.mjs";
import { craft, craftFinished, craftReport } from "../craft.mjs";
import { craftPage } from "../craft-kit.mjs";
import { liveReport } from "../live.mjs";
import { examplesSetup, factsOf } from "./examples-kit.mjs";
import { GEMM } from "./gemm-wasm.mjs";
import { packNetwork, plain, planOf, readTrained } from "./network.mjs";
import { trainedKit } from "./player.mjs";
import { previewPage } from "./preview.mjs";
import { trainKit } from "./trainer.mjs";
import { guideOf, trainingReport } from "./words.mjs";

export const EXAMPLES = 512;
export const HELD = 192;
/** Steps, and the seconds after which a slow computer stops. */
export const TRAININGS = { quick: { steps: 700, seconds: 75 }, normal: { steps: 1500, seconds: 180 }, long: { steps: 4000, seconds: 480 } };

/** Without workers, such as in the loop page of other executors: here and now. */
export const trainHere = (job, tell, { signal } = {}) => trainKit(GEMM).train(job, tell, () => !!signal?.aborted);

const crcs = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
/** RGBA → a PNG as a data: URL. This file also runs in a bare page, so it packs the bytes with what every host has. */
async function png(w, h, rgba) {
  const raw = new Uint8Array(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  const packed = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer()), head = new Uint8Array(13), view = new DataView(head.buffer);
  view.setUint32(0, w); view.setUint32(4, h); head[8] = 8; head[9] = 6;
  const chunk = (name, data) => { const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer); v.setUint32(0, data.length); for (let i = 0; i < 4; i++) out[4 + i] = name.charCodeAt(i); out.set(data, 8); let c = ~0; for (let i = 4; i < 8 + data.length; i++) c = crcs[(c ^ out[i]) & 255] ^ (c >>> 8); v.setUint32(8 + data.length, ~c >>> 0); return out; };
  const parts = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk("IHDR", head), chunk("IDAT", packed), chunk("IEND", new Uint8Array())], all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return "data:image/png;base64," + bytesToBase64(all);
}

/** Rows of square pictures with a gap between them. A row with `apart` stands a little lower. */
function grid(rows, w, { gap = 4, back = [32, 36, 48, 255] } = {}) {
  const cols = Math.max(...rows.map((r) => r.length)), W = cols * (w + gap) + gap, H = rows.length * (w + gap) + gap, out = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < out.length; i += 4) out.set(back, i);
  rows.forEach((row, r) => row.forEach((tile, c) => {
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, to = ((gap + r * (w + gap) + y) * W + gap + c * (w + gap) + x) * 4, a = tile[i + 3] / 255;
      for (let k = 0; k < 3; k++) out[to + k] = tile[i + k] * a + out[to + k] * (1 - a);
    }
  }));
  return png(W, H, out);
}

const ink = (text) => { const h = text.slice(1), wide = h.length > 4 ? 2 : 1, v = []; for (let i = 0; i < h.length; i += wide) v.push(parseInt(wide === 1 ? h[i] + h[i] : h.slice(i, i + 2), 16)); return v.length === 3 ? [...v, 255] : v; };
/** One frame as the trainer holds it, from -scale to scale → a square of w pixels, without smoothing, so that the picture shows what is there. */
function painter({ values, colors, size }) {
  const inks = colors.map(ink), area = size * size, clear = values.length > 3;
  return (list, scale, w) => {
    const out = new Uint8ClampedArray(w * w * 4), read = (i) => Math.min(1, Math.max(0, list[i] / scale * 0.5 + 0.5));
    for (let y = 0, to = 0; y < w; y++) for (let x = 0; x < w; x++, to += 4) {
      const i = Math.floor(y * size / w) * size + Math.floor(x * size / w);
      if (!inks.length) { const a = clear ? read(3 * area + i) : 1; for (let k = 0; k < 3; k++) out[to + k] = read(k * area + i) / Math.max(0.01, a) * 255; out[to + 3] = a * 255; continue; }
      const v = read(i) * (inks.length - 1), a = Math.min(inks.length - 2, Math.floor(v));
      for (let k = 0; k < 4; k++) out[to + k] = inks[a][k] * (1 - v + a) + inks[a + 1][k] * (v - a);
    }
    return out;
  };
}

/** The words of a model, short and plain, and the checked form of its examples. */
function readFacts(raw) {
  const { facts, problems } = factsOf({ ...raw, edges: raw?.smooth ? "soft" : "hard", traits: Object.fromEntries((Array.isArray(raw?.traits) ? raw.traits : []).map((t) => [String(t?.name), t?.about])), sample() {} });
  if (!facts) throw new NanoodleError("the examples do not say what they are: " + problems[0], { code: "empty-result" });
  return { ...facts, title: plain(facts.title, 60) || "Network", summary: plain(facts.summary, 300), use: plain(facts.use, 900), traits: facts.traits.map((t) => ({ name: t.name, about: plain(t.about, 120) })) };
}

function bytes(text, length) {
  if (typeof text !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new NanoodleError("the examples could not be made", { code: "media-failed" });
  const out = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  if (out.length !== length) throw new NanoodleError("the examples could not be made", { code: "media-failed" });
  return out;
}

/** All examples, a few at a time, so that no single play takes long. */
async function collect(play, page, facts, signal) {
  const count = EXAMPLES + HELD, one = facts.frames * facts.values.length * facts.size ** 2, data = new Int8Array(count * one), known = new Uint8Array(count * facts.traits.length), PART = 88;
  for (let from = 0; from < count; from += PART) {
    signal?.throwIfAborted();
    const to = Math.min(count, from + PART), part = await play(page, "dataset", [from, to]);
    data.set(new Int8Array(bytes(part?.data, (to - from) * one).buffer), from * one);
    known.set(bytes(part?.traits, (to - from) * facts.traits.length), from * facts.traits.length);
  }
  return { data, known: known.slice(0, EXAMPLES * facts.traits.length) };
}

/**
 * @param {object} job see makers.mjs. `training`: quick, normal or long
 * @param {object} host
 * @param {{ references: object[], effort: string, rounds: number, start?: string, play: Function }} ready what every code step prepares (makers.mjs)
 */
export async function makeNetwork(job, host, { references, effort, rounds, start, play }) {
  const { signal } = host, { code, result, stopped } = await craft({
    kind: "trainnet", brief: job.prompt, start, references, sees: job.sees, signal, progress: host.progress, live: host.live, play, rounds,
    chat: (messages, other, onText) => host.chat(messages, { repair: !!other, effort }, onText), patchling: host.patchling,
  });
  const facts = readFacts(result.facts), plan = planOf(facts), live = liveReport(host.live, "trainnet", { signal });
  // A network that learns from broken examples would only waste the time.
  const broken = ["steady", "varied", "learnable"].filter((name) => !result.checks[name]);
  if (broken.length) throw new NanoodleError("the examples are not good enough to learn from: " + broken.map((name) => result.why[name]).join("; ") + ". Say more about what should vary, or choose a stronger model", { code: "empty-result" });
  host.progress(`making ${EXAMPLES + HELD} examples…`); live.stage("lessons", { examples: EXAMPLES + HELD });
  const { data, known } = await collect(play, craftPage(code, { setup: examplesSetup }), facts, signal);

  const { steps, seconds } = TRAININGS[job.training] ?? TRAININGS.normal, dims = plan.channels * plan.size ** 2, { frames } = facts, each = facts.values.length * plan.size ** 2;
  const colors = painter(facts), share = (news) => Math.min(1, Math.max(0, news.floor / news.best));
  let last = {};
  host.progress("training the network…"); live.stage("train", { step: 0, steps, examples: EXAMPLES });
  const trained = await (host.train ?? trainHere)({ data, count: EXAMPLES, held: HELD, plan, steps, seconds }, async (news) => {
    const { step, steps: of, fight, samples, shown } = news;
    last = { ...last, step, steps: of, fight: !!fight, examples: EXAMPLES, ...(samples && { closeness: share(news) }) };
    live.stage("train", last);
    if (!samples) return;
    host.progress(`training the network: step ${step} of ${of}, ${Math.round(share(news) * 100)}% of the way to the examples`);
    // Real ones above, its own below, for stills and for the moments of two clips.
    const real = (s, f) => colors(data.subarray(shown[s] * dims + f * each, shown[s] * dims + (f + 1) * each), 127, 64), own = (s, f) => colors(samples.subarray(s * dims + f * each, s * dims + (f + 1) * each), 1, 64), eight = [0, 1, 2, 3, 4, 5, 6, 7];
    live.picture("examples above, drawn by the network below", await grid(frames > 1 ? [1, 4].flatMap((s) => [real, own].map((of) => eight.map((f) => of(s, f)))) : [real, own].map((of) => eight.map((s) => of(s, 0))), 64));
  }, { signal });
  live.end();
  signal?.throwIfAborted();
  if (!trained) throw new NanoodleError("the training stopped", { code: "media-failed" });

  host.progress("packing the network…"); live.stage("pack");
  const score = { closeness: +Math.min(1, trained.floor / trained.score).toFixed(3), own: +trained.own.toFixed(3) };
  const network = packNetwork({ facts, plan, trained, known, score, source: code }), net = readTrained(network), kit = trainedKit(net), one = kit.make({ seed: 1 });
  const moments = Array.from({ length: frames }, (_, f) => f / frames), first = net.traits[0]?.name;
  // New samples, not the examples it learned from. With traits, from low to high.
  const sheet = frames > 1 ? [0, .2, .4, .6, .8, 1].map((v, i) => { const s = kit.make({ seed: 20 + i, ...(first && { [first]: v }) }); return moments.map((t) => s.pixels(t, 96)); })
    : [0, .25, .5, .75, 1].map((v, r) => Array.from({ length: 8 }, (_, c) => kit.make({ seed: 20 + r * 8 + c, ...(first && { [first]: v }) }).pixels(0, 96)));
  const report = (craftFinished(result) ? "finished: every check holds\n" : "not finished\n") + trainingReport(net, { score, trained, examples: EXAMPLES, checks: craftReport(result, "trainnet") }) + (stopped ? "\nstopped early: " + stopped : "");
  const outputs = {
    network, preview: "data:text/html;base64," + bytesToBase64(new TextEncoder().encode(previewPage(net))),
    image: await png(512, 512, one.pixels(0, 512)), sheet: await grid(sheet, 96), guide: guideOf(net, score), report,
  };
  live.end();
  return outputs;
}
