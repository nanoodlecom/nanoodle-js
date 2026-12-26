#!/usr/bin/env node
/**
 * Keeps src/page-assets identical to the website's drawing modules.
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

let different = 0;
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
  if (!different) console.log("src/page-assets: ok");
  process.exitCode = different ? 1 : 0;
} else {
  const { status, stdout } = spawnSync("git", ["-C", site, "rev-parse", "--short=8", "HEAD"], { encoding: "utf8" });
  if (status) throw new Error("the checkout has no git commit to name in src/page-assets/README.md");
  const readme = join(COPIES, "README.md");
  writeFileSync(readme, readFileSync(readme, "utf8").replace(/commit `\w+`/, `commit \`${stdout.trim()}\``));
  console.log("copied. Run node conformance/sync.mjs --to for nanoodle-py and nanoodle-rs next");
}
