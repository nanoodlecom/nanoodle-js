/** Text wires into settings: what conformance/cases/run/setting-*.json cannot show. */
import test from "node:test";
import assert from "node:assert/strict";
import { estimateGraphCost, Workflow } from "../src/index.mjs";
import { settingKit } from "../src/setting-kit.mjs";
import { isSettingPort } from "../src/setting-ports.mjs";
import { fillWiredSettings } from "../src/wired-settings.mjs";

const row = (id, parameters, more) => ({ id, supported_parameters: parameters, ...more });
const catalog = {
  image: [row("pixels", { resolutions: ["1024x1024", "768x1024"], quality: ["low", "high"] }), row("steps", { resolutions: ["1k", "2k"], aspect_ratio: ["auto", "1:1", "9:16"] })],
  video: [row("clip", { parameters: { duration: { options: ["4", "8"] }, resolution: { options: ["480p", "1080p"] }, guidance: { type: "number", min: 0, max: 1 } } })],
  audio: [row("voices", { voices: ["ash", "nova"], language: { values: ["Auto", "German"] } })],
};
const fill = (type, model, wires) => {
  const fields = { model };
  try { return fillWiredSettings(type, fields, new Map(Object.entries(wires)), settingKit({ type, fields }, catalog)); } catch (e) { return e.code; }
};
const wire = (from, port, to = "n") => ({ from: { node: from, port: "text" }, to: { node: to, port } });

test("a long text on a wire is read at once, whatever it is made of", () => {
  const since = performance.now(), length = 100_000;
  const parts = ["1", " ", "\"", ".", ",", "1,", "1:", "1 ", "1 x ", "a", "é", "s ", "-", "_", "(1)", "1m", "min ", "portrait ", "16:9 ", "\u00a0", "1.5k "];
  for (const part of parts) {
    const run = part.repeat(length / part.length);
    for (const text of [run, run + "!", "x" + run + "x", "8" + run + "s", run + "\n9:16"]) {
      for (const [type, model, ports] of [["image", "pixels", ["size", "seed", "modelOpts.quality"]], ["image", "steps", ["size", "aspect"]], ["edit", "steps", ["size"]],
        ["tvideo", "clip", ["duration", "resolution", "modelOpts.guidance"]], ["tts", "voices", ["voice", "language", "speed"]], ["trim", "", ["start"]]]) {
        for (const port of ports) fill(type, model, { [port]: text });
      }
    }
  }
  assert.ok(performance.now() - since < 60_000, `${performance.now() - since} ms`); // about 5 s, and hours if the time grew with the square
});

test("names of the language itself are neither ports, options nor choices", () => {
  for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
    assert.equal(isSettingPort("image", name), false);
    assert.equal(isSettingPort(name, "size"), false);
    assert.equal(fill("image", "pixels", { [`modelOpts.${name}`]: "low" }), "invalid-setting", name);
    assert.equal(fill("image", "pixels", { size: name }), "invalid-setting", name);
    assert.equal(fill("image", name, { size: "1:1" }), "invalid-setting", name);
  }
  assert.equal({}.low, undefined);
});

test("the saved fields stay as they are", () => {
  const fields = Object.freeze({ model: "pixels", size: "1024x1024", modelOpts: Object.freeze({ quality: "low" }) });
  const filled = fillWiredSettings("image", fields, new Map([["modelOpts.quality", "high"], ["size", "portrait"]]), settingKit({ type: "image", fields }, catalog));
  assert.deepEqual([filled.size, filled.modelOpts, fields.modelOpts], ["768x1024", { quality: "high" }, { quality: "low" }]);
});

test("the list of models is asked for without the key, and again by the next run", async () => {
  const asked = [], graph = { nodes: [{ id: "t", type: "text", fields: { text: "high" } }, { id: "n", type: "image", fields: { model: "pixels", prompt: "p" } }], links: [wire("t", "modelOpts.quality")] };
  const fetch = async (url, { method = "GET", headers, body } = {}) => {
    const { origin, pathname } = new URL(url);
    asked.push([origin, method, pathname, new Headers(headers).get("authorization") ?? new Headers(headers).get("x-api-key"), body && JSON.parse(body).quality]);
    return Response.json(method === "POST" ? { data: [{ url: "https://cdn.example/a.png" }], cost: 0.01 } : { data: catalog.image });
  };
  const wf = Workflow.fromJSON(graph, { apiKey: "k", baseUrl: "https://provider.example", fetch, quiet: true });
  assert.deepEqual(asked, [], "loading asks for nothing");
  const list = ["https://provider.example", "GET", "/api/v1/image-models", null, undefined], paid = ["https://provider.example", "POST", "/v1/images/generations", "Bearer k", "high"];
  await wf.run();
  await wf.run();
  assert.deepEqual(asked.filter(([origin]) => origin === "https://provider.example"), [list, paid, list, paid]);
});

test("a list of models that never comes holds the run for 30 seconds, not longer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let asked = 0;
  const graph = { nodes: [{ id: "t", type: "text", fields: { text: "high" } }, { id: "n", type: "image", fields: { model: "pixels", prompt: "p" } }], links: [wire("t", "modelOpts.quality")] };
  const wf = Workflow.fromJSON(graph, { apiKey: "k", fetch: () => { asked++; return new Promise(() => {}); }, quiet: true });
  const ended = wf.run().then(() => null, (e) => e.code);
  while (!asked) await new Promise(setImmediate);
  t.mock.timers.tick(30_000);
  assert.deepEqual([await ended, asked], ["invalid-setting", 1]);
});

test("an answer that is no list is not asked for again", async () => {
  for (const body of ["<!doctype html><p>down</p>", '{"data":[{"id":"pix']) {
    let asked = 0;
    const graph = { nodes: [{ id: "t", type: "text", fields: { text: "high" } }, { id: "n", type: "image", fields: { model: "pixels", prompt: "p" } }], links: [wire("t", "modelOpts.quality")] };
    const wf = Workflow.fromJSON(graph, { apiKey: "k", fetch: async () => { asked++; return new Response(body); }, quiet: true });
    assert.deepEqual([await wf.run().then(() => null, (e) => e.code), asked], ["invalid-setting", 1]);
  }
});

test("a list with odd values in it is read, and a text that does not fit gets a readable answer", () => {
  const odd = (type, rows, model, wires) => {
    const catalog = { video: rows, audio: rows, image: rows }, fields = { model, prompt: "p" };
    return fillWiredSettings(type, fields, new Map(Object.entries(wires)), settingKit({ type, fields }, catalog));
  };
  const style = [row("odd", { parameters: { style: { type: "select", label: 5, options: ["a", "b"] } } })];
  assert.throws(() => odd("tvideo", style, "odd", { "modelOpts.style": "nothing" }), { code: "invalid-setting", message: /5 got “nothing” from its wire\. Use one of these: a, b\./ });
  const speech = [row("odd", { language: { values: ["Auto", "German"], default: 5 } })];
  assert.equal(odd("tts", speech, "odd", { language: "german" }).language, "German");
  const mood = [row("odd", { parameters: { mood: { type: "select", options: ["a", "b"], showWhen: { constructor: ["x"] } } } })];
  assert.equal(odd("tvideo", mood, "odd", { "modelOpts.mood": "b" }).modelOpts.mood, "b");
});

test("a run that is stopped while it waits for the list sends nothing more", async () => {
  const controller = new AbortController(), asked = [];
  const fetch = (url, { signal }) => {
    asked.push(new URL(url).pathname);
    setTimeout(() => controller.abort(), 5);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  };
  const graph = { nodes: [{ id: "t", type: "text", fields: { text: "8" } }, { id: "n", type: "tvideo", fields: { model: "clip", prompt: "p" } }], links: [wire("t", "duration")] };
  await assert.rejects(Workflow.fromJSON(graph, { apiKey: "k", fetch, quiet: true }).run({}, { signal: controller.signal }), (e) => e.code === "aborted" || e.name === "AbortError");
  assert.deepEqual(asked, ["/api/v1/video-models"]);
});

test("a wired option leaves the price a guess, and unknown in strict mode", () => {
  const priced = { image: [row("pixels", { resolutions: ["1024x1024"], quality: ["low", "high"] }, { pricing: { per_image: { "1024x1024": 0.02 } } })] };
  const graph = { nodes: [{ id: "t", type: "llm", fields: { model: "c", prompt: "p" } }, { id: "n", type: "image", fields: { model: "pixels", prompt: "p" } }], links: [wire("t", "modelOpts.quality")] };
  const item = (strict) => estimateGraphCost(graph, priced, { strict }).items.find(({ nodeId }) => nodeId === "n");
  assert.deepEqual([item(false).usd, item(false).basis, item(true).usd], [0.02, "guess", null]);
});
