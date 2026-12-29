/** A neutral morph rig. Its primitive controls are independent of the acoustic
 * classifier, the gesture models and the line that will eventually be played. */
import { bounds, coordinates, normals, addSurface } from "./geometry.mjs";
import { nativeNames, nativeReady, LABELS, UNITS } from "./fit.mjs";
import { generate, retarget } from "./generate.mjs";
import { invalid } from "./file.mjs";
import { mouthMask } from "./islands.mjs";
import { rigidParts } from "./joint.mjs";

const sat = (n) => Math.max(0, Math.min(1, n));
const zero = [0, 0, 0];
const channels = {
  head: ["jawOpen"],
  eyes: ["blinkLeft", "blinkRight"],
  leftEye: ["blinkLeft"],
  rightEye: ["blinkRight"],
  leftBrow: ["browUp", "browDown"],
  rightBrow: ["browUp", "browDown"],
};
const mouth = UNITS.filter((name) => !/^(?:brow|blink)/.test(name));

/** Recover a lip centre line from an artist's curved mouth. A single flat split
 * would incorrectly open both halves of an upturned corner in one direction. */
function profile(pieces, box) {
  const count = 64,
    low = Array(count + 1).fill(Infinity),
    high = low.map(() => -Infinity);
  const column = (x) => Math.round(count * sat((x - box.min[0]) / box.size[0]));
  for (const p of pieces)
    for (let j = 0; j < p.positions.length; j += 3) {
      if (p.mask && !p.mask[j / 3]) continue;
      const [x, y] = p.frame.point(p.positions, j),
        i = column(x);
      low[i] = Math.min(y, low[i]);
      high[i] = Math.max(y, high[i]);
    }
  return (x, y) => {
    const i = column(x);
    if (!Number.isFinite(low[i]) || high[i] - low[i] < box.size[0] * 0.00001)
      return 2 * sat((y - box.min[1]) / Math.max(box.size[1], 1e-9)) - 1;
    return 2 * sat((y - low[i]) / (high[i] - low[i])) - 1;
  };
}

// A curved line made of tubes can have only one point per column. Do
// not split that line at the bounding box or let isolated columns alternate
// between upper and lower lip. Fit a quadratic to the stroke in face space.
// The signed residual preserves the round cross section as the line opens.
function stroke(pieces, area) {
  const w = area.size[0];
  if (area.size[1] < 0.18 * w) return;
  let n = 0,
    s1 = 0,
    s2 = 0,
    s3 = 0,
    s4 = 0,
    y0 = 0,
    y1 = 0,
    y2 = 0,
    yy = 0,
    low = Infinity,
    high = -Infinity;
  for (const p of pieces)
    for (let j = 0; j < p.positions.length; j += 3) {
      if (p.mask && !p.mask[j / 3]) continue;
      const q = p.frame.point(p.positions, j);
      const u = (2 * (q[0] - area.mid[0])) / w,
        v = (q[1] - area.mid[1]) / w,
        a = u * u;
      n++;
      if (Math.abs(u) <= 0.22) {
        low = Math.min(low, v);
        high = Math.max(high, v);
      }
      s1 += u;
      s2 += a;
      s3 += a * u;
      s4 += a * a;
      y0 += v;
      y1 += u * v;
      y2 += a * v;
      yy += v * v;
    }
  if (n < 12) return;
  const a = s2 - (s1 * s1) / n,
    b = s3 - (s1 * s2) / n,
    c = s4 - (s2 * s2) / n;
  const d = y1 - (y0 * s1) / n,
    e = y2 - (y0 * s2) / n,
    det = a * c - b * b;
  if (det < 1e-7) return;
  const tilt = (d * c - e * b) / det,
    curve = (a * e - b * d) / det,
    mid = (y0 - tilt * s1 - curve * s2) / n;
  const radius = Math.sqrt(Math.max(0, (2 * (yy - y0 * mid - y1 * tilt - y2 * curve)) / n));
  if (Math.abs(curve) < 0.08 || radius < 0.004 || radius > 0.25) return;
  // At a steeply rising corner the vertical radius also includes the
  // slope of the line. Estimate thickness close to the horizontal tangent.
  const half = (high - low) * 0.5;
  if (half > radius * 0.42 && half < radius * 1.25) {
    const centre = (high + low) * 0.5;
    return { mid: centre, tilt, curve: curve + mid - centre, radius: half };
  }
  return { mid, tilt, curve, radius };
}

function motion(role, control, point, frame) {
  const [x, y, z] = point,
    { box, line, area, inner } = frame;
  const w = box.size[0],
    u = ((x - box.mid[0]) * 2) / w,
    a = Math.abs(u),
    v = (y - box.mid[1]) / w;
  if (role === "head") {
    // Soft chin follow, restricted to the front. Do not stretch the skull.
    const fall =
      sat((-v - 0.04) * 3) * sat((1.65 - a) * 1.9) * sat(2.2 + 3 * v) * sat(((z - box.mid[2]) / w) * 1.8 + 1.16);
    return [0, -w * 0.115 * fall, -w * 0.034 * fall];
  }
  if (role.endsWith("Eye") || role === "eyes") {
    if (role === "eyes" && x >= area.mid[0] !== (control === "blinkLeft")) return zero;
    const eye = frame.eyes?.[control] ?? area;
    const [cx, cy, cz] = eye.mid,
      unit = (x - cx) / Math.max(eye.size[0], 1e-6);
    // The widest shell makes the closed lid. Recess the iris and glints
    // behind it at closure. Leave a narrow curved rim.
    const lid = frame.lid;
    return [
      0,
      0.42 * eye.size[1] * (unit * unit - 0.17) - (y - cy) * (lid ? 0.921 : 0.982),
      -(z - cz) * 0.54 + (lid ? 0.31 : -0.16) * eye.size[0],
    ];
  }
  if (role.endsWith("Brow")) {
    const rel = ((x - area.mid[0]) / Math.max(area.size[0], 1e-6)) * (role === "leftBrow" ? 1 : -1);
    const up = control === "browUp";
    return [0, w * (up ? 0.105 - 0.09 * rel : -0.078 + 0.18 * rel), w * (up ? -0.014 : 0.04)];
  }
  const top = role === "upperLip",
    bottom = role === "lowerLip",
    tongue = role === "tongue",
    teeth = role === "teeth";
  const arc = frame.stroke;
  const residual = arc ? v - (arc.mid + arc.tilt * u + arc.curve * u * u) : 0;
  const edge = top
    ? 1
    : bottom
      ? -1
      : arc
        ? Math.tanh(residual / (arc.radius * Math.hypot(1, 4 * arc.curve * u + 2 * arc.tilt)))
        : line[role](x, y);
  const curve = Math.sqrt(Math.max(0, 1 - u * u));
  const row = 2 * sat((x - area.min[0]) / Math.max(area.size[0], 1e-6)) - 1;
  const taper = Math.sqrt(Math.max(0, 1 - row * row));
  let dx = 0,
    dy = 0,
    dz = 0;
  if (control === "mouthStretch") dx = u * 0.099;
  else if (control === "mouthPucker") {
    dx = -u * 0.286;
    dy = arc ? -0.7 * (v + 0.024) + 0.12 * (1 - u * u) * edge : -0.093 * u * u;
    dz = 0.073 + 0.057 * curve;
  } else if (control === "smile") {
    dx = 0.043 * u;
    dy = 0.16 * u * u - 0.024;
    dz = 0.045 * u * u;
  } else if (control === "frown") dy = arc ? -(0.15 + Math.max(0, arc.curve)) * u * u + 0.065 : -0.15 * u * u + 0.016;
  else if (control === "mouthPress") {
    dy = arc ? -0.57 * residual : -Math.max(-0.08, Math.min(0.08, v - 0.036 * u * u)) * 0.53;
    dz = inner ? -0.015 : 0.01;
  } else if (control === "jawOpen") {
    if (teeth) {
      dy = (0.01 + 0.048 * edge) * taper;
      dz = 0.042;
    } else if (tongue) {
      dy = (-0.211 + 0.069 * edge) * taper - 0.062;
      dz = 0.058;
    } else if (arc) {
      const shape = 1 - u * u;
      dy = arc.tilt * u - 0.054 + shape * (-0.062 + 0.36 * edge) + 0.16 * u * u * residual - v;
    } else dy = curve * (-0.14 + 0.217 * edge);
  } else if (control === "upperLipRaise") {
    if (teeth) {
      dy = (0.003 + 0.023 * edge) * taper;
      dz = 0.052;
    } else if (!tongue) dy = 0.084 * curve * (0.5 + 0.5 * edge);
  } else if (control === "lipBite") {
    if (teeth) {
      dy = (0.014 + 0.02 * edge) * taper;
      dz = 0.042;
    } else if (!tongue) {
      dy = 0.03 * curve;
      dz = 0.009 * edge;
    }
  } else if (control === "tongueUp" && tongue) {
    dy = (0.049 + 0.021 * edge) * taper;
    dz = 0.066;
  } else return zero;
  // A conservative surface tangent keeps the inner strips in front as a smile
  // climbs the cheek. Never displace the rest state.
  if (dy > 0) dz += dy * 0.47;
  return [w * dx, w * dy, w * dz];
}

function collect(file, plan) {
  const roles = {},
    taken = new Set(),
    selected = new Set(Object.values(plan.parts).map((v) => (Array.isArray(v) ? v[0] : v)));
  let vertices = 0;
  for (const [role, selectedPart] of Object.entries(plan.parts)) {
    const selection = Array.isArray(selectedPart) ? selectedPart : null;
    const pending = [selection ? selection[0] : selectedPart],
      parts = [];
    while (pending.length) {
      const i = pending.pop();
      if (taken.has(i)) invalid("Choose non-overlapping facial parts.");
      taken.add(i);
      const item = file.nodes.get(i);
      if (item) {
        if (role === "head" && plan.anchor && item.node.skin != null && !item.targets) {
          for (const piece of item.parts) vertices += piece.positions.length / 3;
          if (vertices > 350000) invalid("Simplify the face to at most 350,000 vertices.");
          parts.push(...rigidParts(file, item, plan.front));
          continue;
        }
        if (item.targets || item.node.skin != null)
          invalid("Keep existing shape keys or bones by fitting a named facial rig.");
        const frame = coordinates(file.world.get(i), plan.front);
        for (const [j, piece] of item.parts.entries()) {
          vertices += piece.positions.length / 3;
          if (vertices > 350000) invalid("Simplify the face to at most 350,000 vertices.");
          const mask = selection ? (j === selection[1] ? mouthMask(piece, selection[2]) : new Uint8Array(0)) : null;
          parts.push({ ...piece, frame, mask });
        }
      }
      if (!selection && (role !== "head" || !item))
        for (const child of file.g.nodes[i].children ?? []) if (!selected.has(child)) pending.push(child);
    }
    if (!parts.length) invalid("The chosen " + role + " has no surface.");
    roles[role] = parts;
  }
  if (plan.anchor) {
    const joint = roles.head[0].joint;
    Object.assign(roles, addSurface(file, joint ?? plan.parts.head, roles.head, plan.anchor, plan.front));
    if (joint != null) delete roles.head;
  }
  return roles;
}

function deform(file, plan) {
  const roles = collect(file, plan),
    box = bounds(roles.mouth ?? [...roles.upperLip, ...roles.lowerLip]);
  if (!(box.size[0] > 1e-7) || box.size[1] > box.size[0] * 1.6) invalid("Check mouth width and facing direction.");
  const line = {};
  const bindings = [];
  const shares = new Map();
  for (const n of file.g.nodes) if (n.mesh != null) shares.set(n.mesh, (shares.get(n.mesh) || 0) + 1);
  for (const [role, parts] of Object.entries(roles)) {
    const names = channels[role] || mouth,
      area = bounds(parts);
    line[role] = profile(parts, area);
    const frame = { area, box, line, inner: ["teeth", "tongue"].includes(role) };
    if (role === "mouth") frame.stroke = stroke(parts, area);
    if (role === "eyes") {
      frame.eyes = {
        blinkLeft: bounds(parts, (q) => q[0] >= area.mid[0]),
        blinkRight: bounds(parts, (q) => q[0] < area.mid[0]),
      };
    }
    const byNode = new Map();
    for (const part of parts) {
      if (!byNode.has(part.id)) byNode.set(part.id, []);
      byNode.get(part.id).push(part);
    }
    for (const [id, group] of byNode) {
      const { node, mesh } = file.nodes.get(id);
      const out = shares.get(node.mesh) > 1 ? JSON.parse(JSON.stringify(mesh)) : mesh;
      if (out !== mesh) node.mesh = file.g.meshes.push(out) - 1;
      if (role.endsWith("Eye")) frame.lid = bounds(group).size[1] >= 0.97 * area.size[1];
      const deltas = group.map((piece) => {
        const { positions, frame: xyz, idx, mask } = piece;
        if (mask?.length === 0) return {};
        if (role === "eyes") frame.lid = bounds([piece]).size[1] >= 0.85 * area.size[1];
        const results = {},
          rest = normals(positions, idx);
        for (const name of names) {
          const data = new Float32Array(positions.length);
          for (let i = 0; i < data.length; i += 3) {
            if (mask && !mask[i / 3]) continue;
            const change = motion(role, name, xyz.point(positions, i), frame);
            if (change !== zero) data.set(xyz.local(change), i);
          }
          if (!data.some((v) => v !== 0)) continue;
          const posed = normals(
            positions.map((v, k) => v + data[k]),
            idx,
          );
          results[name] = { data, normal: posed.map((v, k) => v - rest[k]) };
        }
        return results;
      });
      const active = names.filter((name) => deltas.some((r) => r[name]));
      if (!active.length) continue;
      out.extras = { ...out.extras, targetNames: active };
      out.weights = active.map(() => 0);
      for (const [i, p] of out.primitives.entries())
        p.targets = active.map((name) => {
          const change = deltas[i][name];
          if (!change) return { POSITION: file.zeros(group[i].positions.length / 3) };
          const target = { POSITION: file.append(change.data, 3, 34962) };
          if (p.attributes.NORMAL != null && change.normal.some((v) => Math.abs(v) > 1e-6))
            target.NORMAL = file.append(change.normal, 3, 34962);
          return target;
        });
      bindings.push([id, active]);
    }
  }
  return bindings;
}

export function rigFace(file, plan) {
  const bindings = plan.keys.length ? plan.keys.map((id) => [id, nativeNames(file.nodes.get(id))]) : deform(file, plan);
  if (bindings.length > 128 || !nativeReady(bindings.flatMap(([, names]) => names)))
    invalid("The chosen parts cannot open the mouth.");
  const rig = { version: 1, front: plan.front, bindings };
  // Dense capture rigs typically use a very large full jaw excursion.
  // Keep authored gesture weights in the conversational part of that range.
  const keys = new Set(bindings.flatMap(([, names]) => names));
  if (
    plan.keys.length &&
    ["jawOpen", "mouthPucker", "mouthStretch", "upperLipRaise", "smile", "blinkLeft", "blinkRight"].every((k) =>
      keys.has(k),
    )
  )
    rig.profile = "capture";
  rig.poses = retarget(rig, generate());
  const asset = file.g.asset;
  asset.extras = { ...asset.extras, nanoodleFace: rig };
  return { bytes: file.finish(), rig };
}

export function readRig(file) {
  const rig = file.g.asset.extras?.nanoodleFace;
  if (
    rig?.version !== 1 ||
    !["+Z", "-Z", "+X", "-X"].includes(rig.front) ||
    !Array.isArray(rig.bindings) ||
    rig.bindings.length > 128
  )
    invalid("Connect a GLB from Face Rig to Lip Sync 3D.");
  const ids = new Set(),
    controls = new Set();
  for (const row of rig.bindings) {
    if (!Array.isArray(row) || row.length !== 2) invalid("Invalid face controls.");
    const [id, names] = row,
      item = file.nodes.get(id);
    if (
      !item ||
      ids.has(id) ||
      !Array.isArray(names) ||
      names.length !== item.targets ||
      !names.every((k) => k === null || LABELS.includes(k))
    )
      invalid("The face controls no longer match this model. Fit the original GLB again.");
    ids.add(id);
    for (const name of names) if (name) controls.add(name);
  }
  if (!nativeReady([...controls])) invalid("The fitted face needs a jaw or all five vowel controls.");
  return rig;
}
