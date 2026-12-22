// The declarations are written by hand, so nothing else notices a name that was added, renamed or removed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as index from "nanoodle";
import * as browser from "nanoodle/browser";

const read = (path) => readFile(new URL("../" + path, import.meta.url), "utf8");

/** Names a declaration file exports as values, not as types. */
function declaredValues(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const names = [...code.matchAll(/^export (?:declare )?(?:function|const|class) (\w+)/gm)].map((m) => m[1]);
  for (const [, list] of code.matchAll(/^export \{([^}]*)\}/gm)) names.push(...list.split(",").map((n) => n.trim()).filter(Boolean));
  return [...new Set(names)].sort();
}

/** The methods and fields of one declared class. */
function declaredMembers(source, name) {
  const body = new RegExp(`^export class ${name}\\b[^{]*\\{([\\s\\S]*?)^\\}`, "m").exec(source)[1];
  return new Set([...body.matchAll(/^ {2}(?:static |readonly )*(\w+)[?(:]/gm)].map((m) => m[1]));
}

const pkg = JSON.parse(await read("package.json"));

for (const [entry, module] of [[".", index], ["./browser", browser]]) {
  test(`the types of "nanoodle${entry.slice(1)}" name what the module exports`, async () => {
    const { types } = pkg.exports[entry];
    assert.equal(Object.keys(pkg.exports[entry])[0], "types", "TypeScript takes the first condition that matches");
    assert.deepEqual(declaredValues(await read(types)), Object.keys(module).sort());
  });
}

test("the declared classes have the methods and fields of the real ones", async () => {
  const source = await read(pkg.types);
  const wf = index.Workflow.fromJSON({ nodes: [{ id: "n1", type: "text", fields: { text: "x" } }], links: [] }, { apiKey: "test-key" });
  const samples = { Workflow: wf, RunResult: await wf.run(), NanoClient: wf.client, MediaRef: new index.MediaRef("data:,x") };
  for (const [name, sample] of Object.entries(samples)) {
    const methods = Object.getOwnPropertyNames(index[name].prototype).filter((k) => k !== "constructor");
    const actual = [...Object.getOwnPropertyNames(sample), ...methods].filter((k) => !k.startsWith("_"));
    const declared = declaredMembers(source, name);
    assert.deepEqual(actual.filter((k) => !declared.has(k)), [], `${name}: missing from the types`);
    const real = new Set([...actual, "constructor", ...Object.getOwnPropertyNames(index[name])]);
    assert.deepEqual([...declared].filter((k) => !real.has(k)), [], `${name}: only in the types`);
  }
});
