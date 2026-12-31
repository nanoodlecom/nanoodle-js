import { faceTrack } from "./track.mjs";
/** A performance is a function of the voice clock. It can be paused, sought,
 * scrubbed or sampled at a new frame rate without accumulating drift. */
import { cueList } from "./settings.mjs";
import { recognize } from "./acoustic.mjs";
import { openingEnvelope } from "./opening.mjs";
import { CAPTURE_JAW, contextualGesture, generate, retarget } from "./generate.mjs";
import { invalid } from "./file.mjs";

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
  const frame = faceTrack(performance, rows, settings, poses, gestures, envelope, rig.profile === "capture" ? CAPTURE_JAW : 1);
  return { performance, poses, frame };
}
