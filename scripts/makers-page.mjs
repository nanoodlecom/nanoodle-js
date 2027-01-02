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
const provided = new Map(), imports = [];
const names = (list) => list.replace(/\/\/.*$/gm, "").split(",").map((name) => name.trim()).filter(Boolean).map((name) => name.split(/\s+as\s+/));
const idOf = (url) => JSON.stringify(relative(fileURLToPath(SRC), fileURLToPath(url)));

function add(url) {
  if (done.has(url.href)) return;
  done.set(url.href, null);
  const exported = [], bindings = new Set();
  provided.set(url.href, bindings);
  function expose(name, value = name) {
    bindings.add(name);
    exported.push(`get ${name}() { return ${value}; }`);
  }
  function need(path, requested) {
    const other = new URL(path, url);
    add(other);
    for (const [name] of requested) imports.push({ url, other, name });
    return `modules[${idOf(other)}]`;
  }
  let code = readFileSync(url, "utf8")
    .replace(IMPORT, (_, whole, all, some, path) => {
      const requested = whole ? [["default", whole]] : all ? [] : names(some);
      const bind = all ?? `{ ${requested.map((n) => n.join(": ")).join(", ")} }`;
      return `const ${bind} = ${need(path, requested)};`;
    })
    .replace(REEXPORT, (_, some, path) => {
      const requested = names(some), from = need(path, requested);
      for (const [name, as = name] of requested) expose(as, `${from}.${name}`);
      return "";
    })
    .replace(/^export\s+\{([^}]*)\};$/gm, (_, some) => {
      for (const [name, as = name] of names(some)) expose(as, name);
      return "";
    })
    .replace(DECLARED, (_, name) => {
      if (name.startsWith("{")) for (const item of names(name.slice(1, -1))) expose(item.at(-1));
      else expose(name);
      return "";
    })
    .replace(/^export default /m, () => { expose("default", "theDefault"); return "const theDefault = "; });
  const left = /^(?:import|export)\b.*/m.exec(code);
  if (left) throw new Error(`${idOf(url)}: this script cannot translate the line: ${left[0]}`);
  done.delete(url.href); // to the end of the list
  done.set(url.href, `// ---------- ${relative(fileURLToPath(SRC), fileURLToPath(url))}\nmodules[${idOf(url)}] = (() => {\n${code.trimEnd()}\nreturn { ${exported.join(", ")} };\n})();\n`);
}
add(new URL("makers-page.mjs", SRC));
// Destructuring a missing export yields undefined. Catch it here before a
// missing value can silently disable a limit in the Python and Rust page.
for (const { url, other, name } of imports) {
  if (!provided.get(other.href).has(name)) {
    throw new Error(`${idOf(url)} imports ${name} from ${idOf(other)}, but the page does not export it. Use a separate export declaration.`);
  }
}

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
