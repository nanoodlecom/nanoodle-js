/**
 * Work must grow with the graph, not with its square. Compares the CPU time of one size with
 * four times that size, so a busy machine or a slow one gives the same answer: linear work is
 * about 4 times as much, quadratic work about 16. prepare(n) builds the input and returns the
 * work to measure.
 */
import assert from "node:assert/strict";

async function cpuMs(work) {
  const before = process.cpuUsage();
  await work();
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1000;
}

export async function assertLinear(label, small, prepare) {
  await prepare(small)(); // compile first
  const best = async (n) => {
    let ms = Infinity;
    for (let i = 0; i < 3; i++) ms = Math.min(ms, await cpuMs(prepare(n)));
    return ms;
  };
  const one = await best(small), four = await best(small * 4);
  // A floor under the small figure keeps timer noise out of the ratio.
  const ratio = four / Math.max(one, 5);
  assert.ok(ratio < 9, `${label}: ${one.toFixed(1)} ms at ${small}, ${four.toFixed(1)} ms at ${small * 4} (x${ratio.toFixed(1)})`);
}
