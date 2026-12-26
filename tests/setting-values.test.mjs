/**
 * Setting overrides are checked before the first request. A runner drops a
 * number it can't parse and treats any flag other than "true" as false, so a
 * typo in `--set` used to run, and bill, with the graph's own value: the
 * language model call went out, then the image step ignored the override.
 * Fully offline: a stub fetch counts every request.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Workflow, NanoodleError } from "../src/index.mjs";
import { PNG_B64 } from "./harness/mock-server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const starter = JSON.parse(await readFile(join(here, "fixtures", "starter-graph.json"), "utf8"));

function stubFetch() {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith("/api/v1/chat/completions")) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "a prompt" } }], x_nanogpt_pricing: { costUsd: 0.001 } }),
        { headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ data: [{ b64_json: PNG_B64 }], cost: 0.02 }), { headers: { "content-type": "application/json" } });
  };
  return { calls, fetch };
}

function load(fetch) {
  return Workflow.fromJSON(starter, { apiKey: "test-key", baseUrl: "https://stub.invalid", fetch, quiet: true });
}

for (const [setting, value, words] of [
  ["n2.temperature", "hot", /n2\.temperature" expects a number — got "hot"/],
  ["n3.variations", "abc", /n3\.variations" expects a number — got "abc"/],
  ["n3.seed", "banana", /n3\.seed" expects a number/],
  ["n2.maxTokens", "Infinity", /n2\.maxTokens" expects a number/],
  ["n2.format", "XML", /n2\.format" expects one of Text, JSON — got "XML"/],
  ["n2.showThinking", "maybe", /n2\.showThinking" expects true or false — got "maybe"/],
]) {
  test(`--set ${setting}=${value} is rejected before any request`, async () => {
    const { calls, fetch } = stubFetch();
    await assert.rejects(load(fetch).run({}, { settings: { [setting]: value } }), (e) => {
      assert.ok(e instanceof NanoodleError);
      assert.equal(e.code, "invalid-setting");
      assert.match(e.message, words);
      return true;
    });
    assert.equal(calls.length, 0, "0 paid requests");
  });
}

test("every invalid setting is reported at once", async () => {
  const { calls, fetch } = stubFetch();
  await assert.rejects(load(fetch).run({}, { settings: { "n2.temperature": "hot", "n3.variations": "4x" } }),
    /2 settings are invalid — setting "n2\.temperature".*; setting "n3\.variations"/);
  assert.equal(calls.length, 0);
});

test("model-dependent sizes, numbers, flags and option case still run as given", async () => {
  const { calls, fetch } = stubFetch();
  await load(fetch).run({}, {
    settings: { "n3.size": "4k", "n3.variations": "2", "n2.temperature": " 0.2 ", "n2.format": "json", "n2.showThinking": "yes", "n3.seed": "" },
  });
  const [list, chat, picture, ...more] = calls;
  assert.deepEqual([list.body, more], [null, []]); // two pictures: the list says whether the model makes them
  assert.equal(chat.body.temperature, 0.2);
  assert.deepEqual(chat.body.response_format, { type: "json_object" }); // "json" means the JSON option
  assert.equal(picture.body.size, "4k");
  assert.equal(picture.body.n, 2);
});

test("a value the graph already stores is accepted even outside the known options", async () => {
  const graph = structuredClone(starter);
  graph.nodes[1].fields.format = "Markdown"; // saved by some other editor version
  const { calls, fetch } = stubFetch();
  const wf = Workflow.fromJSON(graph, { apiKey: "test-key", baseUrl: "https://stub.invalid", fetch, quiet: true });
  await wf.run({}, { settings: { "n2.format": "Markdown" } });
  assert.equal(calls.length, 2);
});

test("settings mark model-dependent option lists as suggestions", () => {
  const wf = load(stubFetch().fetch);
  const size = wf.settings.find((s) => s.key === "n3.size");
  const format = wf.settings.find((s) => s.key === "n2.format");
  assert.equal(size.open, true);
  assert.equal(format.open, undefined);
});
