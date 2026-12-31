import { add, inv, mix, mul, rotate, sub, unit } from "./rotation.mjs";

// Use one small rotation in character space for each arm segment. A
// contact at x moves along normal n by the dot product of this rotation
// and cross(x - pivot, n). Share the correction between shoulder and
// elbow according to those lever arms. Units are fractions of height.
function push(arm, ball, x, y, z, depth) {
  const a = arm.link,
    b = ball.link,
    d = arm.delta;
  const ax = a[1] * z - a[2] * y,
    ay = a[2] * x - a[0] * z,
    az = a[0] * y - a[1] * x;
  const bx = b[1] * z - b[2] * y,
    by = b[2] * x - b[0] * z,
    bz = b[0] * y - b[1] * x;
  const gain = Math.min(depth / (0.0016 + ax * ax + ay * ay + az * az + bx * bx + by * by + bz * bz), 7);
  d[0] += ax * gain;
  d[1] += ay * gain;
  d[2] += az * gain;
  d[3] += bx * gain;
  d[4] += by * gain;
  d[5] += bz * gain;
  arm.total += depth;
  arm.peak = Math.max(arm.peak, depth);
}
function touch(arm, ball, obstacle, other) {
  let x = ball.x - obstacle.x,
    y = ball.y - obstacle.y,
    z = ball.z - obstacle.z;
  let r = ball.r + obstacle.r + (other ? 0.02 : obstacle.knee ? 0.016 : obstacle.leg ? 0.012 : 0.0035);
  const d = x * x + y * y + z * z;
  if (d >= (r + 0.045) * (r + 0.045)) return;
  if (ball.vx !== undefined) {
    const dx = ball.vx - obstacle.vx,
      dy = ball.vy - obstacle.vy,
      dz = ball.vz - obstacle.vz;
    const step = dx * dx + dy * dy + dz * dz;
    // Protect a fast hand passing the cheek or an ear. Only a deep
    // contact gets extra clearance. Inflating the whole head can force
    // a sudden bend at the elbow when a raised hand turns back.
    if (obstacle.head && step > 0.05 ** 2 && d < r * r)
      r += Math.min(0.011, 0.5 * (Math.sqrt(step) - 0.05), Math.max(0, r - Math.sqrt(d) - 0.015));
    r = Math.min(r + 0.045, Math.sqrt(r * r + 0.34 * step));
  }
  if (d >= r * r) return;
  const depth = r - Math.sqrt(d),
    side = arm.side;
  // For deep contacts bias the exit toward the character's own side.
  // An arm crossing the centerline passes in front of the trunk.
  const bias = depth * (other ? 0.19 : obstacle.knee ? 0.98 : 0.32);
  x += bias * side[0];
  y += bias * side[1];
  z += bias * side[2];
  if (!other && x * side[0] + y * side[1] + z * side[2] < 0) {
    const f = arm.front;
    x += f[0] * 0.65 * depth;
    y += f[1] * 0.65 * depth;
    z += f[2] * 0.65 * depth;
  }
  const distance = Math.sqrt(x * x + y * y + z * z);
  if (distance < 1e-7) return;
  x /= distance;
  y /= distance;
  z /= distance;
  push(arm, ball, x, y, z, other ? 0.52 * depth : depth);
  if (other) push(other, obstacle, -x, -y, -z, 0.52 * depth);
}
// Rotate by the normalised quaternion [delta / 2, 1] without allocating
// another vector per contact point per iteration.
function turn(out, v, angle, k) {
  const x = angle[k],
    y = angle[k + 1],
    z = angle[k + 2],
    s = 2 / (4 + x * x + y * y + z * z);
  const a = y * v[2] - z * v[1],
    b = z * v[0] - x * v[2],
    c = x * v[1] - y * v[0];
  out[0] = v[0] + s * (2 * a + y * c - z * b);
  out[1] = v[1] + s * (2 * b + z * a - x * c);
  out[2] = v[2] + s * (2 * c + x * b - y * a);
}
function placeArm(arm, body) {
  arm.total = arm.peak = 0;
  arm.delta.fill(0);
  turn(arm.link, arm.upper, arm.angle, 0);
  for (const b of arm.balls) {
    turn(b.link, b.offset, arm.angle, 3);
    b.x = arm.origin[0] + arm.link[0] + b.link[0];
    b.y = arm.origin[1] + arm.link[1] + b.link[1];
    b.z = arm.origin[2] + arm.link[2] + b.link[2];
    for (const point of body) touch(arm, b, point, null);
    // A deep stagger may bring a hand down past the soles. The spheres
    // circumscribe the fingers, so allow their outermost rim to touch.
    const under = arm.floor + b.r - b.y - 0.01;
    if (under > 0) push(arm, b, 0, 1, 0, under);
  }
}
export function clearArms(poses, rig, loop, finish = 0.44) {
  if (!rig.bounds?.arms.some((a) => a.length)) return;
  const { arms, body } = rig.bounds;
  const n = loop ? poses.length - 1 : poses.length;
  const states = poses.slice(0, n).map(({ world, q, floor }) => {
    const obstacles = body.map(({ bone, c, r }) => {
      const [x, y, z] = add(world[bone], rotate(q[bone], c));
      return {
        x,
        y,
        z,
        r,
        head: bone === 4,
        leg: bone > 4,
        knee: bone > 4 && (bone === 9 || bone === 16 || c[1] < -0.54 * (rig.pivots[bone][1] - rig.pivots[bone + 1][1])),
      };
    });
    const pair = arms.map((shape, k) => {
      const i = 5 + 7 * k;
      return {
        i,
        floor,
        origin: world[i],
        upper: sub(world[i + 1], world[i]),
        link: [0, 0, 0],
        balls: shape.map(({ c, r }) => ({ c, r, offset: rotate(q[i + 1], c), link: [0, 0, 0], x: 0, y: 0, z: 0 })),
        side: rotate(q[2], [1 - 2 * k, 0, 0]),
        front: rotate(q[2], [0, 0, 1]),
        delta: new Float64Array(6),
        angle: new Float64Array(6),
        total: 0,
        peak: 0,
      };
    });
    return { obstacles, pair };
  });
  const left = (i) => (i ? i - 1 : loop ? n - 1 : 0),
    right = (i) => (i < n - 1 ? i + 1 : loop ? 0 : n - 1);
  // Spread each correction in time, including across the seam of a loop.
  // After smoothing the resulting joint tracks, resolve close contacts again.
  for (const final of [false, true]) {
    for (let pass = 0; pass < (final ? 3 : 6); pass++) {
      for (const { obstacles, pair } of states) {
        for (const arm of pair) placeArm(arm, obstacles);
        for (const a of pair[0].balls) for (const b of pair[1].balls) touch(pair[0], a, b, pair[1]);
        for (const arm of pair) {
          // Average the corrections with more weight on the deepest overlap.
          const factor = (1.24 * arm.peak) / (arm.total + 1e-10);
          for (let k = 0; k < 6; k++) arm.delta[k] = arm.angle[k] + factor * arm.delta[k];
        }
      }
      const mu = final ? 0.265 : 0.31;
      for (let i = 0; i < n; i++) {
        const a = states[left(i)].pair,
          b = states[right(i)].pair;
        for (let k = 0; k < 2; k++) {
          const arm = states[i].pair[k];
          for (let j = 0; j < 6; j++) arm.angle[j] = (1 - 2 * mu) * arm.delta[j] + mu * (a[k].delta[j] + b[k].delta[j]);
        }
      }
    }
    for (let i = 0; i < n; i++) {
      const { q, rotation } = poses[i];
      for (const { i: j, angle: d } of states[i].pair) {
        const upper = mul(unit([d[0], d[1], d[2], 2]), q[j]);
        const lower = mul(unit([d[3], d[4], d[5], 2]), q[j + 1]);
        rotation[j] = unit(mul(inv(q[2]), upper));
        rotation[j + 1] = unit(mul(inv(upper), lower));
      }
    }
    for (const j of [5, 6, 12, 13]) {
      const track = poses.map(({ rotation }) => rotation[j]);
      for (let i = 0; i < n; i++) {
        const mid = mix(track[left(i)], track[right(i)], 0.5);
        poses[i].rotation[j] = mix(track[i], mid, final ? finish : 0.59);
      }
    }
    if (final) break;
    for (let i = 0; i < n; i++) {
      const { q, rotation } = poses[i];
      for (const arm of states[i].pair) {
        const j = arm.i;
        q[j] = mul(q[2], rotation[j]);
        q[j + 1] = mul(q[j], rotation[j + 1]);
        arm.upper = rotate(q[j], rig.offsets[j + 1]);
        for (const b of arm.balls) b.offset = rotate(q[j + 1], b.c);
        arm.angle.fill(0);
      }
    }
    // A fast hand and a moving knee can miss at each key but cross
    // halfway. Estimate the relative displacement over a frame interval
    // before the final solve. A chord passing tangent to a sphere needs
    // endpoints at distance sqrt(radius^2 + length^2/4). We allow a
    // little extra for curved paths and changing wrist orientations.
    const motion = (out, a, b) => {
      out.vx = (b.x - a.x) * 0.5;
      out.vy = (b.y - a.y) * 0.5;
      out.vz = (b.z - a.z) * 0.5;
    };
    for (const { pair } of states) for (const arm of pair) placeArm(arm, []);
    for (let i = 0; i < n; i++) {
      const current = states[i],
        a = states[left(i)],
        b = states[right(i)];
      current.obstacles.forEach((o, j) => motion(o, a.obstacles[j], b.obstacles[j]));
      current.pair.forEach((arm, k) => arm.balls.forEach((o, j) => motion(o, a.pair[k].balls[j], b.pair[k].balls[j])));
    }
  }
}
