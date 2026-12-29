export function hsv(color) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
  const v = Math.max(r, g, b), d = v - Math.min(r, g, b);
  const h = !d ? 0 : r === v ? (g - b) / d : g === v ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(60 * h + 360) % 360, v ? d / v : 0, v];
}

export function color(hue, saturation, value) {
  const s = Math.min(1, Math.max(0, saturation));
  const v = Math.min(1, Math.max(0, value));
  return "#" + [5, 3, 1].map((j) => {
    const k = (j + (360 + hue % 360) / 60) % 6;
    const c = v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
    return Math.round(255 * c).toString(16).padStart(2, "0");
  }).join("");
}

/** Mix the shorter way around the hue wheel, preserving colorful hybrids. */
export function tint(a, b, t) {
  const [h, s, v] = hsv(a), [i, r, w] = hsv(b);
  let d = i - h;
  if (Math.abs(d) > 180) d -= Math.sign(d) * 360;
  return color(s === 0 ? i : r === 0 ? h : h + d * t, s + (r - s) * t, v + (w - v) * t);
}
