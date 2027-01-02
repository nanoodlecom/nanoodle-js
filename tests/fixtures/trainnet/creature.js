window.examples = {
  title: "Slimes",
  summary: "Small round creatures with two eyes that hop on the spot, each with its own color and size.",
  use: "Every enemy gets its own slime: make({ seed: id, size }) once and draw picture(time) at its feet. Bigger ones are stronger.",
  values: ["red", "green", "blue", "alpha"], frames: 8, seconds: 0.9, loop: true, wrap: [false, false],
  traits: { size: "tiny to huge", hue: "green over blue to red" },
  sample(random) {
    const size = random(), hue = random(), w = .2 + .2 * size, eye = .03 + .03 * random(), apart = .07 + .06 * random();
    return {
      traits: { size, hue },
      draw(ctx, t) {
        const hop = Math.max(0, Math.sin(t * Math.PI * 2)) * .18, squash = 1 - .18 * Math.max(0, -Math.sin(t * Math.PI * 2)), y = .92 - hop, h = w * 1.5 * squash, wide = w / Math.sqrt(squash);
        ctx.fillStyle = `hsl(${120 + hue * 240} 70% 50%)`;
        ctx.beginPath(); ctx.moveTo(.5 - wide, y); ctx.bezierCurveTo(.5 - wide * 1.1, y - h * 1.3, .5 + wide * 1.1, y - h * 1.3, .5 + wide, y); ctx.closePath(); ctx.fill();
        ctx.fillStyle = "#fff"; for (const s of [-1, 1]) { ctx.beginPath(); ctx.arc(.5 + s * apart, y - h * .55, eye, 0, 7); ctx.fill(); }
        ctx.fillStyle = "#111"; for (const s of [-1, 1]) { ctx.beginPath(); ctx.arc(.5 + s * apart, y - h * .53, eye * .5, 0, 7); ctx.fill(); }
      },
    };
  },
};
