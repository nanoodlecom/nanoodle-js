import assert from "node:assert/strict";
import test from "node:test";
import { Workflow } from "../src/index.mjs";
import { settingKit } from "../src/setting-kit.mjs";

const sampling = (temperature) => ({
  status: "declared", scope: "automatic_routes", supported_parameters: ["temperature"], constraints: { temperature },
});
const model = (temperature) => ({ id: "m", reasoning_efforts: ["low", "medium"], sampling_parameters: sampling(temperature) });
const control = (row) => settingKit({ type: "llm", fields: { model: row.id } }, { chat: [row] })
  .settings({}).find(s => s.port === "temperature");

async function request(row, temperature, { settings, wires = {}, effort = "low" } = {}) {
  const fields = { model: wires.model ? "saved" : row.id, prompt: "p", maxTokens: 500, reasoningEffort: effort };
  if (temperature !== undefined) fields.temperature = temperature;
  const nodes = [{ id: "a", type: "llm", fields }], links = [];
  for (const [port, text] of Object.entries(wires)) {
    nodes.push(text === "" ? { id: port, type: "join", fields: {} } : { id: port, type: "text", fields: { text } });
    links.push({ from: { node: port, port: "text" }, to: { node: "a", port } });
  }
  const requests = [];
  const wf = Workflow.fromJSON({ nodes, links }, {
    catalog: { chat: [row] }, quiet: true, apiKey: "test-key", baseUrl: "https://mock.invalid",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://mock.invalid/api/v1/chat/completions");
      requests.push(JSON.parse(init.body));
      return Response.json({ choices: [{ message: { content: "ok" } }], cost: 0 });
    },
  });
  const saved = structuredClone(wf.graph);
  const { warnings } = await wf.run({}, { settings });
  assert.deepEqual(wf.graph, saved);
  assert.equal(requests.length, 1);
  const [body] = requests;
  assert.equal(body.model, row.id);
  assert.equal(body.max_tokens, 500);
  for (const warning of warnings) assert.equal(warning.code, "setting-dropped");
  return { body, warnings: warnings.map(w => w.message) };
}

test("an LLM fits the saved or overridden temperature to the final model and keeps its other settings", async () => {
  const row = model({ maximum: 1 });
  row.sampling_parameters.constraints.max_tokens = { maximum: 10 };
  for (const options of [{}, { settings: { "a.temperature": 2 } }, { wires: { model: "m" } }]) {
    const { body, warnings } = await request(row, options.settings ? 0 : 2, options);
    assert.equal(body.temperature, 1);
    assert.equal(body.reasoning_effort, "low");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^temperature "2".*"1" is used/);
  }
  const { body, warnings } = await request(row, "2", { effort: "high" });
  assert.equal(body.reasoning_effort, "medium");
  assert.deepEqual(warnings.map(s => s.split(" ")[0]), ["reasoningEffort", "temperature"]);
});

test("the default and wires fit the declared limits without a warning", async () => {
  for (const [limits, min, max] of [[{ maximum: 0 }, 0, 0], [{ minimum: 1.1 }, 1.1, 2], [{ minimum: 0.2, maximum: 0.4 }, 0.2, 0.4]]) {
    const row = model(limits);
    assert.deepEqual(control(row), { port: "temperature", label: "temperature", min, max });
    const fallback = Math.min(max, Math.max(min, 0.8));
    for (const value of [undefined, " ", "invalid"]) {
      const { body, warnings } = await request(row, value);
      assert.equal(body.temperature, fallback);
      assert.deepEqual(warnings, []);
    }
    for (const [text, expected] of [["9", max], ["-1", min], ["", fallback]]) {
      const { body, warnings } = await request(row, 2, { wires: { model: "m", temperature: text } });
      assert.equal(body.temperature, expected);
      assert.deepEqual(warnings, []);
    }
  }
  assert.equal((await request(model({ maximum: 1 }), 0)).body.temperature, 0);
});

test("missing, provider-only, partial and malformed declarations leave the usual temperature controls in place", async () => {
  const declared = sampling({ maximum: 1 });
  for (const change of [
    { status: "unknown" }, { status: "partial" }, { scope: "provider" }, { scope: undefined },
    { supported_parameters: ["top_p"] }, { supported_parameters: ["temperature", null] }, { supported_parameters: "temperature" },
    { constraints: {}, providers: [declared] }, { constraints: [] },
  ]) {
    const row = { id: "m", sampling_parameters: { ...declared, ...change } };
    assert.equal(control(row).max, 2);
    const { body, warnings } = await request(row, 2);
    assert.equal(body.temperature, 2);
    assert.deepEqual(warnings, []);
  }
  for (const bad of [null, true, "1", NaN, Infinity, -1, 3]) {
    for (const limits of [{ minimum: bad, maximum: 1 }, { minimum: 1, maximum: bad }]) {
      const { min, max } = control(model(limits));
      assert.deepEqual([min, max], [0, 2]);
    }
  }
  for (const limits of [null, [], {}, { minimum: 1, maximum: 0 }]) {
    assert.equal((await request(model(limits), 3)).body.temperature, 3);
  }
});

test("locked models keep their own sampling rules", async () => {
  for (const id of ["openai/gpt-5.2", "google/gemini-4-carbon"]) {
    const row = { ...model({ maximum: 0 }), id };
    assert.equal(control(row), undefined);
    assert.equal((await request(row, 1)).body.temperature, id.startsWith("google") ? undefined : 1);
    assert.equal((await request(row, 1, { wires: { model: id } })).body.temperature, id.startsWith("google") ? undefined : 0.8);
  }
});
