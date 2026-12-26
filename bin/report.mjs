/** The JSON report of a run: the same keys whether it finished, failed, or never started. */
import { displayName } from "../src/index.mjs";

export const CONTRACT = 1;

/** Codes in a report are lowercase words with dashes. A system or library code of another shape is in the message. */
function reportCode(code) {
  if (code === "aborted") return "cancelled"; // only Ctrl-C stops a CLI run
  return /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(code ?? "") ? code : "error";
}

/** The library speaks to JavaScript callers. Say the same thing in terms of this CLI. */
export function cliMessage(error) {
  if (error?.code === "no-key" && !/^--env-file/.test(error.message)) {
    return "no API key — this workflow calls the NanoGPT API. Set NANOGPT_API_KEY, or pass --key K or " +
      "--env-file path (get a key at https://nano-gpt.com), or use --pay for an accountless Nano invoice";
  }
  return error?.message || String(error);
}

export const runErrorOf = (error) => ({ code: reportCode(error?.code), message: cliMessage(error) });

const errorEntry = ({ nodeId = null, name = null, code, message, ...rest }) =>
  ({ nodeId, name, code: reportCode(code), message, ...rest });

const nodeEntry = ({ status, ms = null, costUsd = null, error = null, runId = null, skipReason, gate, gatedBy, out }, type) => ({
  status, ms, costUsd, error, runId,
  ...(skipReason ? { skipReason } : {}), ...(gate ? { gate } : {}), ...(gatedBy ? { gatedBy } : {}), ...(type === "llm" && out?.thinking ? { thinking: out.thinking } : {}),
});

const some = (key, value) => (value && Object.keys(value).length ? { [key]: value } : {});

/**
 * @param {object} result a RunResult
 * @param {{ outputs, frameFiles?, extraOutputs?, stepFiles?, errors? }} saved what was written, and what could not be
 */
export function runReport(result, saved, { graph, warnings = [], runError = null } = {}) {
  const types = new Map(graph?.nodes.map(({ id, type }) => [id, type]));
  return {
    contract: CONTRACT,
    outputs: saved.outputs,
    ...some("frameFiles", saved.frameFiles),
    ...some("extraOutputs", saved.extraOutputs),
    ...some("stepFiles", saved.stepFiles),
    costUsd: result.costUsd,
    costExact: result.costExact,
    remainingBalance: result.remainingBalance ?? null,
    errors: [...result.errors, ...(saved.errors ?? [])].map(errorEntry),
    gated: result.gated,
    promptTrims: result.promptTrims,
    payments: result.payments,
    warnings: [...warnings, ...result.warnings],
    runError,
    nodes: Object.fromEntries(Object.entries(result.nodes).map(([id, rec]) => [id, nodeEntry(rec, types.get(id))])),
  };
}

/** The report of a run that was refused before it began: nothing was sent and nothing was billed. */
export function refusedReport(error, wf) {
  const { nodeId, nodeType } = error ?? {};
  const node = wf?.graph.nodes.find((n) => n.id === nodeId);
  const result = {
    costUsd: 0, costExact: true, remainingBalance: null, gated: [], promptTrims: [], payments: [], warnings: [], nodes: {},
    errors: [{ nodeId, name: node && displayName(node), code: error?.code, message: cliMessage(error), ...(nodeType ? { nodeType } : {}) }],
  };
  return runReport(result, { outputs: {} }, { warnings: wf?.loadWarnings, runError: runErrorOf(error) });
}

export const print = (report) => console.log(JSON.stringify(report, null, 2));
