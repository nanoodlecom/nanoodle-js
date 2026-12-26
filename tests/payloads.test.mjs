import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Workflow } from "../src/index.mjs";
import { encodeWavMono } from "../src/local-media.mjs";
import { startMockServer, mockOpts, PNG_B64, PNG_DATA_URL, WAV_DATA_URL } from "./harness/mock-server.mjs";

const fixture = (name) => fileURLToPath(new URL("./fixtures/" + name, import.meta.url));
const wfFromFixture = async (name, srv) => Workflow.load(fixture(name), mockOpts(srv));

test("llm vision + JSON format + reasoning effort: exact chat payload", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", { json: { choices: [{ message: { content: '{"answer":"a dot"}' } }], x_nanogpt_pricing: { costUsd: 0.002 } } });

  const wf = await wfFromFixture("llm-vision.json", srv);
  const result = await wf.run({});

  const req = srv.requests[0];
  assert.deepEqual(req.json, {
    model: "gpt-5o",
    messages: [
      { role: "system", content: "Answer briefly." },
      {
        role: "user",
        content: [
          { type: "text", text: "What is in this picture?" },
          { type: "image_url", image_url: { url: PNG_DATA_URL } }, // wired image verbatim
        ],
      },
    ],
    temperature: 0.8,
    response_format: { type: "json_object" },
    reasoning_effort: "low",
    max_tokens: 50, // the fixture sets maxTokens: "50" — explicit opt-in, sent exactly (D1 ruling)
  });
  assert.equal(result.get("LLM"), '{"answer":"a dot"}');
});

test("llm wired audio: input_audio part with base64 body (no data: prefix) + format", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", { json: { choices: [{ message: { content: "heard it" } }], cost: 0 } });

  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "aupload", fields: { audio: WAV_DATA_URL } },
      { id: "n2", type: "llm", fields: { model: "gemini-audio", prompt: "what do you hear?" } },
    ],
    links: [{ id: "l1", from: { node: "n1", port: "audio" }, to: { node: "n2", port: "audio" } }],
  }, mockOpts(srv));
  const result = await wf.run({});

  const { messages } = srv.requests[0].json;
  // empty system field → the spec default fills in (mirrors the play page's prefilled textarea)
  assert.deepEqual(messages[0], { role: "system", content: "You are a helpful, concise assistant." });
  const content = messages[1].content;
  assert.equal(content[0].text, "what do you hear?");
  assert.deepEqual(content[1], {
    type: "input_audio",
    input_audio: { data: WAV_DATA_URL.split(",")[1], format: "wav" },
  });
  // present-but-zero cost = known-free, kept exact
  assert.equal(result.costUsd, 0);
  assert.equal(result.costExact, true);
});

test("vision node: q + image_url message", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/chat/completions", { json: { choices: [{ message: { content: "a red square" } }], cost: 0.001 } });

  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "upload", fields: { image: PNG_DATA_URL } },
      { id: "n2", type: "vision", fields: { model: "gpt-5o", q: "" } },
    ],
    links: [{ id: "l1", from: { node: "n1", port: "image" }, to: { node: "n2", port: "image" } }],
  }, mockOpts(srv));
  const result = await wf.run({});

  assert.deepEqual(srv.requests[0].json.messages, [{
    role: "user",
    content: [
      { type: "text", text: "Describe this image." }, // default question
      { type: "image_url", image_url: { url: PNG_DATA_URL } },
    ],
  }]);
  assert.equal(result.get("Vision"), "a red square");
});

test("edit multi-image: imageDataUrl ARRAY in port order + seed + size verbatim", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /v1/images/generations", { json: { data: [{ b64_json: PNG_B64 }], cost: 0.03 } });

  const wf = await wfFromFixture("edit-multi.json", srv);
  await wf.run({});

  assert.deepEqual(srv.requests[0].json, {
    model: "nano-banana-2",
    size: "1k",
    n: 1,
    response_format: "b64_json",
    prompt: "blend both",
    imageDataUrl: ["data:image/png;base64,AAA1", "data:image/png;base64,AAA2"],
    seed: 42,
  });
});

test("edit single image: imageDataUrl is a STRING", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /v1/images/generations", { json: { data: [{ url: "https://cdn.example/edited.png" }], cost: 0.02 } });

  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "upload", fields: { image: PNG_DATA_URL } },
      { id: "n2", type: "edit", fields: { model: "nano-banana-2", prompt: "make it blue" } },
    ],
    links: [{ id: "l1", from: { node: "n1", port: "image" }, to: { node: "n2", port: "image" } }],
  }, mockOpts(srv));
  const result = await wf.run({});

  assert.equal(srv.requests[0].json.imageDataUrl, PNG_DATA_URL);
  assert.equal(srv.requests[0].json.size, "1024x1024"); // spec default when unset
  assert.equal(result.get("Edit").url, "https://cdn.example/edited.png"); // d.url branch
});

test("inpaint: source passes through; mask is composited onto black at source size", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /v1/images/generations", { json: { data: [{ b64_json: PNG_B64 }], cost: 0.02 } });

  // 1×1 white opaque PNG (repaint-everywhere mask) — different from the 1×1 source only in color.
  const WHITE_PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";

  const wf = Workflow.fromJSON({
    nodes: [{ id: "n1", type: "inpaint", fields: { model: "flux-fill", image: PNG_DATA_URL, mask: WHITE_PNG } }],
    links: [],
  }, mockOpts(srv));
  await wf.run({ "What to paint in": "a hat" });

  const body = srv.requests[0].json;
  assert.equal(body.prompt, "a hat");
  assert.equal(body.imageDataUrl, PNG_DATA_URL);
  // mask is re-encoded as PNG after composite (not the raw input string)
  assert.match(body.maskDataUrl, /^data:image\/png;base64,/);
  assert.notEqual(body.maskDataUrl, WHITE_PNG);
});

test("image variations: n rides the request; all urls returned; b64 mime sniffed", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  const JPEG_B64 = "/9j/fakejpegbody";
  srv.script("POST /v1/images/generations", { json: { data: [{ b64_json: JPEG_B64 }, { b64_json: PNG_B64 }], cost: 0.04 } });

  const wf = Workflow.fromJSON({
    nodes: [{ id: "n1", type: "image", fields: { model: "flux-dev", prompt: "two cats", variations: "2" } }],
    links: [],
  }, mockOpts(srv));
  const result = await wf.run({});

  assert.deepEqual(srv.requests.map(({ path, json }) => [path.split("?")[0], json?.n]), [["/api/v1/image-models", undefined], ["/v1/images/generations", 2]]);
  assert.equal(result.nodes.n1.out.images.length, 2);
  assert.ok(result.nodes.n1.out.images[0].startsWith("data:image/jpeg;base64,")); // JPEG magic sniffed
  assert.ok(result.nodes.n1.out.images[1].startsWith("data:image/png;base64,"));
});

test("tvideo: submit payload + poll loop pending→completed + reference images", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/generate-video", { json: { runId: "vid_1", cost: 0.25, remainingBalance: 3.0 } });
  srv.script("GET /api/video/status", [
    { json: { status: "PENDING" } },
    { json: { data: { status: "IN_PROGRESS" } } },
    { json: { data: { status: "COMPLETED", output: { video: { url: "https://cdn.example/fox.mp4" } } } } },
  ]);

  const wf = await wfFromFixture("video-poll.json", srv);
  const polls = [];
  const result = await wf.run({}, { onProgress: (e) => { if (e.type === "poll") polls.push(e.status); } });

  const submit = srv.of("POST /api/generate-video")[0];
  assert.deepEqual(submit.json, {
    model: "veo-3.1-fast",
    prompt: "a fox running through snow",
    duration: "5",
    aspect_ratio: "16:9", // aspect field rides under the standard wire name
    // resolution omitted when no list has the model — leftover 720p must not POST
    seed: 7, // fields.modelOpts merged
  });
  const pollReqs = srv.of("GET /api/video/status");
  assert.equal(pollReqs.length, 3);
  assert.equal(pollReqs[0].query.requestId, "vid_1");
  assert.deepEqual(polls, ["PENDING", "IN_PROGRESS", "COMPLETED"]);
  assert.equal(result.get("Text→Video").url, "https://cdn.example/fox.mp4");
  assert.equal(result.costUsd, 0.25);
});

test("tvideo wired refs → reference_images array", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/generate-video", { json: { id: "vid_2", cost: 0.2 } }); // j.id fallback
  srv.script("GET /api/video/status", { json: { status: "SUCCEEDED", output: { url: "https://cdn.example/v.mp4" } } });

  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "upload", fields: { image: "data:image/png;base64,REF1" } },
      { id: "n2", type: "upload", fields: { image: "data:image/png;base64,REF2" } },
      { id: "n3", type: "tvideo", fields: { model: "seedance-2.0", prompt: "morph" } },
    ],
    links: [
      { id: "l1", from: { node: "n1", port: "image" }, to: { node: "n3", port: "ref1" } },
      { id: "l2", from: { node: "n2", port: "image" }, to: { node: "n3", port: "ref2" } },
    ],
  }, mockOpts(srv));
  await wf.run({});

  assert.deepEqual(srv.requests[0].json.reference_images, ["data:image/png;base64,REF1", "data:image/png;base64,REF2"]);
});

test("ivideo: source → imageDataUrl, wired endframe → last_image", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/generate-video", { json: { runId: "vid_3", cost: 0.3 } });
  srv.script("GET /api/video/status", { json: { data: { status: "COMPLETED", output: { url: "https://cdn.example/anim.mp4" } } } });

  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "upload", fields: { image: "data:image/png;base64,SRC" } },
      { id: "n2", type: "upload", fields: { image: "data:image/png;base64,END" } },
      { id: "n3", type: "ivideo", fields: { model: "kling-2.5", prompt: "zoom out", duration: "5", aspect: "9:16" } },
    ],
    links: [
      { id: "l1", from: { node: "n1", port: "image" }, to: { node: "n3", port: "image" } },
      { id: "l2", from: { node: "n2", port: "image" }, to: { node: "n3", port: "endframe" } },
    ],
  }, mockOpts(srv));
  await wf.run({});

  const body = srv.of("POST /api/generate-video")[0].json;
  assert.equal(body.imageDataUrl, "data:image/png;base64,SRC");
  assert.equal(body.last_image, "data:image/png;base64,END");
  assert.equal(body.aspect_ratio, "9:16");
});

test("vedit: https source rides as videoUrl, data: as videoDataUrl", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/generate-video", { json: { runId: "vid_4", cost: 0.1 } });
  srv.script("GET /api/video/status", { json: { status: "COMPLETED", output: { url: "https://cdn.example/edit.mp4" } } });

  const mk = (videoUrl) => Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "vupload", fields: { video: videoUrl } },
      { id: "n2", type: "vedit", fields: { model: "runway-v2v", prompt: "make it night" } },
    ],
    links: [{ id: "l1", from: { node: "n1", port: "video" }, to: { node: "n2", port: "video" } }],
  }, mockOpts(srv));

  await mk("https://cdn.example/src.mp4").run({});
  assert.equal(srv.requests[0].json.videoUrl, "https://cdn.example/src.mp4");
  assert.ok(!("videoDataUrl" in srv.requests[0].json));

  srv.script("GET /api/video/status", { json: { status: "COMPLETED", output: { url: "https://cdn.example/edit.mp4" } } });
  await mk("data:video/mp4;base64,VID").run({});
  const second = srv.of("POST /api/generate-video")[1];
  assert.equal(second.json.videoDataUrl, "data:video/mp4;base64,VID");
  assert.ok(!("videoUrl" in second.json));
});

test("vedit: wired character image rides as imageDataUrl next to the driver (image+video->video models only)", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  const catalog = { video: [
    { id: "wan-22-animate", architecture: { modality: "image+video->video", input_modalities: ["image", "video"] }, capabilities: { video_to_video: true, image_to_video: true } },
    { id: "lucy-edit-pro", architecture: { modality: "text+video->video", input_modalities: ["text", "video"] }, capabilities: { video_to_video: true } },
  ] };
  const mk = (model) => Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "vupload", fields: { video: "https://cdn.example/driver.mp4" } },
      { id: "n2", type: "upload", fields: { image: "data:image/png;base64,FOX" } },
      { id: "n3", type: "vedit", fields: { model, prompt: "", modelOpts: { mode: "replace" } } },
    ],
    links: [
      { id: "l1", from: { node: "n1", port: "video" }, to: { node: "n3", port: "video" } },
      { id: "l2", from: { node: "n2", port: "image" }, to: { node: "n3", port: "image" } },
    ],
  }, { ...mockOpts(srv), catalog });
  srv.script("POST /api/generate-video", { json: { runId: "vid_c", cost: 0.3 } });
  srv.script("GET /api/video/status", { json: { status: "COMPLETED", output: { url: "https://cdn.example/swap.mp4" } } });
  await mk("wan-22-animate").run({});
  // a text+video edit model cannot use the picture: refused, not paid for without it
  await assert.rejects(mk("lucy-edit-pro").run({}), { code: "unsupported-model-input", nodeId: "n3" });
  const [wan, ...more] = srv.of("POST /api/generate-video");
  assert.equal(more.length, 0);
  assert.equal(wan.json.videoUrl, "https://cdn.example/driver.mp4");
  assert.equal(wan.json.imageDataUrl, "data:image/png;base64,FOX");
  assert.equal(wan.json.mode, "replace");
});

test("vedit: public beach sample goes in background_image only on an MP4 model that accepts it", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  const catalog = { video: [
    { id: "replace", supported_parameters: { parameters: { background_image: { type: "text" } } } },
    { id: "plain" },
  ] };
  const mk = (model, output_format = "mp4", image = "examples/field-notes/media/11-background.png") => Workflow.fromJSON({
    nodes: [
      { id: "clip", type: "vupload", fields: { video: "examples/field-notes/media/11-clip.mp4" } },
      { id: "bg", type: "upload", fields: { image } },
      { id: "swap", type: "vedit", fields: { model, modelOpts: { output_format, background_image: "https://cdn.example/stale.jpg" } } },
    ],
    links: [
      { id: "l1", from: { node: "clip", port: "video" }, to: { node: "swap", port: "video" } },
      { id: "l2", from: { node: "bg", port: "image" }, to: { node: "swap", port: "background" } },
    ],
  }, { ...mockOpts(srv), catalog });
  srv.script("POST /api/generate-video", { json: { runId: "bg", cost: 0.14 } });
  srv.script("GET /api/video/status", { json: { status: "COMPLETED", output: { url: "https://cdn.example/edit.mp4" } } });
  await mk("replace").run({});
  await assert.rejects(mk("plain").run({}), { code: "unsupported-model-input", message: /can’t send “background” to plain\./ });
  await assert.rejects(mk("replace", "webm").run({}), /MP4/);
  await assert.rejects(mk("replace", "mp4", "data:image/png;base64,TEST").run({}), /HTTPS/);
  const sent = srv.of("POST /api/generate-video");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].json.videoUrl, "https://nanoodle.com/examples/field-notes/media/11-clip.mp4");
  assert.equal(sent[0].json.background_image, "https://nanoodle.com/examples/field-notes/media/11-background.png");
  assert.ok(!("imageDataUrl" in sent[0].json));
});

test("vedit: wired keyframe still rides as keyframes[{time, image_url}] (catalog keyframes array param only)", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  const catalog = { video: [
    { id: "ltx-shot-edit", architecture: { modality: "video->video", input_modalities: ["video"] }, capabilities: { video_to_video: true },
      supported_parameters: { parameters: { keyframes: { type: "array", required: true }, effect_strength: { type: "number" } } } },
    { id: "lucy-edit-pro", architecture: { modality: "text+video->video", input_modalities: ["text", "video"] }, capabilities: { video_to_video: true },
      supported_parameters: { parameters: { prompt: { type: "string" } } } },
  ] };
  const mk = (model, fields = {}, wired = true) => Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "vupload", fields: { video: "https://cdn.example/src.mp4" } },
      { id: "n2", type: "upload", fields: { image: "data:image/png;base64,KEY" } },
      { id: "n3", type: "vedit", fields: { model, prompt: "make it gingerbread", keyframeTime: 3, ...fields } },
    ],
    links: [
      { id: "l1", from: { node: "n1", port: "video" }, to: { node: "n3", port: "video" } },
      ...(wired ? [{ id: "l2", from: { node: "n2", port: "image" }, to: { node: "n3", port: "keyframe" } }] : []),
    ],
  }, { ...mockOpts(srv), catalog });
  const run = async (wf) => {
    srv.script("POST /api/generate-video", { json: { runId: "vid_k", cost: 0.6 } });
    srv.script("GET /api/video/status", { json: { status: "COMPLETED", output: { url: "https://cdn.example/edited.mp4" } } });
    await wf.run({});
  };
  // the wire wins over a stored modelOpts.keyframes copy, stamped with the node's keyframeTime
  await run(mk("ltx-shot-edit", { modelOpts: { keyframes: [{ time: 0, image_url: "https://cdn.example/stale.jpg" }], effect_strength: 1 } }));
  // a model without the param receives no keyframes at all: a wire is refused, and a
  // stored modelOpts copy from an earlier keyframes model stays home
  const stale = { modelOpts: { keyframes: [{ time: 0, image_url: "https://cdn.example/stale.jpg" }] } };
  await assert.rejects(mk("lucy-edit-pro", stale).run({}), { code: "unsupported-model-input", message: /can’t send “keyframe” to lucy-edit-pro\./ });
  await run(mk("lucy-edit-pro", stale, false));
  const [shot, lucy, ...more] = srv.of("POST /api/generate-video");
  assert.equal(more.length, 0);
  assert.deepEqual(shot.json.keyframes, [{ time: 3, image_url: "data:image/png;base64,KEY" }]);
  assert.equal(shot.json.effect_strength, 1);
  assert.ok(!("keyframes" in lucy.json));
});

test("lipsync: image + local audio → imageDataUrl + audioDataUrl", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/generate-video", { json: { runId: "vid_5", cost: 0.4 } });
  srv.script("GET /api/video/status", { json: { status: "COMPLETED", output: { video: { url: "https://cdn.example/talk.mp4" } } } });

  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "upload", fields: { image: PNG_DATA_URL } },
      { id: "n2", type: "aupload", fields: { audio: WAV_DATA_URL } },
      { id: "n3", type: "lipsync", fields: { model: "sonic-avatar", prompt: "" } },
    ],
    links: [
      { id: "l1", from: { node: "n1", port: "image" }, to: { node: "n3", port: "image" } },
      { id: "l2", from: { node: "n2", port: "audio" }, to: { node: "n3", port: "audio" } },
    ],
  }, mockOpts(srv));
  await wf.run({});

  const body = srv.requests[0].json;
  assert.equal(body.imageDataUrl, PNG_DATA_URL);
  assert.equal(body.audioDataUrl, WAV_DATA_URL);
  assert.ok(!("audioUrl" in body));
});

// a real 0.2s clip (the shared WAV_DATA_URL fixture has an empty data chunk, which the trimmer
// rightly refuses to slice)
const LIPSYNC_WAV = "data:audio/wav;base64,"
  + Buffer.from(encodeWavMono(new Float32Array(1600).fill(0.1), 8000)).toString("base64");

const LIPSYNC_GRAPH = {
  nodes: [
    { id: "n1", type: "upload", fields: { image: PNG_DATA_URL } },
    { id: "n2", type: "aupload", fields: { audio: LIPSYNC_WAV } },
    { id: "n3", type: "lipsync", fields: { model: "sonic-avatar", prompt: "" } },
  ],
  links: [
    { id: "l1", from: { node: "n1", port: "image" }, to: { node: "n3", port: "image" } },
    { id: "l2", from: { node: "n2", port: "audio" }, to: { node: "n3", port: "audio" } },
  ],
};

test("lipsync trim-retry: pre-charge duration rejection → trim once to the model's cap and resubmit", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/generate-video", [
    { status: 400, body: "INVALID_AUDIO_DURATION: this model supports audio up to 30 seconds" },
    { json: { runId: "vid_r1", cost: 0.4 } },
  ]);
  srv.script("GET /api/video/status", { json: { status: "COMPLETED", output: { url: "https://cdn.example/talk.mp4" } } });

  const notes = [];
  const wf = Workflow.fromJSON(LIPSYNC_GRAPH, mockOpts(srv));
  const result = await wf.run({}, { onProgress: (e) => { if (e.type === "node-progress") notes.push(e.message); } });

  const submits = srv.of("POST /api/generate-video");
  assert.equal(submits.length, 2, "exactly one retry");
  assert.equal(submits[0].json.audioDataUrl, LIPSYNC_WAV, "first attempt sends the clip as-is");
  assert.ok(/^data:audio\/wav/.test(submits[1].json.audioDataUrl), "retry sends a trimmed mono WAV");
  assert.notEqual(submits[1].json.audioDataUrl, LIPSYNC_WAV, "retry audio was re-encoded, not resent");
  assert.ok(notes.some((m) => /trimming audio to 30s/.test(m)), "trim note surfaces the model's cap");
  assert.equal(result.get("n3").url, "https://cdn.example/talk.mp4");
});

test("lipsync trim-retry: post-submit job failure is already charged — NEVER resubmits", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/generate-video", { json: { runId: "vid_r2", cost: 0.4 } });
  srv.script("GET /api/video/status", { json: { data: { status: "FAILED", error: "face not detected" } } });

  const wf = Workflow.fromJSON(LIPSYNC_GRAPH, mockOpts(srv));
  await assert.rejects(wf.run({}), /video failed: face not detected/);
  assert.equal(srv.of("POST /api/generate-video").length, 1, "no second submit after a charged failure");
});

test("lipsync trim-retry: a second pre-charge rejection gives up (one retry only)", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/generate-video", { status: 400, body: "INVALID_AUDIO_DURATION: this model supports audio up to 10 seconds" });

  const wf = Workflow.fromJSON(LIPSYNC_GRAPH, mockOpts(srv));
  await assert.rejects(wf.run({}), /INVALID_AUDIO_DURATION/);
  assert.equal(srv.of("POST /api/generate-video").length, 2, "exactly two attempts, then give up");
});

test("video FAILED status raises with the server error", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/generate-video", { json: { runId: "vid_6", cost: 0.2 } });
  srv.script("GET /api/video/status", { json: { data: { status: "FAILED", error: "nsfw content detected" } } });

  const wf = await wfFromFixture("video-poll.json", srv);
  await assert.rejects(wf.run({}), (e) => {
    assert.equal(e.name, "RunError");
    assert.match(e.message, /video failed: nsfw content detected/);
    assert.equal(e.result.nodes.n1.status, "error");
    return true;
  });
});

test("video poll timeout raises after timeouts.video", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/generate-video", { json: { runId: "vid_7", cost: 0.2 } });
  srv.script("GET /api/video/status", { json: { status: "PENDING" } });

  const wf = await wfFromFixture("video-poll.json", srv);
  wf.client.timeouts.video = 60; // three ~10ms polls then give up
  await assert.rejects(wf.run({}), /video timed out/);
});

test("tts binary: payload params, mime pinned from format, x-cost header cost", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  const mp3Bytes = Buffer.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3]);
  srv.script("POST /api/v1/audio/speech", {
    headers: { "content-type": "application/octet-stream", "x-cost": "0.005", "x-remaining-balance": "3.2" },
    body: mp3Bytes,
  });

  const wf = await wfFromFixture("tts-binary.json", srv);
  const result = await wf.run({});

  assert.deepEqual(srv.requests[0].json, {
    model: "kokoro-82m",
    input: "hello world",
    voice: "af_bella",
    // speed 1 omitted (default), instructions empty omitted, response_format mp3 default omitted
  });
  const audio = result.get("Speech");
  assert.equal(audio.mime, "audio/mpeg"); // pinned from requested mp3 format over octet-stream
  assert.deepEqual([...(await audio.bytes())], [...mp3Bytes]);
  assert.equal(result.costUsd, 0.005); // header fallback
  assert.equal(result.remainingBalance, 3.2);
  assert.equal(result.costExact, true);
});

test("music async: JSON runId → tts/status poll with refund params; extraJson merged", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/audio/speech", {
    json: { runId: "aud_1", cost: 0.1, paymentSource: "balance", isApiRequest: true, remainingBalance: 2.5 },
  });
  srv.script("GET /api/tts/status", [
    { json: { status: "pending", queuePosition: 2 } },
    { json: { status: "completed", audioUrl: "https://cdn.example/track.mp3" } },
  ]);

  const wf = await wfFromFixture("music-poll.json", srv);
  const result = await wf.run({});

  assert.deepEqual(srv.requests[0].json, {
    model: "suno-v5",
    input: "lofi beat for studying",
    instrumental: true,
    duration: 30,
    seed: 11,
    style_weight: 0.6, // extraJson merged verbatim last
  });
  const poll = srv.of("GET /api/tts/status")[0];
  assert.deepEqual(poll.query, {
    runId: "aud_1",
    model: "suno-v5",
    cost: "0.1",
    paymentSource: "balance",
    isApiRequest: "true",
  });
  assert.equal(result.get("Music").url, "https://cdn.example/track.mp3");
  assert.equal(result.costUsd, 0.1);
});

test("music JSON direct url branch (no poll)", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/audio/speech", { json: { url: "https://cdn.example/song.mp3", cost: 0.08 } });

  const wf = await wfFromFixture("music-poll.json", srv);
  const result = await wf.run({});
  assert.equal(srv.of("GET /api/tts/status").length, 0);
  assert.equal(result.get("Music").url, "https://cdn.example/song.mp3");
});

test("music style reaches native prompt endpoints with wired lyrics intact", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/audio/speech", { json: { url: "https://cdn.example/song.mp3" } });
  for (const model of [
    "minimax/music-3",
    "mureka-ai/mureka-v9.5/generate-song",
    "mureka-ai/mureka-o2/generate-song",
    "provider/mureka-ai/mureka-v9/generate-song",
    "mureka-ai/mureka-v9.5/generate-bgm",
    "mureka-ai/mureka-v9.5/prompt-to-song",
    "other-lab/generate-bgm",
    "other-lab/prompt-to-song",
  ]) {
    const wf = Workflow.fromJSON({
      nodes: [
        { id: "style", type: "text", fields: { text: "75 BPM trip-hop, dusty breaks" } },
        { id: "lyrics", type: "text", fields: { text: "[Verse]\nThe lights go low" } },
        { id: "song", type: "music", fields: { model } },
      ],
      links: [
        { id: "s", from: { node: "style", port: "text" }, to: { node: "song", port: "prompt" } },
        { id: "l", from: { node: "lyrics", port: "text" }, to: { node: "song", port: "lyrics" } },
      ],
    }, mockOpts(srv));
    await wf.run({});
    assert.deepEqual(srv.of("POST /api/v1/audio/speech").at(-1).json, {
      model, prompt: "75 BPM trip-hop, dusty breaks", lyrics: "[Verse]\nThe lights go low",
    }, model);
  }
});

test("native music prompt keeps explicit overrides and falls back from blank ones", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/audio/speech", { json: { url: "https://cdn.example/song.mp3" } });
  for (const model of ["minimax/music-3", "mureka-ai/mureka-v9.5/generate-song"]) {
    for (const prompt of ["  noir piano  ", "   ", null]) {
      const wf = Workflow.fromJSON({ nodes: [{ id: "song", type: "music", fields: {
        model, prompt: "wired arrangement", lyrics: "[Verse]\nThe lights go low",
        extraJson: JSON.stringify({ prompt, input: "stale extra input" }),
      } }], links: [] }, mockOpts(srv));
      await wf.run({});
      assert.deepEqual(srv.of("POST /api/v1/audio/speech").at(-1).json, {
        model, prompt: prompt && prompt.trim() ? prompt : "wired arrangement",
        lyrics: "[Verse]\nThe lights go low",
      }, `${model}: ${JSON.stringify(prompt)}`);
    }
  }
});

test("unrelated music models retain their input contract", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/audio/speech", { json: { url: "https://cdn.example/song.mp3" } });
  for (const model of ["other-lab/generate-song", "minimax/music-3-cover", "Minimax-Music-2.6"]) {
    const wf = Workflow.fromJSON({ nodes: [{ id: "song", type: "music", fields: {
      model, prompt: "quiet piano", lyrics: "[Verse]\nThe lights go low",
    } }], links: [] }, mockOpts(srv));
    await wf.run({});
    assert.deepEqual(srv.of("POST /api/v1/audio/speech").at(-1).json, {
      model, input: "quiet piano", lyrics: "[Verse]\nThe lights go low",
    }, model);
  }
});

test("audio poll failure status raises 'audio failed'", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/audio/speech", { json: { runId: "aud_2", cost: 0.1 } });
  srv.script("GET /api/tts/status", { json: { status: "content_policy_violation", error: "lyrics rejected" } });

  const wf = await wfFromFixture("music-poll.json", srv);
  await assert.rejects(wf.run({}), /audio failed: lyrics rejected/);
});

test("remix: source audio param (data: inlined, https as-is) + lyrics/duration", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/audio/speech", { json: { url: "https://cdn.example/cover.mp3", cost: 0.12 } });

  const wf = Workflow.fromJSON({
    nodes: [
      { id: "n1", type: "aupload", fields: { audio: WAV_DATA_URL } },
      { id: "n2", type: "remix", fields: { model: "ace-step-cover", prompt: "make it jazz", lyrics: "la la", duration: "20" } },
    ],
    links: [{ id: "l1", from: { node: "n1", port: "audio" }, to: { node: "n2", port: "audio" } }],
  }, mockOpts(srv));
  await wf.run({});

  assert.deepEqual(srv.of("POST /api/v1/audio/speech")[0].json, {
    model: "ace-step-cover",
    input: "make it jazz",
    lyrics: "la la",
    duration: 20,
    audio: WAV_DATA_URL,
  });
});

test("Music feeds a hosted track straight into MiniMax Cover without advanced JSON", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  const source = "https://cdn.example/original.mp3?download=1";
  const cover = "https://cdn.example/cover.mp3";
  srv.script("POST /api/v1/audio/speech", ({ json }) =>
    json.model === "minimax/music-cover"
      ? json.audio_url === source && !("audio" in json)
        ? { json: { url: cover } }
        : { status: 400, body: "use audio_url for the source track" }
      : { json: { url: source } });

  const wf = Workflow.fromJSON({
    nodes: [
      { id: "song", type: "music", fields: { model: "minimax/music-3", prompt: "a quiet piano melody" } },
      { id: "cover", type: "remix", fields: { model: "minimax/music-cover", prompt: "make it jazz" } },
    ],
    links: [{ id: "l1", from: { node: "song", port: "audio" }, to: { node: "cover", port: "audio" } }],
  }, mockOpts(srv));
  const result = await wf.run({});
  const calls = srv.of("POST /api/v1/audio/speech");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].json, { model: "minimax/music-cover", input: "make it jazz", audio_url: source });
  assert.equal(result.get("cover").url, cover);
});

test("MiniMax Cover preserves manual sources and does not change other Remix or inline payloads", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/audio/speech", { json: { url: "https://cdn.example/cover.mp3" } });
  const wired = "https://cdn.example/wired.mp3";
  const manual = "https://cdn.example/manual.mp3";
  for (const [model, audio, extra, expected] of [
    ["minimax/music-cover", wired, { audio_url: manual, audio: "unused" }, { audio_url: manual }],
    ["minimax/music-cover", WAV_DATA_URL, { audio_url: manual }, { audio_url: manual }],
    ["minimax/music-cover", wired, { audio_url: "  " }, { audio_url: wired }],
    ["minimax/music-cover", WAV_DATA_URL, {}, null], // it takes only a link, also when no catalog says so
    ["ace-step-cover", wired, {}, { audio: wired }],
  ]) {
    const wf = Workflow.fromJSON({
      nodes: [
        { id: "source", type: "aupload", fields: { audio } },
        { id: "cover", type: "remix", fields: { model, prompt: "make it jazz", extraJson: JSON.stringify(extra) } },
      ],
      links: [{ id: "l1", from: { node: "source", port: "audio" }, to: { node: "cover", port: "audio" } }],
    }, mockOpts(srv));
    if (!expected) {
      const paid = srv.requests.length;
      await assert.rejects(wf.run({}), { code: "unsupported-model-input", message: /needs a hosted track/ });
      assert.equal(srv.requests.length, paid);
      continue;
    }
    await wf.run({});
    assert.deepEqual(srv.of("POST /api/v1/audio/speech").at(-1).json, { model, input: "make it jazz", ...expected });
  }
});

test("transcribe: multipart with field name 'file' + model + language; text parsed; metadata cost", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/audio/transcriptions", { json: { text: "hello there", metadata: { cost: 0.001 } } });

  const wf = await wfFromFixture("transcribe.json", srv);
  const result = await wf.run({});

  const req = srv.requests[0];
  assert.match(req.headers["content-type"], /^multipart\/form-data; boundary=/);
  assert.equal(req.headers.authorization, "Bearer test-key");
  assert.equal(req.headers["x-api-key"], "test-key");
  const body = req.raw.toString("latin1");
  assert.match(body, /name="file"; filename="audio\.wav"/); // the audio field MUST be "file"
  assert.match(body, /name="model"[\s\S]*?whisper-large-v3/);
  assert.match(body, /name="language"[\s\S]*?en/);
  assert.equal(result.get("Transcribe"), "hello there");
  assert.equal(result.costUsd, 0.001);
});
