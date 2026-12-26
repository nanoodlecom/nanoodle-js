// Transcriptions beyond what the shared cases can show: an https file to upload, and jobs that a host picks up again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NanoClient, runResumableMedia } from "../src/browser.mjs";
import { askedPause } from "../src/job-status.mjs";

const LINK = "https://files.example/talk.webm";
const json = (body, init) => new Response(JSON.stringify(body), { ...init, headers: { "content-type": "application/json", ...init?.headers } });

/** A client whose answers come from `routes`, in the order given for each address, and what it asked for. */
function clientWith(routes, options = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const path = String(url).replace("https://api.example", "");
    calls.push({ path, headers: new Headers(init.headers), body: init.body });
    const answers = routes[path];
    assert.ok(answers?.length, `an unexpected request to ${path}`);
    return answers.length > 1 ? answers.shift()() : answers[0]();
  };
  const client = new NanoClient({ apiKey: "test-key", baseUrl: "https://api.example", fetch, pollIntervals: { transcribe: 1 }, ...options });
  return { client, calls, sent: () => calls.filter((c) => c.path === SUBMIT) };
}
const SUBMIT = "/api/v1/audio/transcriptions", STATUS = "/api/transcribe/status";
const refused = (body = { error: "cannot open the link" }) => () => json(body, { status: 400 });
const sound = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/webm;codecs=opus" } });

test("a link that the provider refuses is uploaded once, without the key at the file's host", async () => {
  const { client, calls, sent } = clientWith({ [SUBMIT]: [refused(), () => json({ text: "hello" })], [LINK]: [sound] });
  const fields = { language: "en", timestamp_granularities: ["word", "segment"], diarize: true };
  assert.deepEqual(await client.transcription("m", LINK, fields), { text: "hello" });
  const [asLink, asFile] = sent();
  assert.deepEqual(JSON.parse(asLink.body), { model: "m", ...fields, file_url: LINK });
  assert.equal(asFile.body.get("file").type, "audio/webm");
  assert.equal(asFile.body.get("file").name, "audio.webm");
  assert.deepEqual(asFile.body.getAll("timestamp_granularities[]"), ["word", "segment"]);
  assert.equal(asFile.body.get("diarize"), "true");
  assert.equal(sent().length, 2);
  const [download] = calls.filter((c) => c.path === LINK);
  assert.equal(download.headers.get("authorization"), null);
  assert.equal(download.headers.get("x-api-key"), null);
});

for (const [what, answer] of [
  ["a missing file", () => new Response("gone", { status: 404 })],
  ["a web page", () => new Response("<html>", { headers: { "content-type": "text/html; charset=utf-8" } })],
  ["a message", () => json({ error: "sign in" })],
  ["a file that is too large to upload", () => new Response(new Uint8Array(4 * 1024 * 1024), { headers: { "content-type": "audio/mpeg" } })],
]) {
  test(`${what} behind a refused link is not uploaded, and the refusal is the error`, async () => {
    const { client, sent } = clientWith({ [SUBMIT]: [refused()], [LINK]: [answer] });
    await assert.rejects(client.transcription("m", LINK), { code: "http", status: 400, message: /cannot open the link/ });
    assert.equal(sent().length, 1);
  });
}

for (const [what, answer] of [
  ["a 500", () => json({ error: "broken" }, { status: 500 })],
  ["a 413", () => json({ error: "too large" }, { status: 413 })],
  ["a 400 that names a job", refused({ error: "late", run_id: "r1" })],
  ["a 400 with a price", refused({ error: "nothing heard", cost: 0.01 })],
]) {
  test(`${what} is final, because a second request could be paid for twice`, async () => {
    const { client, calls } = clientWith({ [SUBMIT]: [answer] });
    await assert.rejects(client.transcription("m", LINK));
    assert.equal(calls.length, 1);
  });
}

test("a job is picked up again after a refused check, and is submitted and counted once", async () => {
  const done = { status: "completed", transcription: "hello", metadata: { cost: 0.0043 } };
  const { client, calls, sent } = clientWith({
    [SUBMIT]: [() => json({ status: "pending", run_id: "r1" }, { status: 202 })],
    [STATUS]: [() => json({ status: "processing" }), () => json({ error: "no" }, { status: 401 }), () => json(done)],
  });
  const jobs = new Map(), costs = [];
  const run = () => runResumableMedia({
    jobs, key: "step", sig: "same", idField: "job", resolve: (answer) => answer,
    run: (hooks) => client.transcription("m", LINK, { diarize: true }, { ...hooks, onCost: (c) => costs.push(c.usd) }),
  });
  await assert.rejects(run(), { status: 401, runId: "r1" });
  assert.deepEqual(jobs.get("step").job, { runId: "r1", diarize: true });
  assert.deepEqual(await run(), done);
  assert.equal(jobs.size, 0);
  assert.equal(sent().length, 1);
  assert.deepEqual(calls.filter((c) => c.path === STATUS).map((c) => JSON.parse(c.body)), Array(3).fill({ runId: "r1", diarize: true }));
  assert.deepEqual(costs, [0.0043]);
});

for (const [where, body, init] of [["in the first answer", { cost: 0.02 }], ["in its headers", {}, { headers: { "x-cost": "0.02" } }]]) {
  test(`a price ${where} is not counted again when the job is picked up`, async () => {
    const { client, calls } = clientWith({
      [SUBMIT]: [() => json({ runId: "r1", ...body }, init)],
      [STATUS]: [() => json({ error: "no" }, { status: 404 }), () => json({ status: "completed", text: "hello", cost: 0.02 })],
    });
    const costs = [], onCost = (c) => costs.push(c.usd);
    let job;
    await assert.rejects(client.transcription("m", LINK, {}, { onCost, onRunId: (j) => { job = j; } }), { code: "http" });
    assert.equal((await client.transcription("m", LINK, {}, { onCost, resume: job })).text, "hello");
    assert.deepEqual(costs, [0.02]);
    assert.deepEqual(calls.filter((c) => c.path === STATUS).map((c) => JSON.parse(c.body)), Array(2).fill({ runId: "r1", ...body }));
  });
}

test("a file that is too large to upload is not read to its end", async () => {
  const { client, sent } = clientWith({ [SUBMIT]: [refused()], [LINK]: [() => new Response(new ReadableStream({
    pull(stream) { read += 1024 * 1024; stream.enqueue(new Uint8Array(1024 * 1024)); },
  }), { headers: { "content-type": "audio/mpeg" } })] });
  let read = 0;
  await assert.rejects(client.transcription("m", LINK), { status: 400 });
  assert.equal(sent().length, 1);
  assert.ok(read < 10 * 1024 * 1024, `${read} bytes were read`);
});

test("a failed job is let go, one that takes too long is kept", async () => {
  const start = () => json({ run_id: "r1" });
  const jobs = new Map();
  const run = (client) => runResumableMedia({ jobs, key: "step", sig: "same", idField: "job", resolve: (a) => a, run: (hooks) => client.transcription("m", LINK, {}, hooks) });
  const slow = clientWith({ [SUBMIT]: [start], [STATUS]: [() => json({ status: "processing" })] }, { timeouts: { transcribe: 30 } });
  await assert.rejects(run(slow.client), { code: "timeout", runId: "r1" });
  assert.equal(jobs.size, 1);
  const failed = clientWith({ [STATUS]: [() => json({ data: { status: "FAILED", error: "no speech" } })] });
  await assert.rejects(run(failed.client), { code: "job-failed", message: /no speech/ });
  assert.equal(jobs.size, 0);
});

test("a host can ask for the text alone", async () => {
  const { client } = clientWith({ [SUBMIT]: [() => json({ text: "hello" })] });
  assert.equal(await client.transcribe("m", LINK, "en"), "hello");
});

test("the pause between checks is what the answer asks for, up to a minute", () => {
  const pause = (headers) => askedPause(new Response("", { headers }), 3000);
  assert.equal(pause({}), 3000);
  assert.equal(pause({ "retry-after": "1" }), 3000);
  assert.equal(pause({ "retry-after": "12" }), 12000);
  assert.equal(pause({ "x-poll-after": "12.5" }), 12500);
  assert.equal(pause({ "retry-after": "20", "x-poll-after": "12" }), 20000);
  assert.equal(pause({ "retry-after": "3600" }), 60000);
  assert.equal(pause({ "retry-after": "Fri, 25 Dec 2026 10:00:00 GMT" }), 3000);
});
