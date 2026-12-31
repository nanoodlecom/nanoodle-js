import { clipSpec, TAKES } from "./catalog.mjs";
import { FRAMES, generate } from "./generate.mjs";
import { readRig } from "./rig.mjs";
import { retarget } from "./retarget.mjs";

/** One GLB carries the whole library, including any earlier animation clips. */
function* assemble(file, { names, take: selection, speed, picks }, signal) {
  const rig = readRig(file),
    { g, append } = file;
  const previous = g.animations ?? [],
    used = new Set(previous.map((a, i) => a.name || "clip" + (i + 1)));
  const clips = [];
  // Take 0 requests the complete set. Keep the first performance first so
  // a player using the bare clip name always gets the same result.
  for (const defaultTake of selection === 0 ? TAKES : [selection])
    for (const label of names) {
      signal?.throwIfAborted();
      const take = picks?.[label] ?? defaultTake;
      const { loop, seconds } = clipSpec(label);
      const motion = retarget(generate(label, take), rig, label, loop);
      const times = Float32Array.from({ length: FRAMES }, (_, i) => ((i / (FRAMES - 1)) * seconds) / speed);
      const duration = times.at(-1),
        input = append(times, "SCALAR", { min: [0], max: [duration] });
      const channels = [],
        samplers = [];
      const track = (i, path, values) => {
        if (!values.every(Number.isFinite)) throw new Error("Invalid joint motion.");
        const output = append(values, path === "rotation" ? "VEC4" : "VEC3");
        channels.push({ sampler: samplers.length, target: { node: rig.ids[i], path } });
        samplers.push({ input, output, interpolation: "LINEAR" });
      };
      track(0, "translation", motion.positions);
      motion.rotations.forEach((values, i) => track(i, "rotation", values));
      let name = label;
      for (let n = 2; used.has(name); n++) name = label + " " + n;
      used.add(name);
      const extras = { loop, nanoodleMoveset: 1, take };
      // Stride is estimated from contact. Keep roughly the precision of
      // the pose tracks and ignore engine-specific rounding in the solver.
      if (motion.stride) extras.travel = [motion.stride[0], 0, motion.stride[2]].map((x) => +x.toPrecision(8));
      clips.push({ name, channels, samplers, extras });
      yield clips.length;
    }
  g.animations = [...clips, ...previous];
  if (g.asset.extras?.nanoodle) delete g.asset.extras.nanoodle;
  const armFit = rig.bounds.body.length > 0 && rig.bounds.arms.every((arm) => arm.length > 0);
  return { bytes: file.finish(), names: clips.map((c) => c.name), armFit };
}

/** The CLI tools and offline audits can consume the same sequence synchronously. */
export function addMoves(file, options, signal) {
  const steps = assemble(file, options, signal);
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/** Yield to Stop, paint and other tasks between clips. Keep the same order and
 * precision as the synchronous exporter. A cancellation never opens a preview. */
export async function addMovesAsync(file, options, signal, progress) {
  const count = options.names.length * (options.take === 0 ? TAKES.length : 1);
  const steps = assemble(file, options, signal);
  let resume = 0,
    update = 0;
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    if (next.value === count) continue;
    const now = performance.now();
    if (now < resume) continue;
    if (now >= update) {
      progress?.(next.value, count);
      update = now + 200;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    resume = performance.now() + 32;
  }
}
