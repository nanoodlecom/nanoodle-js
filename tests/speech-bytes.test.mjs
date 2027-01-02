// UTF-8 limits are text limits only on rows that also charge by UTF-8 byte.
import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateGraphCost, Workflow } from "../src/index.mjs";
import { speechMeasure } from "../src/parts-forecast.mjs";
import { promptCap } from "../src/prompt-caps.mjs";
import { fitSpeechText, speechLength, textsToSpeak, utf8Speech } from "../src/speech-parts.mjs";

const model = "kotoba-technologies/kotoba-tts/v2/tts/ws";
const row = (max_input_bytes = 12000) => ({
  id: model, pricing: { per_thousand_utf8_bytes: 0.0255, currency: "USD" },
  supported_parameters: { max_input_bytes },
});
const step = prompt => ({ id: "s", type: "tts", fields: { model, prompt } });
const graph = prompt => ({ nodes: [step(prompt)], links: [] });
const quote = (flow, entry, strict = false) => estimateGraphCost(flow, { audio: [entry] }, { strict }).items.at(-1);
const split = (text, entry) => textsToSpeak(step(text), text, { catalog: { audio: [entry] } });
const close = (actual, expected) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-12, actual + " vs " + expected);

test("Speech uses whole UTF-8 code points at both the byte cap and the 40% sentence floor", () => {
  const entry = row(), first = "あ".repeat(3999) + "é", text = first + "😀A";
  assert.equal(promptCap(step(text), { catalog: { audio: [entry] } }), 12000);
  for (const sample of ["A\x7f\u0080\u07ff\u0800\uffff𠀀😀", "\ud800_\udfff", text]) {
    assert.equal(speechLength(sample, entry), Buffer.byteLength(sample));
  }
  assert.equal(speechLength(first, entry), 11999);
  assert.equal(fitSpeechText(text, 12000, entry), first);
  assert.deepEqual(split(text, entry), [first, "😀A"]);
  const price = quote(graph(text), entry, true);
  assert.equal(price.requests, 2);
  close(price.usd, 0.0255 * 12004 / 1000);
  assert.deepEqual(split("あ。  ABCDEFGHIJ", row(10)), ["あ。", "ABCDEFGHIJ"]);
  assert.deepEqual(split("。abcdefghij", row(10)), ["。abcdefg", "hij"]);
  const minimum = row(6);
  minimum.pricing.minimum = 0.01;
  minimum.pricing.per_generation = 0.03;
  const parts = quote(graph("あ。  😀A"), minimum, true);
  close(parts.usd, 0.06 + 0.0255 * 11 / 1000);
  minimum.pricing.minimum = 0.05;
  close(quote(graph("あ。  😀A"), minimum).usd, 0.1);
});

test("Speech requires a coherent byte declaration and gives character rules priority", () => {
  for (const cap of [undefined, false, 0, -1, 1.5, {}, "n/a"]) {
    const entry = row();
    entry.supported_parameters.max_input_bytes = cap;
    assert.equal(utf8Speech(entry), false);
    assert.deepEqual(split("あ😀", entry), ["あ😀"]);
    assert.equal(quote(graph("あ😀"), entry).usd, null);
  }
  for (const rate of [null, false, 0, -1, "bad"]) {
    const entry = row(2);
    entry.pricing.per_thousand_utf8_bytes = rate;
    assert.equal(utf8Speech(entry), false);
    assert.equal(speechLength("あ😀", entry), 3);
  }
  const mixed = row(2);
  mixed.supported_parameters.max_chars = "5";
  mixed.pricing.per_thousand_chars = 0.01;
  assert.equal(utf8Speech(mixed), false);
  assert.deepEqual(split("あ😀", mixed), ["あ😀"]);
  close(quote(graph("あ😀"), mixed).usd, 0.00003);
  assert.equal(quote(graph("あ😀"), mixed, true).usd, null);
  delete mixed.supported_parameters.max_chars;
  mixed.supported_parameters.character_weighting = "Han characters count twice. Other Unicode code points count once.";
  assert.equal(utf8Speech(mixed), false);
  assert.equal(speechLength("字😀", mixed), 3);
  const song = graph("あ😀");
  song.nodes[0].type = "music";
  assert.equal(quote(song, row(2)).usd, null);
  assert.equal(promptCap(song.nodes[0], { catalog: { audio: [row(2)] } }), null);
});

test("Speech reports impossible units before payment and uses sent byte counts for an interrupted join", async () => {
  const reason = /A character needs more UTF-8 bytes/;
  assert.match(quote(graph("ok😀"), row(3)).note, reason);
  let calls = 0;
  const fetch = async () => {
    calls++;
    return Response.json({ url: "https://files.example/audio.wav", cost: 0.01 });
  };
  const wf = Workflow.fromJSON(graph("ok😀"), { quiet: true, apiKey: "test-key", catalog: { audio: [row(3)] }, fetch });
  await assert.rejects(wf.run(), { code: "unsupported-model-input", nodeId: "s", message: reason });
  assert.equal(calls, 0);
  const partial = Workflow.fromJSON(graph("あ。  😀A"), { quiet: true, apiKey: "test-key", catalog: { audio: [row(6)] }, fetch });
  const result = await partial.run();
  assert.match(result.warnings.find(w => w.code === "text-cut").message, /first 6 of 11 UTF-8 bytes/);
});

test("Only a trusted measurement can quote a large synthetic request without its text", () => {
  const measured = speechMeasure(50000000), chars = { id: model, pricing: { per_thousand_chars: 0.02 } };
  assert.equal(Object.isFrozen(measured), true);
  const price = quote(graph(measured), row(), true);
  assert.equal(price.usd, 1275);
  assert.equal(price.requests, undefined);
  assert.equal(quote(graph(measured), chars, true).usd, 1000);
  for (const forged of [{ length: 50000000 }, JSON.parse(JSON.stringify(measured)), { ...measured }]) {
    close(quote(graph(forged), row()).usd, Buffer.byteLength(String(forged)) * 0.0255 / 1000);
  }
  for (const invalid of [NaN, -1, "20", 0.1, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => speechMeasure(invalid), RangeError);
});

test("Only unknown spoken lengths affecting the price require a guess", () => {
  const flow = graph("saved");
  flow.nodes.unshift({ id: "upstream", type: "llm", fields: { model: "chat", prompt: "write" } });
  flow.links.push({ from: { node: "upstream", port: "text" }, to: { node: "s", port: "prompt" } });
  for (const entry of [row(), { id: model, pricing: { per_thousand_chars: 0.0255 } }]) {
    const item = quote(flow, entry);
    close(item.usd, 0.0255 * 0.6);
    assert.equal(item.basis, "guess");
    assert.match(item.guesses[0], /600 units/);
    assert.equal(quote(flow, entry, true).usd, null);
  }
  const fixed = { id: model, pricing: { per_generation: 0.05 } };
  assert.equal(quote(flow, fixed, true).usd, 0.05);
  flow.links[0].to.port = "extraJson";
  assert.match(quote(flow, row()).guesses.join(" "), /600 units/);
});
