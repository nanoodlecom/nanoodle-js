/** What the text on a circuit wire says it is. The circuit kit writes it and reads it again. */
const FORMAT = "nanoodle-circuit/1";

/** The circuit on a wire. Anybody may have edited the text, so the kit checks the rest. → null for something else */
export function readCircuit(text) {
  let circuit = null;
  try { circuit = JSON.parse(text); } catch { /* something else */ }
  return circuit?.format === FORMAT && typeof circuit.code === "string" && circuit.board ? circuit : null;
}
