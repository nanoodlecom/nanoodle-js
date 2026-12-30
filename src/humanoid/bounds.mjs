// Fit a small number of spheres to the surface of a standing rig. They
// are measured again when opening a saved GLB, in units of body height.
// The hierarchy and the GLB format stay the same.
// Game also embeds this function in a standalone page.
export function bodyBounds(pivots, height, count) {
  const clamp = (x, low, high) => Math.max(low, Math.min(high, x));
  const sub = (a, b) => a.map((v, k) => v - b[k]);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const at = (sorted, p) => sorted[Math.round((sorted.length - 1) * p)];
  const quantile = (points, value, p) => at(Float64Array.from(points, value).sort(), p);

  // The middle of the range is stable across uneven tessellation. Trim
  // outliers so a few misassigned vertices do not create a huge glove.
  function center(points, trim = 0.03) {
    return [0, 1, 2].map((k) => {
      const a = Float64Array.from(points, (p) => p[k]).sort();
      return 0.5 * (at(a, trim) + at(a, 1 - trim));
    });
  }

  const torso = [],
    head = [],
    sleeves = [[], []],
    legs = [[], []];
  const regions = [torso, torso, torso, head, head];
  for (const k of [0, 1]) regions.push(null, sleeves[k], sleeves[k], legs[k], legs[k], legs[k], legs[k]);
  // Bound the extra work for very dense meshes. Skin validation and the
  // supporting soles still use every vertex, including those skipped here.
  const step = Math.max(1, Math.ceil(count / 65536));
  let index = 0;
  function sample(inverse, positions, v, weights, joints) {
    if (index++ % step !== 0) return;
    let best = 4 * v;
    for (let k = best + 1; k < 4 * v + 4; k++) if (weights[k] > weights[best]) best = k;
    const region = regions[joints[best]];
    if (!region) return;
    const x = positions[3 * v],
      y = positions[3 * v + 1],
      z = positions[3 * v + 2];
    const p = [0, 1, 2].map(
      (k) => (inverse[k] * x + inverse[4 + k] * y + inverse[8 + k] * z + inverse[12 + k]) / height + pivots[0][k],
    );
    if (p.every((x) => Math.abs(x) < 2)) region.push(p);
  }

  function finish() {
    const body = [],
      arms = [[], []];
    function sphere(target, points, origin, bone, min, max, percentile = 0.986) {
      const radius = quantile(
        points,
        (p) => {
          const x = p[0] - origin[0],
            y = p[1] - origin[1],
            z = p[2] - origin[2];
          return Math.sqrt(x * x + y * y + z * z);
        },
        percentile,
      );
      target.push({ bone, c: sub(origin, pivots[bone]), r: clamp(radius, min, max) });
    }
    const shoulder = (pivots[5][0] - pivots[12][0]) / 2;
    const base = pivots[0][1],
      neck = pivots[3][1],
      h = 1 - neck;
    // Use separate slices for belt, stomach, chest and collar. Keep their
    // centers on the symmetry plane even with a bag on one side.
    function slice(cloud, y, half, bone, min, max, percentile) {
      const band = cloud.filter((p) => Math.abs(p[1] - y) < half);
      if (band.length < 4) return;
      sphere(body, band, [0, y, center(band)[2]], bone, min, max, percentile);
    }
    for (const [t, bone] of [
      [0.11, 0],
      [0.4, 1],
      [0.66, 2],
      [0.86, 2],
    ])
      slice(torso, base + (neck - base) * t, (neck - base) * 0.155, bone, 0.028, Math.min(0.22, shoulder * 1.36));
    for (const [t, bone, r] of [
      [-0.016, 3, 0.43],
      [0.21, 4, 0.52],
      [0.45, 4, 0.6],
      [0.68, 4, 0.56],
    ])
      slice(head, neck + h * t, h * 0.135, bone, 0.022, h * r, 0.973);

    // When the shoulders span more than a third of standing height,
    // the collar can extend well past the spheres along the spine.
    // Cover the front and back separately to keep space by the cheek.
    const broad = shoulder > 0.17;
    if (broad) {
      for (const sign of [-1, 1]) {
        const collar = head.filter((p) => p[1] < neck + 0.18 * h && sign * p[0] > shoulder * 0.72);
        if (collar.length < 8) continue;
        const z = center(collar)[2];
        for (const dir of [-1, 1]) {
          const band = collar.filter((p) => dir * (p[2] - z) > 0);
          if (band.length >= 4) sphere(body, band, center(band), 3, 0.012, 0.06);
        }
      }
    }

    // Long ears and wide hair need room without pushing a guard away
    // from the whole face. Follow the shape of each protrusion.
    for (const sign of [-1, 1]) {
      const side = head.filter((p) => sign * p[0] > 0.35 * h && p[1] > neck + 0.18 * h);
      if (side.length < 4) continue;
      const edge = quantile(side, (p) => sign * p[0], 0.998);
      if (edge < 0.5 * h) continue;
      const slices = Math.min(5, Math.ceil((edge - 0.35 * h) / 0.04)),
        width = (edge - 0.35 * h) / slices;
      for (let i = 0; i < slices; i++) {
        const x = 0.35 * h + width * (i + 0.5);
        const band = side.filter((p) => Math.abs(sign * p[0] - x) < width * 0.65);
        if (band.length >= 4) sphere(body, band, center(band, 0.018), 4, 0.012, Math.min(0.355 * h, 0.071), 0.982);
      }
    }

    for (const k of [0, 1]) {
      const j = 6 + 7 * k;
      const elbow = pivots[j],
        axis = sub(pivots[j + 1], elbow),
        length = Math.sqrt(dot(axis, axis));
      const along = (p) =>
        ((p[0] - elbow[0]) * axis[0] + (p[1] - elbow[1]) * axis[1] + (p[2] - elbow[2]) * axis[2]) / (length * length);
      // Include the fist past the wrist. The hand follows the forearm.
      const reach = sleeves[k].length ? clamp(quantile(sleeves[k], along, 0.988), 1, 2.25) : 1;
      const excess = (reach - 1) * length - 0.11;
      const end = excess > 0 ? reach : Math.min(reach, 1.79);
      for (let i = 0; i < 4; i++) {
        const band = sleeves[k].filter((p) => Math.abs(along(p) - (end * (i + 0.5)) / 4) < end * 0.152);
        if (band.length >= 4) sphere(arms[k], band, center(band), j, 0.019, Math.min(0.109, length * 0.55));
      }
      // Leave extra room around the fingers if the glove extends
      // beyond the usual wrist envelope. Only the last slices travel
      // the full arc as the forearm turns.
      if (excess > 0) {
        const allowance = Math.min(0.016, excess * 0.8);
        for (const ball of arms[k].slice(-2)) ball.r += allowance;
      }
      // On a stagger or a deep bow the knee can approach a passing hand.
      const outer = Math.min(0.108, (pivots[8][0] - pivots[15][0]) * 0.64);
      for (const bone of [j + 2, j + 3]) {
        const start = pivots[bone][1],
          len = start - pivots[bone + 1][1];
        for (const t of bone === j + 2 ? [0.2, 0.52, 0.84] : [0, 0.19, 0.5]) {
          const y = start - len * t;
          const band = legs[k].filter((p) => Math.abs(p[1] - y) < 0.17 * len);
          if (band.length < 4) continue;
          const c = center(band);
          c[1] = y;
          sphere(body, band, c, bone, 0.018, outer);
        }
      }
    }
    // A turn sweeps a wider arc between keys. Allow a little extra space.
    if (broad) for (const b of body) b.r += 0.0035;
    return { body, arms, broad };
  }
  return { sample, finish };
}
