#!/usr/bin/env node
/**
 * Writes src/trainnet/gemm-wasm.mjs from gemm.wat. Needs the npm package wabt, which is no dependency of this package:
 *   npm install --no-save --ignore-scripts wabt && node scripts/trainnet/build-wasm.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(process.env.WABT_FROM ? process.env.WABT_FROM + "/" : import.meta.url);
const wabt = await require("wabt")(), source = readFileSync(new URL("gemm.wat", import.meta.url), "utf8");
/** (MADD x y sum) → the instructions. The three operands hold no parentheses of their own but one pair each. */
const forms = {
  fused: source.replaceAll("(MADD ", "(f32x4.relaxed_madd "),
  plain: source.replace(/\(MADD (\([^()]*\)) (\([^()]*\)) (\([^()]*\))\)/g, "(f32x4.add $3 (f32x4.mul $1 $2))"),
};
const built = Object.entries(forms).map(([name, text]) => {
  const module = wabt.parseWat("gemm.wat", text, { simd: true, relaxed_simd: name === "fused" });
  module.validate();
  return `  ${name}: "${Buffer.from(module.toBinary({}).buffer).toString("base64")}",`;
});
writeFileSync(new URL("../../src/trainnet/gemm-wasm.mjs", import.meta.url), `/** Written by scripts/trainnet/build-wasm.mjs from gemm.wat. Do not edit. fused needs relaxed SIMD, plain only SIMD. */\nexport const GEMM = {\n${built.join("\n")}\n};\n`);
