#!/usr/bin/env node
/**
 * Keeps src/page-assets identical to the website's drawing modules, and to its table of picture settings that the
 * catalog leaves out: image-settings.json there, and the same for a browser in src/more-image-settings.mjs.
 * Motion director works without a page. Its two modules stand in src, where a browser build finds them.
 *
 *   node scripts/page-assets.mjs ../nanoodle           copy them again from a checkout of the website
 *   node scripts/page-assets.mjs --check ../nanoodle   exit 1 when a copy differs from that checkout
 *
 * Then run conformance/sync.mjs, which hands the folder to nanoodle-py and nanoodle-rs.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const COPIES = fileURLToPath(new URL("../src/page-assets/", import.meta.url));
const TAKEN = {
  lettering: (name) => !["README.md", "shelf.webp"].includes(name), // the shelf is the pictures of the editor's picker
  qr: (name) => name === "qr.mjs",
  righteous: (name) => name.endsWith(".woff2"),
  texture: (name) => ["texture.mjs", "recipe.mjs", "texture-net.json"].includes(name),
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
/** A module of the website as it is there, but for one line: the import of a neighbour that is called or made otherwise here. */
function moved(name, line, instead) {
  const text = readFileSync(join(site, "vendor/motion", name), "utf8");
  if (text.split(line).length !== 2) throw new Error(`vendor/motion/${name} has changed. This line is not there once: ${line}`);
  return `// vendor/motion/${name} of the website, taken over by scripts/page-assets.mjs. Do not edit.\n${text.replace(line, () => instead)}`;
}
// A plan names its particles. Their drawings are not needed to check a name.
const { particleScenes } = await import(pathToFileURL(join(site, "vendor/motion/particles.mjs")));
const names = Object.fromEntries(Object.entries(particleScenes).map(([id, { label }]) => [id, label]));

const written = {
  "src/motion-plan.mjs": moved("plan.mjs", 'import { particleScenes } from "./particles.mjs";', `const particleScenes = ${JSON.stringify(names)};`),
  "src/motion-director.mjs": moved("director.mjs", '"./plan.mjs"', '"./motion-plan.mjs"'),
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
  if (!different) console.log("src/page-assets and the modules in src: ok");
  process.exitCode = different ? 1 : 0;
} else {
  const { status, stdout } = spawnSync("git", ["-C", site, "rev-parse", "--short=8", "HEAD"], { encoding: "utf8" });
  if (status) throw new Error("the checkout has no git commit to name in src/page-assets/README.md");
  const readme = join(COPIES, "README.md");
  writeFileSync(readme, readFileSync(readme, "utf8").replace(/commit `\w+`/, `commit \`${stdout.trim()}\``));
  console.log("copied. Run node conformance/sync.mjs --to for nanoodle-py and nanoodle-rs next");
}
