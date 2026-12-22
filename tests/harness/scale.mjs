/**
 * Work must grow with the graph, not with its square. Compares the CPU time of one large graph
 * with that of four graphs a quarter of its size, so a busy machine or a slow one gives the same
 * answer: linear work costs about the same, quadratic work about 4 times as much. prepare(n)
 * builds the input and returns the work to measure. The default limit leaves room for garbage
 * collection. Pass a lower one for steadier work.
 */
import assert from "node:assert/strict";

async function cpuMs(jobs) {
  const before = process.cpuUsage();
  for (const work of jobs) await work();
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1000;
}

export async function assertLinear(label, small, prepare, limit = 2.5) {
  await prepare(small)(); // compile first
  let four = Infinity, large = Infinity;
  for (let i = 0; i < 3; i++) {
    four = Math.min(four, await cpuMs([1, 2, 3, 4].map(() => prepare(small))));
    large = Math.min(large, await cpuMs([prepare(small * 4)]));
  }
  // A floor under the small figure keeps timer noise out of the ratio.
  const ratio = large / Math.max(four, 20);
  assert.ok(ratio < limit, `${label}: ${four.toFixed(1)} ms for 4 x ${small}, ${large.toFixed(1)} ms for ${small * 4} (x${ratio.toFixed(1)})`);
}
