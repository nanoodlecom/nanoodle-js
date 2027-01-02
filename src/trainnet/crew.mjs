/**
 * Trains in workers, in Node and in a web page: one that leads, and up to four that share every batch. The page or the
 * process stays free meanwhile.
 *
 * A web page whose security policy allows no WebAssembly of its own can serve trainerSource() as a file, and name it in
 * globalThis.nanoodleTrainWorker. A worker from a file follows the policy of that file.
 */
import { NanoodleError } from "../errors.mjs";
import { isNode } from "../http.mjs";
import { GEMM } from "./gemm-wasm.mjs";
import { trainKit } from "./trainer.mjs";

/**
 * The program of every worker. Its first message says which of the two it is. Sent as text, so it can use nothing from outside.
 * The page starts all of them and gives the leader a line to each helper: in a saved page a worker may start no other.
 */
function desk(kit, post, listen) {
  /** The leader's end of a line to one helper. hear() gives its next answer. */
  function line(port) {
    const answers = [], waiting = [];
    port.onmessage = ({ data }) => { const next = waiting.shift(); if (next) next(data); else answers.push(data); };
    return { send: (message) => port.postMessage(message), hear: async () => (answers.length ? answers.shift() : new Promise((go) => waiting.push(go))) };
  }
  let over = false;
  listen(async (message) => {
    if (message.stop) over = true;
    else if (message.line) kit.help((answer) => message.line.postMessage(answer), (hear) => { message.line.onmessage = ({ data }) => hear(data); });
    else { try { post({ done: await kit.train(message.train, (news) => post({ news }), () => over, message.lines.map(line)) }); } catch (error) { post({ error: String(error?.message ?? error) }); } }
  });
}

/** The same program as a classic worker file of a website. */
export const trainerSource = () => `(${desk})((${trainKit})(${JSON.stringify(GEMM)}),(m)=>postMessage(m),(f)=>{onmessage=(e)=>f(e.data)});`;
const nodeSource = () => `const { parentPort } = require("node:worker_threads");(${desk})((${trainKit})(${JSON.stringify(GEMM)}),(m)=>parentPort.postMessage(m),(f)=>parentPort.on("message",f));`;

const stopped = (cause) => new NanoodleError("the training stopped" + (cause?.message ? ": " + cause.message : ""), { code: "media-failed", cause });

/** → how many threads this computer has, start() of one worker, and close() for what they share */
async function workers() {
  if (isNode()) {
    const { Worker } = await import("node:worker_threads"), { availableParallelism } = await import("node:os"), text = nodeSource();
    // Nothing of this process goes along: the workers only calculate.
    return { threads: availableParallelism(), close() {}, start() {
      const worker = new Worker(text, { eval: true, env: {}, execArgv: [] });
      return { post: (m, ports) => worker.postMessage(m, ports), listen: (hear, bad) => { worker.on("message", hear); worker.on("error", bad); worker.on("exit", () => bad()); }, close: () => worker.terminate() };
    } };
  }
  const own = globalThis.nanoodleTrainWorker, url = own || URL.createObjectURL(new Blob([trainerSource()], { type: "text/javascript" }));
  return { threads: navigator.hardwareConcurrency || 2, close() { if (!own) URL.revokeObjectURL(url); }, start() {
    const worker = new Worker(url);
    return { post: (m, ports) => worker.postMessage(m, ports), listen: (hear, bad) => { worker.onmessage = (e) => hear(e.data); worker.onerror = (e) => { e.preventDefault(); bad(new Error(e.message || "its worker could not start")); }; }, close: () => worker.terminate() };
  } };
}

/**
 * @param {object} job see train() in trainer.mjs
 * @param {(news: object) => void} tell
 * @param {{ signal?: AbortSignal, threads?: number }} [how]
 */
export async function trainInWorkers(job, tell, { signal, threads } = {}) {
  signal?.throwIfAborted();
  const crew = await workers(), count = Math.min(4, threads ?? crew.threads - 1), started = [];
  let quit;
  try {
    return await new Promise((resolve, reject) => {
      quit = () => reject(signal.reason);
      signal?.addEventListener("abort", quit, { once: true });
      if (signal?.aborted) { quit(); return; }
      const start = (hear) => { const worker = crew.start(); started.push(worker); worker.listen(hear, (error) => reject(stopped(error))); return worker; };
      let told = Promise.resolve(); // the last picture is still being drawn when the result comes
      const leader = start((m) => { if (m.news) told = told.then(() => tell(m.news)); else if (m.error) reject(stopped(new Error(m.error))); else told.then(() => resolve(m.done), reject); });
      const lines = Array.from({ length: count > 1 ? count : 0 }, () => { const { port1, port2 } = new MessageChannel(); start(() => {}).post({ line: port2 }, [port2]); return port1; });
      leader.post({ train: job, lines }, lines);
    });
  } finally { signal?.removeEventListener("abort", quit); await Promise.all(started.map((worker) => worker.close())); crew.close(); }
}
