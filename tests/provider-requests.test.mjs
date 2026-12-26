// What each step sends, refuses and reads back. Every request here meets a stub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Workflow, RunError } from "../src/index.mjs";
import { fitPromptText } from "../src/prompt-caps.mjs";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const WAV = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
const CHAT = { choices: [{ message: { content: "ok" } }], cost: 0.01 };
const IMAGE = { data: [{ url: "https://cdn.example/i.png" }], cost: 0.01 };
const AUDIO = { url: "https://cdn.example/a.mp3", cost: 0.01 };

/** Run one step, fed by `wires` ({ port: { type, fields } }). Returns what was sent and the outcome. */
async function step(type, fields, { reply, wires = {}, ...opts } = {}) {
  const sent = [];
  const nodes = [{ id: "n", type, fields }], links = [];
  for (const [port, source] of Object.entries(wires)) {
    nodes.push({ id: "w_" + port, ...source });
    const out = { upload: "image", aupload: "audio" }[source.type] ?? "text";
    links.push({ id: "l_" + port, from: { node: "w_" + port, port: out }, to: { node: "n", port } });
  }
  const wf = Workflow.fromJSON({ nodes, links }, {
    apiKey: "k", quiet: true, ...opts,
    fetch: async (url, init) => {
      sent.push({ url: String(url), body: init.body, json: typeof init.body === "string" ? JSON.parse(init.body) : null });
      return typeof reply === "function" ? reply(url) : Response.json(reply ?? (type === "llm" || type === "vision" ? CHAT : ["image", "edit", "inpaint"].includes(type) ? IMAGE : AUDIO));
    },
  });
  try { return { sent, result: await wf.run() }; }
  catch (error) {
    if (!(error instanceof RunError || error.code)) throw error;
    return { sent, error, result: error.result };
  }
}
const image = { type: "upload", fields: { image: PNG } };
const audio = { type: "aupload", fields: { audio: WAV } };

test("extraJson: an object or its text is sent, anything else is refused before paying", async () => {
  for (const extraJson of ['{"style":"jazz"}', { style: "jazz" }]) {
    const { sent } = await step("music", { model: "a", prompt: "x", extraJson });
    assert.equal(sent[0].json.style, "jazz");
  }
  for (const extraJson of ["", "  ", null, undefined, false]) {
    assert.equal((await step("music", { model: "a", prompt: "x", extraJson })).sent.length, 1, String(extraJson));
  }
  for (const extraJson of ["[1]", '"a"', "7", "null", "{oops", [1]]) {
    const { sent, error } = await step("tts", { model: "a", prompt: "x", extraJson });
    assert.equal(error.code, "invalid-setting", JSON.stringify(extraJson));
    assert.match(error.message, /advanced params/);
    assert.equal(sent.length, 0);
  }
});

test("a LoRA or CivitAI setting nobody can use is refused before paying", async () => {
  for (const [model, fields] of [
    ["flux-lora", { loras: [{ url: "https://civitai.com/models/1" }] }],
    ["flux-lora", { loraUrl: "someone/some-lora" }],
    ["custom-civitai", { customCivitaiAir: "" }],
    ["custom-civitai", { customCivitaiAir: "nonsense" }],
  ]) {
    const { sent, error } = await step("image", { model, prompt: "x", ...fields });
    assert.equal(error.code, "invalid-setting");
    assert.equal(sent.length, 0);
  }
});

test("LoRA keys follow the trimmed model id, and a strength that is no number is 1", async () => {
  const url = "https://host.example/a.safetensors";
  const loras = [{ url, strength: "Infinity" }, { url: " " }, { url, strength: "0.5" }];
  const { sent } = await step("image", { model: "  flux-2-klein ", prompt: "x", loras });
  const { model, lora_url_1, lora_scale_1, lora_url_2, lora_scale_2, lora_url_3 } = sent[0].json;
  assert.deepEqual({ model, lora_url_1, lora_scale_1, lora_url_2, lora_scale_2, lora_url_3 },
    { model: "flux-2-klein", lora_url_1: url, lora_scale_1: 1, lora_url_2: url, lora_scale_2: 0.5, lora_url_3: undefined });
});

test("one bad item does not lose the other pictures of a paid answer", async () => {
  const reply = { data: [null, "x", { b64_json: 5 }, { b64_json: "", url: "https://cdn.example/b.png" }, {}], cost: 0.1 };
  const { result } = await step("image", { model: "i", prompt: "x", variations: "4", sel: "junk" }, { reply });
  assert.equal(result.get("n").url, "https://cdn.example/b.png");
  const none = await step("image", { model: "i", prompt: "x" }, { reply: { data: "sorry", cost: 0.1 } });
  assert.equal(none.error.code, "empty-result");
  assert.equal(none.result.costUsd, 0.1);
});

test("a chat reply in parts is read as text; one without text is an empty result that was paid", async () => {
  const say = (content) => ({ reply: { choices: [{ message: { content } }], cost: 0.02 } });
  const parts = await step("llm", { model: "m", prompt: "x" }, say([{ type: "text", text: "a" }, { type: "image" }, { text: "b" }]));
  assert.equal(parts.result.get("n"), "ab");
  const none = await step("llm", { model: "m", prompt: "x" }, say({ a: 1 }));
  assert.equal(none.error.code, "empty-result");
  assert.equal(none.result.costUsd, 0.02);
});

test("Decide sends and lists labels in the author's order, numbers included", async () => {
  const reply = { answers: { answer: { type: "choice", choice: "2", probabilities: { 10: 0.2, 2: 0.7, a: 0.1 } } }, usage: { cost: 0.01 } };
  const { sent, result } = await step("decide", { model: "d", mode: "choose", prompt: "x", question: "which?", options: "10\n2\na" }, { reply });
  assert.match(sent[0].body, /\{"10":null,"2":null,"a":null\}/);
  assert.equal(result.nodes.n.status, "done");
});

test("Decide refuses more labels or levels than a model takes, before paying", async () => {
  const lines = (count) => Array.from({ length: count }, (_, i) => "option " + i).join("\n");
  for (const fields of [{ mode: "choose", options: lines(256) }, { mode: "score", levels: lines(11) }]) {
    const { sent, error } = await step("decide", { model: "d", prompt: "x", question: "which?", ...fields });
    assert.equal(error.code, "invalid-setting", fields.mode);
    assert.equal(sent.length, 0);
  }
});

test("Vision with a blank question asks the default one", async () => {
  const { sent } = await step("vision", { model: "m", q: "   " }, { wires: { image } });
  assert.match(sent[0].body, /Describe this image\./);
});

test("Vision with a model known to be blind is refused before paying", async () => {
  const catalog = { chat: [{ id: "m", capabilities: { vision: false } }] };
  const { sent, error } = await step("vision", { model: " m ", q: "" }, { wires: { image }, catalog });
  assert.equal(error.code, "unsupported-model-input");
  assert.equal(sent.length, 0);
});

test("a data: link may be written in capitals", async () => {
  const loud = { type: "aupload", fields: { audio: WAV.replace("data:", "DATA:") } };
  const { sent, result } = await step("transcribe", { model: "w", language: " " }, { wires: { audio: loud }, reply: { text: ["a"], cost: 0.1 } });
  assert.equal(sent.length, 1, "nothing was downloaded");
  assert.equal(sent[0].body.get("language"), "auto");
  assert.equal(result.get("n"), "a", "a transcript is always text");
});

test("a hosted clip is downloaded again after a passing answer, and only the clip", async () => {
  let gets = 0;
  const reply = (url) => (String(url).includes("cdn.example")
    ? (++gets < 3 ? new Response("busy", { status: 429 }) : new Response(new Uint8Array([1, 2]), { headers: { "content-type": "audio/mpeg" } }))
    : Response.json({ text: "hello", cost: 0.1 }));
  const hosted = { type: "aupload", fields: { audio: "https://cdn.example/a.mp3" } };
  const catalog = { audio: [{ id: "w", supported_parameters: { supports_remote_url: false } }] };
  const { sent, result } = await step("transcribe", { model: "w" }, { wires: { audio: hosted }, reply, catalog });
  assert.equal(result.get("n"), "hello");
  assert.equal(gets, 3);
  assert.equal(sent.length, 4);
});

test("speech answers: JSON under any JSON type, and never a web page saved as audio", async () => {
  const answer = (body, type) => () => new Response(body, { headers: { "content-type": type, "x-cost": "0.1" } });
  const run = (body, type) => step("tts", { model: "a", prompt: "x" }, { reply: answer(body, type) });
  for (const type of ["Application/JSON; charset=utf-8", "application/vnd.api+json"]) {
    assert.equal((await run(JSON.stringify(AUDIO), type)).result.get("n").url, AUDIO.url, type);
  }
  for (const [body, type] of [["<html>", "text/html"], ["", "audio/mpeg"]]) {
    const { error, result } = await run(body, type);
    assert.equal(error.code, "empty-result");
    assert.equal(result.costUsd, 0.1);
  }
});

test("a prompt cut to a model's limit never ends on half a character", () => {
  const cut = fitPromptText("a".repeat(9) + "\u{1F98A}" + "b".repeat(9), 10);
  assert.doesNotMatch(cut, /[\uD800-\uDBFF]$/);
  assert.match(cut, /^a+$/);
});
