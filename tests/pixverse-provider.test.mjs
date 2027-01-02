import test from "node:test";
import assert from "node:assert/strict";
import { Workflow } from "../src/index.mjs";
import { RUNNERS } from "../src/nodes.mjs";
import { graphOf, stubProvider } from "./harness/stub-provider.mjs";

const model = "pixverse-v7", picture = "https://cdn.example/leaf.jpg", clip = "https://cdn.example/leaf.mp4";
const params = {
  provider: { type: "string", enum: ["auto", "fal"] },
  mode: { type: "select", default: "auto", options: ["auto", "text-to-video", "image-to-video", "reference-to-video"].map((value) => ({ value })) },
  prompt: { type: "string", required: true }, task: { type: "string", enum: ["generate"] },
  imageUrl: { type: "string", aliases: ["image", "image_url", "imageDataUrl"] },
  reference_images: { type: "array", aliases: ["images", "referenceImages", "image_urls"] },
  reference_videos: { type: "array", aliases: ["videos", "referenceVideos", "video_urls", "videoUrl"] },
  reference_audios: { type: "array", aliases: ["audios", "referenceAudios", "audio_urls", "audioUrl"] },
};
const catalog = { video: [{ id: model, supported_parameters: { parameters: params } }] };
const refused = { code: "unsupported-model-input" };
const text = "🍂".repeat(512);

test("PixVerse V7 on fal refuses every saved reference alias and incompatible selection before video dispatch", async () => {
  const calls = [], ctx = { catalog, video: (...args) => { calls.push(args); return clip; } };
  const run = (type, opts, inp = {}) => RUNNERS[type]({ type, fields: { model, prompt: "A leaf", modelOpts: { provider: "fal", ...opts } } }, inp, ctx);
  for (const key of ["reference_images", "reference_videos", "reference_audios"]) {
    for (const alias of [key, ...params[key].aliases]) await assert.rejects(run("tvideo", { [alias]: [picture] }), refused);
  }
  for (const opts of [
    { audioDataUrl: "data:audio/wav;base64,AAAA" }, { videoDataUrl: clip }, { last_image: picture },
    { imageUrl: picture, image: picture }, { mode: "text-to-video", image_url: picture }, { task: "extend" },
  ]) await assert.rejects(run("tvideo", opts), refused);
  await assert.rejects(run("lipsync", {}, { image: picture, audio: "https://cdn.example/voice.wav" }), refused);
  await assert.rejects(run("ivideo", {}, { image: picture, endframe: picture }), refused);
  await assert.rejects(run("ivideo", { mode: "text-to-video" }, { image: picture }), refused);
  assert.equal(calls.length, 0);
  for (const key of ["imageUrl", ...params.imageUrl.aliases]) {
    await run("tvideo", { mode: " IMAGE-TO-VIDEO ", task: " Generate ", [key]: picture });
    assert.deepEqual(calls.at(-1)[2].extra, { provider: "fal", mode: "image-to-video", task: "generate", [key]: picture });
  }
});

test("a direct PixVerse call validates the final trimmed prompt in UTF-8, including without a catalog", async () => {
  const calls = [], ctx = { video: (...args) => { calls.push(args); return clip; } };
  const run = (prompt, provider = "fal", id = model) => RUNNERS.tvideo({
    type: "tvideo", fields: { model: id, prompt: "x".repeat(2049), modelOpts: { provider } },
  }, { prompt }, ctx);
  for (const tooLong of [text + "!", "x".repeat(2049), "é".repeat(1024) + "!"]) {
    await assert.rejects(run(tooLong), refused);
  }
  const fields = { model, prompt: "Rain", modelOpts: { provider: "fal" } };
  await assert.rejects(RUNNERS.ivideo({ type: "ivideo", fields }, { image: picture, middle1: picture }, ctx), refused);
  await assert.rejects(RUNNERS.tvideo({ type: "tvideo", fields }, { presenter_image: picture }, ctx), refused);
  assert.equal(calls.length, 0);
  await run("  " + text + "  ");
  await run(text + "!", "auto");
  await run(text + "!", "fal", "pixverse-v7-other");
  assert.deepEqual(calls.map((args) => args[1]), [text, text + "!", text + "!"]);
});

test("a writer can change the PixVerse provider or prompt, and only a valid final job reaches video", async () => {
  for (const [port, answer, saved, expected, providerWire] of [
    ["prompt", text + "!", "fal", null], ["prompt", text, "fal", "fal"],
    ["modelOpts.provider", "fal", "auto", null], ["modelOpts.provider", "auto", "fal", "auto"],
    ["modelOpts", '{"provider":"fal"}', "auto", null], ["modelOpts", '{"provider":"auto"}', "fal", "auto"],
    ["modelOpts", '{"provider":"fal"}', "fal", "auto", "auto"],
  ]) {
    const { opts, calls } = stubProvider({ chat: { text: answer }, [model]: { json: { runId: "job", cost: 0.5 } } });
    const fetch = (url, init) => new URL(url).pathname === "/api/video/status"
      ? Response.json({ data: { status: "COMPLETED", output: { video: { url: clip } } } }) : opts.fetch(url, init);
    const graph = graphOf([
      ["writer", "llm", { model: "chat", prompt: "Reply" }], ["frame", "text", { text: picture }],
      ["movie", "tvideo", { model, prompt: port === "prompt" ? text + "!" : "Rain", modelOpts: { provider: saved } }],
    ], port === "prompt" ? [] : ["frame.text > movie.ref1"]);
    graph.links.push({ id: "write", from: { node: "writer", port: "text" }, to: { node: "movie", port } });
    if (providerWire) {
      graph.nodes.push({ id: "provider", type: "text", fields: { text: providerWire } });
      graph.links.push({ id: "pick", from: { node: "provider", port: "text" }, to: { node: "movie", port: "modelOpts.provider" } });
    }
    const run = Workflow.fromJSON(graph, { ...opts, fetch, catalog, pollIntervals: { video: 1 } }).run();
    if (!expected) await assert.rejects(run, refused);
    else assert.equal((await run).nodes.movie.status, "done");
    assert.deepEqual(calls.map(({ body }) => body.model), expected ? ["chat", model] : ["chat"]);
    if (expected) {
      assert.equal(calls[1].body.provider, expected);
      assert.equal(calls[1].body.prompt, port === "prompt" ? text : "Rain");
    }
  }
});
