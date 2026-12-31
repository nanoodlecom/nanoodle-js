/** This function also runs inside the standalone HTML page. Keep it self-contained.
 * Each trained generator gives 12 controls per style, with a shared actor or event.
 * Distances are game units, times are seconds, positive y points down. */
export function gameBehaviors(settings, models, unpack) {
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const mix = (a, b, t) => a + (b - a) * t;
  const tau = 2 * Math.PI;
  const used = new Set();
  const kit = { settings: Object.freeze(settings), used };
  // Bound inputs too. Bad coordinates must not turn every subsequent frame into NaN.
  function number(x, fallback, lo = -1e9, hi = 1e9) {
    if (x == null && fallback !== undefined) return fallback;
    if (!Number.isFinite(x)) throw new TypeError("kitNetwork needs finite numbers.");
    return clamp(x, lo, hi);
  }
  function point(p) {
    return { x: number(p.x), y: number(p.y), vx: number(p.vx, 0), vy: number(p.vy, 0) };
  }

  // Cache a bounded number of event profiles. Steering an actor every frame
  // is just a curve lookup after the first tick. A miss never runs inference.
  function sampler(kind) {
    const defaults = Object.freeze(settings[kind]);
    const { net, styles } = models[kind];
    const cache = new Map();
    // A flock can be larger than the shared cache. Keep a moving actor's
    // last profile for its lifetime without retaining the actor itself.
    const actors = kind === "steering" && new WeakMap();
    let generate;
    // Bursts reuse learned rows across hits and styles. Decode each at most
    // once per game, on demand, without warming up the entire table.
    const particles = kind === "effects" && new Array(net.rows);
    function draw(key) {
      // Higher banks mix in a second particle with weight .2.
      generate ??= unpack(net, { clamp: false, retain: Math.sqrt(.96) });
      if (particles && key < net.rows) return particles[key] ??= generate(key);
      return generate(key);
    }
    return (options, actor) => {
      const style = styles.indexOf(options.style ?? defaults.style);
      if (style < 0) throw new TypeError("Unknown " + kind + " style.");
      const seed = Math.trunc(number(options.seed, defaults.seed, 0, 9999));
      const event = Math.trunc(number(options.event, 0));
      const key = (seed + (Math.imul(event, 2654435761) >>> 0)) % 10000;
      const last = actor && actors.get(actor);
      let entry = last?.key === key ? last : cache.get(key);
      if (!entry) {
        if (cache.size === 64) cache.delete(cache.keys().next().value);
        const profile = draw(key);
        entry = { key, curves: styles.map((_, i) => profile.slice(i * 12, i * 12 + 12)) };
        cache.set(key, entry);
      }
      if (actor && last !== entry) actors.set(actor, entry);
      return { style, key, strength: number(options.strength, defaults.strength, 0, 100) / 100, p: entry.curves[style], draw };
    };
  }

  if (settings.collision) {
    const sample = sampler("collision");
    function shape(body) {
      if (body.r != null) return { r: number(body.r, undefined, 0), w: 0, h: 0 };
      if (!(body.w > 0 && body.h > 0)) throw new TypeError("Use a radius r or a positive width w and height h.");
      return { r: 0, w: number(body.w) / 2, h: number(body.h) / 2 };
    }

    // In relative coordinates every pair is a point against a rectangle
    // with rounded corners. Its straight edges end exactly where the arcs
    // begin. A ray against the bounding box alone would report corner misses.
    function sweep(x, y, vx, vy, w, h, r) {
      let first = Infinity;
      if (vx) {
        const t = (-Math.sign(vx) * (w + r) - x) / vx;
        if (t >= 0 && Math.abs(y + t * vy) <= h) first = t;
      }
      if (vy) {
        const t = (-Math.sign(vy) * (h + r) - y) / vy;
        if (t >= 0 && Math.abs(x + t * vx) <= w) first = Math.min(first, t);
      }
      const speed2 = vx * vx + vy * vy;
      if (r && speed2) {
        for (const cx of w ? [-w, w] : [0]) for (const cy of h ? [-h, h] : [0]) {
          const sx = x - cx, sy = y - cy;
          const cross = sx * vy - sy * vx;
          const chord2 = r * r - cross * cross / speed2;
          if (chord2 < 0) continue;
          const t = -(sx * vx + sy * vy) / speed2 - Math.sqrt(chord2 / speed2);
          if (t >= 0) first = Math.min(first, t);
        }
      }
      return first;
    }

    const inverse = (mass) => mass === 0 ? 0 : 1 / number(mass, 1, 1e-6, 1e6);
    const mid = (x, y, a, b) => (Math.max(x - a, y - b) + Math.min(x + a, y + b)) / 2;
    kit.collision = (a, b, options = {}) => {
      used.add("collision");
      const u = point(a), v = point(b);
      const A = shape(a), B = shape(b), w = A.w + B.w, h = A.h + B.h, r = A.r + B.r;
      const ax = u.vx - v.vx, ay = u.vy - v.vy;
      let x = u.x - v.x, y = u.y - v.y, time = 0;
      if (Math.hypot(Math.max(0, Math.abs(x) - w), Math.max(0, Math.abs(y) - h)) > r) {
        const dt = number(options.dt, 0, 0, 1);
        if (!dt) return null;
        time = sweep(x, y, ax, ay, w, h, r);
        // A quadratic root at the exact end of a tick can round up by a
        // few ulps. Never advance the returned patches past that tick.
        if (time > dt * (1 + 16 * Number.EPSILON)) return null;
        time = Math.min(dt, time);
        x += time * ax;
        y += time * ay;
      }
      const dx = x - clamp(x, -w, w), dy = y - clamp(y, -h, h), d = Math.hypot(dx, dy);
      let nx, ny, depth = time ? 0 : Math.max(0, r - d);
      if (d && r) {
        nx = dx / d; ny = dy / d;
      } else if (w || h) {
        // On or inside the rectangle, choose the nearest exit face.
        const left = w - Math.abs(x), top = h - Math.abs(y);
        let horizontal = left < top || (left === top && Math.abs(ax) >= Math.abs(ay));
        // A box corner can graze the other body and immediately leave
        // along one axis. Resolve along that axis to avoid a false bounce.
        const epsilon = 8 * Number.EPSILON * Math.max(w, h, Math.abs(time * ax), Math.abs(time * ay));
        if (!r && Math.abs(left) <= epsilon && Math.abs(top) <= epsilon) {
          if (x * ax >= 0) horizontal = true;
          else if (y * ay >= 0) horizontal = false;
        }
        nx = horizontal ? Math.sign(x) || -Math.sign(ax) || 1 : 0;
        ny = horizontal ? 0 : Math.sign(y) || -Math.sign(ay) || 1;
        if (!time) depth += Math.max(0, Math.min(left, top));
      } else {
        // Coincident centers: resolve along approach or a stable axis.
        const relative = Math.hypot(ax, ay);
        nx = relative ? -ax / relative : 1; ny = relative ? -ay / relative : 0;
      }
      const ia = inverse(a.mass), ib = inverse(b.mass), total = ia + ib;
      const speed = Math.max(0, -ax * nx - ay * ny);
      const energy = Math.min(1, speed / 320);
      const { p, strength } = sample(options);
      const i = Math.min(2, Math.floor(3 * energy)), t = 3 * energy - i;
      const restitution = strength * clamp(mix(p[i], p[i + 1], t), 0, 1);
      const friction = strength * clamp(mix(p[4], p[5], energy), 0, 1);
      const squash = strength * clamp(mix(p[6 + i], p[7 + i], t), 0, .45) * Math.min(1, speed / 32);
      const duration = clamp(mix(p[10], p[11], energy), .03, .6);

      // Equal and opposite impulses with Coulomb friction. Never bounce a
      // separating pair, even when the position correction is still needed.
      const impulse = total ? (1 + restitution) * speed / total : 0;
      const limit = friction * impulse;
      const drag = total ? clamp((ax * ny - ay * nx) / total, -limit, limit) : 0;
      const jx = nx * impulse - ny * drag, jy = ny * impulse + nx * drag;
      function patch(body, weight) {
        const delta = total ? weight * depth / total : 0;
        return {
          x: body.x + body.vx * time + nx * delta, y: body.y + body.vy * time + ny * delta,
          vx: body.vx + jx * weight, vy: body.vy + jy * weight,
        };
      }
      const first = patch(u, ia), second = patch(v, -ib);
      return {
        x: A.r ? first.x - nx * A.r : B.r ? second.x + nx * B.r : mid(first.x, second.x, A.w, B.w),
        y: A.r ? first.y - ny * A.r : B.r ? second.y + ny * B.r : mid(first.y, second.y, A.h, B.h),
        time, nx, ny, depth, speed, energy, impulse,
        restitution, friction, squash, duration, a: first, b: second,
      };
    };
  }

  if (settings.effects) {
    const sample = sampler("effects");
    const palettes = [
      ["#fff9da", "#ffde70", "#ff9846", "#ff5b3f"],
      ["#fff2cf", "#e9c99c", "#be9478", "#987677"],
      ["#f7ffff", "#9dffdd", "#54e2ff", "#c6a1ff"],
    ];
    kit.effects = (hit, options = {}) => {
      used.add("effects");
      const x = number(hit.x), y = number(hit.y);
      const energy = number(hit.energy, 1, 0, 1), scale = number(options.scale, 1, 0, 1000);
      if (!energy || !scale) return [];
      const { p, style, key, strength, draw } = sample(options);
      if (!strength) return [];
      const power = Math.sqrt(strength * energy);
      const count = clamp(Math.round(p[0] * power), 1, 64);
      const nx = number(hit.nx, 0), ny = number(hit.ny, 0);
      const center = Math.atan2(ny, nx) + p[10];
      const cone = nx || ny ? clamp(p[1], .15, Math.PI) : Math.PI;
      const colors = palettes[style];

      // The event profile sets the envelope. Each spark gets another
      // ParticleGAN row. Rank its controls within this burst to fit the
      // envelope while keeping the learned relationships between them.
      const rows = models.effects.net.rows;
      const indices = Array.from({ length: count }, (_, i) => i);
      const profiles = indices.map(i => draw((key + i + 1) % rows));
      function ranks(column) {
        const field = style * 12 + column;
        const order = indices.slice().sort((a, b) => profiles[a][field] - profiles[b][field]);
        const result = [];
        for (let i = 0; i < count; i++) result[order[i]] = (i + .5) / count;
        return result;
      }
      const tilt = ranks(10), split = ranks(11), push = ranks(2), life = ranks(6);
      const size = ranks(8), density = ranks(0), delay = ranks(9);
      return indices.map(i => {
        // One direction per sector avoids large holes in small bursts.
        const angle = center + cone * (2 * (i + tilt[i]) / count - 1);
        const late = 1 - split[i] < clamp(p[11], 0, .8);
        const speed = clamp(p[2], 10, 600) * power * scale * (1 + (2 * push[i] - 1) * clamp(p[3], 0, .85)) * (late ? .68 : 1);
        return {
          x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
          ax: clamp(p[5], -420, 420) * scale, ay: clamp(p[4], -240, 800) * scale,
          life: clamp(p[6] * (1 + (2 * life[i] - 1) * p[7]), .08, 1.6),
          size: clamp(p[8] * (.65 + .7 * size[i]), .5, 12) * scale * (.45 + .55 * power),
          color: colors[Math.floor(density[i] * colors.length)],
          delay: clamp(p[9], 0, .32) * (late ? .66 + .34 * delay[i] : .35 * delay[i]),
        };
      });
    };
  }

  if (settings.steering) {
    const sample = sampler("steering");
    kit.steering = (actor, target, options = {}) => {
      used.add("steering");
      const a = point(actor), b = point(target);
      const { p, strength, style, key } = sample(options, actor);
      const speed = number(options.speed, 120, 0, 1e6), radius = number(options.radius, 80, .001, 1e6);
      const dt = number(options.dt, 1 / 60, 0, 1), time = number(options.time, 0);
      // Sample a periodic gait. Use the caller's time so replay and pause
      // never depend on a wall clock, frame rate or another actor's calls.
      const phase = time * clamp(p[0], .25, 3.5);
      const k = 8 * (phase - Math.floor(phase)), i = Math.floor(k) % 8;
      const bend = clamp(mix(p[4 + i], p[4 + (i + 1) % 8], k - Math.floor(k)), -.95, .95);
      const lead = clamp(p[2], 0, .55) * strength;
      const dx = b.x + lead * b.vx - a.x, dy = b.y + lead * b.vy - a.y;
      const d = Math.hypot(dx, dy);
      let heading = d ? Math.atan2(dy, dx) : key * tau / 10000;
      const rate = clamp(p[3], 1, 24) * strength;
      let cruise = speed * clamp(p[1], .35, 1);
      if (style === 0) {
        const approach = Math.min(d / radius, 1);
        cruise *= approach;
        heading += bend * approach;
      } else if (style === 1) {
        // Circle at the desired distance, closing in or peeling away on
        // either side. Limit weave so the radial correction stays in charge.
        const error = clamp((d - radius) / radius, -1, 1);
        // Steering lags a moving tangent. Lead it by the angle between
        // the sideways velocity and the inward acceleration it requires.
        const sideways = d ? Math.abs((a.vx - b.vx) * dy - (a.vy - b.vy) * dx) / d : 0;
        const inward = Math.atan2(Math.min(cruise, sideways), radius * rate);
        const arc = Math.max(0, Math.PI / 2 - inward - 1.32 * error);
        heading += (key % 2 ? 1 : -1) * arc + bend * .5;
      } else {
        heading += Math.PI + bend;
      }
      const turn = 1 - Math.exp(-rate * dt);
      const vx = mix(a.vx, Math.cos(heading) * cruise, turn);
      const vy = mix(a.vy, Math.sin(heading) * cruise, turn);
      const length = Math.hypot(vx, vy);
      const factor = length > speed ? speed / length : 1;
      return { vx: vx * factor, vy: vy * factor };
    };
  }
  return Object.freeze(kit);
}
