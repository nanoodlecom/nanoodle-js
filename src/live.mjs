/**
 * What a step in which a model writes code tells the person who waits. Such a step takes minutes, so it
 * reports where it is, how the code grows and what a playtest sees: { stage, … } to ctx.live, and from
 * there as a "node-live" event. It only ever informs: nothing in a run depends on it.
 */
const EVERY_MS = 400, TAIL_LINES = 7, TAIL_WIDTH = 100;

/** The usual time from start to finish in seconds, from and to: measured on models that finish. The wait for a playtest is in it. */
export const USUAL_SECONDS = { game: [100, 420], draw2d: [40, 150], build3d: [40, 150], trainnet: [120, 480] };

/** The stages that a step goes through, and the part of the bar that each one fills. Repairs share the last part. */
const SPAN = { plan: [0, 0.1], write: [0, 0.66], look: [0.66, 0.74], compare: [0.74, 0.8], repair: [0.74, 0.97], again: [0.74, 0.97], change: [0, 0.66] };
/** Train Network goes on after the code is done: everything before that fills this part of its bar. */
const LESSONS = 0.35;
/** How long a stage usually takes, as a part of the usual time of the whole step. */
const SHARE = { plan: 0.1, write: 0.7, change: 0.7, look: 0.1, compare: 0.1, repair: 0.25, again: 0.08 };

/**
 * How far the bar of a step stands, from 0 to 1, for an event that arrived `since` ms ago. It keeps
 * moving while a stage lasts, ever more slowly, and never claims to be done before the step is.
 */
export function liveFraction(info, since = 0) {
  const { stage, usual, round = 1, rounds = 1, step = 0, steps = 1, training } = info;
  if (stage === "lessons") return LESSONS;
  if (stage === "train") return LESSONS + 0.02 + (0.96 - LESSONS) * Math.min(1, step / steps);
  if (stage === "pack") return 0.99;
  if (training) return LESSONS * liveFraction({ ...info, training: false, usual: usual?.map((s) => s * LESSONS) }, since);
  let [from, to] = SPAN[stage] || [0, 0.5];
  if (stage === "repair" || stage === "again") { // each round takes half of what is left
    const width = to - from, start = from + width * (1 - 0.5 ** (round - 1)), end = from + width * (1 - 0.5 ** round);
    const middle = start + (end - start) * 0.75;
    [from, to] = round > rounds ? [to, to] : stage === "repair" ? [start, middle] : [middle, end];
  }
  const typical = (usual ? (usual[0] + usual[1]) / 2 : 200) * 1000 * (SHARE[stage] || 0.5);
  return from + (to - from) * (1 - Math.exp(-1.6 * since / typical));
}

/** @param {(info: object) => void} [send] @param {"game" | "draw2d" | "build3d" | "animated" | "trainnet" | "circuit" | "case" | "program"} type */
export function liveReport(send, type, { signal } = {}) {
  const kind = { usual: USUAL_SECONDS[type], ...(type === "trainnet" && { training: true }) };
  let now = { stage: null, ...kind }, last = 0, timer = null, waiting = null;
  const out = (info) => { last = Date.now(); if (!signal?.aborted) send?.(info); };
  const flush = () => { clearTimeout(timer); timer = null; if (waiting) { const info = waiting; waiting = null; out(info); } };
  return {
    /** A new stage begins. more: { round, rounds, passed, checks }, and in a training { step, steps, closeness, fight, examples }. */
    stage(stage, more = {}) { flush(); now = { ...kind, stage, ...more }; out(now); },
    /** The answer so far. The thinking is only counted. At most a few times a second. */
    text({ text, reasoning }) {
      if (!send) return;
      const code = /```[a-z]*[ \t]*\r?\n([\s\S]*)$/i.exec(text)?.[1] ?? text, lines = code.split("\n");
      waiting = text ? { ...now, lines: lines.length, code: lines.filter((line) => line.trim()).slice(-TAIL_LINES).map((line) => line.slice(0, TAIL_WIDTH)).join("\n") }
        : { ...now, thinking: reasoning.split(/\s+/).length - 1 };
      const left = last + EVERY_MS - Date.now();
      if (left <= 0) flush(); else timer ??= setTimeout(flush, left);
    },
    /** A picture from a playtest, as a data: URL. */
    picture(label, src) { if (src) out({ ...now, picture: src, label }); },
    /** Nothing more follows. */
    end() { clearTimeout(timer); timer = waiting = null; },
  };
}
