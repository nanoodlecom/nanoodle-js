/** Upright bipeds. Work in fractions of height, facing +Z. Positive x is
 * the character's left. All coordinates are from the actual mesh. */
import { stance, slices } from "./stance.mjs";
import { badMesh } from "./file.mjs";

export const NAMES = [
  "Hips",
  "Spine",
  "Chest",
  "Neck",
  "Head",
  ...["Left", "Right"].flatMap((side) =>
    ["UpperArm", "LowerArm", "Hand", "UpperLeg", "LowerLeg", "Foot", "Toes"].map((bone) => side + bone),
  ),
];
export const PARENTS = [-1, 0, 1, 2, 3, 2, 5, 6, 0, 8, 9, 10, 2, 12, 13, 0, 15, 16, 17];
export const FACES = ["+Z", "-Z", "+X", "-X"];

// A long toe box can rise above the ankle. Use the same extra space when
// fitting the skin and when keeping a swinging boot clear of the other leg.
export function bootRise(points, foot) {
  const length = points[foot + 1][2] - points[foot][2];
  const shin = points[foot - 1][1] - points[foot][1];
  return Math.min(0.05, Math.max(0, length - 0.5 * shin));
}

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const median = (a, fallback) => (a.length ? a.sort((x, y) => x - y)[a.length >> 1] : fallback);
const pct = (x) => Math.round(x * 1000) / 10;
const rowCount = 101,
  columns = 401,
  mid = (columns - 1) / 2;
const center = ({ lo, hi }) => (hi + lo) * 0.5;
const armGap = (r, offset) => r.length >= 3 && r[0].hi < offset - 0.09 && r.at(-1).lo > offset + 0.09;
const armWidth = (rows, y) => {
  const r = rows[y];
  return { y, width: Math.min(r[0].hi - r[0].lo, r.at(-1).hi - r.at(-1).lo) };
};

/** Project triangle cross sections on a grid. Measure the gaps between body,
 * arms and legs, including large flat surfaces with few vertices. */
function sections(file, axis) {
  const depth = 2 - axis,
    { lo, hi, height } = file;
  const x0 = (lo[axis] + hi[axis]) / 2,
    z0 = (lo[depth] + hi[depth]) / 2;
  const pose = stance(file),
    angle = pose.axis === axis ? pose.turn : -pose.turn;
  const c = Math.cos(angle),
    sn = Math.sin(angle);
  const min = new Float32Array(columns * rowCount).fill(Infinity);
  const max = new Float32Array(min.length).fill(-Infinity);
  let budget = 12000000;
  for (const { parts } of file.pieces)
    for (const { pos, idx } of parts) {
      const scaled = new Float32Array(pos.length);
      for (let i = 0; i < pos.length; i += 3) {
        const x = (pos[i + axis] - x0) / height,
          z = (pos[i + depth] - z0) / height;
        scaled[i] = (c * x + sn * z) * mid + mid;
        scaled[i + 1] = ((pos[i + 1] - lo[1]) / height) * 100;
        scaled[i + 2] = c * z - sn * x;
      }
      for (let i = 0; i < idx.length; i += 3) {
        const a = 3 * idx[i],
          b = 3 * idx[i + 1],
          c = 3 * idx[i + 2];
        const bottom = Math.ceil(Math.min(scaled[a + 1], scaled[b + 1], scaled[c + 1]));
        const top = Math.floor(Math.max(scaled[a + 1], scaled[b + 1], scaled[c + 1]));
        for (let y = bottom; y <= top; y++) {
          let first = true,
            x1,
            z1;
          for (let j = 0; j < 3; j++) {
            const start = 3 * idx[i + j],
              end = 3 * idx[i + ((j + 1) % 3)];
            const h = scaled[start + 1],
              d = scaled[end + 1] - h;
            if (!d || h > y === h + d > y) continue;
            const t = (y - h) / d,
              x = scaled[start] + t * (scaled[end] - scaled[start]);
            const z = scaled[start + 2] + t * (scaled[end + 2] - scaled[start + 2]);
            if (first) {
              x1 = x;
              z1 = z;
              first = false;
              continue;
            }
            const l = Math.max(0, Math.round(Math.min(x1, x))),
              r = Math.min(columns - 1, Math.round(Math.max(x1, x)));
            budget -= r - l + 1;
            if (budget < 0) badMesh("Simplify the character before fitting its skeleton.");
            for (let u = l; u <= r; u++) {
              const k = y * columns + u;
              min[k] = Math.min(min[k], z1, z);
              max[k] = Math.max(max[k], z1, z);
            }
          }
        }
      }
    }
  const rows = Array.from({ length: rowCount }, (_, y) => {
    const parts = [];
    for (let u = 0; u < columns; u++) {
      const k = y * columns + u;
      if (!Number.isFinite(min[k])) continue;
      const x = (u - mid) / mid;
      if (!parts.length || x - parts.at(-1).hi > 0.012) parts.push({ lo: x, hi: x, back: min[k], front: max[k] });
      const p = parts.at(-1);
      p.hi = x;
      p.back = Math.min(p.back, min[k]);
      p.front = Math.max(p.front, max[k]);
    }
    return parts.filter((p) => p.hi - p.lo > 0.007);
  });
  const legs = rows.slice(5, 29).filter((r) => r.length === 2);
  const offset = median(
    legs.map((r) => (center(r[0]) + center(r[1])) / 2),
    0,
  );
  const z = (p) => (p.front + p.back) * 0.5;
  const zCenter = median(
    legs.slice(-10).flatMap((r) => r.map(z)),
    0,
  );
  // The toe often projects farthest in the lowest few cuts. Shoes can
  // touch in the projection even when the legs have a clear gap.
  const boots = rows
    .slice(1, 5)
    .filter((r) => r.length)
    .map((r) => (Math.max(...r.map((p) => p.front)) + Math.min(...r.map((p) => p.back))) * 0.5);
  const sign = median(boots.length >= 2 ? boots : legs.slice(0, 5).flatMap((r) => r.map(z)), 0) < zCenter ? -1 : 1;
  const origin = [...lo];
  origin[axis] = x0 + height * (c * offset - sn * zCenter);
  origin[depth] = z0 + height * (sn * offset + c * zCenter);
  const extra = (levels) =>
    slices(file, levels).map((row) =>
      row.map((p) => {
        const a = axis ? p.z : p.x,
          b = axis ? p.x : p.z;
        const w = axis ? p.d : p.w,
          d = axis ? p.w : p.d;
        const x = c * a + sn * b,
          z = c * b - sn * a;
        return { lo: x - w / 2, hi: x + w / 2, front: z + d / 2, back: z - d / 2 };
      }),
    );
  // Sample both sides of the center line. This keeps a tail, nose or
  // belt buckle from moving a joint out of the body.
  const depthAt = (y) => {
    const depths = [];
    const row = Math.round(100 * y);
    for (let r = row - 2; r <= row + 2; r++)
      for (const dx of [-0.07, -0.05, -0.03, 0.03, 0.05, 0.07]) {
        const k = r * columns + Math.round((1 + offset + dx) * mid);
        if (Number.isFinite(min[k])) depths.push((min[k] + max[k]) / 2 - zCenter);
      }
    return median(depths, NaN);
  };
  return { rows, offset, zCenter, origin, sign, c, sn, extra, depthAt };
}

export function survey(file) {
  const { hi, lo } = file;
  const { axis, turn } = stance(file);
  const { rows, sign, offset, extra } = sections(file, axis);
  const facing = FACES[axis + (sign < 0 ? 1 : 0)];
  const separate = (r) => r.some((p) => p.hi < offset) && r.some((p) => p.lo > offset);
  if (rows.slice(4, 31).filter(separate).length < 6)
    badMesh("Skeleton needs two distinct legs. Stand one upright humanoid with space between the feet, without a base.");
  const legs = rows.slice(6, 24).filter((r) => r.length === 2 && center(r[1]) - center(r[0]) < 0.55);
  if (legs.length < 5) badMesh("Stand one humanoid with both feet apart, without props or a platform.");
  let crotch = 20;
  while (crotch < 49 && rows.slice(crotch, crotch + 3).some(separate)) {
    if (rows.slice(crotch, crotch + 3).every((r) => r.some((p) => p.lo <= offset && p.hi >= offset))) break;
    crotch++;
  }
  let hips = clamp(crotch + 5, 30, 52);
  const runs = [];
  for (let y = 24; y < 81; y++) {
    const r = rows[y];
    if (armGap(r, offset)) {
      const span = (center(r.at(-1)) - center(r[0])) / 2;
      if (span <= 0.11 || span >= 0.47) continue;
      // A few slices can be hidden by a belt. A longer gap splits off
      // isolated collars, shoulder guards and pointed ears above the arm.
      if (!runs.length || y - runs.at(-1).at(-1).y > 4) runs.push([]);
      runs.at(-1).push({ y, span });
    }
  }
  let arms = runs.reduce((a, b) => (b.length > a.length ? b : a), []);
  // A pouch or belt can bridge an arm in the front projection. Include
  // the separated hand below it when the two arm spans agree.
  if (arms.length >= 5) {
    const lower = runs.find(
      (a) =>
        a.length >= 4 &&
        a.at(-1).y < arms[0].y &&
        arms[0].y - a.at(-1).y <= 15 &&
        Math.abs(a[0].y - hips) <= 13 &&
        Math.abs(a.at(-1).span - arms[0].span) <= 0.045,
    );
    if (lower) arms = lower.concat(arms);
  }
  const armsDown = arms.length >= 5 && arms[0].y < hips + 14;
  let shoulders = clamp(armsDown ? arms.at(-1).y + 8 : hips + 25, hips + 16, 81);
  const width = (r) => (r.length ? Math.min(offset - r[0].lo, r.at(-1).hi - offset) : 0);
  const shoulderWidth = Math.max(...rows.slice(shoulders - 10, shoulders + 6).map(width));
  const extended = !armsDown && shoulderWidth > 0.39;
  // On a narrow relaxed figure, hands and hips can overlap in projection.
  // Use hanging arms for these figures and refine the wrists in 3D.
  let wrists = armsDown ? Math.min(shoulders - 10, arms[0].y + 8) : extended ? shoulders - 2 : hips - 3;
  if (armsDown) {
    // The top of the gap marks the armpit. On a broad figure the shoulder
    // can sit much higher. Look for the narrowing on both sides below the
    // head. Ignore a silhouette that stays wide all the way to the ears.
    const span = Math.max(...rows.slice(shoulders - 2, shoulders + 6).map(width));
    const taper = rows.slice(shoulders, shoulders + 16).findIndex((r) => width(r) < 0.7 * span);
    const lift = clamp(taper - 8, 0, Math.min(5, 81 - shoulders));
    shoulders += lift;
    // Allow longer fingers, keeping the wrist within the measured hand.
    wrists += Math.min(3, Math.round(lift / 2));
    // Thick sleeves can merge into a vest well below the shoulder.
    // Follow the outline up to a sustained collar on a broad torso.
    // The narrower sections at the wrist matter more than finger length.
    if (taper < 0 && span > 0.2) {
      const collar = rows.findIndex(
        (r, y) =>
          y >= shoulders + 15 &&
          y <= Math.min(88, shoulders + 28) &&
          width(r) > 0 &&
          width(r) <= 0.55 * span &&
          width(rows[y + 1]) > 0 &&
          width(rows[y + 1]) <= 0.55 * span,
      );
      if (collar > 0) {
        shoulders = collar - 8;
        const thigh = median(
          legs.slice(-5).map((r) => Math.min(r[0].hi - r[0].lo, r[1].hi - r[1].lo)),
          0.1,
        );
        hips = clamp(crotch + Math.round(thigh * 50), hips, Math.min(hips + 5, 52));
        const glove = arms
          .filter((a) => a.y >= wrists && a.y <= Math.min(shoulders - 12, wrists + 10))
          .map(({ y }) => armWidth(rows, y));
        // Look for a narrow band between the palm and the sleeve.
        const cuff = glove
          .filter(
            (p, i) =>
              glove.slice(0, i).some((q) => q.width > 1.15 * p.width) && glove.slice(i + 1).some((q) => q.width > 1.1 * p.width),
          )
          .sort((a, b) => a.width - b.width)[0];
        wrists = cuff ? cuff.y + 1 : Math.min(hips, wrists + 3);
      }
    }
    // A long hand can put the initial estimate on the fingers. Look
    // for a wider palm on both sides, then the narrowing at the wrist.
    if (wrists < hips - 4) {
      const top = Math.min(wrists + 10, shoulders - 10);
      const hand = arms.filter(({ y }) => y >= wrists - 1 && y <= top).map(({ y }) => armWidth(rows, y));
      const fingers = median(
        hand.filter(({ y }) => y <= wrists + 1).map((p) => p.width),
        Infinity,
      );
      const palm = hand.filter((p) => p.y <= wrists + 5).sort((a, b) => b.width - a.width)[0];
      if (palm && palm.width > Math.max(0.075, 1.3 * fingers)) {
        const cuff = hand.find((p) => p.y >= palm.y + 2 && p.width < 0.78 * palm.width);
        if (cuff) wrists = cuff.y;
      }
    }
  }
  let reach = armsDown
    ? median(
        arms.filter((a) => Math.abs(a.y - wrists) < 4).map((a) => a.span),
        median(
          arms.slice(0, 4).map((a) => a.span),
          0.22,
        ),
      )
    : extended
      ? shoulderWidth - 0.06
      : median(rows.slice(wrists - 2, wrists + 9).map(width), 0.18) - 0.023;
  // When hands overlap the thighs in a front view, the visible gap may
  // end near the elbows. Look for two narrower arm contours in horizontal
  // sections below it. Do not infer hands from one side or a stray detail.
  if (armsDown && wrists > hips + 5 && shoulders - wrists < 20 && reach < 0.27) {
    const levels = Array.from({ length: 21 }, (_, i) => hips - 12 + i);
    const hands = [];
    for (const [i, row] of extra(levels.map((v) => v / 100)).entries()) {
      const spans = [0, 0];
      for (const p of row) {
        const w = p.hi - p.lo,
          d = p.front - p.back;
        const x = center(p) - offset,
          span = Math.abs(x);
        if (span < Math.max(0.095, reach * 0.76) || span > reach + 0.065 || Math.min(w, d) < 0.017 || Math.max(w, d) > 0.095)
          continue;
        const side = x < 0 ? 0 : 1;
        spans[side] = Math.max(spans[side], span);
      }
      if (Math.min(...spans) > 0 && Math.abs(spans[0] - spans[1]) <= 0.045) {
        hands.push({ y: levels[i], span: (spans[0] + spans[1]) / 2 });
      }
    }
    const i = hands.findIndex((h, j) => h.y < hips - 2 && hands[j + 1]?.y <= h.y + 2);
    if (i >= 0 && hands.length - i >= 6) {
      const cuff = hands[i].y + 9;
      const near = hands.filter((h) => Math.abs(h.y - cuff) <= 3);
      if (near.length >= 2 && wrists - cuff >= 5) {
        wrists = cuff;
        reach = median(
          near.map((h) => h.span),
          reach,
        );
        shoulders = Math.min(81, shoulders + 2);
      }
    }
  }
  if (!extended && !armsDown) {
    // Follow a pair of small round sections down to the hands, ignoring
    // the trunk, flat cloth and one-sided details that can hide the gap.
    const levels = Array.from({ length: 16 }, (_, i) => hips - 13 + 2 * i);
    const cuffs = [];
    for (const [idx, row] of extra(levels.map((v) => v / 100)).entries()) {
      const outer = row.filter((p) => {
        const w = p.hi - p.lo,
          d = p.front - p.back,
          x = Math.abs(center(p) - offset);
        return (
          x > Math.max(0.085, 0.67 * reach) &&
          x < reach + 0.05 &&
          Math.min(w, d) >= 0.018 &&
          Math.max(w, d) < 0.125 &&
          Math.min(w, d) >= 0.46 * Math.max(w, d)
        );
      });
      const a = outer.filter((p) => center(p) < offset),
        b = outer.filter((p) => center(p) > offset);
      if (a.length && b.length) {
        const span = (Math.max(...b.map(center)) - Math.min(...a.map(center))) / 2;
        cuffs.push({ y: levels[idx], span });
      }
    }
    if (cuffs.length >= 3 && cuffs[1].y <= cuffs[0].y + 4) {
      wrists = clamp(cuffs[0].y + 7, hips - 8, hips + 5);
      reach = median(
        cuffs.filter((p) => Math.abs(p.y - wrists) <= 4).map((p) => p.span),
        reach,
      );
      const adjust = clamp(wrists + 2 - hips, 0, 4);
      hips = Math.min(hips + adjust, 52);
      shoulders = Math.min(shoulders + adjust, 81);
    }
  }
  const fit = { facing, hips, shoulders, neck: shoulders + 7, wrists, reach: pct(clamp(reach, 0.12, 0.64)) };
  const yaw = ((axis === 0 ? -turn : turn) * 180) / Math.PI;
  return { fit, yaw, dimensions: hi.map((v, i) => pct((v - lo[i]) / file.height)), armGaps: armsDown };
}

/** Only numeric landmarks and a cardinal facing may cross the model boundary. */
export function checkedFit(text) {
  let plan;
  try {
    plan = JSON.parse(text);
  } catch {
    throw new Error("Keep the fitting plan valid JSON.");
  }
  const f = plan?.fit;
  if (
    !f ||
    Object.keys(plan).length !== 1 ||
    Object.keys(f).length !== 6 ||
    text.match(/:/g)?.length !== 7 ||
    !FACES.includes(f.facing) ||
    !["hips", "shoulders", "neck", "wrists", "reach"].every((k) => Number.isFinite(f[k]))
  )
    throw new Error("Set fit to facing, hips, shoulders, neck, wrists and reach. Use the listed axes and numbers only.");
  if (
    f.hips < 24 ||
    f.hips > 58 ||
    f.shoulders < f.hips + 12 ||
    f.shoulders > 84 ||
    f.neck < f.shoulders + 1 ||
    f.neck > Math.min(89, f.shoulders + 15) ||
    f.wrists < 14 ||
    f.wrists > f.shoulders + 8 ||
    f.reach < 10 ||
    f.reach > 70
  )
    throw new Error("Check the joint order and give distances as percentages of total height.");
  return f;
}

// A cuff can be free while a loose sleeve joins the torso below the
// elbow. Find two visible gaps, then trace both contours in depth until
// either joins the body. The hand regions must stop below that join.
function sleeveCut(rows, offset, lateral, extra, span, wrist, elbow) {
  const top = Math.floor(elbow * 100);
  if (armGap(rows[top], offset)) return elbow;
  let i = top - 1;
  const bottom = Math.ceil((wrist + 0.02) * 100);
  while (i >= bottom && !(armGap(rows[i], offset) && armGap(rows[i - 1], offset))) i--;
  if (i < bottom) return elbow;
  const levels = Array.from({ length: top - i }, (_, j) => (i + 1 + j) / 100);
  let cut = i / 100;
  for (const [k, ring] of extra(levels).entries()) {
    const free = [1, -1].every((side) =>
      ring.some((p) => {
        const distance = side * lateral(p),
          width = p.hi - p.lo;
        return distance > 0.6 * span && distance < 1.25 * span && width > 0.03 && width < 0.72 * span && p.front - p.back > 0.03;
      }),
    );
    if (!free) break;
    cut = levels[k];
  }
  return cut;
}

/** Find the remaining pivots inside the measured slices. Never use mesh names. */
export function landmarks(file, fit) {
  const { facing } = fit,
    axis = facing[1] === "Z" ? 0 : 2;
  const { rows, origin, offset, zCenter, c, sn, extra, depthAt } = sections(file, axis);
  const sx = (axis ? -1 : 1) * (facing[0] === "-" ? -1 : 1),
    sz = facing[0] === "-" ? -1 : 1;
  const h = file.height;
  const local = (x, y, z) => [
    (sx * (c * ((axis ? z : x) - origin[axis]) + sn * ((axis ? x : z) - origin[2 - axis]))) / h,
    (y - origin[1]) / h,
    (sz * (c * ((axis ? x : z) - origin[2 - axis]) - sn * ((axis ? z : x) - origin[axis]))) / h,
  ];
  const s = fit.shoulders / 100,
    hip = fit.hips / 100,
    neck = fit.neck / 100,
    wrist = fit.wrists / 100;
  const at = (y, d = 2) => rows.slice(Math.max(0, Math.round(y * 100) - d), Math.round(y * 100) + 1 + d).flat();
  const lateral = (p) => (center(p) - offset) * sx,
    sagittal = (p) => ((p.back + p.front) / 2 - zCenter) * sz;
  const core = (p) => p.lo < offset && p.hi > offset;
  const z = (y) => {
    const projected = median(at(y).filter(core).map(sagittal), 0);
    const inside = depthAt(y) * sz;
    return clamp(Math.abs(inside - projected) > 0.025 ? inside : projected, -0.09, 0.09);
  };
  const back = z((hip + s) / 2);
  const pts = [
    [0, hip, z(hip)],
    [0, hip + 0.35 * (s - hip), back],
    [0, hip + 0.77 * (s - hip), z(s - 0.04)],
    [0, neck, z(neck)],
    [0, neck + 0.24 * (1 - neck), z(neck + 0.08)],
  ];
  let torso = median(
    at((s + hip) / 2)
      .filter(core)
      .map((p) => (p.hi - p.lo) / 2),
    0.107,
  );
  torso = clamp(torso, 0.052, 0.21);
  const upper = median(
    at(s)
      .filter(core)
      .map((p) => (p.hi - p.lo) / 2),
    torso + 0.05,
  );
  const horizontal = wrist >= s - 0.08;
  const span = fit.reach / 100;
  const close = !horizontal && (torso > span * 0.77 || (span < 0.15 && torso > span * 0.58));
  if (close) torso = span * 0.62;
  const shoulder = horizontal ? torso * 1.08 : clamp(upper * 0.72, torso * 0.91, torso + 0.052);
  if (
    Math.hypot(span - shoulder, wrist - s) < 0.095 ||
    span >
      Math.max(
        ...rows
          .slice(Math.round(wrist * 100) - 6, Math.round(wrist * 100) + 7)
          .flat()
          .map((p) => Math.max(p.hi - offset, offset - p.lo)),
      ) +
        0.026
  )
    throw new Error("The wrists miss the body. Measure reach from the center to one wrist.");
  // A fit can swap the wrist height with its horizontal reach, leaving
  // both hands on the shins. Permit unusually long arms only if the mesh
  // has separate limb sections there, even when they overlap in projection.
  if (hip - wrist > 0.18 && s - wrist > 0.44) {
    const near = extra([wrist - 0.02, wrist, wrist + 0.02, wrist + 0.04]);
    const distinct = near.some((r) =>
      [1, -1].every((side) => {
        const pieces = r.filter((p) => side * lateral(p) > 0);
        return pieces.length >= 2 && pieces.some((p) => Math.abs(side * lateral(p) - span) < 0.065);
      }),
    );
    if (!distinct)
      throw new Error("The wrists fall on the legs. Measure wrist height from the feet and reach from the center to one hand.");
  }
  const elbow = (s + wrist) * 0.5;
  const cut = !horizontal && !close && shoulder > 0.17 ? sleeveCut(rows, offset, lateral, extra, span, wrist, elbow) : elbow;
  const covered = cut < elbow;
  const elbowBand = Math.min(elbow, cut + 0.025);
  const joints =
    close || covered ? extra([wrist - 0.02, wrist, wrist + 0.02, elbowBand - 0.02, elbowBand, elbowBand + 0.02]) : [];
  const depths = (y, s) =>
    (y === wrist ? joints.slice(0, 3) : joints.slice(3))
      .flat()
      .filter(
        (p) => s * lateral(p) > 0.65 * span && s * lateral(p) < 1.27 * span && p.hi - p.lo >= 0.02 && p.front - p.back >= 0.02,
      );
  const turn =
    close || covered
      ? clamp((median(depths(wrist, 1).map(sagittal), back) - median(depths(wrist, -1).map(sagittal), back)) * 0.3, -0.04, 0.04)
      : 0;
  for (const side of [1, -1]) {
    const arm = (y) => {
      if (!close && !covered) return at(y).filter((p) => !core(p) && side * lateral(p) > 0.1);
      return depths(y, side);
    };
    const bend = (shoulder + span) * 0.5;
    const ex = horizontal
      ? bend
      : clamp(
          median(
            arm(elbow).map((p) => side * lateral(p)),
            bend,
          ),
          bend - 0.032,
          bend + 0.032,
        );
    const shoulderZ = (covered ? pts[2][2] : back) + turn * side;
    const elbowZ = (p) =>
      close && p.front - p.back > 2 * (p.hi - p.lo)
        ? ((sz === 1 ? p.front : p.back) - zCenter) * sz - (p.hi - p.lo) / 2
        : sagittal(p);
    const ez = horizontal ? back : median(arm(elbow).map(elbowZ), shoulderZ);
    const wz = horizontal ? back : median(arm(wrist).map(sagittal), ez);
    pts.push([side * shoulder, s, shoulderZ], [side * ex, elbow, ez], [side * span, wrist, wz]);
    const ankle = clamp(hip * 0.17, 0.047, close ? 0.063 : 0.093),
      knee = hip * 0.55;
    const leg = (y) => at(y).filter((p) => !core(p) && side * lateral(p) > 0);

    const ax = median(
      leg(ankle + 0.045).map((p) => side * lateral(p)),
      0.075,
    );
    const shin = leg(knee).filter((p) => Math.abs(side * lateral(p) - ax) < 0.075);
    const kx = median(
      shin.map((p) => side * lateral(p)),
      ax,
    );
    const az = median(leg(ankle + 0.045).map(sagittal), 0);
    const kz = median(shin.map(sagittal), az);
    const boot = leg(close ? 0.024 : 0.037);
    const toe = median(
      boot.map((p) => ((sz === 1 ? p.front : p.back) - zCenter) * sz),
      az + 0.1,
    );
    // Narrow boots often splay. Aim at the forefoot, keeping the joint
    // inside the shoe even when the ankle and toe are not aligned.
    const tx = close
      ? clamp(
          median(
            boot.map((p) => side * lateral(p)),
            ax,
          ),
          ax - 0.04,
          ax + 0.04,
        )
      : ax;
    pts.push(
      [side * clamp(kx * 0.78, 0.033, torso * 0.8), hip, z(hip)],
      [side * kx, knee, kz],
      [side * ax, ankle, az],
      [side * tx, ankle * 0.44, az + clamp((toe - az) * 0.72, 0.036, 0.13)],
    );
  }
  if (pts.some((p) => p.some((v) => !Number.isFinite(v)))) throw new Error("Could not locate every joint.");
  // Find where the shared surface of the pelvis divides into the two
  // thighs. Stop at the knees if the clothes bridge the legs that far.
  let seam = hip;
  for (let i = Math.round(hip * 100); i > pts[9][1] * 100; i--) {
    const spans = rows[i].some((r) => r.lo < offset - 0.022 && r.hi > offset + 0.022);
    if (!spans) break;
    seam = (i - 0.5) / 100;
  }
  return { seam, cut, covered, pts, origin, sx, sz, c, sn, axis, torso, local, height: h, close };
}
