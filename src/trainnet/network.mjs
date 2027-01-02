/**
 * A trained network as text: what the step gives, and what a Game takes. Anybody can write such a text, so it is read
 * with a whitelist. Weights are only ever numbers, and the words are short and plain.
 */
import { bytesToBase64 } from "../data-url.mjs";
import { NanoodleError } from "../errors.mjs";

/** Characters. The largest plan stays well below. */
const LONGEST = 1_200_000, SOURCE_MAX = 60_000;
export const SIZES = [32];
export const FRAMES = [1, 8];
export const CHANNELS_MAX = 32;

/** The sizes of both networks for what they have to show. */
export function planOf({ size, frames, values, wrap, smooth }) {
  const channels = frames * values.length;
  return { code: 24, widths: [64, 48, 24, 16], critic: [16, 32, 64], channels, size, wrap, smooth };
}

const invalid = () => { throw new NanoodleError("this is not a network from Train Network, or it was changed. Connect the network output of Train Network", { code: "invalid-input" }); };
const ok = (holds) => holds || invalid();
const whole = (v, lo, hi) => ok(Number.isInteger(v) && v >= lo && v <= hi) && v;
/** Words of a model, for a prompt and a page: one line, without signs that could end a block. */
export const plain = (v, most) => String(v ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\ufeff\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/[<>`]/g, "").replace(/\s+/g, " ").trim().slice(0, most);
const words = (v, most) => ok(typeof v === "string" && v === plain(v, most)) && v;
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i, NAME = /^[a-z][a-z0-9_]{0,19}$/;
export const isColor = (v) => typeof v === "string" && HEX.test(v);
export const isName = (v) => typeof v === "string" && NAME.test(v) && !["seed", "constructor", "prototype", "valueOf", "toString"].includes(v);

const rowsOf = ({ widths, code, size }, channels) => { const first = size / 2 ** (widths.length - 1); return [[widths[0] * first * first, code], ...widths.slice(1).map((to, i) => [to, widths[i] * 9]), [channels, widths.at(-1) * 9]]; };
const floats = (list) => bytesToBase64(new Uint8Array(Float32Array.from(list).buffer));

/** Each row in whole numbers from -127 to 127 with one scale. */
function squeeze(list, rows, k) {
  const data = new Int8Array(rows * k), scale = new Float32Array(rows);
  for (let r = 0; r < rows; r++) {
    let most = 1e-9;
    for (let i = r * k; i < (r + 1) * k; i++) most = Math.max(most, Math.abs(list[i]));
    scale[r] = most / 127;
    for (let i = r * k; i < (r + 1) * k; i++) data[i] = Math.round(list[i] / scale[r]);
  }
  return { data: bytesToBase64(new Uint8Array(data.buffer)), scale: floats(scale) };
}

/** What the trainer found, with what the examples say about themselves → the text. */
export function packNetwork({ facts, plan, trained, known, score, source }) {
  const rows = trained.codes.length / plan.code, shapes = rowsOf(plan, plan.channels), names = ["in", ...plan.widths.slice(1).map((_, i) => "conv" + (i + 1)), "out"];
  const { title, summary, use, values, colors, frames, seconds, loop, size, wrap, smooth, traits } = facts;
  return JSON.stringify({
    nanoodle: "trained-network", version: 1, title, summary, use, values, colors, frames, seconds, loop, size, wrap, smooth, traits, widths: plan.widths, code: plan.code, rows,
    layers: names.map((name, i) => ({ ...squeeze(trained.weights[name], ...shapes[i]), bias: floats(trained.weights[name + ".bias"]) })),
    particles: squeeze(trained.codes, rows, plan.code), known: bytesToBase64(known), score, source,
  });
}

function base64(text, length) {
  ok(typeof text === "string" && text.length === Math.ceil(length / 3) * 4 && /^[A-Za-z0-9+/]*={0,2}$/.test(text));
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
function numbers(text, count) {
  const bytes = base64(text, count * 4);
  ok(bytes.length === count * 4 && new Float32Array(bytes.buffer).every((v) => Number.isFinite(v) && Math.abs(v) < 1e4));
  return text;
}
const table = (t, rows, k, bias) => { ok(t && typeof t === "object"); ok(base64(t.data, rows * k).length === rows * k); return { data: t.data, scale: numbers(t.scale, rows), ...(bias && { bias: numbers(t.bias, rows) }) }; };

/** → the network with nothing in it that was not looked at. `source` is for a change only and never reaches a game. */
export function readTrained(text) {
  ok(typeof text === "string" && text.length < LONGEST);
  let n;
  try { n = JSON.parse(text); } catch { invalid(); }
  ok(n && typeof n === "object" && n.nanoodle === "trained-network" && n.version === 1);
  const size = ok(SIZES.includes(n.size)) && n.size, frames = ok(FRAMES.includes(n.frames)) && n.frames, rows = whole(n.rows, 8, 1024), code = whole(n.code, 4, 48);
  ok(Array.isArray(n.values) && n.values.length >= 1 && n.values.length <= 4 && n.values.every(isName) && new Set(n.values).size === n.values.length && frames * n.values.length <= CHANNELS_MAX);
  const direct = n.values[0] === "red";
  if (direct) ok(/^red,green,blue(,alpha)?$/.test(n.values.join()));
  ok(Array.isArray(n.colors) && n.colors.every(isColor) && (direct ? n.colors.length === 0 : n.colors.length >= 2 && n.colors.length <= 8));
  ok(Array.isArray(n.wrap) && n.wrap.length === 2 && [...n.wrap, n.smooth, n.loop].every((v) => typeof v === "boolean"));
  ok(Array.isArray(n.traits) && n.traits.length <= 4);
  const traits = n.traits.map((t) => ({ name: ok(isName(t?.name)) && t.name, about: words(t.about, 120) }));
  ok(new Set(traits.map((t) => t.name)).size === traits.length);
  ok(Array.isArray(n.widths) && n.widths.length === Math.log2(size / 4) + 1 && n.widths.every((w) => Number.isInteger(w) && w >= 4 && w <= 96));
  ok(typeof n.seconds === "number" && n.seconds >= 0.1 && n.seconds <= 20);
  const shapes = rowsOf({ widths: n.widths, code, size }, frames * n.values.length);
  ok(Array.isArray(n.layers) && n.layers.length === shapes.length);
  ok(base64(n.known, rows * traits.length).length === rows * traits.length);
  return {
    title: words(n.title, 60) || invalid(), summary: words(n.summary, 300), use: words(n.use, 900), values: [...n.values], colors: [...n.colors], frames, seconds: n.seconds, loop: n.loop, size, wrap: [...n.wrap], smooth: n.smooth,
    traits, widths: [...n.widths], code, rows, layers: n.layers.map((l, i) => table(l, ...shapes[i], true)), particles: table(n.particles, rows, code), known: n.known,
  };
}

/** The program that made the examples, to change it. It runs in a page without a way out, like any code of a model. */
export function sourceOf(text) {
  readTrained(text);
  const { source } = JSON.parse(text);
  ok(typeof source === "string" && source.length > 0 && source.length <= SOURCE_MAX);
  return { source };
}
/** How well it learned, as the step wrote it down: { closeness, own } from 0 to 1, or null. */
export function scoreOf(text) {
  const { score } = JSON.parse(text), share = (v) => typeof v === "number" && v >= 0 && v <= 1;
  return share(score?.closeness) && share(score?.own) ? { closeness: score.closeness, own: score.own } : null;
}
