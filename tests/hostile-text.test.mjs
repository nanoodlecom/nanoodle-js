// Words and file names that a graph, an answer or a computer may hold.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveResults } from "../bin/save.mjs";
import { endpointResolveTarget } from "../src/endpoint.mjs";
import { estimateGraphCost } from "../src/estimate.mjs";
import { h264Args } from "../src/ffmpeg.mjs";
import { gamePage, unpackGame } from "../src/game-kit.mjs";
import { Workflow, promptCap } from "../src/index.mjs";
import { fitImageJpeg } from "../src/image-ops.mjs";
import { b64ImageMime, sniffMime } from "../src/media.mjs";
import { jsonList } from "../src/shot-list.mjs";
import { depthShiftVideo, extractVideoFrames } from "../src/video-ops.mjs";
import { PNG_DATA_URL } from "./harness/mock-server.mjs";

const b64 = (text) => Buffer.from(text, "latin1").toString("base64");

test("an SVG is recognised behind comments, and comments alone take no time", () => {
  for (const text of ["<svg>", "\n<svg width='1'/>", "\xef\xbb\xbf<?xml version='1.0'?>\n<!-- a --> <!-- b -->\n<SVG >", "<!-- a --><svg/>",
    "<!DOCTYPE svg PUBLIC '-//W3C//DTD SVG 1.1//EN' 'http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd'>\n<!-- b --><svg/>", "<!doctype svg [<!ENTITY a '>'>]><svg/>"]) {
    assert.equal(b64ImageMime(b64(text)), "image/svg+xml", text);
    assert.equal(sniffMime(Buffer.from(text, "latin1")), "image/svg+xml", text);
  }
  for (const text of ["<svgx>", "<!-- <svg> ", "<!DOCTYPE html><html><svg>", "<!DOCTYPE svg", "<?xml", "<p><svg>", ""]) assert.equal(b64ImageMime(b64(text)), "image/png", text);
  const since = performance.now();
  assert.equal(b64ImageMime(b64("<!---->".repeat(800))), "image/png");
  assert.ok(performance.now() - since < 2000);
});

test("a game with many comments, or many open kits, holds nothing up", () => {
  const since = performance.now(), html = "<!---->".repeat(5000) + "<canvas>";
  assert.ok(gamePage(html).endsWith(html));
  const page = gamePage("", { art: { model: "data:,a", video: "data:,b" } }).split("(function")[0];
  for (const more of [page.slice(page.indexOf("<meta")).split("data:")[0], '<script id="nanoodle-3d">', '<script id="nanoodle-video">']) unpackGame(gamePage(more.repeat(30_000), { art: { model: "data:,a" } }).replaceAll("</script>", ""));
  assert.ok(performance.now() - since < 2000);
});

test("a list of shots is read at once, however many blanks a model writes", () => {
  for (const text of ["```json\n[1]\n```", "```[1]```", " \n```\u00a0[1]\u00a0``` "]) assert.deepEqual(jsonList(text), [1], text);
  const since = performance.now();
  for (const text of ["[1" + " ".repeat(200_000) + "x", "```" + "\n".repeat(200_000) + "x"]) assert.equal(jsonList(text), null);
  assert.ok(performance.now() - since < 2000);
});

test("a mode called like something every object has costs what an unknown mode costs", () => {
  const catalog = { video: [{ id: "m", supported_parameters: { parameters: { mode: { type: "select", options: [{ value: "a" }, { value: "b" }] } } }, pricing: { per_second: 0.1, modes: { a: { per_second: 0.2 } } } }] };
  const price = (mode) => estimateGraphCost({ nodes: [{ id: "n", type: "vedit", fields: { model: "m", prompt: "p", duration: "5", modelOpts: { mode } } }], links: [] }, catalog).items[0].usd;
  assert.equal(price("constructor"), price("b"));
  assert.ok(price("b") > 0);
});

test("an endpoint route keeps its meaning, and a long one loads at once", () => {
  const target = (url, mode) => endpointResolveTarget({ fields: { url, mode } });
  assert.deepEqual(target("image: https://a.example/x (the default)"), { url: "https://a.example/x", mode: "image" });
  assert.equal(target("https://a.example/x.,;").url, "https://a.example/x");
  assert.equal(endpointResolveTarget({ fields: { url: "http://localhost:1/a" } }, { url: "/post (a) (b (c)" }).url, "/post (a) (b (c)");
  assert.equal(endpointResolveTarget({ fields: { url: "http://localhost:1/a" } }, { url: "/post  (b (c)  " }).url, "http://localhost:1/post");
  const since = performance.now();
  for (const fill of [" ", ".", " (", ")"]) {
    Workflow.fromJSON({ nodes: [{ id: "e", type: "endpoint", fields: { url: "http://a/" + fill.repeat(100_000) + "b", mode: "chat" } }] }, { apiKey: "k", quiet: true });
  }
  assert.ok(performance.now() - since < 5000);
});

test("a model called like something every object has is just an unknown model", async () => {
  const link = { id: "1", from: { node: "u", port: "image" }, to: { node: "n", port: "image" } };
  for (const model of ["constructor", "toString", "__proto__"]) {
    assert.equal(promptCap({ type: "image", fields: { model } }), null);
    for (const type of ["edit", "image", "tvideo"]) {
      const sent = [];
      const fetch = async (u, init) => { if (init.body) sent.push(JSON.parse(init.body)); return new Response("{}", { status: 400 }); };
      const wf = Workflow.fromJSON({
        nodes: [{ id: "u", type: "upload", fields: { image: PNG_DATA_URL } }, { id: "n", type, fields: { model, prompt: "a cat" } }],
        links: type === "edit" ? [link] : [],
      }, { apiKey: "k", quiet: true, fetch });
      await assert.rejects(wf.run(), { code: "http" });
      assert.equal(sent[0].prompt, "a cat");
      assert.ok(!("aspect_ratio" in sent[0]));
    }
  }
});

test("a cycle is told apart from the warnings that hosts read as reasons of their own", () => {
  const ends = (a, b) => ({ id: a + b, from: { node: a, port: "text" }, to: { node: b, port: "a" } });
  const wf = Workflow.fromJSON({ nodes: ["x", "y"].map((id) => ({ id, type: "join", fields: {} })), links: [ends("x", "y"), ends("y", "x")] }, { apiKey: "k", quiet: true });
  assert.deepEqual(wf.warnings, []);
  assert.deepEqual(wf.loadWarnings.map((w) => w.code), ["cycle"]);
});

test("a wire into onError is named as nanoodle-mcp looks for it", () => {
  const wf = Workflow.fromJSON({
    nodes: [{ id: "s", type: "text", fields: {} }, { id: "d", type: "join", fields: {} }],
    links: [{ id: "1", from: { node: "s", port: "text" }, to: { node: "d", port: "onError" } }],
  }, { apiKey: "k", quiet: true });
  assert.match(wf.warnings[0], /→ d\.onError uses unsupported/);
});

test("long and reserved step names become file names that can be written", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nanoodle-names-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const names = ["x".repeat(300), "CON", "com1.a", "console"];
  const wf = Workflow.fromJSON({ nodes: names.map((name, i) => ({ id: "u" + i, type: "upload", name, fields: { image: PNG_DATA_URL } })) }, { apiKey: "k", quiet: true });
  const { errors, outputs } = await saveResults(wf, await wf.run(), [], { dir, say() {} });
  assert.deepEqual(errors, []);
  assert.equal(Object.keys(outputs).length, 4);
  assert.deepEqual((await readdir(dir)).sort(), ["_CON.png", "_com1.a.png", "console.png", "x".repeat(100) + ".png"].sort());
});

/** Work with a temporary folder whose name ffmpeg could take for a number. */
async function inPercentFolder(t, work) {
  const dir = await mkdtemp(join(tmpdir(), "nanoodle-percent-"));
  const before = process.env.TMPDIR;
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(process.env.TMPDIR = join(dir, "tmp%d"));
  try { return await work(); } finally { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before; }
}

test("a temporary folder may have a percent sign, and Depth Shift reports its frames in words", { skip: process.platform === "win32" }, async (t) => {
  await inPercentFolder(t, async () => {
    const said = [];
    const clip = await depthShiftVideo(PNG_DATA_URL, PNG_DATA_URL, { frames: 4, fps: 4 }, { onProgress: (m) => said.push(m) });
    assert.match(clip, /^data:video\/mp4/);
    assert.deepEqual(said, ["rendering frame 1/4…", "rendering frame 4/4…"]);
    assert.deepEqual(Object.keys(await extractVideoFrames(clip, { count: 2 })), ["frame1", "frame2"]);
    assert.match(await fitImageJpeg(PNG_DATA_URL, 8, 1e5), /^data:image\/jpeg/);
  });
});

test("an abort while ffmpeg is being looked for is not missed", { skip: process.platform === "win32" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nanoodle-slow-"));
  const path = process.env.PATH;
  t.after(async () => { process.env.PATH = path; await rm(dir, { recursive: true, force: true }); });
  await writeFile(join(dir, "ffmpeg"), "#!/bin/sh\nexec sleep 60\n", { mode: 0o755 });
  process.env.PATH = dir + ":" + path;
  const since = performance.now();
  // Land the abort at every point of the lookup in turn.
  for (let turns = 0; turns < 25; turns++) {
    const controller = new AbortController();
    const args = h264Args({}, { signal: controller.signal });
    (async () => { for (let i = 0; i < turns; i++) await new Promise(setImmediate); controller.abort(new Error("stop")); })();
    await assert.rejects(args, /stop/);
  }
  assert.ok(performance.now() - since < 18_000, "one missed abort waits for a 20 s try");
});

test("lists inside each other are read up to a depth that every executor can handle", async () => {
  const nested = (levels) => { let list = []; for (let i = 1; i < levels; i++) list = [list]; return list; };
  const graph = (fields) => ({ nodes: [{ id: "a", type: "music", fields: { model: "m", prompt: "p", ...fields } }], links: [] });
  for (const load of [(data) => Workflow.fromJSON(data), (data) => Workflow.fromJSON(JSON.stringify(data))]) {
    load(graph({ other: nested(508) })); // the graph, its steps, the step and its fields are four more
    assert.throws(() => load(graph({ other: nested(509) })), { code: "invalid-json" });
  }
  const deep = `{"a":${"[".repeat(1e5)}${"]".repeat(1e5)}}`;
  await assert.rejects(Workflow.fromJSON(graph({ extraJson: deep }), { apiKey: "k" }).run(), { code: "invalid-setting" });
  assert.equal(jsonList(`[${deep}]`), null);
  // An answer that is paid for: what can be read of it counts.
  const heard = async (answer) => (await Workflow.fromJSON({ nodes: [{ id: "a", type: "transcribe", fields: { model: "m", url: "https://a.example/a.mp3" } }], links: [] },
    { apiKey: "k", quiet: true, fetch: async () => new Response(answer, { headers: { "content-type": "application/json" } }) }).run()).nodes.a.out.text;
  assert.equal(await heard(`{"text":"Hi.","segments":[${deep}]}`), "Hi.");
  await assert.rejects(heard(`{"text":[${deep}]}`), { code: "empty-result" });
});
