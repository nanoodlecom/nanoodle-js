import test from "node:test";
import assert from "node:assert/strict";
import { estimateGraphCost, Workflow } from "../src/index.mjs";
import { emptyWav } from "../src/audio-ops.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";

const select = (...values) => ({ type: "select", default: values[0], options: values.map(value => ({ value })) });
const left = "https://cdn.example/left.wav", right = "https://cdn.example/right.wav";
const saved = { left_audio: "https://cdn.example/old-left.wav", right_audio: "https://cdn.example/old-right.wav" };
const pair = { left_audio: {}, right_audio: {}, resolution: select("480p", "720p"), order: select("meanwhile", "left_right") };
const multi = { showWhen: { generation_mode: "multi" } };
const longcat = { currency: "USD", per_second_by_resolution: { "480p": 0.04, "720p": 0.08 }, minimum_billable_duration: 3, maximum_billable_duration: 64 };
const rows = [
  ["longcat-avatar-1.5/multi", pair, longcat],
  ["longcat-avatar-1.6", { ...pair, left_audio: multi, right_audio: multi, generation_mode: select("single", "multi") },
    { ...longcat, unit: "USD/input_audio_second" }, "generation_mode", "multi"],
  ["infinitetalk", { ...pair, people: select("single", "two") }, { currency: "USD", minimum: 0.09 }, "people", "two"],
];

for (const [model, parameters, pricing, key, both] of rows) {
  const catalog = { video: [{ id: model, supported_parameters: { parameters }, pricing, capabilities: { audio_input: true, image_to_video: true } }] };
  const two = key ? { [key]: both } : {}, single = key ? { [key]: "single" } : {};
  const together = key === "people" ? 0.09 : 0.64, alone = key === "people" ? 0.09 : 0.48;
  function setup(voices, options = two, choices = {}, terms = catalog) {
    const nodes = [["writer", "llm", { model: "chat", prompt: "Reply" }], ["image", "text", { text: "https://cdn.example/face.jpg" }],
      ["avatar", "lipsync", { model, prompt: "Hello", resolution: "720p", modelOpts: options }]];
    const links = ["image.text > avatar.image"];
    for (const [side, port, audio, duration] of [["L", "audio", left, 6], ["R", "audio2", right, 8]]) {
      if (!voices.includes(side)) continue;
      nodes.push([side, "aupload", { audio, duration }]);
      links.push(`${side}.audio > avatar.${port}`);
    }
    const graph = graphOf(nodes, links);
    for (const [port, text] of Object.entries(choices)) {
      const node = text === null ? "writer" : "text-" + graph.nodes.length;
      if (text !== null) graph.nodes.push({ id: node, type: "text", fields: { text } });
      graph.links.push({ id: "l-" + port, from: { node, port: "text" }, to: { node: "avatar", port } });
    }
    const price = (strict = false) => estimateGraphCost(graph, terms, { strict }).items.find(i => i.nodeId === "avatar");
    const run = (answer = "{}") => {
      const { opts, calls } = stubProvider({ chat: { text: answer }, [model]: { json: { runId: "job", cost: 0.5 } } });
      const fetch = (url, init) => new URL(url).pathname === "/api/video/status"
        ? Response.json({ data: { status: "COMPLETED", output: { video: { url: "https://cdn.example/movie.mp4" } } } }) : opts.fetch(url, init);
      return { result: Workflow.fromJSON(graph, { ...opts, fetch, catalog: terms, pollIntervals: { video: 1 } }).run(), calls };
    };
    return { price, run, graph };
  }

  test(`${model} prices only complete pairs and preserves saved substitutes`, async () => {
    for (const [ports, options] of [["", two], ["R", two], ["L", two], ["R", { ...two, ...saved }], ["L", { ...two, right_audio: saved.right_audio }]]) {
      const job = setup(ports, options), { calls, result } = job.run();
      await assert.rejects(result, { code: "missing-input" });
      assert.deepEqual(calls, []);
      assert.equal(job.price().usd, null);
      assert.equal(job.price(true).usd, null);
    }
    for (const [ports, expected, usd] of [["L", saved, alone], ["LR", { left_audio: left, right_audio: right }, together]]) {
      const job = setup(ports, { ...two, ...saved }), { calls, result } = job.run();
      await result;
      const body = calls.find(c => c.body?.model === model).body;
      for (const field of ["left_audio", "right_audio"]) assert.equal(body[field], expected[field]);
      assert.equal(job.price().usd, usd);
      assert.equal(job.price().basis, "guess");
      assert.equal(job.price(true).usd, null);
    }
    assert.equal(setup("LR", { ...two, order: "left_right" }).price().usd, key === "people" ? 0.09 : 1.12);
    const durations = setup("LR");
    for (const source of durations.graph.nodes.filter(n => n.type === "aupload")) delete source.fields.audio;
    assert.equal(durations.price().usd, together);
    assert.equal(setup("L", { ...two, ...saved }, { modelOpts: JSON.stringify(two) }).price().usd, null);
    assert.equal(setup("L", two, { modelOpts: JSON.stringify({ ...two, ...saved }) }).price().usd, alone);
    for (const port of ["audio", "audio2"]) {
      const text = setup(port === "audio" ? "R" : "L", two, { [port]: " " });
      const empty = setup("LR");
      empty.graph.nodes.find(n => n.id === (port === "audio" ? "L" : "R")).fields = { optional: true };
      for (const input of [text, empty]) {
        const { result, calls } = input.run();
        await assert.rejects(result, { code: "missing-input" });
        assert.deepEqual(calls, []);
        assert.equal(input.price().usd, null);
      }
    }
  });

  if (!key) continue;
  test(`${model} applies JSON options before individual speaker settings and checks both before a writer`, async () => {
    for (const [old, chosen, ports, expected] of [[single, two, "LR", together], [two, single, "L", alone],
      [single, two, "L", null], [two, single, "LR", null], [two, single, "", null]]) {
      for (const wires of [{ modelOpts: JSON.stringify(chosen) }, { modelOpts: JSON.stringify(old), [`modelOpts.${key}`]: chosen[key] }]) {
        const job = setup(ports, old, wires), { result, calls } = job.run();
        if (expected == null) {
          await assert.rejects(result, { code: ports === "LR" ? "unsupported-model-input" : "missing-input" });
          assert.deepEqual(calls, []);
        } else {
          await result;
          assert.equal(calls.find(c => c.body?.model === model).body[key], chosen[key]);
        }
        assert.equal(job.price().usd, expected);
      }
    }
    const choices = (value) => ({ modelOpts: null, [`modelOpts.${key}`]: value });
    const blocked = setup("LR", two, choices("single")).run(JSON.stringify(two));
    await assert.rejects(blocked.result, { code: "unsupported-model-input" });
    assert.deepEqual(blocked.calls, []);
    const replace = setup("L", { ...single, ...saved }, choices(both));
    assert.equal(replace.price().usd, null);
    await replace.run(JSON.stringify(saved)).result;
    const forced = setup("LR", single, choices(both));
    assert.equal(forced.price().usd, together);
    await forced.run(JSON.stringify(single)).result;
    for (const [port, answer] of [["modelOpts", JSON.stringify(two)], [`modelOpts.${key}`, both]]) {
      const pending = setup("LR", single, { [port]: null });
      assert.equal(pending.price().usd, null);
      await pending.run(answer).result;
    }
  });

  if (model === "longcat-avatar-1.6") test("LongCat 1.6 trims at the billable cap but still observes hard input limits", async () => {
    const row = { ...catalog.video[0], description: "Clips are limited to 64 seconds; longer audio is trimmed." };
    const wav = "data:audio/wav;base64," + Buffer.from(emptyWav(65000, 1, 1000).bytes).toString("base64");
    for (const [allowed, extra] of [
      [true, {}], [true, { description: undefined }],
      [true, { description: "Audio is limited to 64 seconds.", pricing: { ...pricing, billing: "Longer audio is trimmed." } }],
      [false, { pricing: { ...pricing, maximum_input_audio_seconds: 64 } }],
      [false, { supported_parameters: { parameters: { ...parameters, audio: { description: "Up to 64 seconds." } } } }],
      [false, { description: "Audio is limited to 64 seconds." }],
      [false, { pricing: { ...pricing, maximum_billable_duration: 120 } }],
    ]) {
      for (const options of [single, two]) {
        const job = setup(options === single ? "L" : "LR", options, {}, { video: [{ ...row, ...extra }] });
        job.graph.nodes.find(n => n.id === "L").fields.audio = wav;
        const { result, calls } = job.run();
        if (!allowed) {
          await assert.rejects(result, { code: "unsupported-model-input", message: /takes up to 64 s/ });
          assert.deepEqual(calls, []);
        } else {
          await result;
          assert.equal(job.price().usd, 5.12);
        }
      }
    }
  });
}
