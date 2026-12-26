/** nanoodle run: load, check, run, save, and always one JSON report on stdout. */
import { join } from "node:path";
import process from "node:process";
import { startDeadline } from "../src/deadline.mjs";
import { NanoodleError, PartsFolder, RunError } from "../src/index.mjs";
import { loadWorkflow } from "./load.mjs";
import { cliMessage, print, refusedReport, runErrorOf, runReport } from "./report.mjs";
import { assertWritable, saveResults } from "./save.mjs";
import { selectSteps } from "./steps.mjs";
import { onStopSignals } from "./stdio.mjs";
import { readInputs, readSettings } from "./values.mjs";

/** How long results that still have to be downloaded may take after Ctrl-C. */
const LAST_SAVES_MS = 5000;

/**
 * Ctrl-C stops the run instead of killing the process: a job NanoGPT already accepted keeps running
 * (and is billed) there, so its id must reach the report, and outputs that already finished are
 * still saved. A second Ctrl-C quits at once and prints no report, rather than one that says less
 * than is known. The other signals that ask a program to stop do the same.
 */
function catchInterrupts() {
  const controller = new AbortController();
  const state = { signal: controller.signal, error: null, isOver: false };
  const onSignal = (name) => {
    if (state.error || state.isOver) {
      console.error(`${name} again — quitting without saving`);
      process.exit(130);
    }
    state.error = new NanoodleError(`run cancelled (${name})`, { code: "cancelled" });
    console.error(`\n${name}: stopping the run. Jobs already sent to NanoGPT keep running there and are billed;`
      + " the summary lists their job ids. Finished outputs are still saved. Press Ctrl-C again to quit now.");
    controller.abort(state.error);
  };
  onStopSignals(onSignal);
  return state;
}

/** The work's outcome, or the interruption when that comes first. */
function unlessInterrupted(work, { signal }) {
  return Promise.race([work, new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  })]);
}

function skipExplanation({ reason, gatedBy, byRunIf, error }) {
  if (reason === "error") return `after failing: ${error}`;
  if (reason === "branch") return byRunIf ? "— “run only if” said no" : "— its branch was not chosen";
  return `— gate ${gatedBy} said no`;
}

/** One stderr line per event worth telling a person about: a mark, the step, and what happened. */
function progressLines(say) {
  const pollStatus = new Map(), begun = new Map(), told = new Map();
  const cost = (usd) => (usd != null ? ` $${usd}` : "");
  const lines = {
    "node-start": (e) => { begun.set(e.nodeId, Date.now()); return ["▶", ""]; },
    // A model that writes code is busy for minutes. One line every 15 seconds shows how it is coming along.
    "node-live": (e) => {
      const now = Date.now(), since = begun.get(e.nodeId) ?? now;
      if ((e.lines == null && e.thinking == null) || now - (told.get(e.nodeId) ?? since) < 15_000) return null;
      told.set(e.nodeId, now);
      const usual = e.usual ? `, usually ${Math.max(1, Math.round(e.usual[0] / 60))} to ${Math.round(e.usual[1] / 60)} min` : "";
      return ["·", `: ${e.lines == null ? "the model is thinking" : `${e.lines} lines written`} (${Math.round((now - since) / 1000)}s${usual})`];
    },
    // A long video or 3D job is otherwise silent for minutes, and its id is the
    // only way to find it again if this process dies.
    "node-run-id": (e) => ["⧗", ` job ${e.runId} submitted`],
    "node-progress": (e) => ["·", `: ${e.message}`],
    "prompt-trimmed": (e) => ["✂", ` prompt trimmed ${e.from} → ${e.to} characters: the model takes at most ${e.cap}`],
    poll: (e) => {
      if (!e.status || pollStatus.get(e.nodeId) === e.status) return null;
      pollStatus.set(e.nodeId, e.status);
      return ["⧗", ` ${e.status.toLowerCase()} after ${Math.round(e.elapsedMs / 1000)}s`];
    },
    "node-done": (e) => ["✔", ` ${e.ms}ms${cost(e.costUsd)}`],
    "node-error": (e) => ["✖", `: ${e.error}`],
    "node-gated": (e) => ["⛔", ` gated: ${e.message}${cost(e.costUsd)}`],
    "node-skipped": (e) => ["⤼", ` skipped ${skipExplanation(e)}`],
  };
  return (e) => {
    const line = lines[e.type]?.(e);
    if (line) say(`${line[0]} ${e.name} (${e.nodeId})${line[1]}`);
  };
}

export async function runCommand(options) {
  const say = options.json ? () => {} : (line) => console.error(line);
  const interrupt = catchInterrupts();

  let wf, steps, values;
  const dir = options.out ?? "noodle-out", partsDir = join(dir, "unfinished-parts");
  const parts = new PartsFolder(partsDir, { onFailure: (e) => say(`warning: the paid parts of this step cannot be kept in ${partsDir}: ${e.message}`) });
  const refuse = (error) => {
    console.error("error: " + cliMessage(error));
    print(refusedReport(error, wf));
    process.exitCode = interrupt.error ? 130 : 1;
  };
  try {
    wf = await unlessInterrupted(loadWorkflow(options, { parts }), interrupt);
    for (const { message } of wf.loadWarnings) say("warning: " + message);
    values = { inputs: await readInputs(wf, options.inputs), settings: await readSettings(wf, options.settings) };
    steps = selectSteps(wf.graph, options.steps);
    if (options.out != null || steps.length || wf.outputs.some((o) => o.ports.some((p) => p.type !== "text"))) await assertWritable(dir);
  } catch (e) {
    refuse(e);
    // The lookup of a short link may still be waiting for an answer.
    if (interrupt.error) process.stdout.write("", () => process.exit(130));
    return;
  }

  let result, failure = null;
  const startedAt = performance.now();
  try {
    result = await wf.run(values.inputs, {
      settings: values.settings, timeoutMs: options.timeoutMs, maxConcurrency: options.maxConcurrency,
      signal: interrupt.signal, onProgress: progressLines(say),
    });
  } catch (e) {
    if (!(e instanceof RunError && e.result)) return refuse(e);
    ({ result } = failure = e);
    // RunError messages for a failed output already start with "run failed —".
    console.error(interrupt.error ? "run stopped: " + e.message
      : /^run failed\b/.test(e.message) ? e.message : "run failed: " + e.message);
  }

  // Media outputs are downloaded only now, within what is left of the run's own time.
  const saving = new AbortController();
  const timer = options.timeoutMs > 0
    ? startDeadline(saving, Math.max(0, options.timeoutMs - (performance.now() - startedAt)), `run timed out after ${options.timeoutMs}ms`)
    : null;
  let last = null;
  const hurry = () => { last = startDeadline(saving, LAST_SAVES_MS, `stopped ${LAST_SAVES_MS / 1000} seconds after the run was cancelled`); };
  if (interrupt.error) hurry();
  else interrupt.signal.addEventListener("abort", hurry, { once: true });
  const saved = await saveResults(wf, result, steps, { dir, signal: saving.signal, say });
  clearTimeout(timer);
  clearTimeout(last);
  interrupt.signal.removeEventListener("abort", hurry);

  failure ??= interrupt.error ?? saved.errors[0] ?? null;
  const kept = parts.left && !parts.failure
    ? [{ code: "parts-kept", message: `the parts that are paid for are kept in ${partsDir} — run the same command again, with the same --out, and only the missing parts are sent` }] : [];
  for (const { message } of kept) say("warning: " + message);
  print(runReport(result, saved, { graph: wf.graph, warnings: [...wf.loadWarnings, ...kept], runError: failure && runErrorOf(failure) }));
  process.exitCode = interrupt.error ? 130 : failure ? 1 : 0;

  say(`cost: ${result.costExact ? "" : "≥ "}$${result.costUsd}${result.remainingBalance != null ? ` · balance: $${result.remainingBalance}` : ""}`);
  // Name every accepted job this process stopped waiting for (Ctrl-C or a deadline).
  const stopped = new Set(result.errors.filter((e) => ["cancelled", "timeout"].includes(e.code)).map((e) => e.nodeId));
  for (const [id, rec] of Object.entries(result.nodes)) {
    if (rec.runId == null || rec.status === "done" || !(interrupt.error || stopped.has(id))) continue;
    say(`job ${rec.runId} (${id}) was accepted by NanoGPT and may still finish there; it is billed`);
  }
  interrupt.isOver = true;
  if (parts.sending) console.error("Waiting up to 2 minutes for the answer to a part that may be paid for. Press Ctrl-C to quit now.");
}
