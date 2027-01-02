// Speech models may publish a different unit for both the price and the request limit.
import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateGraphCost, Workflow } from "../src/index.mjs";
import { encodeWavMono } from "../src/local-media.mjs";
import { fitSpeechText, speechLength, textsToSpeak } from "../src/speech-parts.mjs";

const weighting = "Han characters count twice. Other Unicode code points count once.";
const model = "qwen-audio-4-tts";
const row = (max_chars = 20000, character_weighting = weighting) => ({
  id: model, pricing: { per_thousand_chars: 0.02, currency: "USD" },
  supported_parameters: { max_chars, character_weighting },
});
const speech = (prompt, wired = false) => ({
  nodes: [...(wired ? [{ id: "t", type: "text", fields: { text: prompt } }] : []),
    { id: "s", type: "tts", fields: { model, prompt: wired ? "saved" : prompt } }],
  links: wired ? [{ from: { node: "t", port: "text" }, to: { node: "s", port: "prompt" } }] : [],
});
const forecast = (graph, entry) => estimateGraphCost(graph, { audio: [entry] }).items.at(-1);
const split = (input, entry) => textsToSpeak(speech(input).nodes[0], input, { catalog: { audio: [entry] } });
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, actual + " vs " + expected);

function mock(graph, entry, answer) {
  const sent = [];
  const fetch = async (url, init) => {
    if (init.method !== "POST") return answer(0, String(url), init);
    assert.equal(new URL(url).pathname, "/api/v1/audio/speech");
    const index = sent.push(JSON.parse(init.body));
    return answer?.(index) ?? new Response(encodeWavMono(new Float32Array(128), 8000), {
      headers: { "content-type": "audio/wav", "x-cost": "0.013" },
    });
  };
  const wf = Workflow.fromJSON(graph, { quiet: true, apiKey: "test-key", catalog: entry ? { audio: [entry] } : {}, fetch });
  return { wf, sent };
}

test("Speech counts Han twice and every other code point once in each request and price", async () => {
  const first = "汉".repeat(9999) + "😀";
  for (const [text, parts, units] of [
    [" 英文A𠀀😀e\u0301。 ", ["英文A𠀀😀e\u0301。"], 11],
    ["汉".repeat(10001), ["汉".repeat(10000), "汉"], 20002],
    ["😀".repeat(20000), ["😀".repeat(20000)], 20000],
    [first + "𠀀A", [first, "𠀀A"], 20002],
  ]) {
    const graph = speech(text), price = forecast(graph, row());
    close(price.usd, 0.02 * units / 1000);
    assert.equal(price.requests ?? 1, parts.length);
    const { wf, sent } = mock(graph, row()), result = await wf.run();
    assert.deepEqual(sent, parts.map(input => ({ model, input })));
    close(result.costUsd, 0.013 * parts.length); // x-cost, independent of the forecast
    assert.equal(result.costExact, true);
  }
});

test("Speech chooses sentence and word breaks against the weighted limit, including the 40% floor", () => {
  assert.deepEqual(split("汉汉。   ABCDEFGH", row(10)), ["汉汉。", "ABCDEFGH"]);
  assert.deepEqual(split("😀😀。abcdefghi", row(10)), ["😀😀。abcdefg", "hi"]);
  assert.deepEqual(split("汉A!    𠀀B😀", row(4)), ["汉A!", "𠀀B😀"]);
  assert.deepEqual(split("a 𠀀b", row(3)), ["a", "𠀀b"]);
  assert.deepEqual(split("𠀀😀A汉", row(3)), ["𠀀😀", "A汉"]);
  assert.deepEqual(split("😀X", row(1)), ["😀", "X"]);
});

test("Speech counts only the trimmed words from a wire, including gaps removed at a break", async () => {
  const graph = speech("   汉汉。   A😀  ", true);
  const perCall = row(6);
  perCall.pricing.per_generation = 0.03;
  const quote = forecast(graph, perCall);
  assert.equal(quote.requests, 2);
  assert.match(quote.note, /2 parts, one paid request each/);
  close(quote.usd, 0.06 + 0.02 * 7 / 1000);
  const { wf, sent } = mock(graph, perCall);
  await wf.run();
  assert.deepEqual(sent, [{ model, input: "汉汉。" }, { model, input: "A😀" }]);
  const once = speech("    别😀𠀀    ", true);
  close(forecast(once, row()).usd, 0.02 * 5 / 1000);
});

test("Speech refuses even a late impossible character and the 41st part before any earlier purchase", async () => {
  for (const [text, cap, reason] of [
    ["abcdef𠀀", 1, /Han character needs two units/],
    ["汉".repeat(41), 2, /82 characters, and at most about 80/],
  ]) {
    const graph = speech(text, true);
    graph.nodes.unshift({ id: "first", type: "llm", fields: { model: "other", prompt: "before speech" } });
    const quote = forecast(graph, row(cap));
    assert.match(quote.note, reason);
    if (cap === 1) assert.equal(quote.usd, null);
    else assert.equal(quote.requests, 41);
    const { wf, sent } = mock(graph, row(cap));
    await assert.rejects(wf.run(), { code: "unsupported-model-input", nodeId: "s", message: reason });
    assert.deepEqual(sent, []);
  }
});

test("Speech keeps the declared weights after a provider teaches the workflow a smaller cap", async () => {
  const { wf, sent } = mock(speech("鸟".repeat(6)), row(), k => k === 1
    ? Response.json({ error: { code: "prompt_too_long", message: "Prompt is too long. Please keep it under 10 characters." } }, { status: 400 })
    : undefined);
  await assert.rejects(wf.run(), /too long/);
  assert.equal(sent.length, 1);
  await wf.run();
  assert.deepEqual(sent.slice(1), [{ model, input: "鸟".repeat(5) }, { model, input: "鸟" }]);
  await assert.rejects(wf.run({ "s.prompt": "鸟".repeat(201) }), { code: "unsupported-model-input", nodeId: "s" });
  assert.equal(sent.length, 3);
});

test("Speech uses the weights of a fetched audio list and stops at an unreadable part", async () => {
  const calls = [];
  const { wf, sent } = mock(speech("字".repeat(201)), undefined, (k, url) => {
    if (!k) {
      calls.push(new URL(url).pathname);
      return url.includes("audio-models") ? Response.json({ data: [row(200)] }) : new Response("no", { status: 403 });
    }
    if (k === 2) return Response.json({ url: "https://files.example/2.wav", cost: 0.01 });
  });
  const result = await wf.run();
  assert.equal(calls.filter(path => path.endsWith("/audio-models")).length, 1);
  assert.deepEqual(sent, Array.from({ length: 2 }, () => ({ model, input: "字".repeat(100) })));
  assert.match(result.warnings.find(w => w.code === "text-cut").message, /only the first 200 of 402 characters/);
});

test("Speech weights require the declared rule, independent of the model name", () => {
  for (const rule of [null, "Han characters count twice.", weighting.toLowerCase(), true]) {
    const entry = row(2, rule);
    assert.deepEqual(split("字字😀", entry), ["字字", "😀"]);
    close(forecast(speech("字字😀"), entry).usd, 0.02 * 4 / 1000);
  }
  const entry = row(2), graph = speech("字字😀");
  graph.nodes[0].fields.model = entry.id = "another-speaker";
  assert.equal(forecast(graph, entry).requests, 3);
  close(forecast(graph, entry).usd, 0.02 * 5 / 1000);
  graph.nodes[0].type = "music";
  assert.equal(forecast(graph, entry).requests, undefined);
  close(forecast(graph, entry).usd, 0.02 * 4 / 1000);
});

test("Speech replaces the prompt only once, keeping settings and a fitting override verbatim", async () => {
  for (const [prompt, input, entry, parts, units] of [
    ["汉".repeat(41), " A ", row(3), [" A "], 3],
    ["hello", "  😀A  ", row(2), ["😀A"], 2],
    ["hi", "汉A𠀀😀", row(3), ["汉A", "𠀀😀"], 6],
    ["hi", "汉A𠀀😀", row(3, null), ["汉A", "𠀀", "😀"], 6],
  ]) {
    const graph = speech(prompt, true);
    graph.nodes.at(-1).fields.extraJson = JSON.stringify({ input, instructions: "quiet", speed: 1.2 });
    const quote = forecast(graph, entry);
    close(quote.usd, units * 0.02 / 1000);
    assert.equal(quote.requests ?? 1, parts.length);
    const { wf, sent } = mock(graph, entry);
    await wf.run();
    assert.deepEqual(sent, parts.map(input => ({ model, input, instructions: "quiet", speed: 1.2 })));
  }
});

test("Speech checks a wired override before the original prompt and refuses invalid overrides", async () => {
  const graph = speech("汉".repeat(200));
  graph.nodes[0].fields.extraJson = '{"input":"stale"}';
  graph.nodes.unshift({ id: "wired", type: "text", fields: { text: '{"input":"字𠀀😀A"}' } });
  graph.links.push({ from: { node: "wired", port: "text" }, to: { node: "s", port: "extraJson" } });
  const { wf, sent } = mock(graph, row(4));
  await wf.run();
  assert.deepEqual(sent, [{ model, input: "字𠀀" }, { model, input: "😀A" }]);
  close(forecast(graph, row(4)).usd, 6 * 0.02 / 1000);
  assert.equal(forecast(graph, row(4)).requests, 2);
  for (const input of ["   ", 3, null, ["a"]]) {
    const broken = speech("hi");
    broken.nodes[0].fields.extraJson = { input };
    broken.nodes.unshift({ id: "first", type: "llm", fields: { model: "other", prompt: "before speech" } });
    const quote = forecast(broken, row());
    assert.equal(quote.usd, null);
    assert.equal(quote.note, "The extraJson.input setting for Speech must be a nonempty string.");
    const { wf, sent } = mock(broken, row());
    await assert.rejects(wf.run(), { code: "invalid-setting", nodeId: "s", message: quote.note + " (node s)" });
    assert.deepEqual(sent, []);
  }
});

test("a single quoted request respects the same limit, even between astral code points", () => {
  const input = "汉😀𠀀A";
  for (const [cap, expected] of [[1, ""], [2, "汉"], [3, "汉😀"], [4, "汉😀"], [5, "汉😀𠀀"], [6, input]]) {
    const text = fitSpeechText(input, cap, row(cap));
    assert.equal(text, expected);
    assert.ok(speechLength(text, row(cap)) <= cap);
  }
  assert.equal(fitSpeechText("😀😀", 1, row()), "😀");
  assert.equal(fitSpeechText("😀😀", 1), "");
  assert.equal(fitSpeechText("12345. 678", 7, row()), "12345.");
});
