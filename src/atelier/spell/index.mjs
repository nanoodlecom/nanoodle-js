import { score } from "./score.mjs";

export { draw } from "./draw.mjs";

// Base light and its hotter companion, in degrees around the color wheel.
const lights = {
  portal: [259, 178], fireball: [355, 46], lightning: [229, 186], bloom: [157, 65],
  frost: [219, 192], nova: [335, 30], void: [273, 333], tide: [211, 174],
};

function palette({ spell, blendWith, blend, color }, controls) {
  const [a, b] = lights[spell], [c, d] = lights[blendWith];
  const mix = (x, y) => x + (((y - x + 540) % 360) - 180) * blend / 100;
  // Very wide hue shifts make ice resemble fire or cast water as lava.
  const cool = (name) => name === "frost" || name === "tide" ? 0.52 : 1;
  const amount = (cool(spell) * (100 - blend) + cool(blendWith) * blend) / 100;
  let hue = mix(a, c) + 22 * amount * controls[8], accent = mix(b, d) + 23 * amount * controls[9], sat = 1;
  if (color) {
    const [r, g, b] = color.slice(1).match(/../g).map((v) => parseInt(v, 16) / 255);
    const high = Math.max(r, g, b), low = Math.min(r, g, b), span = high - low;
    sat = span ? span / (1 - Math.abs(1 - low - high)) : 0;
    const delta = ((accent - hue + 540) % 360) - 180;
    hue = !span ? 0 : 60 * (high === r ? (g - b) / span : high === g ? 2 + (b - r) / span : 4 + (r - g) / span);
    accent = hue + 0.26 * delta;
  }
  const hsl = (h, s, l) => "#" + [0, 8, 4].map((n) => {
    const k = (n + h / 30 + 48) % 12;
    const v = l - sat * s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255).toString(16).padStart(2, "0");
  }).join("");
  return {
    night: hsl(hue + (color ? 34 : 0), 0.9, 0.062), deep: hsl(hue + (color ? 24 : 0), 0.88, 0.21),
    main: color || hsl(hue, 0.98, 0.53), edge: hsl(hue, 1, 0.73),
    bright: hsl(accent, 1, 0.54), hot: hsl(accent, 1, 0.75), ice: hsl(accent, 1, 0.94),
  };
}

/** A replayable set of dials and a sampled motion score for the renderer. */
export function generate(settings = {}) {
  const { spell = "portal", blendWith = "void", color = "" } = settings;
  const seed = Number(settings.seed ?? 1), intensity = Number(settings.intensity ?? 65);
  const blend = Number(settings.blend ?? 0);
  const valid = (n, limit) => Number.isInteger(n) && n >= 0 && n <= limit;
  const motif = (name) => typeof name === "string" && Object.hasOwn(lights, name);
  if (!motif(spell) || !motif(blendWith) || !valid(seed, 9999) || !valid(blend, 100) || !valid(intensity, 100) ||
    typeof color !== "string" || (color && !/^#[a-fA-F0-9]{6}$/.test(color))) throw new Error("Check the Spell Forge settings.");
  const dna = { kind: "spell", v: 1, seed, spell, blendWith, blend, intensity, color: color.toLowerCase() };
  const controls = score(seed);
  const label = blend === 100 ? blendWith : blend && spell !== blendWith ? spell + " with " + blend + "% " + blendWith : spell;
  const report = label + " · seed " + seed + " · intensity " + intensity + "% · seamless loop with a transparent background";
  return { dna, report, controls, colors: palette(dna, controls) };
}
