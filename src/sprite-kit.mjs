/** The page receives validated layouts, never a drawing script from a PNG.
 * This function runs as text in both playtests and downloaded games. */
export function spriteKit(sheets) {
  const cache = new Map();
  window.kitSprite = (src) => {
    const name = Object.keys(sheets).find((key) => window.art[key] === src);
    if (!name) throw new Error("kitSprite needs a sprite sheet from window.art");
    if (cache.has(name)) return cache.get(name);
    const { cell: [width, height], clips } = sheets[name];
    const image = new Image();
    image.src = src;
    const sprite = {
      width, height, clips, ready: image.decode(),
      draw(ctx, clip, time, x, y, w = width, h = height) {
        const c = clips.find((item) => item.name === clip);
        if (!c) throw new Error("Unknown clip on art." + name + ": " + clip);
        if (!image.naturalWidth) return;
        const tick = Math.floor(Math.max(0, time) / c.seconds * c.frames);
        const frame = c.loop ? tick % c.frames : Math.min(tick, c.frames - 1);
        ctx.drawImage(image, frame * width, c.row * height, width, height, x, y, w, h);
      },
    };
    cache.set(name, sprite);
    return sprite;
  };
}

/** A PNG can come from anywhere. Keep only fields that fit this sheet. */
export function spriteLayout(text, width, height) {
  let layout;
  try { layout = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(layout?.cell) || !layout.clips || typeof layout.clips !== "object" || Array.isArray(layout.clips)) return null;
  const [w, h] = layout.cell, entries = Object.entries(layout.clips);
  if (![w, h, width, height].every((n) => Number.isInteger(n) && n > 0) || !entries.length || entries.length > 16 ||
      height !== h * entries.length || width % w || width / w > 32) return null;
  const clips = [];
  for (const [name, c] of entries) {
    if (!name || name.length > 128 || !Number.isInteger(c?.row) || c.row < 0 || c.row >= entries.length || clips[c.row] ||
        !Number.isInteger(c.frames) || c.frames < 1 || c.frames * w > width ||
        !Number.isFinite(c.seconds) || c.seconds <= 0 || c.loop !== undefined && typeof c.loop !== "boolean") return null;
    clips[c.row] = { name, row: c.row, frames: c.frames, seconds: c.seconds, loop: c.loop !== false };
  }
  return { cell: [w, h], clips };
}
