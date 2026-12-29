import { decorate } from "./decorate.mjs";
import { bake } from "./mesh.mjs";
import { landscape } from "./land.mjs";
import { palette } from "./palette.mjs";
import { worldProfile } from "./profile.mjs";
import { air, birds, sea } from "./sea.mjs";

const biomes = ["meadow", "alpine", "sakura", "ember", "lagoon", "frost"];

export function generate(settings = {}) {
  const { biome = "meadow", color = "" } = settings;
  const seed = Number(settings.seed ?? 1),
    relief = Number(settings.relief ?? 55);
  const forest = Number(settings.forest ?? 55),
    village = Number(settings.village ?? 55),
    river = Number(settings.river ?? 55);
  const valid = (v, high) => Number.isInteger(v) && v >= 0 && v <= high;
  if (
    !biomes.includes(biome) ||
    !valid(seed, 9999) ||
    ![relief, forest, village, river].every((v) => valid(v, 100)) ||
    typeof color !== "string" ||
    (color && !/^#[0-9a-fA-F]{6}$/.test(color))
  )
    throw new Error("Check the Living Worlds settings.");
  const controls = { biome, seed, relief, forest, village, river, color: color.toLowerCase() };
  const { particle, p } = worldProfile(seed);
  const dna = { kind: "world", v: 1, ...controls, particle };
  const paint = palette(biome, controls.color, p[30]);
  const layers = [];
  sea(controls, p, paint, layers);
  const land = landscape(controls, p, paint, layers);
  birds(layers, paint, land.lift);
  const { map, report } = decorate(controls, p, land, paint, layers);
  air(controls, land, paint, layers);
  const model = bake(layers, { nanoodleWorld: { ...dna, map } });
  return { dna, map, report, model };
}
