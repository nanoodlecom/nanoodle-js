/** The command line: which flags there are, how their values read, and what counts as wrong usage. */

// Node schedules a 1 ms timer for delays above the signed 32-bit limit.
export const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** The command was typed wrong. The CLI says so on stderr and exits 2; nothing has run. */
export class UsageError extends Error {}

const text = (value) => value;

const file = (value, flag) => {
  if (value.trim() === "") throw new UsageError(`${flag} expects a value`);
  return value;
};

function keyValue(value, flag) {
  const eq = value.indexOf("=");
  if (eq < 1) throw new UsageError(`${flag} expects key=value, got: ${value}`);
  return [value.slice(0, eq), value.slice(eq + 1)];
}

function milliseconds(value, flag) {
  const decimal = /^(?<mantissa>[+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:e[+-]?\d+)?$/i.exec(value.trim());
  const ms = Number(value);
  if (!decimal || ms < 0 || ms > MAX_TIMEOUT_MS || (ms === 0 && /[1-9]/.test(decimal.groups.mantissa))) {
    throw new UsageError(`${flag} expects milliseconds between 0 and ${MAX_TIMEOUT_MS}`);
  }
  return ms;
}

function count(value, flag) {
  const n = Number(value);
  if (!/^\s*\d+\s*$/.test(value) || !Number.isSafeInteger(n) || n < 1) {
    throw new UsageError(`${flag} expects a whole number, 1 or more`);
  }
  return n;
}

/** Flag → the option it sets and how its value reads. No `read`: a switch. `many`: may be repeated. */
const FLAGS = new Map(Object.entries({
  "--input": { option: "inputs", read: keyValue, many: true },
  "--set": { option: "settings", read: keyValue, many: true },
  "--save-step": { option: "steps", read: text, many: true },
  "--out": { option: "out", read: file },
  "--json": { option: "json" },
  "--api-key": { option: "key", read: text },
  "--key": { option: "key", read: text },
  "--env-file": { option: "envFile", read: file },
  "--base-url": { option: "baseUrl", read: text },
  "--catalog": { option: "catalog", read: (value, flag) => ({ flag, path: file(value, flag) }) },
  "--video-models": { option: "catalog", read: (value, flag) => ({ flag, path: file(value, flag) }) },
  "--pay": { option: "pay" },
  "--timeout-ms": { option: "timeoutMs", read: milliseconds },
  "--timeout": { option: "timeoutMs", read: milliseconds },
  "--submit-timeout-ms": { option: "submitTimeoutMs", read: milliseconds },
  "--max-concurrency": { option: "maxConcurrency", read: count },
  "--poll-interval-ms": { option: "pollIntervalMs", read: milliseconds },
}));

const isFlag = (arg) => FLAGS.has(arg) || ["--help", "-h", "--version"].includes(arg);

/**
 * Read what follows `run` or `inspect`. Flags may stand before or after the graph, as `--flag value`
 * or `--flag=value`, and are never shortened.
 */
export function parseArgs(command, argv) {
  const options = { graph: null, inputs: [], settings: [], steps: [], json: false, pay: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i], eq = arg.indexOf("=");
    const name = eq > 0 && FLAGS.has(arg.slice(0, eq)) ? arg.slice(0, eq) : arg;
    const flag = FLAGS.get(name);
    if (!flag) {
      if (arg === "--help" || arg === "-h") return { help: true };
      if (arg.startsWith("-")) throw new UsageError("unknown flag: " + arg);
      if (options.graph !== null) throw new UsageError("unexpected argument: " + arg);
      options.graph = arg;
      continue;
    }
    if (!flag.read) {
      if (name !== arg) throw new UsageError(`${name} takes no value`);
      options[flag.option] = true;
      continue;
    }
    // A flag right after another one means that the value was forgotten.
    if (name === arg && (i + 1 === argv.length || isFlag(argv[i + 1]))) throw new UsageError(`${name} expects a value`);
    const value = flag.read(name === arg ? argv[++i] : arg.slice(eq + 1), name);
    if (flag.many) options[flag.option].push(value);
    else options[flag.option] = value;
  }
  if (!options.graph) throw new UsageError(`${command} needs a graph: a saved noodle-graph.json or a share link`);
  if (command === "inspect" && options.steps.length) throw new UsageError("--save-step is a run option");
  return options;
}
