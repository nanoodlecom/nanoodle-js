import { test } from "node:test";
import assert from "node:assert/strict";
import { runResumableMedia } from "../src/browser.mjs";

const terminalError = () => Object.assign(new Error("failed"), { code: "job-failed" });

test("poll and delivery failures retain the accepted job and completed URL", async () => {
  const jobs = new Map();
  const job = { id: "paid-audio", refundToken: "refundable" };
  const opts = { jobs, key: "node", sig: "input", idField: "job", resolve: async url => url };
  await assert.rejects(runResumableMedia({
    ...opts,
    run: async ({ resume, onRunId }) => {
      assert.equal(resume, undefined);
      onRunId(job);
      throw new Error("401 from status poll");
    },
  }), /401 from status poll/);
  assert.equal(jobs.get("node").job, job);

  await assert.rejects(runResumableMedia({
    ...opts,
    run: async ({ resume }) => {
      assert.equal(resume, job);
      return "provider-url";
    },
    resolve: async () => { throw new Error("delivery unavailable"); },
  }), /delivery unavailable/);
  assert.deepEqual(jobs.get("node"), {
    job, sig: "input", njs: true, resultUrl: "provider-url",
  });

  const url = await runResumableMedia({
    ...opts,
    run: () => assert.fail("a completed output only needs delivery"),
  });
  assert.equal(url, "provider-url");
  assert.equal(jobs.has("node"), false);
});

test("only owned, non-cancelled terminal failures retire an accepted job", async () => {
  const accepted = { runId: "paid-video", sig: "input", njs: true };
  const jobs = new Map([["node", accepted]]);
  let failures = 0;
  const opts = {
    jobs, key: "node", sig: "input", idField: "runId",
    run: async () => { throw terminalError(); },
    onTerminalFailure: () => failures++,
  };
  await assert.rejects(runResumableMedia({ ...opts, signal: AbortSignal.abort() }), { code: "job-failed" });
  assert.equal(jobs.get("node"), accepted);
  assert.equal(failures, 0);
  await assert.rejects(runResumableMedia(opts), { code: "job-failed" });
  assert.equal(jobs.has("node"), false);
  assert.equal(failures, 1);
});

test("delivery that finishes after Stop preserves the ready URL", async () => {
  const jobs = new Map();
  const controller = new AbortController();
  const result = await runResumableMedia({
    jobs, key: "node", sig: "input", idField: "runId", signal: controller.signal,
    run: async () => "provider-url",
    resolve: async url => {
      controller.abort();
      return url;
    },
  });
  assert.equal(result, "provider-url");
  assert.equal(jobs.get("node").resultUrl, "provider-url");
});

test("late acceptance and delivery cannot replace a newer attempt's slot", async () => {
  const jobs = new Map();
  const opts = { jobs, key: "node", idField: "runId", resolve: async url => url };
  let acceptOlder, completeOlder, acceptNewer, failNewer;
  const older = runResumableMedia({
    ...opts, sig: "old-input",
    run: ({ onRunId }) => new Promise(resolve => {
      acceptOlder = onRunId;
      completeOlder = resolve;
    }),
  });
  const newer = runResumableMedia({
    ...opts, sig: "new-input",
    run: ({ onRunId }) => new Promise((resolve, reject) => {
      acceptNewer = onRunId;
      failNewer = reject;
    }),
  });
  acceptOlder("old-paid-job");
  assert.equal(jobs.has("node"), false);
  acceptNewer("new-paid-job");
  const latest = jobs.get("node");
  completeOlder("old-provider-url");
  assert.equal(await older, "old-provider-url");
  assert.equal(jobs.get("node"), latest);

  failNewer(new Error("poll unavailable"));
  await assert.rejects(newer, /poll unavailable/);
  assert.equal(jobs.get("node").runId, "new-paid-job");
});

test("video delivery resolves the primary URL and retains companion assets across retries", async () => {
  const jobs = new Map();
  const url = "/api/generate-video/content?runId=paid";
  const assets = [{ label: "Alpha matte", url: "https://cdn.example/matte.mp4", kind: "video" }];
  const opts = { jobs, key: "node", sig: "input", idField: "runId" };
  await assert.rejects(runResumableMedia({
    ...opts,
    run: async ({ onRunId }) => {
      onRunId("paid");
      return { url, assets };
    },
    resolve: async primary => {
      assert.equal(primary, url);
      throw new Error("delivery unavailable");
    },
  }), /delivery unavailable/);
  assert.equal(jobs.get("node").resultUrl, url);
  assert.equal(jobs.get("node").runId, "paid");

  const result = await runResumableMedia({
    ...opts,
    run: () => assert.fail("delivery retry must not submit or poll again"),
    resolve: async primary => {
      assert.equal(primary, url);
      return "data:video/mp4;base64,AQ==";
    },
  });
  assert.deepEqual(result, { url: "data:video/mp4;base64,AQ==", assets });
  assert.equal(jobs.has("node"), false);
});

test("video delivery also resolves a structured result with no companion assets", async () => {
  const result = await runResumableMedia({
    jobs: new Map(), key: "node", sig: "input", idField: "runId",
    run: async () => ({ url: "provider-url", assets: [] }),
    resolve: async primary => {
      assert.equal(primary, "provider-url");
      return "resolved-url";
    },
  });
  assert.deepEqual(result, { url: "resolved-url", assets: [] });
});

test("a 3D job that has no model keeps its report and files for another delivery", async () => {
  const jobs = new Map(), assets = [{ label: "Height map", url: "https://cdn.example/h.png", kind: "image" }];
  const opts = { jobs, key: "node", sig: "same", idField: "runId", resolve: () => assert.fail("there is no link to resolve") };
  const run = async ({ onRunId }) => { onRunId("paid"); return { url: "", assets, text: "{\"ok\":true}" }; };
  assert.deepEqual(await runResumableMedia({ ...opts, run }), { url: "", assets, text: "{\"ok\":true}" });
  assert.equal(jobs.has("node"), false);
  // Stopped while it finished: the result waits for the next run.
  const stop = new AbortController();
  await runResumableMedia({ ...opts, signal: stop.signal, run: async (o) => { const result = await run(o); stop.abort(); return result; } });
  assert.deepEqual(await runResumableMedia({ ...opts, run: () => assert.fail("must not submit or poll again") }), { url: "", assets, text: "{\"ok\":true}" });
});
