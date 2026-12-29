/** A performance is a function of the voice clock. It can be paused, sought,
 * scrubbed or sampled at a new frame rate without accumulating drift. */
import { cueList } from "./settings.mjs";
import { recognize } from "./acoustic.mjs";
import { openingEnvelope } from "./opening.mjs";
import { CAPTURE_JAW, contextualGesture, generate, retarget } from "./generate.mjs";
import { invalid } from "./file.mjs";

const sat = (x) => Math.max(0, Math.min(1, x));
function ease(t, a, b) {
  const v = sat((t - a) / (b - a));
  return v * v * (3 - 2 * v);
}

// Fill gaps, combine identical neighbours and suppress very short acoustic
// decisions. Keep contact sounds. Never discard a user's short cue.
function continuous(list, duration, automatic) {
  const cues = [];
  function add(start, end, value) {
    if (end <= start) return;
    const last = cues.at(-1);
    if (last?.value === value) last.end = end;
    else cues.push({ start, end, value });
  }
  const ms = (x) => Math.round(x * 1e6) / 1e6;
  for (const [i, c] of list.entries()) {
    const start = ms(c.start),
      end = ms(c.end),
      before = cues.at(-1)?.end || 0;
    if (start > before) add(before, start, "rest");
    let v = c.value;
    if (automatic && end - start < 0.035 - 1e-8 && !["mbp", "fv"].includes(v)) {
      const prev = cues.at(-1),
        next = list[i + 1];
      v = !prev || !next ? "rest" : prev.end - prev.start > next.end - next.start ? prev.value : next.value;
    }
    add(start, end, v);
  }
  add(cues.at(-1)?.end ?? 0, duration, "rest");
  if (cues.length) cues.at(-1).end = duration;
  return cues;
}

function rms(samples, start = 0, end = samples.length) {
  let power = 0;
  for (let i = start; i < end; i++) power += samples[i] * samples[i];
  return end > start ? Math.sqrt(power / (end - start)) : 0;
}

// The first take follows the line. Other takes are fixed, reproducible poses.
// A silent timing track is useful when blocking a scene before recording.
function articulations(rig, rows, gestures, poses, samples, level) {
  return rows.map(({ start, end, value }, i) => {
    let g = gestures[value],
      pose = poses[value];
    if (level >= 0.0001 && g) {
      const energy = rms(samples, Math.round(start * 16000), Math.round(end * 16000)) / level;
      const actual = contextualGesture(value, end - start, energy, rows[i + 1]?.value);
      if (actual) {
        g = actual;
        pose = retarget(rig, { ...gestures, [value]: actual }, [value])[value];
      }
    }
    return { start, end, value, g, pose };
  });
}

function mouthTrack(rows, strength, duration, envelope, jawRange) {
  const edges = [];
  for (let i = 0; i <= rows.length; i++) {
    const a = rows[i - 1],
      b = rows[i],
      start = b?.start ?? duration;
    const attack = b?.g?.attack ?? 0.35,
      release = a?.g?.release ?? 0.4;
    // Anticipate the next articulation. Cap both shoulders by the available
    // time. M/B/P reaches contact by onset, and holds through its centre.
    const pre = a
      ? Math.min(
          (a.end - a.start) * (a.value === "mbp" ? 0.21 : 0.48),
          a.value === "mbp" ? 0.022 : 0.041 + 0.065 * attack,
        )
      : 0;
    const post = b && b.value !== "mbp" ? Math.min((b.end - b.start) * 0.3, 0.014 + 0.042 * release) : 0;
    edges.push({ a: start - pre, b: start + post, row: b });
  }
  return (t, out) => {
    let lo = 0,
      hi = edges.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (edges[mid].a <= t) lo = mid + 1;
      else hi = mid;
    }
    const i = Math.max(0, lo - 1),
      e = edges[i],
      blend = t >= e.b ? 1 : ease(t, e.a, e.b);
    const opening = envelope?.(t);
    const apply = (row, gain) => {
      if (!row?.pose || !gain) return;
      for (const [k, v] of Object.entries(row.pose)) {
        let motion = v;
        if (opening != null && k === "jawOpen" && v && row.value !== "mbp") {
          // Blend a continuous opening with the generated gesture. Keep a
          // small jaw for teeth-on-lip F/V and respect the rig's jaw range.
          const target = sat(opening - 0.05 - 0.19 * (row.g.upperLipRaise || 0));
          const mix = row.value === "fv" ? 0.15 : 0.65;
          motion = v + mix * (jawRange * target - v);
        }
        const value = row.value === "mbp" ? motion : sat(motion * strength);
        out[k] = (out[k] || 0) + gain * value;
      }
    };
    apply(edges[i - 1]?.row, 1 - blend);
    apply(e.row, blend);
  };
}

function expressionTrack(performance, settings, gestures, poses) {
  const { duration, expressions, mouthCues } = performance,
    eyes = [];
  if (settings.blink && poses.blink) {
    for (let at = 1.27; at < duration - 0.16; at += 3.05) {
      const gap = mouthCues.find((c) => c.value === "rest" && c.end - c.start > 0.135 && Math.abs(c.start - at) < 0.51);
      const t = gap ? gap.start + 0.5 * (gap.end - gap.start) : at;
      if (
        t < 0.2 ||
        t > duration - 0.15 ||
        expressions.some((e) => ["wink", "blink"].includes(e.value) && t >= e.start - 0.35 && t <= e.end + 0.35)
      )
        continue;
      eyes.push({ start: t - 0.078, end: t + 0.128, value: "blink" });
    }
  }
  return (t, out) => {
    const mix = (name, amount) => {
      if (!amount || !poses[name]) return;
      for (const [k, v] of Object.entries(poses[name])) {
        const base = out[k] || 0;
        out[k] = base + (v - base) * amount;
      }
    };
    mix(settings.expression, 0.72);
    for (const { start, end, value } of [...expressions, ...eyes]) {
      if (t <= start || t >= end || !poses[value]) continue;
      const { attack, release } = gestures[value],
        length = end - start;
      const closing = value === "blink" || value === "wink";
      const a = Math.min(length * 0.39, closing ? 0.043 + 0.093 * attack : 0.09 + 0.22 * attack);
      const b = Math.min(length * 0.52, closing ? 0.066 + 0.13 * release : 0.1 + 0.26 * release);
      mix(value, Math.min(ease(t, start, start + a), 1 - ease(t, end - b, end)));
    }
  };
}

export function performanceOf(rig, samples, settings, signal, estimate = openingEnvelope) {
  if (!samples || samples.length < 800 || samples.length > 960000) invalid("Use 0.05 to 60 seconds of speech at 16 kHz.");
  signal?.throwIfAborted();
  const duration = samples.length / 16000,
    override = settings.cues;
  const cues = override ? cueList(override, duration) : recognize(samples, signal, settings.dialogue);
  const mouthCues = continuous(cues.mouthCues, duration, !override);
  const performance = { duration, mouthCues, expressions: cues.expressions ?? [] };
  const gestures = generate(settings.take),
    poses = retarget(rig, gestures);
  const level = settings.take === 1 ? rms(samples) : 0;
  const rows = articulations(rig, mouthCues, gestures, poses, samples, level);
  const envelope = level ? estimate(rows, samples, level, signal) : null;
  const mouth = mouthTrack(rows, settings.strength, duration, envelope, rig.profile === "capture" ? CAPTURE_JAW : 1);
  const expression = expressionTrack(performance, settings, gestures, poses);
  const frame = (t) => {
    if (!Number.isFinite(t) || t <= 0 || t >= duration) return {};
    const out = {};
    mouth(t, out);
    expression(t, out);
    const fade = Math.min(ease(t, 0, 0.022), 1 - ease(t, duration - 0.022, duration));
    for (const k of Object.keys(out)) out[k] = sat(out[k] * fade);
    return out;
  };
  return { performance, poses, frame };
}
