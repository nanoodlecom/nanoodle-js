/** What the text on a circuit wire says it is. The circuit kit writes it and reads it again. */
const FORMAT = "nanoodle-circuit/1";
/** What a Case and a Program say of a circuit that they did not get from a Circuit step. */
export const PASTED = "came as a text and not straight from a Circuit step. What that text says of its checks was believed and not checked again.";

/** The circuit on a wire. Anybody may have edited the text, so the kit checks the rest. → null for something else */
export function readCircuit(text) {
  let circuit = null;
  try { circuit = JSON.parse(text); } catch { /* something else */ }
  return circuit?.format === FORMAT && typeof circuit.code === "string" && circuit.board ? circuit : null;
}
