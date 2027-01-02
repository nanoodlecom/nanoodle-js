/** What the text on a circuit wire says it is. The circuit kit writes it and reads it again. */
const FORMAT = "nanoodle-circuit/1";
/** What a Case and a Program say of a circuit that they did not get from a Circuit step. */
import { NanoodleError } from "./errors.mjs";

export const PASTED = "came as a text and not straight from a Circuit step. What that text says of its checks was believed and not checked again.";

/** The circuit on a wire. Anybody may have edited the text, so the kit checks the rest. → null for something else */
export function readCircuit(text) {
  let circuit = null;
  try { circuit = JSON.parse(text); } catch { /* something else */ }
  if (circuit?.format !== FORMAT || typeof circuit.code !== "string" || !circuit.board) return null;
  // As in the kit's unpackCircuit, a saved "passed" cannot override a named failure or an open check.
  const named = (list) => Array.isArray(list) && list.some((name) => typeof name === "string");
  if (named(circuit.failed)) circuit.status = "failed";
  else if (circuit.status !== "failed" && (named(circuit.notChecked) || circuit.status !== "passed")) circuit.status = "not fully checked";
  return circuit;
}

/** A board with a failed check is made anew. What goes around it or runs on it would be paid for twice, so a Case and a Program stop before their first request. */
export function refuseFailedBoard({ status, failed }, why) {
  if (status !== "failed") return;
  const names = (Array.isArray(failed) ? failed : []).map((check) => check?.name ?? check).filter((name) => typeof name === "string").map((name) => name.replaceAll("_", " ").slice(0, 40)).slice(0, 6).join(", ");
  throw new NanoodleError(`the board is not finished: its checks failed${names && ` (${names})`}. ${why}, so nothing was paid for this step. Run the Circuit step again first`, { code: "invalid-input" });
}
