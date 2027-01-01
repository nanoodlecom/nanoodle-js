/**
 * With `node --import` in front of a program, all its maker steps run in the loop page, as in
 * nanoodle-py and nanoodle-rs. Then each step runs once more without the page, on the same answers and plays, and
 * fails when it asks for, says or makes anything else.
 */
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { make } from "../../src/makers.mjs";
import { makerJob, RUNNERS, warnUnfinished } from "../../src/nodes.mjs";
import { runInLoop } from "./loop-page.mjs";

const hash = (value) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value) ?? "nothing").digest("hex").slice(0, 16);

/** The host, and a list of all it is asked for. `answer(question, work)` says where an answer comes from. */
function traced(host, answer) {
  const trace = { files: [], browsers: [], plays: [], chats: [], remarks: [], stages: [] };
  const ask = (list, question, work) => { trace[list].push(question); return answer(question, work); };
  return { trace, host: {
    ...host,
    file: (port) => ask("files", `file ${port}`, () => host.file(port)),
    picture: (port) => ask("files", `picture ${port}`, () => host.picture(port)),
    stills: (url) => ask("files", `stills ${hash(url)}`, () => host.stills(url)),
    async open(three, size) {
      const plays = await ask("browsers", `browser ${three} ${size}`, () => host.open(three, size));
      return { close: () => plays.close(), play: (html, method, args) => ask("plays", `play ${hash(html)} ${method} ${hash(args)}`, () => plays.play(html, method, args)) };
    },
    kit: (job) => ask("plays", `kit ${hash(job)}`, () => host.kit(job)),
    chat: (messages, how, onText) => ask("chats", `chat ${how.repair ? "repair" : "step"} ${how.effort || "-"} ${onText ? "streamed" : "whole"} ${hash(messages)}`, () => host.chat(messages, how, onText)),
    progress(message) { trace.remarks.push(message); host.progress(message); },
    live(info) { if (trace.stages.at(-1) !== info.stage) trace.stages.push(info.stage); host.live(info); },
  } };
}

const settled = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));
const open = ({ value, error }) => { if (error) throw error; return value; };
/** How a step ended, short enough to compare. Side by side, plays and files may be asked for in another order. */
const summary = ({ files, plays, ...trace }, { value, error }) => ({ files: files.sort(), plays: plays.sort(), ...trace, ended: error ? `${error.code}: ${error.message}`
  : Object.fromEntries(Object.entries(value).filter(([, v]) => v != null).map(([port, v]) => [port, `${v.length} ${hash(v)}`]).sort()) });

async function runBoth(type, n, inp, ctx) {
  const answers = new Map(), { job, host } = makerJob(type, n, inp, ctx);
  let first;
  const looped = await settled(runInLoop(type, n, inp, ctx, { wrapHost: (plain) => (first = traced(plain, (question, work) => {
    const answer = settled(work());
    answers.set(question, [...answers.get(question) ?? [], answer]);
    return answer.then(open);
  })).host }));
  if (ctx.signal?.aborted || looped.error?.code === "missing-tool") return open(looped); // stopped, or never begun
  const second = traced({ ...host, progress() {}, live() {} }, async (question) => {
    const answer = answers.get(question)?.shift();
    if (!answer) throw new Error("without the loop page the step asks for something else: " + question);
    return open(await answer);
  });
  const direct = await settled(make(job, second.host));
  const [a, b] = [summary(first.trace, looped), summary(second.trace, direct)].map((x) => JSON.stringify(x, null, 1));
  if (process.env.LOOP_LOG) appendFileSync(process.env.LOOP_LOG, JSON.stringify({ type, same: a === b, ...JSON.parse(a) }) + "\n");
  if (a !== b) throw new Error(`the loop page and the direct call differ.\nLoop page: ${a}\nDirect: ${b}`);
  return open(looped);
}

for (const type of ["game", "draw2d", "build3d", "animated", "facerig", "lipsync3d", "artdirector", "spellforge", "livingworlds"]) RUNNERS[type] = (n, inp, ctx) => runBoth(type, n, inp, ctx);
for (const type of ["circuit", "case", "program"]) RUNNERS[type] = async (n, inp, ctx) => warnUnfinished(await runBoth(type, n, inp, ctx), ctx);
