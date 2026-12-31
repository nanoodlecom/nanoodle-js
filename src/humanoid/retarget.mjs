/** Retarget the generated bone directions rather than copying joint positions.
 * The character keeps its proportions, scale and stance. All quaternions xyzw. */
import { bootRise, PARENTS } from "./fit.mjs";
import { FRAMES } from "./generate.mjs";

import { add, cross, dot, id, inv, mix, mul, rotate, scale, sub, unit } from "./rotation.mjs";
import { clearArms } from "./arms.mjs";

// Shortest swing from a known rest vector to a world direction. Choose an
// explicit orthogonal axis at a half-turn instead of normalizing zero.
function swing(a, b) {
  const x = unit(a),
    y = unit(b),
    w = 1 + dot(x, y);
  if (w < 1e-6) return [...unit(cross(x, Math.abs(x[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0])), 0];
  return unit([...cross(x, y), w]);
}

function frame(x, y) {
  const q = swing([1, 0, 0], x),
    up = cross(cross(x, y), x);
  return mul(swing(rotate(q, [0, 1, 0]), up), q);
}

// The line from hip to ankle and the two original lengths define a circle
// of possible knees. Keep the bend in the plane of the generated knee.
function solveLeg(hip, knee, ankle, forward, upper, lower) {
  const d = sub(ankle, hip),
    axis = unit(d);
  const length = Math.max(Math.hypot(...d), 1e-6);
  const along = (upper * upper - lower * lower + length * length) / (2 * length);
  const radius = Math.sqrt(Math.max(0, upper * upper - along * along));
  const reject = (a) => sub(a, scale(axis, dot(a, axis)));
  const bend = reject(sub(knee, hip)),
    pole = reject(forward);
  // The previous plane is ill-conditioned for a nearly straight leg.
  const guide = Math.max(0.001, 0.11 * upper - dot(bend, pole));
  const outward = add(bend, scale(pole, guide));
  const across = Math.hypot(...outward) > 1e-6 ? unit(outward) : unit(reject([0, 1, 0]));
  return add(hip, add(scale(axis, along), scale(across, radius)));
}

// A flat shoe rolls over its heel or toe. Keep the same support point on
// both sides of a frame interval when measuring motion relative to ground.
function sole(points, orientation) {
  const normal = rotate(inv(orientation), [0, 1, 0]);
  const base = Math.min(...points.map((p) => dot(p, normal)));
  let mass = 0,
    anchor = [0, 0, 0];
  for (const p of points) {
    const w = Math.exp(-330 * (dot(p, normal) - base));
    anchor = add(anchor, scale(p, w));
    mass += w;
  }
  return { base, anchor: scale(anchor, 1 / mass) };
}

// Smooth on [0,1] with zero slope at both ends. A foot can take over
// support without an abrupt change in the character's ground speed.
const smooth = (x) => x * x * (3 - 2 * x);

function pose(input, t, rig, walking, spread) {
  const { offsets } = rig;
  const v = (i) => Array.from(input.subarray((t * 18 + i) * 3, (t * 18 + i) * 3 + 3));
  const leg = Math.hypot(...offsets[9]) + Math.hypot(...offsets[10]);
  const [left, right, plant] = v(17);
  const balance = Math.tanh(6 * plant + 8 * (right - left));
  const support = 0.5 + 0.5 * balance;
  const pelvis = frame(v(0), v(1)),
    chest = frame(v(2), v(3));
  const head = mix(id, frame(v(4), v(5)), 0.71);
  const q = [mix(id, pelvis, 0.8), mix(pelvis, chest, 0.52), chest, mix(chest, head, 0.55), head];
  const world = [rig.pivots[0]],
    feet = [];
  const place = (i) => add(world[PARENTS[i]], rotate(q[PARENTS[i]], offsets[i]));
  for (let i = 1; i < 5; i++) world[i] = place(i);
  const aim = (i, dir) => {
    world[i] = place(i);
    const parent = q[PARENTS[i]],
      bone = offsets[i + 1];
    q[i] = mul(swing(rotate(parent, bone), dir), parent);
  };
  for (let k = 0; k < 2; k++) {
    const i = 5 + 7 * k,
      a = 6 + 5 * k,
      sign = k ? -1 : 1;
    const arm = unit(v(a)),
      forearm = unit(v(a + 1));
    // A wide torso needs more clearance than a human when the hand passes
    // the waist. Avoid pinning a rising or crossing arm to the outside.
    const reach = Math.abs(rig.pivots[i][0]);
    arm[0] += sign * Math.min(0.23, reach * 0.94) * Math.max(0, -arm[1]);
    arm[0] += sign * spread;
    forearm[0] += sign * spread * 0.5;
    aim(i, arm);
    aim(i + 1, forearm);
    world[i + 2] = place(i + 2);
    q[i + 2] = q[i + 1];

    const thigh = unit(v(a + 2)),
      shin = unit(v(a + 3));
    const stance = Math.min(0.17, Math.abs(rig.pivots[i + 5][0]) * 1.1);
    thigh[0] += sign * stance * Math.max(0, -thigh[1]);
    shin[0] += sign * stance * 0.55 * Math.max(0, -shin[1]);
    aim(i + 3, thigh);
    aim(i + 4, shin);
    const foot = i + 5,
      shoe = unit(v(a + 4));
    world[foot] = place(foot);
    // Long boots touch down too early when given a human ankle pitch.
    // Scale the pitch by the ratio of foot length to leg length on this rig.
    const points = rig.soles[k];
    const toe = Math.max(0.001, ...points.map((p) => p[2]));
    const gain = Math.max(0.34, Math.min(1, (0.18 * leg) / toe));
    // A single 3D swing stays continuous when a running foot points
    // vertically down. Its projection on the floor has no yaw there.
    q[foot] = mix(id, swing([0, -0.305, 0.952], shoe), gain);
    q[foot + 1] = q[foot];
    const { base, anchor } = sole(points, q[foot]);
    const upper = Math.hypot(...offsets[foot - 1]),
      lower = Math.hypot(...offsets[foot]);
    let inside = -Infinity,
      heel = Infinity,
      tip = -Infinity;
    for (const p of points) {
      const [x, , z] = rotate(q[foot], p);
      inside = Math.max(inside, -sign * x);
      heel = Math.min(heel, z);
      tip = Math.max(tip, z);
    }
    inside += 0.05 * bootRise(rig.pivots, foot);
    const delta = sign * (left - right);
    // Low human steps can drag a character's boot. When the other foot
    // carries the weight, lift this sole by up to 4.5% of leg length.
    // Running and airborne actions keep their generated heights.
    const swingLift = walking ? 0.045 * smooth(Math.max(0, -sign * balance)) : 0;
    const lift = leg * (Math.max(0, delta - 0.004) + swingLift);
    feet.push({ foot, heel, tip, anchor, base, upper, lower, inside, lift, y: world[foot][1] + base, orientation: q[foot] });
  }

  // The GAN predicts support at human scale. Bring the actual soles to
  // those clearances without stretching a limb to reach through the floor.
  // A heel can hit the other toe even with the ankles far apart along Z.
  // Use the rotated heel and toe limits. Keep the full side clearance
  // while they overlap in depth, then fade as one foot moves away or up.
  // Distances use body height except left and right, which use leg length.
  const overlap = feet[0].inside + feet[1].inside + 0.014 - (world[10][0] - world[17][0]);
  const depth = world[10][2] - world[17][2];
  const space = Math.max(0, depth + feet[0].heel - feet[1].tip, -depth + feet[1].heel - feet[0].tip);
  const near = (x, full, zero) => 1 - smooth(Math.max(0, Math.min(1, (Math.abs(x) - full) / (zero - full))));
  // Round the onset of contact, so moving in and out of this band
  // changes the ankle velocity continuously. Leave room for deformation
  // between the sampled sole points and the upper edge of a wide boot.
  const band = 0.024;
  const clearance = overlap >= band ? overlap : Math.max(0, overlap + band) ** 2 / (4 * band);
  const push = Math.min(0.3, clearance) * near(space, 0.04, 0.18) * near(left - right, 0.18, 0.47);
  // Give the swinging foot more of the adjustment. The stance foot can
  // still move a little so the nearer knee need not take the entire load.
  const transfer = 0.29 * Math.tanh(3.3 * plant + 5 * (right - left));
  world[10][0] += push * (0.5 - transfer);
  world[17][0] -= push * (0.5 + transfer);
  for (const f of feet) {
    const { foot, upper, lower, base } = f;
    const d = sub(world[foot], world[foot - 2]);
    const reach = Math.sqrt(Math.max(0, (upper + lower) ** 2 - d[0] ** 2 - d[2] ** 2));
    f.lowest = world[foot - 2][1] - reach + base;
  }
  const wanted = feet.map((f) => f.y - f.lift);
  // A hard maximum would snap the knee straight at the instant a sole
  // reaches the ground. Round the limit a little in units of leg length.
  const limits = [support * wanted[0] + (1 - support) * wanted[1], ...feet.map((f) => f.lowest - f.lift)];
  const peak = Math.max(...limits),
    radius = 0.014 * leg;
  const floor = peak + radius * Math.log(limits.reduce((sum, v) => sum + Math.exp((v - peak) / radius), 0));
  for (const f of feet) {
    const { foot, upper, lower } = f;
    const hip = world[foot - 2],
      target = world[foot].slice();
    // High kicks need their range. Correction is for the planted foot.
    const correction = Math.min(1, Math.max(0, 1.45 - (2 * f.lift) / leg));
    target[1] += correction * (floor + f.lift - f.y);
    const dir = sub(target, hip),
      reach = Math.hypot(...dir);
    if (reach > upper + lower || reach < Math.abs(upper - lower) + 0.0001) {
      const dist = Math.max(Math.abs(upper - lower) + 0.0001, Math.min(upper + lower, reach));
      target.splice(0, 3, ...add(hip, scale(unit(dir), dist)));
    }
    const forward = rotate(pelvis, [foot === 10 ? 0.16 : -0.16, 0, 1]);
    const knee = solveLeg(hip, world[foot - 1], target, forward, upper, lower);
    aim(foot - 2, sub(knee, hip));
    aim(foot - 1, sub(target, knee));
    f.ankle = world[foot] = place(foot);
    f.y = f.ankle[1] + f.base;
  }
  const sway = scale(v(16), leg);
  const rotation = q.map((r, i) => unit(i ? mul(inv(q[PARENTS[i]]), r) : r));
  return { world, q, rotation, feet, floor: Math.min(feet[0].y, feet[1].y), sway, support };
}

// Infer ground speed from the supporting foot. Game owns travel. Bake
// only side-to-side and fore-aft corrections into the repeating cycle.
function travel(poses) {
  const delta = [],
    n = poses.length - 1;
  for (let i = 1; i <= n; i++) {
    const before = poses[i - 1],
      now = poses[i];
    // Favour the planted foot. Averaging in even a small amount of
    // fast swing motion makes the stance foot slide against the floor.
    const support = smooth((before.support + now.support) * 0.5);
    let d = [0, 0, 0];
    for (let k = 0; k < 2; k++) {
      const a = before.feet[k],
        b = now.feet[k];
      const anchor = scale(add(a.anchor, b.anchor), 0.5);
      const point = (p) => add(p.ankle, rotate(p.orientation, anchor));
      d = add(d, scale(sub(point(a), point(b)), k ? 1 - support : support));
    }
    delta.push(d);
  }
  const step = scale(delta.reduce(add), 1 / n),
    curve = [[0, 0, 0]];
  for (const d of delta) curve.push(add(curve.at(-1), sub(d, step)));
  const mid = scale(curve.reduce(add), 1 / (n + 1));
  return { curve: curve.map((v) => sub(v, mid)), stride: scale(step, n) };
}

// Denoise the quantized motion in direction space, before contact
// correction. Periodic padding keeps loops continuous at the seam.
function smoothMotion(input, loop, upperOnly) {
  return input.map((v, i) => {
    const channel = Math.floor((i % 54) / 3);
    if (upperOnly && ((channel > 7 && channel < 11) || channel > 12)) return v;
    const f = Math.floor(i / 54);
    const left = f ? i - 54 : loop ? i + 30 * 54 : i;
    const right = f < FRAMES - 1 ? i + 54 : loop ? i - 30 * 54 : i;
    return v + (upperOnly ? 0.2 : 0.21) * (input[left] + input[right] - 2 * v);
  });
}

// A long glove can turn a smooth elbow bend into a sharp wrist reversal.
// Measure the final pose after clearance, including the seam of a loop.
// Values over one flag a turn above 36 degrees in a key interval or
// a change in wrist displacement of more than 6% of standing height.
function armChange({ poses, positions }, rig, loop) {
  let turn = 0,
    cosine = 1;
  for (const j of [5, 12]) {
    let a, b, previous;
    for (let key = loop ? -1 : 0; key < FRAMES; key++) {
      const i = loop ? (key + FRAMES - 1) % (FRAMES - 1) : key;
      const { q, rotation, world } = poses[i];
      const upper = mul(q[2], rotation[j]);
      const lower = mul(upper, rotation[j + 1]);
      const c = add(world[j], add(rotate(upper, rig.offsets[j + 1]), rotate(lower, rig.offsets[j + 2])));
      if (previous)
        cosine = Math.min(cosine, Math.abs(dot(previous[j], rotation[j])), Math.abs(dot(previous[j + 1], rotation[j + 1])));
      let sum = 0;
      for (let k = 0; k < 3; k++) {
        c[k] += positions[3 * i + k] / rig.height;
        if (a) sum += (a[k] - 2 * b[k] + c[k]) ** 2;
      }
      turn = Math.max(turn, sum);
      previous = rotation;
      a = b;
      b = c;
    }
  }
  return Math.max(Math.sqrt(turn) / 0.06, Math.acos(cosine) / (Math.PI / 10));
}

// Long shins amplify the reversal at the top of a fast kick. Test
// the actual toe positions in the solved pose, in standing heights.
function toeChange({ poses, positions }, rig, loop) {
  let peak = 0;
  for (const foot of [10, 17]) {
    let a, b;
    for (let key = loop ? -1 : 0; key < FRAMES; key++) {
      const i = key === -1 ? FRAMES - 2 : key;
      const { world, q } = poses[i];
      const c = add(world[foot], rotate(q[foot], rig.offsets[foot + 1]));
      let sum = 0;
      for (let k = 0; k < 3; k++) {
        c[k] += positions[3 * i + k] / rig.height;
        if (a) sum += (a[k] - 2 * b[k] + c[k]) ** 2;
      }
      peak = Math.max(peak, sum);
      a = b;
      b = c;
    }
  }
  return Math.sqrt(peak) / 0.06;
}

export function retarget(input, rig, name, loop) {
  input = smoothMotion(input, loop, false);
  // Broad shoulders amplify fast turns out at the wrists. Ease the trunk
  // and arm directions again, leaving the gait and support signals alone.
  if (rig.bounds?.broad) input = smoothMotion(input, loop, true);
  let solved = solve(input, rig, name, loop);
  let peak = armChange(solved, rig, loop);
  // First ease the corrected rotations, then the motion that feeds
  // the contact solver. A wide glove can alternate between the front
  // and side of the same obstacle. If the turn persists, start both
  // upper arms a few degrees wider for this clip. Recheck clearance on
  // each attempt and keep only a change that lowers the largest spike.
  function retry(finish, spread) {
    const next = solve(input, rig, name, loop, finish, spread);
    const change = armChange(next, rig, loop);
    if (change < peak) {
      solved = next;
      peak = change;
    }
  }
  if (peak > 1) retry(0.62);
  for (let n = 0; peak > 1 && n < 2; n++) {
    input = smoothMotion(smoothMotion(input, loop, true), loop, true);
    retry();
  }
  if (peak > 1) retry(0.62, 0.1);
  // Smooth only if necessary. Resolve feet and arms again so that
  // the correction cannot discard the contact solution.
  let toe = toeChange(solved, rig, loop);
  for (let n = 0; toe > 1 && n < 5; n++) {
    input = smoothMotion(input, loop, false);
    const next = solve(input, rig, name, loop);
    const change = toeChange(next, rig, loop);
    if (change < toe && armChange(next, rig, loop) <= Math.max(1, peak)) {
      solved = next;
      toe = change;
    }
  }
  const { positions, rotations, stride } = solved;
  return { positions, rotations, stride };
}

function solve(input, rig, name, loop, finish, spread = 0) {
  const locomotion = loop && !["Idle", "Look"].includes(name);
  const walking = locomotion && name !== "Run";
  const poses = Array.from({ length: FRAMES }, (_, i) => pose(input, i, rig, walking, spread));
  clearArms(poses, rig, loop, finish);
  const ground = locomotion ? travel(poses) : null;
  const { height, pivots } = rig;
  const rotations = pivots.map(() => new Float32Array(4 * FRAMES));
  const positions = new Float32Array(3 * FRAMES);
  for (let i = 0; i < FRAMES; i++) {
    const { rotation, sway, floor } = poses[i];
    const drift = ground?.curve[i] ?? sway;
    const lift = name === "Jump" || name === "Run" ? Math.max(0, sway[1] - 0.004) : 0;
    const shift = [drift[0], lift - floor, drift[2]];
    positions.set(scale(add(pivots[0], shift), height), 3 * i);
    for (let j = 0; j < rotation.length; j++) {
      const q = rotation[j],
        track = rotations[j];
      track.set(i && dot(track.subarray(4 * i - 4, 4 * i), q) < 0 ? scale(q, -1) : q, 4 * i);
    }
  }
  if (loop) {
    positions.set(positions.subarray(0, 3), positions.length - 3);
    for (const r of rotations) r.set(r.subarray(0, 4), r.length - 4);
  }
  return { positions, rotations, poses, stride: ground ? scale(ground.stride, height) : null };
}
