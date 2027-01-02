const TAU = Math.PI * 2;
window.examples = {
  title: "Ocean swell",
  summary: "The surface of the sea from above, as heights, from a light breeze to a storm.",
  use: "Use it as the ground of every sea level: draw picture(time) as tiles that repeat, and read at(u, v, time) under the boat to lift, tilt and slow it. Raise wind as the storm comes closer.",
  values: ["height"], colors: ["#06223f", "#0f4c75", "#2f8fb3", "#bfe9ee", "#ffffff"],
  frames: 8, seconds: 2, loop: true, wrap: [true, true], edges: "soft",
  traits: { wind: "flat water to high waves" },
  sample(random) {
    const dir = random() * TAU, wind = random(), high = .3 + .7 * wind, waves = [];
    for (let i = 0; i < 5; i++) {
      const a = dir + (random() - .5) * 1.2, k = 1 + Math.floor(i * .8 + random() * 1.2), kx = Math.round(Math.cos(a) * k), ky = Math.round(Math.sin(a) * k);
      if (kx || ky) waves.push([kx, ky, Math.max(1, Math.round(Math.sqrt(Math.hypot(kx, ky)))), high / (1 + i * .7), i < 2 ? 0 : random()]);
    }
    return {
      traits: { wind },
      at(x, y, t) {
        let h = 0;
        for (const [kx, ky, w, a, p] of waves) h += a * Math.sin(TAU * (kx * x + ky * y - w * t + p));
        const s = h / 1.6;
        return .5 + .5 * Math.tanh(s + .35 * s * s - .1);
      },
    };
  },
};
