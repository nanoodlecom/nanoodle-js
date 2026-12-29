/** Grounded feet and a springy spine. The run is an in-place cycle. During
 * stance a paw travels backwards at constant speed, then it lifts and returns. */
const { PI, sin, cos, atan2, hypot, max } = Math;
const TAU = 2 * PI;
const STANCE = 0.39;
const reach = (d) => (d.hips - d.footH) * 0.54;
const duration = (name, d) => ({ Run: 0.698, Jump: 1.08, Cast: 1.2, Idle: 3.18 })[name] * (1 - d.pace * 0.15);
const jumpPeak = (d) => 0.69 * (1 + d.bounce * 0.26);
const release = 0.524;

export function playNotes(d) {
  const speed = 2 * reach(d) / (STANCE * duration("Run", d));
  return "Run in place with +Z travel at " + speed.toFixed(2) + " m/s. Jump lifts the root about " +
    jumpPeak(d).toFixed(2) + " m. Cast releases at " + (release * duration("Cast", d)).toFixed(2) + " s.";
}
const peak = (u, center, width) => Math.exp(-(((u - center) / width) ** 2));

function stride(t, reach) {
  const stance = STANCE;
  if (t < stance) return [reach * (1 - 2 * t / stance), 0];
  const u = (t - stance) / (1 - stance);
  // A quintic return matches both velocity and acceleration at contact.
  // This also keeps the interpolated keys near the floor during touchdown.
  const v = -2 * (1 - stance) / stance;
  const ease = u ** 3 * (10 + u * (6 * u - 15));
  return [reach * (-1 + v * u + (2 - v) * ease), sin(PI * u) ** 3];
}

function action(name, d, dna) {
  const winged = dna.family === "ember" || dna.family === "dusk";
  const run = name === "Run", jump = name === "Jump", cast = name === "Cast", idle = name === "Idle";
  const spring = 1 + d.bounce * 0.26;
  const seconds = duration(name, d);
  const crouch = (u) => jump ? peak(u, 0.156, 0.075) + 0.85 * peak(u, 0.84, 0.063) :
    cast ? peak(u, 0.27, 0.143) + 0.6 * peak(u, 0.75, 0.125) : 0;
  const air = (u) => jump ? max(0, 1 - ((u - 0.5) / 0.285) ** 2) : 0;
  const burst = (u) => cast ? peak(u, release, 0.127) : 0;
  const load = (u) => cast ? peak(u, 0.283, 0.133) : 0;
  const bob = (u) => run ? (0.02 + 0.043 * spring * cos(2 * TAU * (u + 0.055))) :
    idle ? 0.017 * spring * sin(TAU * 2 * u) : 0.049 * burst(u) - 0.088 * crouch(u);
  const lean = (u) => run ? 11 + 4 * sin(TAU * 2 * u) : idle ? -1.2 * sin(TAU * u * 2 - 0.65) :
    21 * crouch(u) - 9 * air(u) - 35 * load(u) + 17 * burst(u);
  const move = {
    Spine: (u) => ({
      at: [0, bob(u), 0],
      turn: [lean(u), run ? 8 * sin(TAU * u) : 6 * load(u),
        run ? 4 * sin(TAU * u + 0.3) : idle ? 2.5 * sin(TAU * u) : -3 * burst(u)],
      scale: [1 - 0.16 * bob(u), 1 + 0.36 * bob(u), 1 - 0.16 * bob(u)],
    }),
    Neck: (u) => ({
      turn: [-0.64 * lean(u) + (idle ? 3 * sin(TAU * u * 2 - 1.37) : -11 * burst(u)),
        idle ? 13 * sin(TAU * u - 0.71) : run ? -6 * sin(TAU * u - 0.27) : -11 * load(u),
        idle ? 7 * sin(TAU * u) : -7 * air(u) + 4 * crouch(u)],
    }),
    Tail: (u) => ({
      turn: [(run ? 8 : 6) * sin(TAU * u * 2 - 0.9) + 15 * air(u) - 0.93 * lean(u),
        (run ? 18 : 13) * sin(TAU * u - 0.75) - 27 * burst(u), 3 * sin(TAU * u)],
    }),
  };
  if (jump) move.Root = (u) => ({ at: [0, jumpPeak(d) * air(u), 0] });
  // Lag the spring of the spine. The attachment point stays fixed on the
  // moving head or tail, even when the offspring inherits another crest.
  const tuft = { grove: "Sprout", reef: "Lure", storm: "Quiff" }[dna.crown];
  if (tuft) move[tuft] = (u) => ({
    turn: [(run ? 9 : 5) * sin(2 * TAU * u - 1.68) - 9 * burst(u) + 8 * crouch(u),
      0, 7 * sin(TAU * u - 1.18)],
  });
  if (dna.tail === "frost") {
    const tail = move.Tail;
    move.Tail = (u) => {
      const stretch = 0.09 * sin(TAU * u * 2 - 1.35) - 0.15 * crouch(u);
      return { ...tail(u), scale: [1 - 0.4 * stretch, 1 + stretch, 1 - 0.4 * stretch] };
    };
  } else {
    move.TailTip = (u) => ({
      turn: [8 * cos(TAU * u - 1.4), 9 * sin(TAU * u - 1.13),
        12 * sin(2 * TAU * u - 1.21) + (winged ? 5 : -16) * burst(u)],
      ...(dna.tail === "ember" && { scale: [1, 1 + 0.12 * sin(TAU * u * 5) + 0.24 * burst(u), 1] }),
    });
  }
  for (const s of [-1, 1]) {
    const side = s < 0 ? "Right" : "Left";
    const leg = d.hips - d.footH;
    function foot(u) {
      const [step, lift] = run ? stride((u + (s < 0 ? 0.5 : 0)) % 1, reach(d)) : [0, 0];
      return [0, leg * (lift * 0.48 + 0.33 * air(u)), step + s * 0.087 * air(u)];
    }
    move[side + "Leg"] = (u) => {
      const [, y, z] = foot(u);
      const remaining = leg + bob(u) - y;
      return { at: [0, bob(u), 0], turn: [-atan2(z, remaining) * 180 / PI, 0, 0],
        scale: [1, hypot(z, remaining) / leg, 1] };
    };
    if (run || jump) move[side + "Foot"] = (u) => ({ at: foot(u) });
    move[side + "Arm"] = (u) => ({
      ...(cast && { at: [s * 0.026 * burst(u), -0.036 * burst(u), 0.063 * burst(u)],
        scale: [1, 1 + 0.15 * burst(u), 1] }),
      turn: [
        run ? s * 50 * cos(TAU * u + 0.25) - 8 : idle ? s * 5 * sin(TAU * u) :
          42 * load(u) - 94 * burst(u) - 79 * air(u) + 11 * crouch(u),
        -s * 12 * burst(u),
        s * (run ? -9 : 5 * sin(TAU * u * 2 - 1.09) + 35 * load(u) - 18 * burst(u) + 62 * air(u))],
    });
    move[side + "Ear"] = (u) => ({
      turn: [(run ? 11 : 4) * sin(TAU * 2 * u + 0.23 * s - 0.8) + 11 * burst(u) - 18 * air(u) -
        (run && dna.ears === "frost" ? 21 : 0),
        0, -s * (4 * cos(TAU * u) + (idle ? 16 * peak(u, 0.49 + 0.033 * s, 0.035) : 11 * crouch(u)))],
    });
    if (idle || cast) move[side + "Eye"] = (u) => ({
      scale: [1, 1 - 0.96 * peak(u, idle ? 0.698 : 0.297, idle ? 0.019 : 0.084), 1],
    });
    if (cast || idle) move[side + "Brow"] = (u) => ({
      turn: [0, 0, s * 24 * load(u)],
      at: [0, idle ? 0.008 * sin(TAU * 2 * u) : 0.018 * burst(u) - 0.013 * load(u), 0],
    });
    if (winged) move[side + "Wing"] = (u) => ({
      turn: [0, s * ((idle ? 13 : 23) * sin(TAU * u * 2 - 0.7) - 20 * burst(u)), s * 13 * air(u)],
    });
  }
  // Return exactly to rest in one-shot clips. Close loop samples exactly, too.
  for (const [joint, pose] of Object.entries(move)) {
    move[joint] = (u) => {
      if (idle || run) return pose(u === 1 ? 0 : u);
      const p = pose(u), strength = Math.min(1, 16 * u, 7.5 * (1 - u));
      for (const [kind, channels] of Object.entries(p)) {
        const neutral = kind === "scale" ? 1 : 0;
        p[kind] = channels.map((v) => neutral + strength * (v - neutral));
      }
      return p;
    };
  }
  return { seconds, loop: idle || run, move };
}

export function clipsFor(d, dna) {
  return Object.fromEntries(["Idle", "Run", "Jump", "Cast"].map((name) => [name, action(name, d, dna)]));
}
