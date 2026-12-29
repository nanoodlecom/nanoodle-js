/** Draw one transparent frame on a blank square. The maker serializes this
 * function into a sandbox, so it closes over no module or browser state. */
export function draw(ctx, t, { dna, controls, colors }) {
  const { sin, cos, PI, pow, round, max, min, floor, hypot } = Math;
  const TAU = 2 * PI, time = t - floor(t), turn = time * TAU;
  const { night, deep, main, edge, bright, hot, ice } = colors;
  const [order, reach, width, curl, scatter, grain, count, tilt, , , core, squash, flare, speed, bias, phase] = controls;

  // Interpolate the learned cyclic tracks with matching tangents at the seam.
  function curve(track) {
    const key = time * 12, i = floor(key), b = key - i;
    const at = (j) => controls[16 + 12 * track + (i + j + 12) % 12];
    const [p, q, r, s] = [at(-1), at(0), at(1), at(2)];
    return q + 0.5 * b * (r - p + b * (2 * p - 5 * q + 4 * r - s + b * (3 * (q - r) + s - p)));
  }
  const breath = curve(0), twist = curve(1), flash = curve(2), wave = curve(3);
  const b = dna.spell === dna.blendWith ? 0 : dna.blend / 100;
  const power = dna.intensity / 100, strength = 0.45 + 0.79 * power + 0.13 * flash;
  const angle = twist * 0.32 + phase * 0.7, spin = turn * (speed > 0.54 ? 2 : 1);
  const radius = 1 + reach * 0.1 + wave * 0.13, size = 1 + width * 0.36;
  const arms = 6 + round(order * 3), spread = 1 + scatter * 0.52;
  const sparks = round((61 + 30 * count) * (0.57 + 0.7 * power));
  const rand = (index) => {
    let h = Math.imul(index + 1, 0x9e3779b1) + Math.imul(dna.seed + 13, 0x7feb352d);
    h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
    h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  };
  const cycle = (v) => v - floor(v);
  const polar = (a, r) => [r * cos(a), r * sin(a)];
  const around = (x, y, a, f) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    f();
    ctx.restore();
  };
  const alpha = (a) => max(0, min(1, a));
  const fade = (c, a) => c + round(alpha(a) * 255).toString(16).padStart(2, "0");
  function fill(c, a = 1) {
    if (a <= 0) return;
    const old = ctx.globalAlpha;
    ctx.globalAlpha *= alpha(a);
    ctx.fillStyle = c;
    ctx.fill();
    ctx.globalAlpha = old;
  }
  function stroke(c, w, a = 1) {
    if (a <= 0 || w <= 0) return;
    const old = ctx.globalAlpha;
    ctx.globalAlpha *= alpha(a);
    ctx.strokeStyle = c;
    ctx.lineWidth = w;
    ctx.stroke();
    ctx.globalAlpha = old;
  }
  function disk(x, y, r, c, a = 1) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    fill(c, a);
  }
  function halo(x, y, r, c, a) {
    if (a <= 0.001 || r < 0.1) return;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, c);
    g.addColorStop(0.24, fade(c, 0.68));
    g.addColorStop(0.58, fade(c, 0.22));
    g.addColorStop(1, fade(c, 0));
    disk(x, y, r, g, a * strength);
  }
  function ring(r, c, w, a = 1, start = 0, extent = TAU) {
    ctx.beginPath();
    ctx.arc(0, 0, r, start, start + extent);
    stroke(c, w, a);
  }
  function path(points) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
  }
  function glint(x, y, r, a = 1, rot = 0) {
    halo(x, y, r * 1.9, bright, a * 0.7);
    around(x, y, rot, () => {
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const h = i % 2 === 0 ? 1 : 0.7;
        ctx.moveTo(0, -r * h);
        ctx.quadraticCurveTo(-0.08 * r, -0.05 * r, -r * (1.7 - h), 0);
        ctx.lineTo(0, 0);
        ctx.closePath();
        ctx.rotate(-PI / 2);
      }
      fill(ice, a);
    });
  }
  // A tapered two-sided strip with a colored falloff and a narrow hot edge.
  function silk(n, point, thickness, c, light, a = 1, taper = 0.78) {
    if (a <= 0.003 || thickness <= 0) return;
    const pts = Array.from({ length: n + 1 }, (_, i) => point(i / n, i));
    const sides = pts.map(([x, y], i) => {
      const p = pts[max(0, i - 1)], q = pts[min(n, i + 1)];
      const u = q[0] - p[0], v = q[1] - p[1];
      const rad = 0.5 * thickness * pow(max(0, sin(PI * i / n)), taper) / max(0.01, hypot(u, v));
      return [x, y, -v * rad, u * rad];
    });
    function band(left, right, paint, opacity) {
      ctx.beginPath();
      for (const [x, y, dx, dy] of sides) ctx.lineTo(x + dx * left, y + dy * left);
      for (let j = n; j >= 0; j--) {
        const [x, y, dx, dy] = sides[j];
        ctx.lineTo(x + dx * right, y + dy * right);
      }
      fill(paint, a * opacity);
    }
    band(1.9, -1.9, c, 0.17);
    band(1, -1, c, 0.95);
    if (light) band(0.9, 0.16, light, 0.94);
  }
  // A pointed shard with an offset ridge to catch the light.
  function jewel(x, y, rot, h, w, a = 1) {
    around(x, y, rot, () => {
      const top = [0, -h], right = [w, 0], left = [-w, 0], bottom = [0, h * 0.84], mid = [-0.31 * w, 0.29 * h];
      path([top, right, bottom, left, top]);
      fill(deep, a);
      stroke(hot, 0.85, a);
      path([top, left, mid]); fill(ice, a);
      path([top, right, mid]); fill(bright, a * 0.88);
      path([bottom, left, mid]); fill(edge, a);
    });
  }
  function dust(c = hot, start = 30) {
    for (let i = 0; i < sparks; i++) {
      const life = cycle(time + rand(i)), a = TAU * rand(300 + i) + 0.53 * life * (1 + curl) + 0.3 * twist;
      const r = (start + (90 - start) * rand(501 + i) + 20 * life) * (1 + wave * 0.1);
      const x = r * cos(a), y = r * sin(a);
      const opacity = sin(PI * life) ** 2 * (0.7 + 0.28 * sin(3 * turn + i));
      const s = 0.56 + 1.51 * rand(641 + i) ** 3;
      if (i % 13 === 0) glint(x, y, 5.8 * s, opacity, 0.3 * twist);
      else {
        if (s > 1.15) halo(x, y, 6 * s, c, 0.31 * opacity);
        disk(x, y, s, i % 4 === 0 ? edge : c, opacity);
      }
    }
  }

  // Subdivide segments with a displaced midpoint. Forks take their
  // origin on the moving main channel, even while the bolt branches.
  function bolt(points, amplitude, depth, key) {
    let line = points;
    for (let j = 0; j < depth; j++) {
      const next = [];
      for (let i = 1; i < line.length; i++) {
        const [x, y] = line[i - 1], [xx, yy] = line[i];
        const k = key + j * 289 + i;
        const off = amplitude * (0.8 * (rand(k) - 0.5) + 0.46 * sin(spin * 2 + 6 * rand(k + 37)));
        const l = max(1, hypot(xx - x, yy - y));
        next.push(line[i - 1], [(x + xx) / 2 - off * (yy - y) / l, (y + yy) / 2 + off * (xx - x) / l]);
      }
      next.push(line.at(-1));
      line = next;
      amplitude *= 0.58;
    }
    return line;
  }

  // Electricity follows the portal's moving rim before a high enough
  // blend breaks across the opening as a separate bolt.
  function corona(r, charge) {
    const n = 3 + round((1 + order) * 1.6);
    for (let i = 0; i < n; i++) {
      const head = turn + angle + TAU * i / n;
      const width = (0.39 + 0.16 * cos(2 * turn + i)) * TAU / n;
      const points = [];
      for (let j = 0; j <= 5; j++) {
        const t = j / 5;
        const lift = 7 + 8 * rand(41 + i) + 4 * sin(i + 2 * spin + t * 4);
        points.push(polar(head + t * width, r + 13 + lift * sin(PI * t)));
      }
      const line = bolt(points, 8 + grain * 2, 2, i * 51);
      const pulse = charge * (0.89 + 0.11 * cos(turn * 3 + i));
      for (const p of points) halo(...p, 13, main, pulse * 0.55);
      path(line);
      stroke(main, 8, pulse * 0.16);
      stroke(bright, 3.5, pulse * 0.84);
      stroke(ice, 1.58, pulse);
      for (const j of [6, 13]) {
        const theta = head + width * j / 20 + 0.17 * sin(spin + j);
        const branch = bolt([line[j], polar(theta, min(110, r + 40 + 4 * rand(i)))], 8, 3, i * 83 + j);
        path(branch);
        stroke(main, 3.2, pulse * 0.29); stroke(hot, 1.14, pulse);
      }
      halo(...points[0], 10, hot, pulse * 0.76);
      glint(...points[5], 5.3 + 3 * flare, pulse, -head);
    }
  }

  function portal() {
    const a = angle + 0.23 * tilt;
    const r = 58 + 8 * core + 4 * wave;
    around(0, 0, -0.16 + 0.33 * tilt, () => {
      ctx.scale(0.91 - 0.08 * squash, 1);
      halo(0, 0, r * 1.98, main, 0.8);
      // Alternating sweeps of the outer corona point into the gate.
      for (let i = 0; i < arms; i++) {
        const z = a + TAU * i / arms - turn;
        silk(32, (u) => polar(z + (2.6 + curl) * u, r + 2 + (42 + 6 * bias) * u ** 2),
          (i % 2 ? 2.4 : 6) * size, main, i % 2 ? edge : hot, i % 2 ? 0.85 : 0.7);
      }
      const lens = ctx.createRadialGradient(0, 0, 1, 0, 0, r);
      lens.addColorStop(0, fade(night, 0.92));
      lens.addColorStop(0.59, fade(deep, 0.91));
      lens.addColorStop(0.87, main);
      lens.addColorStop(1, bright);
      disk(0, 0, r, lens);
      for (let i = 0; i < arms * 2; i++) {
        const z = i / (2 * arms) * TAU + turn + a;
        silk(42, (u) => polar(z - (4.5 + 1.8 * curl) * u, r * (0.19 + 0.81 * u)),
          (i % 2 ? 2 : 9) * size, i % 2 ? bright : main, i % 3 ? edge : hot, 0.115 + 0.27 * rand(i));
      }
      for (let i = 0; i < 54; i++) {
        const q = cycle(time + rand(i + 19));
        const [x, y] = polar(turn + 24 * rand(i + 203) + q * 2, (0.04 + 0.9 * (1 - q)) * r);
        const opacity = sin(PI * q) ** 2;
        if (i % 11 === 0) glint(x, y, 2.7 + 2.8 * rand(i), opacity, a);
        else disk(x, y, 0.36 + rand(i + 53), ice, opacity);
      }
      ring(r, main, 13, 0.42); ring(r, bright, 6); ring(r, ice, 2.3);
      ring(r + 12.5, edge, 1.25, 0.95);
      // Repeated triplets can travel three sectors per loop. That keeps
      // the runes readable even in a sixteen-frame game sprite.
      const sectors = 3 * round((arms + 3) / 3);
      around(0, 0, -a + turn * 3 / sectors, () => {
        for (let i = 0; i < sectors; i++) {
          const z = i * TAU / sectors;
          ring(r + 16, i % 3 ? hot : edge, i % 3 ? 1.7 : 3, 0.91, z, 0.7 * TAU / sectors);
          for (let j = 0; j < 3; j++) {
            const phi = z + j * TAU / (3 * sectors);
            around(...polar(phi, r + 7.2), phi, () => {
              const rune = (j + floor(rand(347 + i % 3) * 5)) % 5;
              if (rune === 0) path([[-3, -2.4], [3, 0], [-3, 2.4], [-1.4, 0], [-3, -2.4]]);
              if (rune === 1) path([[-3, -2.7], [3, -2.7], [-3, 2.7], [3, 2.7], [-3, -2.7]]);
              if (rune === 2) path([[2.2, -3], [-1.5, 0], [2.2, 3], [0, 0], [3.4, 0]]);
              if (rune === 3) path([[-3, 0], [0, -2.5], [3, 0], [0, 2.5], [-3, 0]]);
              if (rune === 4) path([[-3, -2.2], [0, 1.6], [3, -2.2], [0, -1.2], [0, 3]]);
              stroke(ice, 1.04, 0.94);
            });
          }
        }
      });
      if (dna.blendWith === "lightning" && b > 0) corona(r, min(1, 4.6 * b));
      // Crown stones and the more slowly turning inner rim catch the same light.
      for (let i = 0; i < 4; i++) {
        const z = PI * i / 2 + a / 3, u = z + spin;
        ring(r - 5, ice, 1.35, 0.79, u, 0.79);
        const [x, y] = polar(z, r + 15);
        jewel(x, y, z + PI / 2, 12 + 3 * reach, 5.2);
        glint(...polar(z, r + 1), 9 + 6 * sin(u) ** 2, 0.93, z);
      }
    });
    dust();
  }

  const cometAngle = -0.33 + 0.41 * tilt + 0.12 * twist;
  const cometX = 33 + 8 * wave;
  function fireball() {
    around(4, -2, cometAngle, () => {
      const x0 = cometX, r = 32 + 7 * core;
      halo(8, 0, 104, main, 0.81);
      // The leading edge moves as one mass. The far end of each flame
      // breaks away into a longer, thinner wisp with its own wave.
      const plume = (u, i, d, side) => {
        const z = i * 2.39 + angle;
        const sway = 16 * sin(u * 7 - spin + z) + 7 * sin(u * 12 - spin * 2 + i);
        const bend = u * (22 * sin(4 * u + 0.63 * twist) + 29 * bias + sway);
        const trail = (0.47 + 0.64 * sin(u * PI)) * (19 + 15 * rand(i + 98));
        return [x0 + r * 0.36 - d * u, side * trail + bend];
      };
      for (let i = 0; i < arms + 7; i++) {
        const d = (103 + rand(i + 99) * 45) * (0.94 + 0.1 * reach + 0.06 * wave);
        const side = (i % 2 ? 1 : -1) * (1 - i / (arms + 7));
        silk(34, (u) => plume(u, i, d, side), size * (13 + 16 * rand(245 + i)),
          i % 3 === 0 ? bright : main, i % 3 ? bright : hot, 0.92, 1.21);
        silk(27, (u) => plume(u, i, d + 19, side), 1.7, bright, hot, 0.78);
      }
      for (let i = 0; i < sparks; i++) {
        const q = cycle(time * 2 + rand(i)), a = sin(PI * q) ** 2;
        const left = x0 - q * 140, y = (0.5 - rand(i + 141)) * (81 + 74 * q * spread)
          + q * 14 * sin(turn + q * 6 + i);
        const h = 0.6 + 1.25 * rand(i + 88);
        if (i % 4) {
          path([[left, y], [left - 2 - rand(i + 281) * 9, y + sin(i) * 3]]);
          stroke(i % 2 ? bright : hot, h, a);
        } else {
          halo(left, y, h * 6, bright, a * 0.69);
          disk(left, y, h, hot, a);
        }
      }
      halo(x0, 0, 2.55 * r, main, 0.82);
      const orb = ctx.createRadialGradient(x0 + r * 0.19, -r * 0.1, 0, x0, 0, r * 1.25);
      orb.addColorStop(0, ice); orb.addColorStop(0.38, hot); orb.addColorStop(0.7, bright);
      orb.addColorStop(1, fade(main, 0));
      disk(x0, 0, 1.26 * r, orb);
      around(x0, 0, angle, () => {
        for (let i = 0; i < arms; i++) {
          const a = i * TAU / arms + spin;
          silk(37, (u) => {
            const z = a + u * (3.15 + 0.81 * curl) + 0.2 * sin(u * 6 + i);
            const d = r * (0.38 + 1.1 * u);
            return [d * cos(z) - 20 * u * u, d * sin(z)];
          }, (i % 3 === 1 ? 12 : 5) * size, i % 2 ? hot : bright, ice, 0.9);
        }
        for (let i = 0; i < 3; i++) {
          ring((0.72 + i * 0.22) * r, ice, 1.2, 0.93, -1.1 + 0.35 * i, 1.63);
        }
      });
      halo(x0, 0, 0.88 * r, ice, 1);
      silk(26, (u) => [x0 + 9 - u * 79, 7 * sin(5.9 * u - spin) * u], 17 * size, hot, ice, 0.89);
      silk(34, (u) => [x0 + r - u * 130, -r * sin(3.7 * u) + 6 * sin(u * 7 - turn)],
        2.8, hot, ice, 0.95);
    });
  }

  function lightning() {
    around(0, 0, 0.19 + 0.37 * tilt + 0.12 * twist, () => {
      const flicker = 0.87 + 0.13 * cos(4 * spin + phase);
      const lead = 24 + 8 * curl + 6 * twist;
      const nodes = bolt([[10 * bias, -85], [-lead, 9], [lead, -19], [0, 73]],
        13 + 5 * grain, 4, 0);
      for (let i = 0; i < nodes.length; i += 3) halo(...nodes[i], 32 + 8 * core, main, 0.73);
      // The two sides fan out from the sloping stroke. Lay in all the
      // glows first so a later halo cannot paint over a bright branch.
      const forks = [], tips = [];
      const pairs = 3 + round((order + 1) * 0.65);
      for (let i = 0; i < 2 * pairs; i++) {
        const side = i % 2 ? 1 : -1;
        const t = (floor(i / 2) + 0.2 + 0.63 * rand(i + 51)) / pairs;
        const j = 1 + floor(t * 26);
        const [x, y] = nodes[j > 13 ? 16 + j + side : j];
        const off = side * radius * (25 + 44 * rand(i + 107));
        const lift = (rand(i + 61) < 0.27 ? -0.86 : 1) * (29 - 15 * t + 19 * rand(i + 97));
        const branch = bolt([[x, y], [x + off * 0.57, y + lift * 0.34], [x + off, y + lift]],
          15 + 6 * grain, 3, i * 53 + 49);
        const glow = flicker * (0.91 + 0.09 * cos(spin * 3 + i));
        for (const k of [5, 9, 13]) halo(...branch[k], 15, main, 0.59 * glow);
        path(branch); stroke(main, 5.2, 0.46);
        forks.push({ branch, glow });
        if (i % 3 !== 0) {
          const [x1, y1] = branch[7];
          const offshoot = bolt([[x1, y1], [x1 + off * 0.52, y1 - lift * 0.65]], 10, 3, i * 113);
          tips.push({ offshoot, glow });
        }
      }
      path(nodes);
      stroke(main, 18 * size, 0.33); stroke(main, 10 * size, flicker);
      for (const { offshoot, glow } of tips) {
        path(offshoot); stroke(edge, 1.19, glow * 0.92);
      }
      for (const { branch, glow } of forks) {
        path(branch); stroke(bright, 2.13, glow); stroke(ice, 0.89, glow);
      }
      path(nodes);
      stroke(bright, 5.8 * size); stroke(ice, 2.9 * size);
      for (const i of [0, 16, 32, 48]) {
        halo(...nodes[i], 16 + 4 * sin(spin + i), hot, 0.91 * flicker);
        disk(...nodes[i], 2.7, ice);
      }
      glint(0, 73, 15 + 7 * flash, 1, -0.2);
      around(0, 73, -0.22, () => {
        ctx.scale(1, 0.24);
        for (let i = 0; i < 2; i++) {
          const b = cycle(time * 2 + i * 0.5);
          ring(b * 61 + 2, bright, 2.8, sin(PI * b) ** 2);
        }
      });
      for (let i = 0; i < sparks; i++) {
        const b = cycle(time * 2 + rand(i));
        const x = (rand(i + 98) - 0.5) * 151 * b;
        const y = 73 - (45 + 60 * rand(i + 48)) * (1.4 * b - b * b);
        path([[x, y], [x * 0.87, y + (1 - b) * 9]]);
        stroke(i % 3 ? hot : edge, 1 + rand(i + 25), sin(PI * b) ** 2);
      }
    });
  }

  function bloom() {
    halo(0, 0, 102, main, 0.9);
    for (let i = 0; i < arms; i++) {
      const z = TAU * i / arms - PI / 2 - angle;
      silk(24, (u) => polar(z + (0.86 + 0.41 * curl) * u, 13 + u * (90 + 8 * wave)),
        2.7 * size, main, hot, 0.87);
      glint(...polar(z, 78 * radius), 5 + 3 * sin(spin + z), 0.83);
    }
    // Three whorls unfold on different beats. The two halves of a petal
    // use different gradients so each one turns toward the light.
    const n = max(5, arms + 1);
    for (let layer = 0; layer < 3; layer++) {
      const drift = (layer % 2 ? -1 : 1) * (angle + 0.24 * sin(turn + layer)) - PI / 2;
      for (let i = 0; i < n; i++) {
        const rot = i * TAU / n + drift + layer * 0.32;
        const h = (78 - 17 * layer) * (1 + 0.15 * reach + 0.12 * sin(turn + 0.8 * layer) + 0.06 * bias * cos(rot));
        const w = h * (0.24 + 0.08 * width + 0.07 * squash) * (7 / n);
        const shift = (0.12 * curl + 0.1 * twist) * h;
        around(0, 0, rot, () => {
          const petal = ctx.createLinearGradient(0, 0, h, 0);
          petal.addColorStop(0, layer === 2 ? ice : hot);
          petal.addColorStop(0.34, layer === 2 ? bright : main);
          petal.addColorStop(0.69, layer === 2 ? main : deep);
          petal.addColorStop(1, layer ? hot : edge);
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.bezierCurveTo(h * 0.21, -w, h * 0.52, -1.6 * w + shift, h, shift);
          ctx.bezierCurveTo(h * 0.59, w * 1.3 + shift, h * 0.28, w, 0, 0);
          fill(petal, 0.91);
          stroke(layer ? hot : edge, 1.12);
          ctx.beginPath(); ctx.moveTo(0, 0);
          ctx.bezierCurveTo(h * 0.21, -w, h * 0.52, -1.6 * w + shift, h, shift);
          ctx.quadraticCurveTo(0.54 * h, -0.22 * w + shift, 0, 0);
          fill(layer === 0 ? edge : bright, 0.53);
          ctx.beginPath(); ctx.moveTo(h * 0.18, 0);
          ctx.quadraticCurveTo(0.54 * h, -0.3 * w + shift, h * 0.94, shift);
          stroke(ice, 0.72, 0.77);
          disk(h * 0.78, shift, 1.65, ice);
        });
      }
    }
    const r = 13 + 3 * core + 2 * flash;
    halo(0, 0, r * 2.4, hot, 1);
    ring(r, hot, 2.3); disk(0, 0, r * 0.67, ice);
    glint(0, 0, 24, 0.92, angle);
    for (let i = 0; i < 12; i++) {
      const q = cycle(time + (i / 12 + 0.042 * rand(100 + i)));
      const x = (i % 2 ? 1 : -1) * (68 + 25 * rand(i) + 7 * sin(turn + i));
      const y = 84 - 168 * q;
      around(x, y, 0.07 * sin(turn + i), () => {
        const a = sin(PI * q) ** 2, w = 3.1 + rand(219 + i) * 4.2;
        halo(0, 0, 2.6 * w, bright, a);
        path([[-w, 0], [w, 0]]); stroke(hot, w * 0.53, a);
        path([[0, -w], [0, w]]); stroke(ice, w * 0.53, a);
      });
    }
    dust(bright);
  }

  function frost() {
    const len = 70 + 11 * reach + 7 * wave;
    halo(0, 0, len * 1.3, main, 0.76);
    around(0, 0, 0.29 * tilt + 0.27 * twist + 0.14 * sin(turn), () => {
      for (let i = 0; i < 6; i++) {
        const a = i * TAU / 6;
        around(0, 0, a, () => {
          const w = (i % 2 ? 9 : 11) * size * (1 + 0.21 * squash);
          const d = len * (1 + 0.05 * sin(turn + a) + (i % 2 ? 0.1 + 0.17 * bias : -0.13 * bias));
          jewel(0, -d * 0.49, 0, 0.55 * d, w);
          for (const side of [-1, 1]) {
            const offset = 0.8 + 0.23 * curl, x = side * (11.2 + 2.2 * tilt);
            jewel(x, -d * 0.66, side * offset, 16 + 5 * width + 3.1 * wave, 3.9);
            jewel(1.3 * x, -d * 0.5, side * offset, 20 + 5 * reach + 3.1 * wave, 4.2);
          }
          jewel(0, -d * 1.14, 0, 5, 2.4);
          if (order > 0) for (const s of [-1, 1]) {
            jewel(s * 7.3, -d * 0.79, s * 0.59, 10 + 3 * reach, 2.8);
          }
          const d2 = (0.39 + 0.08 * wave + 0.1 * scatter) * d;
          jewel(d2 * 0.5, -d2 * 0.866, PI / 6, d * (0.29 + 0.1 * core), 8.1 + 5.2 * order);
          path([[0, -d * 0.72], [0, 0]]);
          stroke(ice, 1.85);
          glint(0, -d, 5 + 5 * sin(turn + i * 2.17) ** 2, 0.94);
        });
      }
      for (const factor of [0.28, 0.38]) {
        const p = Array.from({ length: 7 }, (_, i) => polar(TAU * i / 6 - PI / 2, len * factor));
        path(p); stroke(ice, 1.6);
      }
    });
    for (let i = 0; i < arms + 3; i++) {
      const a = TAU * i / (arms + 3) - turn + angle;
      jewel(...polar(a, len * (1.1 + 0.14 * cos(2 * a))), a + PI / 2, 4 + 7 * rand(i), 2.8);
    }
    const r = 13 + 6 * core + 3 * flash;
    halo(0, 0, r * 2.3, hot, 0.86);
    const rim = Array.from({ length: 6 }, (_, i) => polar(i * PI / 3 - angle * 0.57, r));
    for (let j = 0; j < 6; j++) {
      path([[0, 0], rim[j], rim[(j + 1) % 6], [0, 0]]);
      fill(j % 2 ? bright : deep, 0.96); stroke(ice, 0.81);
    }
    glint(0, 0, r * 0.88, 1, -angle);
    dust();
  }

  function nova() {
    const blast = 0.55 + 0.45 * flash;
    const r = (24 + 7 * core) * (0.76 + 0.42 * blast);
    halo(0, 0, r * 4.4, main, 0.95);
    // Concentric fronts expand while the hottest tendrils race past.
    for (let i = 0; i < 3; i++) {
      const q = cycle(time + i / 3), d = 14 + 91 * q, a = sin(PI * q) ** 2;
      ring(d, main, 8 * (1 - q), a);
      ring(d + 1, hot, 1.8, a);
      for (let j = 0; j < arms; j++) {
        const z = j * TAU / arms - angle + i;
        silk(17, (u) => polar(z + u * TAU * 0.76 / arms, d + 3 * sin(PI * u)),
          3.6 * size, bright, ice, a);
      }
    }
    for (let i = 0; i < arms * 4; i++) {
      const z = TAU * rand(i) + 0.3 * angle;
      const d = (49 + 49 * rand(111 + i)) * (0.77 + 0.36 * blast);
      silk(23, (u) => {
        const a = z + u * (0.21 * curl + 0.068 * sin(u * 9 + turn + i) * grain);
        return polar(a, r * 0.43 + (d - r * 0.43) * u);
      }, (i % 3 ? 3.5 : 11.7) * size, i % 3 ? main : bright, i % 3 ? hot : ice, 0.81);
    }
    for (let i = 0; i < sparks; i++) {
      const q = cycle(time * 2 + rand(109 + i)), z = TAU * rand(457 + i);
      const u = 0.83 + 0.18 * cos(turn + z);
      const a = sin(PI * q) ** 2;
      const s = 97 * q * u;
      path([polar(z, s), polar(z, s + rand(i) * 24)]);
      stroke(ice, 1.65, a);
    }
    halo(0, 0, r * 2.4, bright, 1);
    halo(0, 0, r * 1.58, hot, 1);
    disk(0, 0, r * 0.65, ice);
    glint(0, 0, (45 + 9 * flare) * (0.63 + blast * 0.71), 1, 0.34 + tilt * 0.7);
    glint(0, 0, 42 * blast, 0.95, 1.16 + tilt * 0.7);
    dust(edge);
  }

  function abyss() {
    const r = 37 + 7 * core;
    const slant = -0.36 + 0.46 * tilt + 0.13 * twist;
    around(0, 0, slant, () => {
      halo(0, 0, r * 2.6, main, 0.88);
      for (let i = 0; i < arms + 2; i++) {
        const a = TAU * i / (arms + 2) + spin + angle;
        silk(37, (u) => polar(a - (2.9 + 1.1 * curl) * u, r + 4 + (52 + 6 * wave) * u * u),
          i % 2 ? 2.2 : 5.5, main, i % 2 ? edge : hot, 0.77);
      }
      const flatten = 0.21 + 0.07 * squash;
      const orbit = (i, arc) => {
        const a = TAU * rand(i + 74) + spin + angle;
        const d = r + 14 + 54 * rand(i + 8);
        const height = (rand(i + 93) - 0.5) * 13;
        silk(48, (q) => {
          const z = a + q * arc;
          return [cos(z) * d, flatten * sin(z) * d + height];
        }, (2.6 + 6 * rand(i + 705)) * size, i % 2 ? main : edge, i % 4 ? bright : ice, 0.76);
      };
      for (let i = 0; i < 9; i++) orbit(i, 3.37);
      // Bright bent images of the back and front of the disk, with a
      // dark core and the uninterrupted front edge running across it.
      for (const side of [-1, 1]) {
        for (let i = 0; i < 7; i++) {
          const d = r + 5 + i * 2.2 + 0.9 * sin(spin + i);
          silk(70, (u) => {
            const x = (u * 2 - 1) * 106, b = x / d;
            return [x, side * (d / (1 + b ** 4) - 8 * b * b / (1 + b * b)) * (side === 1 ? 0.83 : 1)];
          }, 5.4 - i * 0.57, i > 2 ? main : bright, i > 2 ? edge : ice, 0.89 - 0.067 * i);
        }
      }
      disk(0, 0, r, night);
      disk(0, 0, r * 0.88, "#03000c");
      ring(r, main, 6, 0.43); ring(r, hot, 2.2); ring(r, ice, 1.15);
      ring(r - 3.1, main, 1.9, 0.8, angle - turn, 3.61);
      around(0, 0, 0, () => {
        ctx.beginPath(); ctx.rect(-124, -2, 248, 116); ctx.clip();
        for (let i = 9; i < 21; i++) orbit(i, 2.3);
      });
      for (let i = 0; i < 6; i++) {
        const a = TAU * i / 6 + spin + angle;
        const x = cos(a) * 94;
        glint(x, flatten * sin(a) * 94, 6.9 + 2.3 * sin(a), 0.56 + 0.42 * sin(a));
      }
    });
    dust(edge, r + 15);
  }

  function tide() {
    const offset = -0.3 + 0.37 * tilt + twist * 0.42;
    around(0, 2, offset, () => {
      halo(0, 0, 104, main, 0.71);
      // A spiral wave sweeps in from the lower left. Its angular span
      // follows the learned curl, from an open crest to a tight whirlpool.
      const arc = 7.27 + 1.38 * curl + 0.53 * wave;
      const crest = (u, i) => {
        const z = i / 10;
        const a = 2.56 - arc * u - 0.16 * sin(z * 6 + u * 5) - 0.06 * sin(turn);
        const rough = sin(u * PI) * (3.7 * sin(a * 4 + spin + i * 0.44) +
          (1.3 + 1.1 * grain) * sin(a * 9 + spin * 2 + i * 0.21));
        const d = 91 - 67 * u ** 1.3 + 38 * (z - 0.5) * sin(PI * u) + rough;
        return [d * cos(a) + 9 * (1 - u), d * sin(a) - 14 * u];
      };
      for (let i = 0; i < 11; i++) {
        const point = (u) => crest(u, i);
        silk(87, point, (i % 3 ? 9 : 25) * size, i === 10 ? hot : i % 3 === 2 ? deep : main,
          i % 2 ? bright : edge, 0.89);
        silk(72, (u) => point(0.22 + 0.78 * u), i % 3 ? 1.1 : 3.2, hot, ice, 0.84);
      }
      for (let j = 0; j < 7; j++) {
        const life = cycle(time + j / 7), k = 0.75 + 1.31 * j;
        const s = 0.07 + life * 0.61;
        silk(27, (u) => crest(s + 0.29 * u, k), (j % 2 ? 1.3 : 3.6) * size,
          j % 2 ? ice : bright, hot, sin(PI * life) ** 2 * 0.87);
      }
      // Foam leaves the outer edge in small, coherent groups.
      for (let i = 0; i < arms * 3; i++) {
        const life = cycle(time + rand(i + 31));
        const u = 0.08 + 0.77 * rand(i + 104);
        const [x, y] = crest(u, 10);
        const a = 2.56 - arc * u + 0.48 * bias;
        const sign = i % 2 ? -1 : 1;
        const length = 13 + 25 * rand(i + 65);
        const trail = (q) => {
          const z = a + q * sign * 0.98;
          return [x + q * length * cos(z), y + q * length * sin(z) - 8 * q];
        };
        const opacity = sin(PI * life) ** 2;
        silk(17, (q) => trail(q * life), 5.2 * size, bright, ice, opacity);
        halo(x, y, 14, hot, 0.67 * opacity);
        for (let j = 0; j < 4; j++) {
          const [px, py] = trail(life * (0.84 + 0.24 * j));
          disk(px, py, 0.75 + 2 * rand(i * 6 + j), ice, opacity);
        }
      }
      for (let i = 0; i < sparks; i++) {
        const q = cycle(time + rand(i)), a = rand(300 + i) * TAU - q * 2;
        const sr = 28 + rand(596 + i) * 64 + 23 * q;
        const opacity = sin(PI * q) ** 2;
        around(...polar(a, sr), a, () => {
          const s = 0.7 + rand(i + 239) ** 2 * 4.3;
          ctx.scale(0.77, 1.08);
          disk(0, 0, s, main, opacity * 0.57);
          ring(s, hot, 0.9, opacity);
          disk(-0.38 * s, -0.5 * s, s * 0.34, ice, opacity);
        });
      }
    });
  }

  const spells = { portal, fireball, lightning, bloom, frost, nova, void: abyss, tide };
  ctx.save();
  const side = min(ctx.canvas.width, ctx.canvas.height);
  ctx.translate(ctx.canvas.width * 0.5, ctx.canvas.height * 0.5);
  ctx.scale(side / 256, side / 256);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.save();
  const pulse = 0.87 + 0.16 * power + 0.1 * breath - 0.04 * max(0, wave);
  ctx.scale(pulse, pulse);
  const overlap = 4 * b * (1 - b);
  function cast(name, weight, inner) {
    if (weight <= 0) return;
    ctx.save();
    ctx.globalAlpha = alpha(strength) * weight;
    // When the two spells overlap, tuck the second motif inside the
    // first one's opening. A flying spell carries its accent in the head.
    if (inner) {
      const isComet = dna.spell === "fireball";
      if (isComet) ctx.translate(overlap * (4 + cometX * cos(cometAngle)), overlap * (-2 + cometX * sin(cometAngle)));
      const lens = 1 - overlap * (isComet ? 0.57 : dna.spell === "portal" ? 0.48 : 0.31);
      ctx.scale(lens, lens);
    }
    spells[name]();
    ctx.restore();
  }
  cast(dna.spell, 1 - b * b, false);
  const fadeIn = dna.spell === "portal" && dna.blendWith === "lightning" ? max(0, 2 * b - 1) : b;
  cast(dna.blendWith, 1 - (1 - fadeIn) ** 3, true);
  ctx.restore();

  // Keep a genuinely transparent gutter, even for high-energy sprays.
  const edgeMask = ctx.createRadialGradient(0, 0, 99, 0, 0, 123);
  edgeMask.addColorStop(0, "#ffffff");
  edgeMask.addColorStop(0.69, "#ffffff57");
  edgeMask.addColorStop(1, "#ffffff00");
  ctx.globalCompositeOperation = "destination-in";
  ctx.fillStyle = edgeMask;
  ctx.fillRect(-128, -128, 256, 256);
  ctx.restore();
}
