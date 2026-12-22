/** nanoodle init: write the starter graph, never over an existing file. */
import { readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import { UsageError } from "./args.mjs";
import { fileProblem } from "./load.mjs";

export async function initCommand(argv) {
  const dest = argv[0] ?? "noodle-graph.json";
  if (argv.length > 1) throw new UsageError("unexpected argument: " + argv[1]);
  if (dest.startsWith("-")) throw new UsageError("unknown flag: " + dest);
  // the template is the same starter graph the tests exercise (tests/fixtures/starter-graph.json)
  const template = await readFile(new URL("../templates/starter-graph.json", import.meta.url), "utf8");
  try {
    await writeFile(dest, template, { flag: "wx" }); // never overwrite
  } catch (e) {
    const why = e.code === "ENOENT" ? "its folder does not exist (ENOENT)" : fileProblem(e);
    console.error(e.code === "EEXIST" ? `init: ${dest} already exists — not overwriting` : `init: cannot write ${dest} — ${why}`);
    process.exitCode = 1;
    return;
  }
  console.log(dest);
  console.error(`wrote ${dest} — starter graph (text → LLM prompt-writer → image)
next: nanoodle inspect ${dest}
then: NANOGPT_API_KEY=... nanoodle run ${dest} --input Text="your idea"`);
}
