#!/usr/bin/env node
/**
 * nanoodle CLI — run and inspect noodle-graph.json workflows and share links.
 *
 *   nanoodle run graph.json --input Text="a cozy ramen shop" --out ./noodle-out
 *   nanoodle inspect "$link"
 *   nanoodle init [path]
 *
 * Contract: `run` prints one JSON report on stdout, also when it fails, and writes media under
 * --out; everything for people goes to stderr. Exit 0 success, 1 failed run or load, 2 wrong
 * usage, 130 interrupted. Flags are in args.mjs, the report in report.mjs.
 *
 * Node reads --env-file itself, even after the script name, and exits 9 when that file is missing.
 * Stop Node's argument scan with `node -- bin/nanoodle.mjs` or `nanoodle -- run`.
 * The latter works with the ordinary Node shebang on BusyBox as well.
 */
import process from "node:process";
import { VERSION } from "../src/version.mjs";
import { UsageError, parseArgs } from "./args.mjs";
import { HELP, USAGE } from "./help.mjs";
import { initCommand } from "./init.mjs";
import { inspectCommand } from "./inspect.mjs";
import { runCommand } from "./run.mjs";
import { surviveLostOutput } from "./stdio.mjs";

async function main([command, ...argv]) {
  if (command === "--version") return console.log(`nanoodle ${VERSION}`);
  if (["--help", "-h", "help"].includes(command)) return console.log(HELP);
  if (command === undefined) throw new UsageError("no command given (commands: run, inspect, init)");
  if (command === "init" && !argv.some((a) => a === "--help" || a === "-h")) return initCommand(argv);
  if (!["run", "inspect", "init"].includes(command)) {
    throw new UsageError(`${command.startsWith("-") ? "unknown flag" : "unknown command"}: ${command} (commands: run, inspect, init)`);
  }
  const options = command === "init" ? { help: true } : parseArgs(command, argv);
  if (options.help) return console.log(HELP);
  return command === "run" ? runCommand(options) : inspectCommand(options);
}

surviveLostOutput();
// Consume just the optional launcher separator. Everything after the
// command, including values that happen to be "--", belongs to the CLI.
main(process.argv.slice(process.argv[2] === "--" ? 3 : 2)).catch((e) => {
  if (e instanceof UsageError) {
    console.error(`${e.message}\n\n${USAGE}\nnanoodle --help explains every flag.`);
    process.exitCode = 2;
    return;
  }
  console.error("error: " + (e?.message || e));
  process.exitCode = 1;
});
