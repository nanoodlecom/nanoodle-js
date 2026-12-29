/**
 * Sent to the isolated 3D page as source. Patchling's edit enters as JSON data only.
 * All targets address the original node indices, even for unnamed parts or duplicate names.
 */
export function animationKit(kit) {
  // glTF forbids animation channels on a matrix. Convert only the nodes the
  // edit targets, and only when their rest transform has an exact TRS form.
  function transform(matrix) {
    const axes = [0, 4, 8].map((start) => matrix.slice(start, start + 3));
    const s = axes.map((axis) => Math.hypot(...axis));
    if (!s.every((length) => length > 0 && Number.isFinite(length))) return null;
    const r = axes.map((axis, i) => axis.map((x) => x / s[i]));
    const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
    if (r.some((a, i) => Math.abs(dot(a, r[(i + 1) % 3])) > .00001)) return null;
    // A reflection belongs in the scale, not the quaternion.
    const [x, y, z] = r;
    if (dot(x, [y[1]*z[2] - y[2]*z[1], y[2]*z[0] - y[0]*z[2], y[0]*z[1] - y[1]*z[0]]) < 0) {
      s[0] *= -1;
      r[0] = x.map((v) => -v);
    }
    const diag = r.map((axis, i) => axis[i]), trace = diag[0] + diag[1] + diag[2];
    const i = diag.indexOf(Math.max(...diag)), j = (i + 1) % 3, k = (i + 2) % 3;
    const q = [];
    if (trace > 0) {
      q[3] = Math.sqrt(1 + trace) / 2;
      for (const a of [0, 1, 2]) q[a] = (r[(a + 1) % 3][(a + 2) % 3] - r[(a + 2) % 3][(a + 1) % 3]) / (4 * q[3]);
    } else {
      q[i] = Math.sqrt(1 + diag[i] - diag[j] - diag[k]) / 2;
      q[j] = (r[i][j] + r[j][i]) / (4 * q[i]);
      q[k] = (r[i][k] + r[k][i]) / (4 * q[i]);
      q[3] = (r[j][k] - r[k][j]) / (4 * q[i]);
    }
    const length = Math.hypot(...q);
    return { t: matrix.slice(12, 15), r: q.map((v) => v / length), s };
  }

  function targets(m) {
    const joints = new Set(m.skins.flatMap((skin) => skin.joints)), world = kit.pose(m);
    const useful = new Set();
    for (const i of [...m.order].reverse()) {
      const n = m.nodes[i];
      if (joints.has(i) || (n.mesh != null && n.skin == null)) useful.add(i);
      if (useful.has(i) && n.parent >= 0) useful.add(n.parent);
    }
    const ids = m.order.filter((i) => useful.has(i) && m.nodes[i].skin == null && (!m.nodes[i].matrix || transform(m.nodes[i].matrix)));
    // Prefer joints and named controls over decorative meshes in a large scene.
    const rank = (i) => joints.has(i) ? 0 : m.nodes[i].name ? 1 : 2;
    return ids.sort((a, b) => rank(a) - rank(b)).slice(0, 256).map((i) => {
      const n = m.nodes[i], w = world[i], short = (v) => +v.toPrecision(4);
      // A bone's local X axis may point straight up. Include the axes in the prompt
      // whenever they differ from world XYZ, including inherited rotation and scale.
      const basis = [0, 4, 8].map((start) => w.slice(start, start + 3).map(short));
      const rotated = basis.some((axis, p) => axis.some((v, q) => Math.abs(v - +(p === q)) > .001));
      return { id: "n" + i, name: String(n.name).slice(0, 64), kind: joints.has(i) ? "joint" : n.mesh != null ? "mesh" : "group",
        parent: n.parent < 0 ? "whole" : "n" + n.parent, pivot: w.slice(12, 15).map(short), ...(rotated && { basis }) };
    });
  }

  // Shape-preserving cubic interpolation with the same slope on both sides of a loop.
  // Keep angles unwrapped: 0 → 360 is a full revolution, not a stationary pose.
  function curve(path, keys, loop, samples) {
    const times = keys.map(([t]) => t), values = keys.map(([, v]) => v);
    const first = values[0], last = values.at(-1);
    if (loop) {
      const end = first.map((v, i) => v + (path === "turn" ? 360 * Math.round((last[i] - v) / 360) : 0));
      if (times.at(-1) === 1 && last.some((v, i) => Math.abs(v - end[i]) > 1e-6)) {
        // The model used the whole timeline for a one-way move. Reserve a return beat.
        for (let i = 1; i < times.length; i++) times[i] *= .8;
      }
      if (times.at(-1) < 1) { times.push(1); values.push(end); }
      else values[values.length - 1] = end;
    }
    // Keep short accents between the regular frames. Subdivide fast turns before
    // converting them to quaternions, which otherwise take the shortest arc.
    for (let i = 0; i < times.length; i++) {
      samples.add(times[i]);
      if (!i || path !== "turn") continue;
      const steps = Math.ceil(Math.hypot(...values[i].map((v, j) => v - values[i - 1][j])) / 60);
      if (steps > 256) throw new Error("Use fewer revolutions between two keys.");
      for (let k = 1; k < steps; k++) samples.add(times[i - 1] + (times[i] - times[i - 1]) * k / steps);
    }
    const slopes = times.slice(1).map((t, i) => values[i].map((v, j) => (values[i + 1][j] - v) / (t - times[i])));
    const rates = values.map((v, i) => v.map((_, j) => {
      const a = (slopes[i - 1] ?? (loop && slopes.at(-1)))?.[j];
      const b = (slopes[i] ?? (loop && slopes[0]))?.[j];
      return a * b > 0 ? 2 * a * b / (a + b) : 0;
    }));
    return (time) => {
      if (time >= times.at(-1)) return values.at(-1);
      let i = 0;
      while (times[i + 1] <= time) i++;
      const span = times[i + 1] - times[i], t = (time - times[i]) / span, u = 1 - t;
      return values[i].map((v, j) => v * u * u * (1 + 2 * t) + values[i + 1][j] * t * t * (1 + 2 * u)
        + span * t * u * (u * rates[i][j] - t * rates[i + 1][j]));
    };
  }

  function add(m, { clip, duration, loop, move }) {
    const tracks = {}, samples = new Set();
    const nodes = m.nodes.slice(), source = m.json.nodes.slice();
    for (const [id, paths] of Object.entries(move)) {
      const index = Number(id.slice(1)), fixed = source[index]?.matrix;
      if (fixed) {
        const { t, r, s } = transform(fixed);
        nodes[index] = { ...nodes[index], matrix: undefined, t, r, s };
        source[index] = { ...source[index], translation: t, rotation: r, scale: s };
        delete source[index].matrix;
      }
      const read = Object.entries(paths).map(([path, keys]) => [path, curve(path, keys, loop, samples)]);
      if (samples.size > 1024) throw new Error("Simplify the motion to at most 1024 distinct key times.");
      tracks[id] = (time) => Object.fromEntries(read.map(([path, at]) => [path, at(time)]));
    }
    const base = { ...m, nodes, json: { ...m.json, nodes: source } };
    const { bytes, missing } = kit.write(null, { base, motionOnly: true, clips: { [clip]: { seconds: duration, loop, move: tracks, samples } } });
    if (missing.length) throw new Error("Unknown moving parts: " + missing.join(", "));
    return bytes;
  }

  // Check the actual exported, reloaded poses. A rotating joint with no weight
  // or a channel on an empty group must not count as an animation.
  function movement(m) {
    const { name, seconds, loop, peaks } = m.clips[0];
    const poseAt = (t) => kit.pose(m, { clip: name, time: t * seconds, loop: false });
    const start = poseAt(0), size = Math.max(...m.size);
    const times = new Set([.1, .25, .375, .5, .625, .75, .9, 1, ...peaks]);
    // A blink or a fingertip can move just a few vertices between samples.
    // Before asking for a paid correction, check all vertices. Stream the
    // full scan so large meshes need no second copy of their positions.
    for (const samples of [96, Infinity]) {
      const reference = samples === Infinity ? null : Array.from(kit.points(m, start, samples));
      let peak = 0, pose = 0;
      for (const t of times) {
        const rest = reference?.values() ?? kit.points(m, start);
        let distance = 0;
        for (const [x, y, z] of kit.points(m, poseAt(t), samples)) {
          const [a, b, c] = rest.next().value;
          distance = Math.max(distance, Math.hypot(x - a, y - b, z - c) / size);
        }
        if (!Number.isFinite(distance)) throw new Error("The animation produced an invalid pose.");
        if (loop && t === 1 && distance > .0001) throw new Error("The final pose must meet the first pose.");
        if (distance > peak) { peak = distance; pose = t; }
      }
      if (peak >= .0001) return pose;
      if (m.parts.every((p) => p.pos.length / 3 <= samples)) break;
    }
    throw new Error("No surface moved. Move a joint that carries the mesh, or use whole.");
  }

  // Keep the first pose, the strongest gesture and, for one-shots, the
  // exact end. Even a motion between the regular tiles should be visible.
  function sheetTimes(loop, peak) {
    const steps = loop ? 6 : 5;
    const times = Array.from({ length: 6 }, (_, i) => i / steps);
    if (peak > 0 && peak < 1) times[Math.max(1, Math.min(steps - 1, Math.round(peak * steps)))] = peak;
    return times;
  }
  return { targets, add, movement, sheetTimes };
}
