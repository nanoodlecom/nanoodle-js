import { unpackGenerator } from "../particle-generator.mjs";
import { SPELL_NET } from "./net.mjs";

let generateScore;

/** Sixteen shape and palette controls followed by four 12-knot motion curves. */
export function score(seed) {
  generateScore ??= unpackGenerator(SPELL_NET);
  return generateScore(seed);
}
