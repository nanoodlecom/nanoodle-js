// Cross-fades only. The player gets this entire function as source text.
// Nothing in it is needed to render one clip or to read an ordinary GLB.
export function transitions({ measure, curve, at, mul, sub, dot, unit, cross, trs, slerp, qmul, bones }) {
  const { abs, max, min, sqrt } = Math;
  const rigs = new WeakMap();
  const parents = [-1, 0, 1, 2, 3, 2, 5, 6, 0, 8, 9, 10, 2, 12, 13, 0, 15, 16, 17];

  // Measure once at load. An exported character can contain a separate
  // inverse bind matrix per mesh, all using the same ordered set of joints.
  function prepare(m) {
    const ids = m.skins[0]?.joints,
      height = m.json?.skins?.[0]?.extras?.height;
    if (ids?.length !== 19 || new Set(ids).size !== 19 || !(height > 0 && Number.isFinite(height))) return;
    const pivots = [];
    for (const [j, id] of ids.entries()) {
      const node = m.nodes[id],
        parent = parents[j];
      if (!node || node.matrix || (j && node.parent !== ids[parent])) return;
      pivots.push(node.t.map((v, k) => v / height + (pivots[parent]?.[k] ?? 0)));
    }
    if (m.skins.some((s) => s.joints.length !== 19 || ids.some((v, k) => v !== s.joints[k]))) return;
    const bounds = measure(
      pivots,
      height,
      m.parts.reduce((sum, p) => sum + p.pos.length / 3, 0),
    );
    const soles = [];
    for (const p of m.parts) {
      const { joints, weights, pos } = p;
      const skin = m.nodes[p.node].skin;
      if (!joints || !weights || !m.skins[skin]) return;
      const inv = m.skins[skin].inverse[0],
        indices = [],
        sides = [];
      for (let i = 0; i < pos.length / 3; i++) {
        bounds.sample(inv, pos, i, weights, joints);
        let left = 0,
          right = 0;
        for (let k = i * 4; k < i * 4 + 4; k++) {
          const j = joints[k];
          if (j === 10 || j === 11) left += weights[k];
          if (j === 17 || j === 18) right += weights[k];
        }
        if (left + right > 0) {
          indices.push(i);
          sides.push(left >= 0.5 ? 1 : right >= 0.5 ? -1 : 0);
        }
      }
      if (indices.length) soles.push({ p, skin, indices: Uint32Array.from(indices), sides: Int8Array.from(sides) });
    }
    const shape = bounds.finish();
    // During an interruption the glove can graze a wide chest between
    // the spine samples. Allow more room over the vest on broad rigs.
    const torso = shape.broad ? 0.009 : 0.004;
    for (const ball of shape.body) ball.r += ball.bone > 4 ? 0.017 : ball.bone === 4 ? 0.006 : torso;
    for (const row of shape.arms) for (const ball of row) ball.r += 0.003;
    const rig = { ids, height, soles, ...shape };
    rigs.set(m, rig);
    return rig;
  }

  // Arm rotations in these tracks already have continuous signs. Keeping
  // them when blending avoids reversing direction as a bent elbow passes
  // half a turn from the source pose. Mirror the right arm for inference.
  // The small learned curve guides both segments around the body. Fade it
  // to zero at the two original poses and for a negligible change of pose.
  function path(ids, before, now, t) {
    const [input, bias, output] = curve.layers;
    const envelope = (4 * t * (1 - t)) ** curve.power,
      rotations = {};
    for (const j of [5, 12]) {
      const sign = j === 5 ? [1, 1, 1, 1] : [1, -1, -1, 1];
      const a = [before.get(ids[j]).rotation, before.get(ids[j + 1]).rotation];
      const b = [now.get(ids[j]).rotation, now.get(ids[j + 1]).rotation];
      const neurons = bias.slice(),
        y = [0, 0, 0, 0, 0, 0];
      let change = 0;
      for (let i = 0; i < 8; i++) {
        const f = i >> 2,
          k = i % 4;
        const mid = sign[k] * (a[f][k] + b[f][k]) * 0.5;
        const diff = sign[k] * (a[f][k] - b[f][k]);
        change += diff * diff;
        for (let n = 0; n < neurons.length; n++) neurons[n] += mid * input[i][n] + diff * input[i + 8][n];
      }
      const gain = (envelope * change) / (change + 0.4);
      for (let n = 0; n < neurons.length; n++) {
        const act = Math.tanh(neurons[n]) * gain;
        for (let i = 0; i < 6; i++) y[i] += act * output[n][i];
      }
      for (let k = 0; k < 2; k++) {
        const turn = unit([y[3 * k], sign[1] * y[3 * k + 1], sign[2] * y[3 * k + 2], 1]);
        rotations[ids[j + k]] = qmul(turn, slerp(a[k], b[k], t, true));
      }
    }
    return rotations;
  }
  function between(m, from, to, before, now, t) {
    if (
      m.json?.skins?.[0]?.extras?.nanoodleHumanoid !== 1 ||
      !m.clips.find((c) => c.name === from)?.moveset ||
      !m.clips.find((c) => c.name === to)?.moveset
    )
      return;
    const rig = rigs.get(m) ?? prepare(m);
    if (!rig || rig.ids.some((i) => !before.get(i)?.rotation || !now.get(i)?.rotation)) return;
    return { rig, rotations: path(rig.ids, before, now, t) };
  }

  function pivot(world, ids, first, last, axis, angle) {
    const turn = trs([0, 0, 0], unit([axis[0] * angle, axis[1] * angle, axis[2] * angle, 2]), [1, 1, 1]);
    const origin = world[ids[first]].slice(12, 15);
    const offset = sub(origin, at(turn, origin));
    for (let k = 0; k < 3; k++) turn[12 + k] = offset[k];
    for (let i = first; i <= last; i++) world[ids[i]] = mul(turn, world[ids[i]]);
  }

  // Even two valid endpoints can interpolate through the ground. Evaluate
  // the actual weighted surface of both shoes, including material seams.
  function feet(m, rig, world, span) {
    const { ids, height, soles } = rig;
    const palette = [];
    let low = 0,
      left = Infinity,
      right = -Infinity;
    let nearL = Infinity,
      farL = -Infinity,
      nearR = Infinity,
      farR = -Infinity;
    for (const {
      p: { pos, joints, weights },
      skin,
      indices,
      sides,
    } of soles) {
      const matrices = (palette[skin] ??= bones(m, world, skin));
      for (let v = 0; v < indices.length; v++) {
        const i = indices[v],
          x = pos[3 * i],
          y = pos[3 * i + 1],
          z = pos[3 * i + 2];
        let px = 0,
          py = 0,
          pz = 0;
        for (let k = i * 4; k < i * 4 + 4; k++)
          if (weights[k]) {
            const b = matrices[joints[k]],
              w = weights[k];
            px += w * (b[0] * x + b[4] * y + b[8] * z + b[12]);
            py += w * (b[1] * x + b[5] * y + b[9] * z + b[13]);
            pz += w * (b[2] * x + b[6] * y + b[10] * z + b[14]);
          }
        low = min(low, py);
        if (sides[v] > 0) {
          left = min(left, px);
          nearL = min(nearL, pz);
          farL = max(farL, pz);
        }
        if (sides[v] < 0) {
          right = max(right, px);
          nearR = min(nearR, pz);
          farR = max(farR, pz);
        }
      }
    }
    if (span && left - right < 0.003 * height) {
      // Open the stance a little only while the boots pass each other.
      // Rotate at the hips to leave both leg lengths unchanged.
      const y = (i) => world[ids[i]][13];
      const away = max(0, nearL - farR, nearR - farL, abs(y(10) - y(17)) - 0.095 * height);
      const lever = max(0.26 * height, y(8) + y(15) - y(10) - y(17));
      const angle = min(0.18 * span, (1.28 * (right - left + 0.003 * height)) / lever) * max(0, 1 - away / (0.07 * height));
      if (angle > 0) {
        pivot(world, ids, 8, 11, [0, 0, 1], angle);
        pivot(world, ids, 15, 18, [0, 0, -1], angle);
        return feet(m, rig, world, 0);
      }
    }
    return low;
  }

  // A path learned on other bodies can still graze this character's knee,
  // cheek or opposite hand. Resolve contacts in world space by rotating
  // the two joints. Each lever is the derivative along a contact normal.
  function clear(rig, world, span, before, now) {
    const { ids, height: H, arms, body } = rig,
      atJoint = (i) => world[ids[i]].slice(12, 15);
    const point = ({ bone, c, r }) => [
      at(
        world[ids[bone]],
        c.map((x) => x * H),
      ),
      r * H,
    ];
    const obstacles = body.map(point);
    const chest = world[ids[2]],
      front = chest.slice(8, 11);
    const amount = arms.map((_, k) => {
      let sum = 0;
      for (const i of [0, 1, 2, 5 + k * 7, 6 + k * 7, 8, 9, 15, 16]) {
        const a = before.get(ids[i]).rotation,
          b = now.get(ids[i]).rotation;
        sum += 1 - min(1, abs(dot(a, b) + a[3] * b[3]));
      }
      return span * min(1, sqrt(sum) * 2.5);
    });
    // A hand can be caught between the cheek and a raised knee during
    // an interruption. Allow extra passes only for persistent contacts.
    // Fade their strength with depth to keep the path continuous.
    for (let pass = 0; pass < 18; pass++) {
      const hands = arms.map((row) => row.map(point));
      let changed = false;
      for (let k = 0; k < 2; k++) {
        const j = 5 + 7 * k,
          shoulder = atJoint(j),
          elbow = atJoint(j + 1);
        const side = chest.slice(0, 3).map((v) => v * (1 - 2 * k));
        let total = 0,
          deepest = 0;
        const upper = [0, 0, 0],
          lower = [0, 0, 0];
        for (const [center, r] of hands[k]) {
          for (let i = -hands[1 - k].length; i < obstacles.length; i++) {
            const [p, radius] = i < 0 ? hands[1 - k][-1 - i] : obstacles[i],
              limit = r + radius + (i < 0 ? 0.012 * H : 0);
            const x = center[0] - p[0],
              y = center[1] - p[1],
              z = center[2] - p[2];
            const d = x * x + y * y + z * z;
            if (d >= limit * limit) continue;
            const depth = limit - sqrt(d);
            deepest = max(deepest, depth);
            const inward = -(x * side[0] + y * side[1] + z * side[2]) / limit;
            const leg = i >= 0 && (body[i].bone === j + 3 || body[i].bone === j + 4);
            const forward = leg ? 0 : depth * min(0.65, max(0, inward));
            const n = unit([x, y, z].map((v, a) => v + side[a] * 0.29 * depth + front[a] * forward));
            const u = cross(sub(center, shoulder), n),
              l = cross(sub(center, elbow), n);
            const push = depth * (i < 0 ? 0.62 : 1),
              f = (push * push) / (dot(u, u) + dot(l, l) + 0.0016 * H * H);
            total += push;
            for (let a = 0; a < 3; a++) {
              upper[a] += u[a] * f;
              lower[a] += l[a] * f;
            }
          }
        }
        if (total > 0) {
          const gain = pass < 4 ? 1 : min(1, (deepest / H - 0.004) / 0.005);
          if (gain <= 0) continue;
          const size = sqrt(dot(upper, upper) + dot(lower, lower));
          const scale = gain * min(1.18 / total, (0.18 * amount[k]) / (size + 1e-12));
          pivot(world, ids, j + 1, j + 2, lower, scale);
          pivot(world, ids, j, j + 2, upper, scale);
          changed = true;
        }
      }
      if (!changed) break;
    }
  }

  function adjust(m, rig, world, t, before, now) {
    const span = 4 * t * (1 - t);
    const low = feet(m, rig, world, span);
    const lift = min(-low, rig.height * span * 0.25);
    if (lift > 0) for (const i of rig.ids) world[i][13] += lift;
    clear(rig, world, span, before, now);
  }
  return { prepare, between, adjust };
}
