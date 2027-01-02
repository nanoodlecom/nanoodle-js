#!/usr/bin/env node
/**
 * Writes src/page-assets/makers/page.html, the loop page for Game, Draw 2D, Build 3D, Animated, Face Rig, Lip Sync 3D and game assets, from src/makers-page.mjs
 * and what it imports. The code of the modules goes in as it stands. Only their import and export lines change.
 *
 *   node scripts/makers-page.mjs            write it, then run conformance/sync.mjs
 *   node scripts/makers-page.mjs --check    exit 1 when it is out of date
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = new URL("../src/", import.meta.url), PAGE = fileURLToPath(new URL("page-assets/makers/page.html", SRC));
const IMPORT = /^import\s+(?:([\w$]+)|\* as ([\w$]+)|\{([^}]*)\})\s+from\s+["'](\.[^"']+)["'];[ \t]*(?:\/\/.*)?$/gm;
const REEXPORT = /^export\s+\{([^}]*)\}\s+from\s+["'](\.[^"']+)["'];$/gm;
const DECLARED = /^export (?=(?:async )?(?:function\*?|const|let|class) ([\w$]+|\{[^}]*\}))/gm;

const done = new Map(); // address → the module as a function's body, each after those it needs
const names = (list) => list.replace(/\/\/.*$/gm, "").split(",").map((name) => name.trim()).filter(Boolean).map((name) => name.split(/\s+as\s+/));
const idOf = (url) => JSON.stringify(relative(fileURLToPath(SRC), fileURLToPath(url)));

function add(url) {
  if (done.has(url.href)) return;
  done.set(url.href, null);
  const exported = [], need = (path) => { const other = new URL(path, url); add(other); return `modules[${idOf(other)}]`; };
  let code = readFileSync(url, "utf8")
    .replace(IMPORT, (_, whole, all, some, path) => `const ${whole ? `{ default: ${whole} }` : all ?? `{ ${names(some).map((n) => n.join(": ")).join(", ")} }`} = ${need(path)};`)
    .replace(REEXPORT, (_, some, path) => { const from = need(path); exported.push(...names(some).map((n) => `get ${n.at(-1)}() { return ${from}.${n[0]}; }`)); return ""; })
    .replace(/^export\s+\{([^}]*)\};$/gm, (_, some) => { exported.push(...names(some).map((n) => `get ${n.at(-1)}() { return ${n[0]}; }`)); return ""; })
    .replace(DECLARED, (_, name) => { exported.push(...(name.startsWith("{") ? names(name.slice(1, -1)).map((n) => n.at(-1)) : [name]).map((n) => `get ${n}() { return ${n}; }`)); return ""; })
    .replace(/^export default /m, () => { exported.push("get default() { return theDefault; }"); return "const theDefault = "; });
  const left = /^(?:import|export)\b.*/m.exec(code);
  if (left) throw new Error(`${idOf(url)}: this script cannot translate the line: ${left[0]}`);
  done.delete(url.href); // to the end of the list
  done.set(url.href, `// ---------- ${relative(fileURLToPath(SRC), fileURLToPath(url))}\nmodules[${idOf(url)}] = (() => {\n${code.trimEnd()}\nreturn { ${exported.join(", ")} };\n})();\n`);
}
add(new URL("makers-page.mjs", SRC));

// Train Network calculates in WebAssembly of its own, which 'wasm-unsafe-eval' allows. It opens no way to run a text as a script.
// Inside a page these two would end the script or hide its end. In the texts and patterns they come from, the backslash changes nothing.
const script = `\n"use strict";\nconst modules = {};\n${[...done.values()].join("\n")}`.replace(/<(?=\/script|!--)/gi, "<\\");
const hash = createHash("sha256").update(script).digest("base64");
const page = `<!doctype html>
<!-- Written by scripts/makers-page.mjs in nanoodle-js. Do not edit. What it is and how to use it: README.md -->
<!-- It contains Patchling:

${readFileSync(new URL("patchling/LICENSE", SRC), "utf8").trim()}

${readFileSync(new URL("page-assets/face/NOTICE.md", SRC), "utf8").trim()}
-->
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}' 'wasm-unsafe-eval'; require-trusted-types-for 'script'; trusted-types 'none'">
<script>${script}</script>
`;

if (process.argv[2] === "--check") {
  let old = "";
  try { old = readFileSync(PAGE, "utf8"); } catch { /* not there */ }
  const same = old === page;
  console.log(same ? "src/page-assets/makers/page.html: ok" : "src/page-assets/makers/page.html is out of date. Run node scripts/makers-page.mjs, then node conformance/sync.mjs");
  process.exitCode = same ? 0 : 1;
} else {
  mkdirSync(dirname(PAGE), { recursive: true });
  writeFileSync(PAGE, page);
  console.log(`wrote src/page-assets/makers/page.html: ${done.size} modules, ${page.length} characters`);
}
