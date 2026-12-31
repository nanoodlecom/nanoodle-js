#!/usr/bin/env node
/**
 * Keeps src/page-assets identical to the website's drawing modules, and to its table of picture settings that the
 * catalog leaves out: image-settings.json there, and the same for a browser in src/more-image-settings.mjs.
 *
 *   node scripts/page-assets.mjs ../nanoodle           copy them again from a checkout of the website
 *   node scripts/page-assets.mjs --check ../nanoodle   exit 1 when a copy differs from that checkout
 *
 * Then run conformance/sync.mjs, which hands the folder to nanoodle-py and nanoodle-rs.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const COPIES = fileURLToPath(new URL("../src/page-assets/", import.meta.url));
const TAKEN = {
  humanoid: (name) => name === "net.mjs",
  face: (name) => name.endsWith(".mjs") || name === "NOTICE.md",
  // The editor uses the shelf and animated WebP previews only while picking a finish.
  lettering: (name) => name !== "README.md" && !name.endsWith(".webp"),
  motion: (name) => name.endsWith(".mjs"),
  qr: (name) => name === "qr.mjs",
  righteous: (name) => name.endsWith(".woff2"),
  texture: (name) => ["texture.mjs", "recipe.mjs", "texture-net.json", "texture-net-2.json"].includes(name),
};

const args = process.argv.slice(2), check = args[0] === "--check";
const site = args[check ? 1 : 0];
if (!site || !existsSync(join(site, "vendor/lettering"))) {
  console.error("usage: node scripts/page-assets.mjs [--check] <checkout of the nanoodle website>");
  process.exit(2);
}

const files = (root, wanted = () => true) => readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && wanted(f.name)).map((f) => join(f.parentPath, f.name).slice(root.length + 1)).sort();

const script = readFileSync(join(site, "scripts/lib/image-settings.js"), "utf8");
const table = { asOf: /^\/\/ as of (\S+)$/m.exec(script)[1], ...vm.runInNewContext(`${script}; ({ settings: MORE_IMAGE_SETTINGS, names: IMAGE_SETTING_NAMES })`) };
const written = {
  "src/page-assets/image-settings.json": `${JSON.stringify(table, null, 1)}\n`,
  "src/more-image-settings.mjs": `/** Settings of picture models that the catalog leaves out: image-options.mjs. Written by scripts/page-assets.mjs. Do not edit. */\nexport const MORE = ${JSON.stringify(table, null, 1)};\n`,
};

let different = 0;
for (const [name, text] of Object.entries(written)) {
  const file = fileURLToPath(new URL(`../${name}`, import.meta.url));
  if (!check) writeFileSync(file, text);
  else if (!existsSync(file) || readFileSync(file, "utf8") !== text) { different++; console.error(`different: ${name}`); }
}
for (const [folder, wanted] of Object.entries(TAKEN)) {
  const from = join(site, "vendor", folder), to = join(COPIES, folder), names = files(from, wanted);
  if (!check) {
    rmSync(to, { recursive: true, force: true });
    for (const name of names) cpSync(join(from, name), join(to, name));
    continue;
  }
  for (const name of new Set([...names, ...files(to)])) {
    const [theirs, ours] = [join(from, name), join(to, name)];
    if (names.includes(name) && existsSync(ours) && readFileSync(theirs).equals(readFileSync(ours))) continue;
    different++;
    console.error(`different: ${folder}/${name}`);
  }
}
if (check) {
  if (!different) console.log("src/page-assets and src/more-image-settings.mjs: ok");
  process.exitCode = different ? 1 : 0;
} else {
  const { status, stdout } = spawnSync("git", ["-C", site, "rev-parse", "--short=8", "HEAD"], { encoding: "utf8" });
  if (status) throw new Error("the checkout has no git commit to name in src/page-assets/README.md");
  const readme = join(COPIES, "README.md");
  writeFileSync(readme, readFileSync(readme, "utf8").replace(/commit `\w+`/, `commit \`${stdout.trim()}\``));
  console.log("copied. Run node conformance/sync.mjs --to for nanoodle-py and nanoodle-rs next");
}
