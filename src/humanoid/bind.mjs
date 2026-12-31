/** Fit anatomical envelopes in the standing pose. Smooth weights over the
 * surface, so a hand close to a leg cannot pull it around by proximity alone. */
import { ident, mul } from "../gltf-scene.mjs";
import { LIMIT } from "./file.mjs";
import { cross, dot } from "./rotation.mjs";
import { bootRise, landmarks, NAMES, PARENTS } from "./fit.mjs";

const joints = NAMES.length;
const WRIST_DEPTH = 0.122;
const sat = (t) => Math.min(1, Math.max(0, t));
function ramp(a, b, x) {
  const t = sat((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
const project = (x, y, z, a, b) => {
  const i = b[0] - a[0],
    j = b[1] - a[1],
    k = b[2] - a[2];
  return ((x - a[0]) * i + (y - a[1]) * j + (z - a[2]) * k) / (i * i + j * j + k * k);
};

function armWeight(fit, x, y, z, close) {
  const { pts: points, torso, covered } = fit;
  const i = x >= 0 ? 5 : 12;
  const a = points[i],
    b = points[i + 1],
    c = points[i + 2];
  const shoulder = a[1];
  const u = sat((shoulder - y) / Math.max(0.035, shoulder - c[1]));
  const edge = Math.abs(a[0]) * 0.82 + u * (Math.abs(c[0]) - Math.abs(a[0])) * 0.55;
  const armpit = Math.max(Math.min(torso * 0.9, Math.abs(a[0]) * 0.82), edge);
  const horizontal = shoulder - c[1] < 0.08;
  const high = horizontal ? Math.max(shoulder, c[1]) + 0.065 : shoulder + 0.064;
  const low = horizontal ? Math.min(shoulder, c[1]) - 0.068 : c[1] - WRIST_DEPTH;
  const armDepth =
    close || covered ? (u < 0.5 ? a[2] + 2 * u * (b[2] - a[2]) : b[2] + (2 * u - 1) * (c[2] - b[2])) : b[2] + u * (c[2] - b[2]);
  return (
    ramp(armpit - 0.021, armpit + 0.023, Math.abs(x)) *
    ramp(low - 0.018, low + 0.02, y) *
    ramp(high + 0.018, high - 0.034, y) *
    ramp(close ? 0.074 : 0.145, close ? 0.03 : 0.068, Math.abs(z - armDepth))
  );
}

// Near the shared fabric between the thighs, switching the entire
// influence from one leg to the other can pull adjacent vertices apart.
// Transfer weight to the pelvis near the centre and taper into each leg.
function thighWeight(points, seam, x, y) {
  if (seam === null) return 1;
  const half = (points[8][0] - points[15][0]) * 0.5;
  const radius = Math.max(0.047, Math.min(0.095, half));
  const below = Math.max(0, seam - y);
  const d2 = (x * x + below * below) / (radius * radius);
  return d2 >= 3 ? 1 : 1 - Math.exp(-2.1 * d2) * ramp(3, 1.5, d2);
}

function envelope(seam, points, x, y, z, weights, offset, arm) {
  const i = x >= 0 ? 5 : 12,
    l = i + 3;
  const a = points[i],
    b = points[i + 1],
    c = points[i + 2];
  const upper = project(x, y, z, a, b),
    lower = project(x, y, z, b, c);
  const hip = points[0][1],
    shoulder = a[1],
    neck = points[3][1];
  const elbow = ramp(0.69, 1.31, (upper + 1 + lower) * 0.5),
    hand = ramp(0.78, 1.18, lower);
  weights[offset + i] = arm * (1 - elbow);
  weights[offset + i + 1] = arm * elbow * (1 - hand);
  weights[offset + i + 2] = arm * elbow * hand;
  const leg = (1 - arm) * ramp(hip + 0.014, hip - 0.068, y) * thighWeight(points, seam, x, y);
  const knee = ramp(points[l + 1][1] + 0.041, points[l + 1][1] - 0.041, y);
  // A long toe box can rise above the ankle. Raise the flex line toward
  // the front of the boot so bending the shin cannot fold it under the sole.
  const ankle = points[l + 2];
  const length = points[l + 3][2] - ankle[2];
  const rise = bootRise(points, l + 2);
  const crease = rise ? ankle[1] + rise * ramp(0.4 * length, length, z - ankle[2]) : ankle[1];
  const foot = ramp(crease + 0.026, crease - 0.024, y);
  const toe = ramp(points[l + 3][2] - 0.017, points[l + 3][2] + 0.018, z);
  weights[offset + l] = leg * (1 - knee);
  weights[offset + l + 1] = leg * knee * (1 - foot);
  weights[offset + l + 2] = leg * knee * foot * (1 - toe);
  weights[offset + l + 3] = leg * knee * foot * toe;
  const trunk = 1 - arm - leg;
  const spine = ramp(hip + 0.016, points[1][1] + 0.015, y);
  const chest = ramp(points[1][1] + 0.008, points[2][1] + 0.01, y);
  const throat = ramp(shoulder + 0.008, neck + 0.01, y);
  const head = ramp(neck - 0.005, neck + 0.044, y);
  weights[offset] = trunk * (1 - spine);
  weights[offset + 1] = trunk * spine * (1 - chest);
  weights[offset + 2] = trunk * spine * chest * (1 - throat);
  weights[offset + 3] = trunk * spine * chest * throat * (1 - head);
  weights[offset + 4] = trunk * spine * chest * throat * head;
}

// Short edges propagate their local weights. Long diagonal triangles on a
// low-poly character must not blend an ankle all the way up to the hip.
function smooth(pos, idx, fit, w, joined) {
  const { height } = fit;
  const next = new Float32Array(w.length),
    sums = new Float32Array(pos.length / 3);
  const d = height * 0.045;
  // Some coarse meshes have no short edges between the pelvis and
  // knee rings. Extend smoothing locally in proportion to their spacing.
  const thigh = joined ? Math.min(height * 0.095, joined.spacing * 1.2) : 0;
  for (let pass = 0; pass < 3; pass++) {
    next.fill(0);
    sums.fill(0);
    for (let i = 0; i < idx.length; i++) {
      const a = idx[i],
        b = idx[i % 3 === 2 ? i - 2 : i + 1];
      const x = pos[3 * a] - pos[3 * b],
        y = pos[3 * a + 1] - pos[3 * b + 1],
        z = pos[3 * a + 2] - pos[3 * b + 2];
      const reach = thigh > d && joined.belt[a] && joined.belt[b] ? thigh : d;
      const weight = 1 - (x * x + y * y + z * z) / (reach * reach);
      if (weight <= 0) continue;
      sums[a] += weight;
      sums[b] += weight;
      for (let j = 0; j < joints; j++) {
        next[a * joints + j] += weight * w[b * joints + j];
        next[b * joints + j] += weight * w[a * joints + j];
      }
    }
    for (let i = 0; i < sums.length; i++)
      if (sums[i]) {
        for (let j = i * joints; j < (i + 1) * joints; j++) w[j] = 0.58 * w[j] + (0.42 * next[j]) / sums[i];
      }
  }
}

// A material change often splits one continuous surface into several
// primitives. The reader has already put positions in world space. Use
// those coordinates to find seams without merging any UVs, normals or GLB
// nodes. The key uses 18 bits per axis with 15 fractional bits per height.
// Standing inputs span at most two heights along X and Z.
function pointKey(pos, i, origin, height) {
  const x = Math.round(((pos[i] - origin[0]) / height) * 32768);
  const y = Math.round(((pos[i + 1] - origin[1]) / height) * 32768);
  const z = Math.round(((pos[i + 2] - origin[2]) / height) * 32768);
  return (x * 262144 + y) * 262144 + z;
}

// Find connected components without allocating neighbor lists. Both
// material seams and long gloves can span thousands of triangles.
function components(n) {
  const parent = new Uint32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  function root(i) {
    while (i !== parent[i]) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  return { root, parent };
}

function seamGroups(parts, height) {
  if (parts.length === 1) return [parts];
  const { root, parent } = components(parts.length);
  const at = new Map(),
    origin = parts[0].pos;
  for (const [i, { pos }] of parts.entries()) {
    for (let j = 0; j < pos.length; j += 3) {
      const key = pointKey(pos, j, origin, height);
      const owner = at.get(key);
      if (owner === undefined) at.set(key, i);
      else if (owner !== i) parent[root(i)] = root(owner);
    }
  }
  const groups = new Map();
  for (const [i, part] of parts.entries()) {
    const key = root(i);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(part);
  }
  return groups.values();
}

// Solve a connected set together so smoothing sees both sides of a seam.
// A disconnected accessory still uses its own edge lengths and pass count.
function combined(group) {
  if (group.length === 1) return group[0];
  const pos = new Float32Array(group.reduce((n, p) => n + p.pos.length, 0));
  const idx = new Uint32Array(group.reduce((n, p) => n + p.idx.length, 0));
  let vertex = 0,
    index = 0;
  for (const p of group) {
    pos.set(p.pos, vertex * 3);
    for (const j of p.idx) idx[index++] = j + vertex;
    vertex += p.pos.length / 3;
  }
  return { pos, idx };
}

function skinParts(pieces, fit, used) {
  const parts = pieces.flatMap((piece) => piece.parts);
  const result = new Map();
  const surfaces = [];
  let evidence = 0;
  // A belt and the two hands may be on three different meshes.
  for (const group of seamGroups(parts, fit.height)) {
    const mesh = combined(group);
    const arms = armRegions(mesh, fit, group.length > 1 ? parts[0].pos : undefined);
    evidence |= arms.evidence;
    surfaces.push({ group, mesh, arms });
  }
  const protect = evidence === (BODY | LEFT | RIGHT);
  for (const { group, mesh, arms } of surfaces) {
    const { ids, weights } = skin(mesh, fit, used, arms, protect);
    let offset = 0;
    for (const part of group) {
      const end = offset + (part.pos.length / 3) * 4;
      result.set(part, { ids: ids.subarray(offset, end), weights: weights.subarray(offset, end) });
      offset = end;
    }
  }
  return result;
}

// A canonical vertex shares its skin with all coincident copies.
function skinGraph(pos, idx, height, origin = pos) {
  const n = pos.length / 3,
    map = new Map(),
    canonical = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const key = pointKey(pos, 3 * i, origin, height);
    if (!map.has(key)) map.set(key, i);
    canonical[i] = map.get(key);
  }
  const links = idx.map((i) => canonical[i]);
  return { canonical, links };
}

function diffuse(pos, links, height, mask) {
  const n = mask.length,
    degree = new Float32Array(n),
    out = new Float32Array(n);
  const wt = new Float32Array(links.length);
  const scale = height * 0.18;
  let sum = 0;
  for (let i = 0; i < links.length; i++) {
    const a = links[i],
      b = links[i % 3 === 2 ? i - 2 : i + 1];
    const x = pos[3 * a] - pos[3 * b],
      y = pos[3 * a + 1] - pos[3 * b + 1],
      z = pos[3 * a + 2] - pos[3 * b + 2];
    const squared = x * x + y * y + z * z;
    sum += Math.sqrt(squared);
    const w = (wt[i] = Math.max(0, 1 - squared / (scale * scale)));
    degree[a] += w;
    degree[b] += w;
  }
  // Diffusion distance grows with the square root of the pass count.
  // A blocky figure needs very few passes. Bound work on scanned meshes.
  const mean = sum / links.length;
  const passes = Math.min(100, Math.round(((height * 0.086) / mean) ** 2), Math.floor(24000000 / links.length));
  for (let pass = 0; pass < passes; pass++) {
    out.fill(0);
    for (let i = 0; i < links.length; i++) {
      const a = links[i],
        b = links[i % 3 === 2 ? i - 2 : i + 1];
      out[a] += mask[b] * wt[i];
      out[b] += mask[a] * wt[i];
    }
    for (let i = 0; i < n; i++) {
      if (degree[i]) mask[i] = mask[i] * 0.25 + (out[i] * 0.75) / degree[i];
    }
  }
}

const LOWER = 1,
  CUFF = 2,
  TIP = 4,
  BODY = 8,
  LEFT = 16,
  RIGHT = 32,
  NEAR = 64;

// Propagate the flags through each connected surface inside a cut.
// The links already identify coincident vertices at material seams.
function connect(links, bands) {
  const { root, parent } = components(bands.length);
  for (let i = 0; i < links.length; i++) {
    const a = links[i],
      b = links[i % 3 === 2 ? i - 2 : i + 1];
    if (!bands[a] || !bands[b]) continue;
    const left = root(a),
      right = root(b);
    if (left === right) continue;
    parent[right] = left;
    bands[left] |= bands[right];
  }
  return root;
}

// A short gap between independent thigh pieces can disappear in the
// silhouette. Only share the pelvis when a continuous surface below
// the waist joins both thighs. A separate belt retains its own weights.
function joinedThighs(pos, links, fit) {
  const n = pos.length / 3,
    hip = fit.pts[0][1],
    knee = fit.pts[9][1];
  const active = 1,
    left = 2,
    right = 4,
    both = active | left | right;
  const side = new Uint8Array(n),
    belt = new Uint8Array(n);
  const width = (fit.pts[8][0] - fit.pts[15][0]) * 0.5 + 0.093;
  let seen = 0;
  for (let i = 0; i < n; i++) {
    const [x, y] = fit.local(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
    if (y > knee - 0.02 && y < hip + 0.08 && Math.abs(x) < width) belt[i] = 1;
    if (y >= hip + 0.014) continue;
    side[i] = active;
    if (Math.abs(y - knee) < 0.055 && Math.abs(x) >= 0.025) {
      side[i] |= x < 0 ? right : left;
      seen |= side[i];
    }
  }
  if (seen !== both) return;
  const root = connect(links, side);
  for (let i = 0; i < n; i++) if (side[i]) side[i] = side[root(i)] === both ? both : 0;
  let spacing = 0;
  for (let i = 0; i < links.length; i++) {
    const a = links[i],
      b = links[i % 3 === 2 ? i - 2 : i + 1];
    if (side[a] && side[b] && belt[a] && belt[b]) spacing = Math.max(spacing, Math.abs(pos[3 * a + 1] - pos[3 * b + 1]));
  }
  return { side, belt, spacing };
}

function regions({ links, canonical }, bands) {
  const root = connect(links, bands);
  let evidence = 0;
  for (let i = 0; i < bands.length; i++) {
    // A UV seam may duplicate vertices that are absent from links.
    // Only the shared copy can give evidence for an independent hand.
    if (canonical[i] !== i || !bands[i]) continue;
    const bits = bands[root(i)];
    bands[i] = bits;
    if (bits & BODY) {
      if (bits & NEAR) evidence |= BODY;
    } else {
      const side = bits & (LEFT | RIGHT);
      if (side === LEFT || side === RIGHT) evidence |= side;
    }
  }
  return evidence;
}

function armRegions({ pos, idx }, fit, seamOrigin) {
  const n = pos.length / 3;
  // On a relaxed figure, the hand and belt can be close in space while
  // far apart along the surface. Keep tiny rigid parts and T poses local.
  const hanging = fit.pts[5][1] - fit.pts[7][1] > 0.08;
  const mask = fit.close || (hanging && n > 50) ? new Float32Array(n) : null;
  // Even a 24-vertex clasp has three copies of each corner. Smooth the
  // connected surface whether or not the wrist detector needs a mask.
  const graph = skinGraph(pos, idx, fit.height, seamOrigin);
  if (!mask) return { graph, evidence: 0 };
  const wrist = fit.pts[7][1],
    span = Math.abs(fit.pts[7][0]);
  const bands = new Uint8Array(n);
  let near = false;
  for (let i = 0; i < n; i++) {
    const [x, y, z] = fit.local(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
    mask[i] = armWeight(fit, x, y, z, fit.close);
    if (y >= fit.cut) continue;
    const atWrist = Math.abs(y - wrist) < 0.03;
    const seed = atWrist && mask[i] > 0.9;
    const tip = y < wrist - WRIST_DEPTH;
    const body = Math.abs(x) < span * 0.45 || y < Math.max(0.1, wrist - 0.24);
    // A partial wrist weight on the trousers can tug the hip up when
    // the hand rises. Detect it below the threshold used to seed a cuff.
    // In a tight fit even a small overlap is significant.
    const overlap = atWrist && mask[i] > (fit.close ? 0.1 : 0.5);
    if (overlap) near = true;
    bands[i] = LOWER | (seed ? CUFF | (x > 0 ? LEFT : RIGHT) : 0) | (tip ? TIP : 0) | (body ? BODY : 0) | (overlap ? NEAR : 0);
  }
  if (!near) return { graph, mask, evidence: 0 };
  return { graph, mask, bands, evidence: regions(graph, bands) };
}

function skin({ pos }, fit, used, { graph, mask, bands }, protect) {
  const n = pos.length / 3,
    w = new Float32Array(n * joints);
  const ids = new Uint8Array(n * 4),
    weights = new Uint8Array(n * 4);
  if (mask) {
    // If both hands hang free, exclude the body from wrist weights.
    // A long glove can extend beyond the ordinary wrist envelope.
    if (bands) {
      for (let i = 0; i < n; i++) {
        const bits = bands[i];
        if (bits & BODY) {
          if (protect) mask[i] = 0;
        } else if (bits & CUFF && (protect || (!fit.close && bits & TIP))) mask[i] = 1;
      }
    }
    diffuse(pos, graph.links, fit.height, mask);
  }
  const connected = joinedThighs(pos, graph.links, fit);
  const broad = (fit.pts[5][0] - fit.pts[12][0]) * 0.5 > 0.17;
  for (let i = 0; i < n; i++) {
    const [x, y, z] = fit.local(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
    const arm = mask ? mask[graph.canonical[i]] : armWeight(fit, x, y, z, false);
    // Restore full grip near the wrist. On a wide chest the sleeve can
    // share a surface with a vest. Wait until the elbow clears the body
    // before sharpening the sleeve weights.
    const mix =
      mask && !fit.close
        ? broad
          ? ramp(fit.cut + 0.008, fit.cut - 0.085, y)
          : ramp(fit.pts[5][1] - 0.02, fit.pts[5][1] - 0.1, y)
        : 0;
    envelope(
      connected?.side[graph.canonical[i]] ? fit.seam : null,
      fit.pts,
      x,
      y,
      z,
      w,
      i * joints,
      arm * (1 - mix) + ramp(0.17, 0.82, arm) * mix,
    );
  }
  smooth(pos, graph.links, fit, w, connected);
  for (let k = 0; k < n; k++) {
    const id = graph.canonical[k];
    if (id !== k) w.copyWithin(k * joints, id * joints, (id + 1) * joints);
  }
  const best = new Float32Array(4);
  for (let i = 0; i < n; i++) {
    const offset = 4 * i;
    best.fill(0);
    for (let j = 0; j < joints; j++) {
      const value = w[i * joints + j];
      if (value <= best[3]) continue;
      let k = 3;
      while (k && value > best[k - 1]) {
        best[k] = best[k - 1];
        ids[offset + k] = ids[offset + k - 1];
        k--;
      }
      best[k] = value;
      ids[offset + k] = j;
    }
    const total = best[0] + best[1] + best[2] + best[3];
    if (!(total > 0)) throw new Error("A surface could not be attached to the rig.");
    // The four normalized bytes must add to exactly 255.
    let left = 255;
    for (let k = 3; k >= 0; k--) {
      const value = k ? Math.round((255 * best[k]) / total) : left;
      weights[offset + k] = value;
      left -= value;
      if (value === 0) ids[offset + k] = 0;
      used[ids[offset + k]] += value / 255;
    }
  }
  return { ids, weights };
}

// A decimator can leave zero normals on thin or degenerate faces. Use
// the largest incident face. Compute in accessor space, before the scene
// transform is baked into the inverse binds. Keep valid values untouched.
function repairNormals({ idx, p }, file, normals) {
  let fixed = 0,
    area;
  for (let k = 0; k < normals.length; k += 3) {
    const length = Math.hypot(normals[k], normals[k + 1], normals[k + 2]);
    if (Math.abs(length - 1) <= 1e-4) continue;
    fixed++;
    if (length > 0) {
      for (let j = k; j < k + 3; j++) normals[j] /= length;
    } else {
      area ??= new Float64Array(normals.length / 3).fill(Infinity);
      area[k / 3] = 0;
      // An unused vertex, or one with only collapsed triangles.
      normals[k + 1] = 1;
    }
  }
  if (!area) return fixed;
  const pos = file.read(p.attributes.POSITION, "VEC3");
  for (let i = 0; i < idx.length; i += 3) {
    if (area[idx[i]] === Infinity && area[idx[i + 1]] === Infinity && area[idx[i + 2]] === Infinity) continue;
    const a = 3 * idx[i],
      b = 3 * idx[i + 1],
      c = 3 * idx[i + 2];
    const ax = pos[b] - pos[a],
      ay = pos[b + 1] - pos[a + 1],
      az = pos[b + 2] - pos[a + 2];
    const bx = pos[c] - pos[a],
      by = pos[c + 1] - pos[a + 1],
      bz = pos[c + 2] - pos[a + 2];
    const x = ay * bz - az * by,
      y = az * bx - ax * bz,
      z = ax * by - ay * bx;
    const length = Math.hypot(x, y, z);
    for (let j = i; j < i + 3; j++) {
      const v = idx[j];
      if (length <= area[v]) continue;
      area[v] = length;
      normals[3 * v] = x / length;
      normals[3 * v + 1] = y / length;
      normals[3 * v + 2] = z / length;
    }
  }
  return fixed;
}

// Build 3D draws a character as independently placed solids. One skin per
// solid makes the player compute thousands of joint matrices for each pose.
// Here the reader has already transformed the vertices into world space.
// Store the matching normals there as well, so every solid can use one skin.
function commonSpace({ g, pieces, vertices }, packed) {
  if (g.asset.generator !== "nanoodle" || typeof g.asset.extras?.nanoodle?.code !== "string" || pieces.length < 2) return false;
  // Two float vectors if copied, plus four joint and weight bytes each.
  // Leave room for JSON and clips.
  if (g.buffers[0].byteLength + vertices * (packed ? 8 : 32) > LIMIT * 0.8) return false;
  return pieces.every(({ parts, world }) => {
    // Keep the original inverse binds for reflections and ill-conditioned bases.
    const det = dot(world.slice(0, 3), normalBasis(world)[0]);
    const s = Math.max(...world.slice(0, 12).map(Math.abs));
    if (!Number.isFinite(det) || det <= 1e-12 * s ** 3) return false;
    return parts.every(({ p }) => {
      const { NORMAL, TANGENT } = p.attributes;
      return TANGENT == null && g.accessors[NORMAL]?.componentType === 5126;
    });
  });
}

// The Build 3D writer stores one position, normal and index array per
// solid, in that order. Reuse their space only when every view is
// dedicated. Instanced, interleaved or textured meshes use the copy path.
function packedSolids({ g, pieces }) {
  if (g.images?.length || g.extensionsUsed?.length || g.bufferViews.length !== g.accessors.length) return false;
  let next = 0,
    end = 0;
  for (const { parts } of pieces) {
    for (const { p } of parts) {
      if (Object.keys(p.attributes).length !== 2) return false;
      for (const i of [p.attributes.POSITION, p.attributes.NORMAL, p.indices]) {
        if (i !== next++) return false;
        const a = g.accessors[i],
          b = g.bufferViews[i];
        if (a.bufferView !== i || a.byteOffset || b.byteStride || (b.byteOffset ?? 0) < end) return false;
        if (i !== p.indices && (a.componentType !== 5126 || a.type !== "VEC3" || b.byteLength !== a.count * 12))
          return false;
        end = (b.byteOffset ?? 0) + b.byteLength;
      }
    }
  }
  return next === g.accessors.length;
}

function normalBasis(m) {
  // For positive determinants these cofactors differ from the inverse
  // transpose by a common scale, which drops out when normalizing.
  const x = m.slice(0, 3),
    y = m.slice(4, 7),
    z = m.slice(8, 11);
  return [cross(y, z), cross(z, x), cross(x, y)];
}

function inWorld({ pos, p }, file, normals, world, replacements) {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  const [x, y, z] = normalBasis(world);
  for (let i = 0; i < pos.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], pos[i + k]);
      max[k] = Math.max(max[k], pos[i + k]);
    }
    const n = [0, 1, 2].map((k) => x[k] * normals[i] + y[k] * normals[i + 1] + z[k] * normals[i + 2]);
    const length = Math.hypot(...n);
    for (let k = 0; k < 3; k++) normals[i + k] = n[k] / length;
  }
  if (replacements) {
    const { POSITION, NORMAL } = p.attributes;
    const { accessors, bufferViews } = file.g;
    Object.assign(accessors[POSITION], { min, max });
    delete accessors[NORMAL].min;
    delete accessors[NORMAL].max;
    replacements.set(bufferViews[POSITION].byteOffset ?? 0, pos);
    replacements.set(bufferViews[NORMAL].byteOffset ?? 0, normals);
    return { POSITION, NORMAL };
  }
  return { POSITION: file.append(pos, "VEC3", { min, max }, 34962), NORMAL: file.append(normals, "VEC3", {}, 34962) };
}

// Retain the original attributes when the skin carries the transform. A
// zero-length UV tangent needs a new perpendicular to the repaired normal.
function surface(part, file, cache, world, replacements) {
  const { POSITION, NORMAL, TANGENT } = part.p.attributes;
  if (NORMAL == null) return {};
  const key = [POSITION, NORMAL, TANGENT, part.p.indices, world].join("/");
  if (cache.has(key)) return cache.get(key).attributes;
  const floats = (i) => file.g.accessors[i]?.componentType === 5126;
  const attributes = {};
  let normalFixes = 0,
    tangentFixes = 0,
    normals;
  if (floats(NORMAL)) {
    normals = file.read(NORMAL, "VEC3");
    normalFixes = repairNormals(part, file, normals);
    if (world) Object.assign(attributes, inWorld(part, file, normals, world, replacements));
    else if (normalFixes) attributes.NORMAL = file.append(normals, "VEC3", {}, 34962);
  }
  if (floats(TANGENT)) {
    const tangents = file.read(TANGENT, "VEC4");
    for (let k = 0, j = 0; k < tangents.length; k += 4, j += 3) {
      if (tangents[k] || tangents[k + 1] || tangents[k + 2]) continue;
      normals ??= file.read(NORMAL, "VEC3");
      const x = normals[j],
        y = normals[j + 1],
        z = normals[j + 2];
      const [a, b, c] = Math.abs(y) < 0.9 ? [z, 0, -x] : [0, -z, y];
      const norm = Math.hypot(a, b, c);
      if (!norm) continue;
      tangents.set([a / norm, b / norm, c / norm, tangents[k + 3] < 0 ? -1 : 1], k);
      tangentFixes++;
    }
    if (tangentFixes) attributes.TANGENT = file.append(tangents, "VEC4", {}, 34962);
  }
  cache.set(key, { attributes, normalFixes, tangentFixes });
  return attributes;
}

export function bind(file, plan) {
  const fit = landmarks(file, plan),
    { pts, height, origin, axis, sx, sz } = fit;
  const { g, append, pieces } = file;
  const pivots = pts.map((p) => p.map((v) => v * height));
  if (pts.some((p, i) => i && Math.hypot(...p.map((v, k) => v - pts[PARENTS[i]][k])) < 0.0001))
    throw new Error("Two joints coincide. Check the standing pose and arm reach.");
  const nodes = pivots.map((p, i) => ({
    name: NAMES[i],
    translation: p.map((v, k) => v - (pivots[PARENTS[i]]?.[k] ?? 0)),
  }));
  for (let i = 1; i < joints; i++) (nodes[PARENTS[i]].children ??= []).push(i);
  // Center the standing character at floor level, facing +Z. Apply this
  // transform in the inverse binds. Texture coordinates and images stay intact.
  const facing = ident();
  const { c, sn } = fit,
    depth = 2 - axis;
  facing[axis * 4] = sx * c;
  facing[depth * 4] = sx * sn;
  facing[axis * 4 + 2] = -sz * sn;
  facing[depth * 4 + 2] = sz * c;
  facing[12] = -sx * (c * origin[axis] + sn * origin[depth]);
  facing[13] = -origin[1];
  facing[14] = -sz * (c * origin[depth] - sn * origin[axis]);
  const surfaces = new Map();
  const feet = [false, false];
  const skins = [],
    meshes = [],
    roots = [0],
    used = new Float64Array(joints),
    known = new Map();
  const skinsByPart = skinParts(pieces, fit, used);
  const packed = packedSolids(file);
  const shared = commonSpace(file, packed);
  const replacements = shared && packed ? new Map() : null;
  for (const { mesh, world, parts, node } of pieces) {
    const matrix = shared ? facing : mul(facing, world),
      key = matrix.join(",");
    if (!known.has(key)) {
      const inv = pivots.flatMap((p) => {
        const t = ident();
        t[12] = -p[0];
        t[13] = -p[1];
        t[14] = -p[2];
        return mul(t, matrix);
      });
      known.set(key, skins.length);
      skins.push({
        name: "Humanoid",
        skeleton: 0,
        joints: NAMES.map((_, i) => i),
        inverseBindMatrices: append(new Float32Array(inv), "MAT4"),
        extras: { nanoodleHumanoid: 1, height },
      });
    }
    const primitives = parts.map((part) => {
      const { ids, weights } = skinsByPart.get(part);
      for (let i = 0; i < ids.length && !(feet[0] && feet[1]); i += 4) {
        let left = 0,
          right = 0;
        for (let k = i; k < i + 4; k++) {
          if (ids[k] === 10 || ids[k] === 11) left += weights[k];
          if (ids[k] === 17 || ids[k] === 18) right += weights[k];
        }
        if (left >= 184) feet[0] = true;
        if (right >= 184) feet[1] = true;
      }
      return {
        ...part.p,
        attributes: {
          ...part.p.attributes,
          ...surface(part, file, surfaces, shared ? world : null, replacements),
          JOINTS_0: append(ids, "VEC4", {}, 34962),
          WEIGHTS_0: append(weights, "VEC4", { normalized: true }, 34962),
        },
      };
    });
    roots.push(nodes.length);
    nodes.push({ ...(node.name ? { name: node.name } : {}), mesh: meshes.length, skin: known.get(key) });
    meshes.push({ ...mesh, primitives });
  }
  const missing = [4, 5, 6, 8, 9, 12, 13, 15, 16].filter((i) => used[i] < 0.45);
  if (!feet.every(Boolean)) throw new Error("Both feet need visible surfaces. Check the facing and hip height.");
  if (missing.length)
    throw new Error("No surface at " + missing.map((i) => NAMES[i]).join(", ") + ". Check facing and joint heights.");
  g.scene = 0;
  g.scenes = [{ nodes: roots }];
  g.nodes = nodes;
  g.meshes = meshes;
  g.skins = skins;
  // Do not carry an editable, pre-rig Build 3D program forward.
  if (g.asset.extras?.nanoodle) delete g.asset.extras.nanoodle;
  const fixes = (key) => Array.from(surfaces.values()).reduce((sum, entry) => sum + entry[key], 0);
  return {
    bytes: file.finish(replacements),
    pivots,
    used: Array.from(used),
    normalFixes: fixes("normalFixes"),
    tangentFixes: fixes("tangentFixes"),
  };
}
