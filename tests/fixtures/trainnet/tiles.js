window.examples = {
  title: "Dungeon floor",
  summary: "Stone floors seen from above, clean or overgrown with moss, that repeat without a seam.",
  use: "Give each room a floor of its own: one sample per room, its picture() repeated as tiles. Raise moss the deeper the player goes.",
  values: ["red", "green", "blue"], wrap: [true, true], edges: "hard",
  traits: { moss: "clean stone to green moss", warmth: "cold grey to warm brown" },
  sample(random) {
    const moss = random(), warmth = random(), cols = 2 + Math.floor(random() * 2), rows = 2 + Math.floor(random() * 3), shade = Array.from({ length: 16 }, () => .75 + .4 * random());
    return {
      traits: { moss, warmth },
      draw(ctx) {
        ctx.fillStyle = `rgb(${30 + 20 * warmth - 15 * moss},${32 + 60 * moss},${36 - 10 * warmth})`;
        ctx.fillRect(0, 0, 1, 1);
        for (let r = 0; r < rows; r++) for (let c = -1; c <= cols; c++) {
          const s = shade[(r * 4 + ((c + cols) % cols)) % 16], x = (c + (rows % 2 === 0 && r % 2 ? .5 : 0)) / cols, mix = (a, b) => (a * (1 - moss * .7) + b * moss * .7) * s;
          ctx.fillStyle = `rgb(${mix(107 + 30 * warmth, 41)},${mix(107, 102)},${mix(117 - 30 * warmth, 36)})`;
          ctx.fillRect(x + .025, r / rows + .025, 1 / cols - .05, 1 / rows - .05);
        }
      },
    };
  },
};
