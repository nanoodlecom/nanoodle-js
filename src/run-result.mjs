import { NanoodleError } from "./errors.mjs";

/** The outcome of Workflow.run(). Media values are MediaRef; text values plain strings. */
export class RunResult {
  constructor({ outputs, nodes, errors, gated = [], payments = [], promptTrims = [], warnings = [], costUsd, costExact, remainingBalance }) {
    /** { [friendlyKey | nodeId]: value } — sink node primary outputs (a sink skipped by a closed gate has none) */
    this.outputs = outputs;
    /**
     * per-node { status: "done"|"error"|"gated"|"skipped", out, error, costUsd, ms, runId, skipReason? }.
     * runId: the provider's async video/3D/audio job ID, or null when none was returned.
     * Retained on failure/timeout too, so an accepted job can be traced without resubmitting.
     * "gated": a ⚖️ Decide yes/no gate that answered no — it ran and billed, `out` holds its answer
     * ({ text: "no", decision }), and it carries `gate: { yes, message }`. Not an error.
     * "skipped" + `gatedBy: <decide node id>`: downstream of a closed gate — never ran, never billed.
     * skipReason: "gated" (above), "branch" (a yes or no routed the run elsewhere, its "run only if" said no,
     * or a custom endpoint returned another kind of result, which other steps use) or "error" (it failed,
     * and its onError is "skip"). Annotation notes are "skipped" with neither.
     */
    this.nodes = nodes;
    /**
     * [{ nodeId, name, code?, message }] for every node that failed (incl. non-sink warnings) — never
     * gates. In graph (topological) order, whichever failed first.
     */
    this.errors = errors;
    /**
     * [{ nodeId, name, message, yes, skipped: [nodeId…] }] — every Decide gate that closed this run.
     * A closed gate is a deliberate, successful outcome: run() resolves, it never throws for one.
     */
    this.gated = gated;
    /** summed USD cost of all calls that reported one */
    this.costUsd = costUsd;
    /** false when a request that can bill was sent and no price came back for it (total is a floor) */
    this.costExact = costExact;
    /** last remaining-balance the API reported, or null */
    this.remainingBalance = remainingBalance;
    /** x402 wallet attempts and provider acknowledgement/recovery details for this run */
    this.payments = payments;
    /** [{ nodeId, name, from, to, cap }] — prompts shortened to fit a model's limit, in characters */
    this.promptTrims = promptTrims;
    /** [{ code, message, nodeId }] — what the run left out, such as a reference image its model cannot take */
    this.warnings = warnings;
  }

  /** Output lookup by friendly key or node id (case-insensitive). */
  get(key) {
    // own-key check: `in` would leak Object.prototype members (get("toString") → a function)
    if (Object.hasOwn(this.outputs, key)) return this.outputs[key];
    const norm = String(key).trim().toLowerCase();
    for (const k of Object.keys(this.outputs)) {
      if (k.toLowerCase() === norm) return this.outputs[k];
    }
    const g = (this._gatedOutputs || []).find((o) => o.key.toLowerCase() === norm || o.nodeId.toLowerCase() === norm);
    if (g) throw new NanoodleError(`output "${g.key}" was skipped — the gate "${g.gateName}" answered no, so it never ran (see result.gated)`, { code: "gated" });
    throw new NanoodleError(`no output "${key}" — available outputs: ${Object.keys(this.outputs).map((k) => `"${k}"`).join(", ") || "(none)"}`);
  }
}
