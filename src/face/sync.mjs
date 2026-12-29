import { invalid } from "./file.mjs";
import { LABELS, MOUTHS, MOODS } from "./fit.mjs";

/** An allowlist is important here. The contents of a mesh, its node and clip
 * names, saved code, voice, timings and numeric poses never enter Game chat. */
export function faceInterface(rig) {
  if (
    rig?.version !== 1 ||
    !Array.isArray(rig.bindings) ||
    rig.bindings.length > 128 ||
    !["+Z", "-Z", "+X", "-X"].includes(rig.front)
  )
    invalid("Invalid Face Rig interface.");
  const keys = new Set(rig.bindings.flatMap((row) => (Array.isArray(row?.[1]) ? row[1] : [])));
  const controls = LABELS.filter((k) => keys.has(k));
  const gestures = [...MOUTHS, ...MOODS].filter((k) => Object.hasOwn(rig.poses ?? {}, k));
  const line =
    typeof rig.clip === "string" &&
    /^Speech(?: [1-9]\d{0,3})?$/.test(rig.clip) &&
    Number.isFinite(rig.seconds) &&
    rig.seconds > 0 &&
    rig.seconds <= 60;
  return {
    version: 1,
    front: rig.front,
    controls,
    gestures,
    ...(line && { clip: rig.clip, seconds: +rig.seconds.toFixed(5) }),
  };
}

export function moments(cues, count = 8) {
  const choices = cues.filter((row) => row.value !== "rest").sort((a, b) => b.end - b.start - (a.end - a.start));
  const selected = [],
    seen = new Set();
  for (const unique of [true, false])
    for (const row of choices) {
      if (selected.length >= count) break;
      if (selected.includes(row) || (unique && seen.has(row.value))) continue;
      selected.push(row);
      seen.add(row.value);
    }
  return selected.sort((a, b) => a.start - b.start).map((c) => ({ value: c.value, time: (c.start + c.end) / 2 }));
}

// glTF weights are SCALAR in frame-major order. Share samplers when several
// nodes have the same channel layout and neutral values, e.g. the two lids.
export function bakeSpeech(file, rig, { performance, poses, frame }, signal) {
  const { duration, mouthCues, expressions } = performance;
  const times = new Set([0, Math.fround(duration)]);
  for (let i = 1; i < duration * 50; i++) times.add(Math.fround(i / 50));
  for (const c of [...mouthCues, ...expressions]) {
    times.add(Math.fround((c.start + c.end) / 2));
    // Preserve the onset of a short seal between regular samples.
    if (c.value === "mbp") times.add(Math.fround(c.start));
  }
  const clock = Float32Array.from(times).sort(),
    input = file.append(clock);
  const values = Array.from(clock, (t, i) => frame(i === clock.length - 1 ? duration : t));
  const { g } = file,
    clips = (g.animations ??= []);
  const labels = new Set(clips.map((c) => c.name));
  let name = "Speech";
  for (let i = 2; labels.has(name); i++) name = "Speech " + i;
  const samplers = [],
    channels = [],
    cache = new Map();
  for (const [node, keys] of rig.bindings) {
    signal?.throwIfAborted();
    if (!keys.some(Boolean)) continue;
    const item = file.nodes.get(node);
    const rest = item.node.weights ?? item.mesh.weights ?? keys.map(() => 0);
    const id = JSON.stringify([keys, rest]);
    if (!cache.has(id)) {
      const samples = new Float32Array(values.length * keys.length);
      for (let i = 0, k = 0; i < values.length; i++) {
        for (let j = 0; j < keys.length; j++) {
          const key = keys[j];
          samples[k++] = key == null ? rest[j] : (values[i][key] ?? 0);
        }
      }
      cache.set(id, samplers.push({ input, output: file.append(samples), interpolation: "LINEAR" }) - 1);
    }
    channels.push({ target: { node, path: "weights" }, sampler: cache.get(id) });
  }
  const peaks = moments(mouthCues).map(({ time }) => time / duration);
  clips.push({ name, samplers, channels, extras: { nanoodleFace: true, loop: false, nanoodlePoses: peaks } });
  Object.assign(rig, { poses, clip: name, seconds: duration });
  return { bytes: file.finish(), rig };
}
