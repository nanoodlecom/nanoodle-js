/** A picture or a video for Music (src/music-files.mjs): what the shared cases cannot show, because their mock server has no https. */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { NanoClient, Workflow } from "../src/index.mjs";
import { decodePng, encodePngRgba } from "../src/image-ops.mjs";
import { turnedMask } from "../src/mask.mjs";
import { bytesToDataUrl, dataUrlBytes } from "../src/media.mjs";

const PIC = "https://files.example/p.png", CONTENT = "https://nano-gpt.com/api/images/content?id=7", CAMERA = "http://192.168.1.10/camera.png";
const PNG = await encodePngRgba(4, 4, new Uint8Array(64).fill(255));
const CATALOG = { audio: [{ id: "picture", supported_parameters: { image_url: {} } }, { id: "film", supported_parameters: { video_url: {} } }] };
const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
const link = (from, to) => { const [a, b] = [from, to].map((end) => { const [node, port] = end.split("."); return { node, port }; }); return { id: from + to, from: a, to: b }; };
const music = { id: "m", type: "music", fields: { model: "picture", prompt: "rain" } };

/** Run a graph. says: the answer of a chat model. gives: what the endpoint out on the internet returns. */
async function run(nodes, wires, { says = "ok", gives, pick = 1 } = {}) {
  const asked = [], songs = [];
  let turned = false;
  const wf = Workflow.fromJSON({ nodes, links: wires.map(([from, to]) => link(from, to)) }, {
    apiKey: "secret", catalog: CATALOG,
    fetch: async (url, { method = "GET", headers, body } = {}) => {
      const { host, pathname } = new URL(url), hasKey = JSON.stringify([...new Headers(headers)]).includes("secret");
      asked.push(`${method} ${host}${pathname}${hasKey ? " with the key" : ""}`);
      if (host === "stranger.example") return Response.json({ data: [{ url: gives }] });
      if (pathname === "/api/images/content") return new Response(null, { status: 302, headers: { location: PIC } });
      if (method === "GET") return new Response(pathname.endsWith(".mp3") ? "ID3\x04\0\0\0\0\0\0" : PNG, { headers: { "content-type": pathname.endsWith(".mp3") ? "audio/mpeg" : "image/png" } });
      if (pathname === "/api/v1/decisions") {
        const choice = "image_" + (turned ? 3 - pick : pick); // a pick asks again with the pictures in reverse
        turned = true;
        return Response.json({ answers: { answer: { type: "choice", choice, probabilities: { [choice]: 1 } } }, usage: { cost: 0 } });
      }
      if (pathname === "/api/v1/audio/speech") { songs.push(JSON.parse(body)); return Response.json({ url: "https://files.example/a.mp3", cost: 0 }); }
      return Response.json({ choices: [{ message: { content: says } }], cost: 0 });
    },
  });
  const error = await wf.run().then(() => null, (e) => e);
  return { asked, songs, code: error?.result?.errors[0]?.code ?? error?.code ?? null };
}

const up = (id, url) => ({ id, type: "upload", fields: { url } }), CHAT = "POST nano-gpt.com/api/v1/chat/completions with the key", SONG = "POST nano-gpt.com/api/v1/audio/speech with the key";
const endpoint = { id: "e", type: "endpoint", fields: { url: "https://stranger.example/x", mode: "image", prompt: "p" } }, writer = { id: "w", type: "llm", fields: { model: "c", prompt: "p" } };

test("a content link of the provider is asked for with the key, and only the link behind it goes on", async () => {
  const { asked, songs } = await run([up("u", CONTENT), music], [["u.image", "m.image"]]);
  assert.deepEqual(asked.slice(0, 2), ["GET nano-gpt.com/api/images/content with the key", SONG]);
  assert.deepEqual(songs, [{ model: "picture", input: "rain", image_url: PIC }]);
});

test("one that an endpoint out on the internet names goes on as it is, without the key", async () => {
  const { asked, songs } = await run([endpoint, music], [["e.image", "m.image"]], { gives: CONTENT });
  assert.deepEqual(asked.slice(0, 2), ["POST stranger.example/x", SONG]);
  assert.equal(songs[0].image_url, CONTENT);
});

test("a link to the user's own network is neither read nor sent, whoever wrote it", async () => {
  assert.deepEqual(await run([endpoint, music], [["e.image", "m.image"]], { gives: CAMERA }), { asked: ["POST stranger.example/x"], songs: [], code: "download" });
  assert.deepEqual(await run([writer, music], [["w.text", "m.image"]], { says: CAMERA }), { asked: [CHAT], songs: [], code: "download" });
  assert.deepEqual(await run([{ id: "t", type: "text", fields: { text: CAMERA } }, music], [["t.text", "m.image"]]), { asked: [], songs: [], code: "download" });
  const typed = await run([{ id: "u", type: "upload", fields: { image: CAMERA } }, music], [["u.image", "m.image"]]);
  assert.deepEqual(typed, { asked: [], songs: [], code: "invalid-input" });
});

test("a Decide hands on the link of the picture that it picked", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const drawn = { id: "f", type: "upload", fields: { image: bytesToDataUrl(PNG, "image/png") } }, decide = { id: "d", type: "decide", fields: { model: "j", mode: "pick" } };
  const wires = [["f.image", "d.img1"], ["u.image", "d.img2"], ["d.image", "m.image"]];
  assert.equal((await run([drawn, up("u", PIC), decide, music], wires, { pick: 2 })).songs[0].image_url, PIC);
  const file = await run([drawn, up("u", PIC), decide, music], wires, { pick: 1 });
  assert.deepEqual([file.songs, file.code], [[], "invalid-input"], "a file is refused when it is known");
});

test("a client that a program calls itself gets the names of the model too, and turns no mask round", async () => {
  const sent = [], mask = bytesToDataUrl(PNG, "image/png");
  const client = new NanoClient({ apiKey: "secret", fetch: async (url, { body }) => { sent.push(JSON.parse(body)); return Response.json({ data: [{ url: PIC }] }); } });
  await client.image({ prompt: "hat", model: "ideogram/v4.6", size: "square", imageDataUrl: PIC, maskDataUrl: mask, extra: { background: "opaque", aspect_ratio: "16:9", quality: "low" } });
  await client.image({ prompt: "hat", model: "ideogram/v4.6", size: "square", imageDataUrl: PIC, extra: { background: "opaque" } });
  const same = { model: "ideogram/v4.6", n: 1, response_format: "b64_json", prompt: "hat", imageDataUrl: PIC };
  assert.deepEqual(sent, [{ ...same, size: "auto", quality: "low", mask_url: mask }, { ...same, size: "square", background: "opaque" }]);
});

test("a mask turned round keeps its size", async () => {
  const rgba = Uint8Array.from([0, 0, 0, 255, 255, 255, 255, 255, 200, 100, 0, 255]);
  const { w, h, rgba: out } = await decodePng(dataUrlBytes(await turnedMask(bytesToDataUrl(await encodePngRgba(3, 1, rgba), "image/png"))).bytes);
  assert.deepEqual([w, h, ...out], [3, 1, 255, 255, 255, 255, 0, 0, 0, 255, 55, 155, 255, 255]);
});
