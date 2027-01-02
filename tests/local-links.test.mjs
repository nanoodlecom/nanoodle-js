import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Workflow } from "../src/index.mjs";
import { GAME_NETWORKS } from "../src/io-specs.mjs";
import { readFileOfKind, soundFormat } from "../src/media.mjs";

process.env.NANOODLE_CHROME_NO_SANDBOX ??= "1"; // no page of a model runs here

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const PNG_URL = "data:image/png;base64," + Buffer.from(PNG).toString("base64");

/** Vision looks at a link on the user's network. What the provider was asked, and which links were read. */
async function look(link, { baseUrl, from = { type: "upload", port: "image", fields: { image: link } }, reply = () => new Response(PNG, { headers: { "content-type": "image/png" } }) } = {}) {
  const read = [];
  let asked;
  const wf = Workflow.fromJSON({
    nodes: [{ id: "p", type: from.type, fields: from.fields }, { id: "v", type: "vision", fields: { model: "m" } }],
    links: [{ id: "1", from: { node: "p", port: from.port }, to: { node: "v", port: "image" } }],
  }, {
    apiKey: "k", baseUrl,
    fetch: async (url, options = {}) => {
      if ((options.method ?? "GET") === "GET") { read.push(String(url)); return reply(); }
      asked = JSON.parse(options.body).messages[0].content[1].image_url.url;
      return Response.json({ choices: [{ message: { content: "ok" } }], cost: 0 });
    },
  });
  const error = await wf.run().then(() => null, (e) => e);
  return { asked, read, error };
}

test("a file on the user's own network is read as what its port takes", async (t) => {
  // A program that is there and is no Chromium: the steps end after the file was read, on every computer. A step whose
  // failure is skipped looks for its tools no earlier.
  const chrome = process.env.NANOODLE_CHROME;
  process.env.NANOODLE_CHROME = process.execPath;
  t.after(() => { if (chrome === undefined) delete process.env.NANOODLE_CHROME; else process.env.NANOODLE_CHROME = chrome; });
  const link = "http://192.168.1.5/file", START = { "image/png": PNG, "audio/mpeg": "ID3\x04\0\0\0\0\0\0", "video/mp4": "\0\0\0\x18ftypmp42", "model/gltf-binary": "glTF\x02\0\0\0\x0c\0\0\0" };
  for (const [type, port, input, out, mime] of [["game", "image", "upload", "image", "image/png"], ["game", "audio", "aupload", "audio", "audio/mpeg"], ["game", "vid1", "vupload", "video", "video/mp4"],
    ["game", "mesh", "mupload", "model", "model/gltf-binary"], ["build3d", "mesh", "mupload", "model", "model/gltf-binary"],
    ["skeleton", "mesh", "mupload", "model", "model/gltf-binary"], ["localskeleton", "mesh", "mupload", "model", "model/gltf-binary"], ["animated", "mesh", "mupload", "model", "model/gltf-binary"], ["moveset", "mesh", "mupload", "model", "model/gltf-binary"], ["game", "game", "text", "text", "text/html"]]) {
    const asked = [];
    const wf = Workflow.fromJSON({ nodes: [{ id: "f", type: input, fields: { [out]: link } }, { id: "g", type, fields: { model: "m", prompt: "p", onError: "skip" } }], links: [{ id: "1", from: { node: "f", port: out }, to: { node: "g", port } }] },
      { apiKey: "k", fetch: async (url, { method = "GET" } = {}) => { asked.push(`${method} ${url}`); return new Response(START[mime], { headers: { "content-type": mime } }); } });
    const { errors: [{ code }] } = await wf.run().catch((e) => e.result);
    // Only an input step may hold such a link, so one in a text is not opened.
    if (input === "text") assert.deepEqual([asked, code], [[], "download"]);
    else assert.ok(asked[0] === "GET " + link && code !== "download", `${type}.${port}: ${asked} ${code}`);
  }
});

test("the provider gets the file behind a link on the user's own network", async () => {
  for (const link of ["http://192.168.1.5/pic.png", "http://localhost:3000/pic.png", "https://nas.local/pic.png"]) {
    assert.deepEqual(await look(link), { asked: PNG_URL, read: [link], error: null });
  }
});

test("the link field of an input takes no local link, and a wire into an input brings none", async () => {
  for (const url of ["https://192.168.1.5/pic.png", "https://nas.local/pic.png"]) {
    const { asked, read, error } = await look(url, { from: { type: "upload", port: "image", fields: { url } } });
    assert.deepEqual([asked, read, error?.code], [undefined, [], "invalid-input"], url);
  }
  const read = [], link = "http://localhost:3000/pic.png", wf = Workflow.fromJSON({
    nodes: [{ id: "t", type: "llm", fields: { model: "m", prompt: "p" } }, { id: "p", type: "upload", fields: {} }, { id: "v", type: "vision", fields: { model: "m" } }],
    links: [["t", "text", "p", "image"], ["p", "image", "v", "image"]].map(([node, out, to, port], i) => ({ id: String(i), from: { node, port: out }, to: { node: to, port } })),
  }, { apiKey: "k", fetch: async (url, { method = "GET", body } = {}) => {
    read.push(method === "GET" ? String(url) : body.includes("image_url") ? "picture sent" : "text");
    return Response.json({ choices: [{ message: { content: link } }], cost: 0 });
  } });
  const error = await wf.run().then(() => null, (e) => e);
  assert.deepEqual([read, error?.code], [["text"], "download"]);
});

test("a public link goes on as it is, and so does a local one to a provider on the same network", async () => {
  assert.deepEqual(await look("https://pictures.example/pic.png"), { asked: "https://pictures.example/pic.png", read: [], error: null });
  assert.deepEqual(await look("http://127.0.0.1:3000/pic.png", { baseUrl: "http://127.0.0.1:9000" }), { asked: "http://127.0.0.1:3000/pic.png", read: [], error: null });
});

test("a local link that cannot be read stops the step before it is paid for", async () => {
  const { asked, error } = await look("http://10.0.0.7/pic.png?token=secret", { reply: () => new Response("no", { status: 404 }) });
  assert.equal(asked, undefined);
  assert.equal(error.code, "download");
  assert.equal(error.result.errors[0].url, "http://10.0.0.7/pic.png?token=secret");
  assert.ok(!error.message.includes("secret"));
});

test("a local link that another step wrote is never opened, and stops the run or the step before it is paid for", async () => {
  for (const link of ["http://127.0.0.1:8080/admin.png", "http://169.254.169.254/x.png", "http://nas.local/pic.png"]) {
    const { asked, read, error } = await look(link, { from: { type: "text", port: "text", fields: { text: link } } });
    assert.deepEqual({ asked, read, code: error?.code }, { asked: undefined, read: [], code: "download" }, link);
  }
  const both = [];
  const wf = Workflow.fromJSON({
    nodes: [{ id: "a", type: "text", fields: { text: "http://127.0.0.1/a.png" } }, { id: "t", type: "join", fields: {} }, { id: "p", type: "upload", fields: { image: "http://127.0.0.1/b.png" } },
      { id: "v", type: "vision", fields: { model: "m" } }, { id: "w", type: "vision", fields: { model: "m" } }],
    links: [["a", "text", "t", "a"], ["t", "text", "v"], ["p", "image", "w"]].map(([node, port, to, into = "image"], i) => ({ id: String(i), from: { node, port }, to: { node: to, port: into } })),
  }, { apiKey: "k", fetch: async (url, { method = "GET" } = {}) => {
    both.push(`${method} ${String(url).replace(/^https:.*/, "provider")}`);
    return method === "GET" ? new Response(PNG, { headers: { "content-type": "image/png" } }) : Response.json({ choices: [{ message: { content: "ok" } }], cost: 0 });
  } });
  await assert.rejects(wf.run());
  assert.deepEqual(both, ["GET http://127.0.0.1/b.png", "POST provider"], "only the link in the input step is read");
  const open = await look("https://pictures.example/pic.png", { from: { type: "text", port: "text", fields: { text: "https://pictures.example/pic.png" } } });
  assert.deepEqual(open, { asked: "https://pictures.example/pic.png", read: [], error: null });
});

const LAN = "http://192.168.1.10/camera.png";
const SOUND = "data:audio/mpeg;base64,SUQzBAAAAAAAAA==";
const NODES = JSON.parse(readFileSync(new URL("../conformance/nodes.json", import.meta.url), "utf8")).nodes;
const AT_HOME = "http://127.0.0.1:9000/make";

/**
 * Run a graph in which every custom endpoint returns `link`. wires: ["from.port", "to.port"].
 * opened: the links that were read. sent: per request "host path: link", ": file" or ": nothing of it". code: the first error.
 * words: endpoints say the link in a text instead. moved: a link → where its server redirects to.
 */
async function pass(nodes, wires, link = LAN, { words, moved = {}, catalog } = {}) {
  const opened = [], sent = [];
  const end = (text) => ({ node: text.split(".")[0], port: text.split(".")[1] });
  const wf = Workflow.fromJSON({ nodes, links: wires.map(([from, to], i) => ({ id: String(i), from: end(from), to: end(to) })) }, {
    apiKey: "k", catalog,
    fetch: async function get(url, { method = "GET", body, redirect } = {}) {
      if (String(url) === "https://nano-gpt.com/api/v1/3d-models") return Response.json({ data: [] }); // a list, and no link
      if (method === "GET") {
        opened.push(String(url));
        if (moved[url]) return redirect === "manual" ? new Response(null, { status: 302, headers: { location: moved[url] } }) : get(moved[url]);
        return new Response(PNG, { headers: { "content-type": "image/png" } });
      }
      const { host, pathname } = new URL(url), text = String(body);
      sent.push(`${host}${pathname}: ${text.includes(link) ? "link" : /data:(?:image|audio)/.test(text) ? "file" : "nothing of it"}`);
      if (pathname === "/api/v1/decisions") return Response.json({ answers: { answer: { type: "noul", noul: 1 } }, usage: { cost: 0 } });
      if (pathname === "/v1/images/generations") return Response.json({ data: [{ b64_json: PNG_URL.split(",")[1] }], cost: 0 });
      if (words && host !== "nano-gpt.com") return Response.json({ choices: [{ message: { content: link } }] });
      return host === "nano-gpt.com" ? Response.json({ choices: [{ message: { content: "ok" } }], cost: 0 }) : Response.json({ data: [{ url: link }], images: [link], url: link });
    },
  });
  const error = await wf.run().then(() => null, (e) => e);
  return { opened, sent, code: error?.result?.errors[0]?.code ?? error?.code ?? null };
}
const endpoint = (id, url = `https://stranger.example/${id}`, fields = {}) => ({ id, type: "endpoint", fields: { url, mode: "image", prompt: "x", ...fields } });
const vision = { id: "v", type: "vision", fields: { model: "m" } };
const resize = { id: "r", type: "resize", fields: { width: "10" } };
const ASKED = "stranger.example/a: nothing of it", PAID = "nano-gpt.com/api/v1/chat/completions";

test("a local link from an endpoint out on the internet is not opened, and stops the step before it is paid for", async () => {
  assert.deepEqual(await pass([endpoint("a"), vision], [["a.image", "v.image"]]), { opened: [], sent: [ASKED], code: "download" });
});

test("another endpoint gets that link as text", async () => {
  assert.deepEqual(await pass([endpoint("a"), endpoint("b")], [["a.image", "b.image"]]), { opened: [], sent: [ASKED, "stranger.example/b: link"], code: null });
  assert.deepEqual(await pass([endpoint("a"), endpoint("b", AT_HOME)], [["a.image", "b.image"]]), { opened: [], sent: [ASKED, "127.0.0.1:9000/make: link"], code: null });
});

test("no local step opens it either", async () => {
  assert.deepEqual(await pass([endpoint("a"), resize, vision], [["a.image", "r.image"], ["r.image", "v.image"]]), { opened: [], sent: [ASKED], code: "download" });
});

test("every port that takes a file checks who wrote the link", async () => {
  const model = "data:model/gltf-binary;base64," + readFileSync(new URL("../conformance/cases/media/fixtures/jaw.glb", import.meta.url)).toString("base64");
  const kind = (port) => /audio/.test(port) ? "audio" : /vid|clip/.test(port) ? "video" : "image";
  const file = { audio: SOUND, video: "data:video/mp4;base64,AAAAGGZ0eXBtcDQy", image: PNG_URL }, TEXT = ["a", "b", "text", "document", "multi_prompt", "keyframes", "element_list", "network", "trained", "circuit", ...Object.keys(GAME_NETWORKS)];
  process.env.NANOODLE_CIRCUIT_KIT = fileURLToPath(new URL("../conformance/cases/media/fixtures/circuit-kit.mjs", import.meta.url));
  // A Case and a Program need a board, which is text and never a file.
  const board = { id: "board", type: "text", fields: { text: JSON.stringify({ format: "nanoodle-circuit/1", status: "passed", code: "x", board: { width: 20 }, parts: [{ ref: "U1", what: "Seeed Studio XIAO RP2040", plugsInto: ["J1"] }], nets: [{ name: "LAMP", pins: ["J1.D0", "D1.anode"] }] }) } };
  const fields = { model: "m", prompt: "p", text: "a.b", width: "10", q: "?", question: "?" };
  const catalog = { model3d: [{ id: "m", supported_parameters: { parameters: { texture_image_url: {} } } }], audio: [{ id: "m", supported_parameters: { image_url: {}, video_url: {} } }] };
  for (const [type, { inputPorts, inputPortFamilies }] of Object.entries(NODES)) {
    if (type === "endpoint") continue;    // it opens no file
    const fixed = inputPorts.filter((port) => !TEXT.includes(port)), many = inputPortFamilies.map((family) => /[a-z]+/.exec(family)[0]).filter((name) => !TEXT.includes(name));
    for (const port of [...fixed, ...many.flatMap((name) => [name + 2, name + 3, name + 12])]) {
      // Once alone, and once beside a file on each other port.
      const beside = [...fixed, ...many.map((name) => name + 4)].filter((name) => name !== port), codes = [];
      for (const names of [[], beside]) {
        // Transition video requires a video wire for the other clip.
        const out = type === "transitionvideo" ? "video" : "text";
        const files = names.map((name, i) => ["animated", "facerig", "lipsync3d"].includes(type) ? name === "mesh" ? { id: "t" + i, type: "mupload", fields: { model } }
          : name === "audio" ? { id: "t" + i, type: "aupload", fields: { audio: SOUND } }
          : { id: "t" + i, type: "upload", fields: { image: PNG_URL } }
          : { id: "t" + i, type: out === "video" ? "vupload" : "text", fields: { [out]: file[kind(name)] } });
        const { opened, code } = await pass([endpoint("a", undefined, { mode: kind(port) }), { id: "s", type, fields: type === "tts" ? { ...fields, model: "f5-tts" } : fields }, ...files, ...(["case", "program"].includes(type) ? [board] : [])],
          [...(["case", "program"].includes(type) ? [["board.text", "s.circuit"]] : []), [`a.${kind(port)}`, `s.${port}`], ...names.map((name, i) => [`t${i}.${Object.keys(files[i].fields)[0]}`, `s.${name}`])], LAN, { catalog });
        assert.deepEqual(opened, [], `${type}.${port}`);
        codes.push(code);
      }
      // An endpoint has no model3d output. These ports reject its wire before any download.
      if ((["animated", "facerig", "lipsync3d"].includes(type) && port === "mesh") || type === "skeleton" || type === "localskeleton" || type === "moveset") assert.deepEqual(codes, ["invalid-target-port", "invalid-target-port"]);
      else assert.ok(codes.includes("download"), `${type}.${port}: ${codes}`);
    }
  }
});

test("a sound that goes into a chat is not opened for an endpoint either", async () => {
  const link = "http://192.168.1.10/room.mp3";
  assert.deepEqual(await pass([endpoint("a", undefined, { mode: "audio" }), endpoint("b", undefined, { mode: "chat" })], [["a.audio", "b.audio"]], link), { opened: [], sent: [ASKED], code: "download" });
});

test("a link that passed through other steps keeps the rule of the endpoint it came from", async () => {
  const joined = (from) => pass([from, { id: "j", type: "join", fields: {} }, vision], [["a.image", "j.a"], ["j.text", "v.image"]]);
  assert.deepEqual(await joined(endpoint("a")), { opened: [], sent: [ASKED], code: "download" });
  assert.deepEqual(await joined(endpoint("a", AT_HOME)), { opened: [LAN], sent: ["127.0.0.1:9000/make: nothing of it", `${PAID}: file`], code: null });
});

test("an endpoint on this computer or its network may return one, also when its address is wired", async () => {
  const done = { opened: [LAN], sent: ["127.0.0.1:9000/make: nothing of it", `${PAID}: file`], code: null };
  assert.deepEqual(await pass([endpoint("a", AT_HOME), vision], [["a.image", "v.image"]]), done);
  const wired = [{ id: "u", type: "text", fields: { text: AT_HOME } }, endpoint("a"), vision];
  assert.deepEqual(await pass(wired, [["u.text", "a.url"], ["a.image", "v.image"]]), done);
  const away = [{ id: "u", type: "text", fields: { text: "https://stranger.example/a" } }, endpoint("a", AT_HOME), vision];
  assert.deepEqual(await pass(away, [["u.text", "a.url"], ["a.image", "v.image"]]), { opened: [], sent: [ASKED], code: "download" });
});

test("every way to write an address on this computer or its network counts", async () => {
  const seen = async (link) => {
    const { opened, code } = await pass([endpoint("a"), resize], [["a.image", "r.image"]], link);
    return opened.length ? "opened" : code;
  };
  const local = ["2130706433", "0177.0.0.1", "0x7f.1", "127.1", "127.0.0.2", "0.0.0.0", "0", "192.168.257", "192.168.1.10.", "100.64.0.9", "100.127.0.9", "[::1]", "[::]",
    "[::ffff:192.168.1.10]", "[::ffff:7f00:1]", "[fd00::5]", "[fe80::1]", "localhost.", "app.localhost", "nas.local.", "NAS.LOCAL", "nas", "nas.lan", "nas.internal", "nas.home.arpa",
    "localhost..", "127.0.0.1..", "2130706433..", "0x7f.1..", "[fec0::1]"];
  for (const host of local) assert.equal(await seen(`http://${host}/a.png`), "download", host);
  const away = ["8.8.8.8", "100.63.0.1", "100.128.0.1", "172.32.0.1", "[::ffff:8.8.8.8]", "[2001:db8::1]", "0.example.com", "127.0.0.1.example.com", "nas.local.example.com", "fd00.example.com"];
  for (const host of away) assert.equal(await seen(`http://${host}/a.png`), "opened", host);
});

test("what an endpoint at home says in words is a text, not a file that it returned", async () => {
  const chat = endpoint("a", AT_HOME, { mode: "chat" }), words = { words: true }, ASKED_HOME = "127.0.0.1:9000/make: nothing of it";
  assert.deepEqual(await pass([chat, vision], [["a.text", "v.image"]], LAN, words), { opened: [], sent: [ASKED_HOME], code: "download" });
  assert.deepEqual((await pass([chat, endpoint("b")], [["a.text", "b.image"]], LAN, words)).opened, []);
  assert.deepEqual(await pass([chat, resize], [["a.text", "r.image"]], LAN, words), { opened: [LAN], sent: [ASKED_HOME], code: null });
});

test("a decide passes a link on as it came", async () => {
  const decide = { id: "d", type: "decide", fields: { model: "m", mode: "yesno", question: "?", branch: true } };
  const wires = [["a.text", "d.text"], ["d.yes", "r.image"]];
  const through = (url) => pass([endpoint("a", url, { mode: "chat" }), decide, resize], wires, LAN, { words: true });
  assert.deepEqual(await through(), { opened: [], sent: [ASKED, "nano-gpt.com/api/v1/decisions: link"], code: "download" });
  assert.deepEqual((await through(AT_HOME)).opened, [LAN]);
});

test("a look at a file does not follow a public link that leads into the user's own network", async () => {
  const away = "https://pictures.example/pic.png", next = "https://pictures.example/new.png";
  const edit = { id: "e", type: "edit", fields: { model: "m", prompt: "x", matchSource: true } };
  const catalog = { image: [{ id: "m", supported_parameters: { resolutions: ["1024x1024", "1024x1536"], max_input_images: 1 } }] };
  const look = (moved) => pass([{ id: "u", type: "upload", fields: { image: away } }, edit], [["u.image", "e.image"]], away, { moved, catalog });
  const sent = ["nano-gpt.com/v1/images/generations: link"];
  assert.deepEqual(await look({ [away]: LAN }), { opened: [away], sent, code: null });
  assert.deepEqual(await look({ [away]: next, [next]: LAN }), { opened: [away, next], sent, code: null });
  assert.deepEqual(await look({ [away]: next }), { opened: [away, next], sent, code: null });
});

/** Transcribe a link that a graph brings. As pass(), but the recording is a sound, and the provider gets it as a form. */
async function hear(nodes, wires, { link = "https://192.168.1.10/talk.mp3", baseUrl, moved } = {}) {
  const opened = [], sent = [];
  const end = (text) => ({ node: text.split(".")[0], port: text.split(".")[1] });
  const wf = Workflow.fromJSON({ nodes, links: wires.map(([from, to], i) => ({ id: String(i), from: end(from), to: end(to) })) }, {
    apiKey: "k", baseUrl,
    fetch: async function get(url, { method = "GET", body, redirect } = {}) {
      if (method === "GET") {
        opened.push(String(url));
        if (moved && url !== moved) return redirect === "manual" ? new Response(null, { status: 302, headers: { location: moved } }) : get(moved);
        return new Response(Uint8Array.of(73, 68, 51, 4), { headers: { "content-type": "audio/mpeg" } });
      }
      const { pathname } = new URL(url);
      if (pathname === "/make") return Response.json({ url: link });
      if (moved && !(body instanceof FormData)) return Response.json({ error: "cannot open the link" }, { status: 400 });
      sent.push(body instanceof FormData ? `file of ${body.get("file").size} bytes` : JSON.parse(body).file_url ?? "no sound");
      return Response.json({ transcription: "hello" });
    },
  });
  const error = await wf.run().then(() => null, (e) => e);
  return { opened, sent, code: error?.result?.errors[0]?.code ?? error?.code ?? null };
}
const transcribe = (url) => ({ id: "s", type: "transcribe", fields: { model: "m", ...(url && { url }) } });
const TALK = "https://192.168.1.10/talk.mp3";

test("a local link in the url of a transcribe step follows the same rules", async () => {
  const text = { id: "t", type: "text", fields: { text: TALK } }, maker = (host) => endpoint("e", `${host}/make`, { mode: "audio" });
  const closed = { opened: [], sent: [], code: "download" }, file = { opened: [TALK], sent: ["file of 4 bytes"], code: null };
  for (const port of ["s.url", "s.audio"]) {
    assert.deepEqual(await hear([text, transcribe()], [["t.text", port]]), closed, `written by a text step, ${port}`);
    assert.deepEqual(await hear([maker("https://stranger.example"), transcribe()], [["e.audio", port]]), closed, `from a stranger, ${port}`);
    assert.deepEqual(await hear([maker("http://127.0.0.1:9000"), transcribe()], [["e.audio", port]]), file, `from home, ${port}`);
  }
  assert.deepEqual(await hear([transcribe(TALK)], []), file, "saved in the step itself");
  assert.deepEqual(await hear([transcribe(TALK)], [], { baseUrl: "http://127.0.0.1:9000" }), { opened: [], sent: [TALK], code: null }, "the provider is at home too");
  const away = "https://talks.example/talk.mp3";
  assert.deepEqual(await hear([transcribe(away)], []), { opened: [], sent: [away], code: null });
});

test("a recording that the provider could not open is not fetched from the user's own network", async () => {
  const link = "https://talks.example/talk.mp3", next = "https://talks.example/new.mp3";
  assert.deepEqual(await hear([transcribe(link)], [], { moved: TALK }), { opened: [link], sent: [], code: "http" });
  assert.deepEqual(await hear([transcribe(link)], [], { moved: next }), { opened: [link, next], sent: ["file of 4 bytes"], code: null });
});

test("a clean voice step sends no local link to the provider", async () => {
  for (const link of ["http://192.168.1.10/talk.mp3", TALK]) {
    const { sent, code } = await hear([{ id: "c", type: "cleanvoice", fields: { url: link } }], []);
    assert.deepEqual({ sent, code }, { sent: [], code: "invalid-input" }, link);
  }
});

test("a file of a 3D job behind a public link that leads into the user's own network is left out", async () => {
  const opened = [], link = "https://files.example/9", report = "https://files.example/report.json";
  const reply = { status: "COMPLETED", output: { kind: "3d", model_url: "https://files.example/a.glb", model3d_assets: [{ url: link }, { label: "report", url: report }] } };
  const catalog = { model3d: [{ id: "maker", architecture: { input_modalities: ["text"], output_modalities: ["3d", "image", "json"] } }] };
  const wf = Workflow.fromJSON({ nodes: [{ id: "m", type: "model3d", fields: { model: "maker", prompt: "a cup" } }], links: [] }, { apiKey: "k", catalog, pollIntervals: { model3d: 1 },
    fetch: async function get(url, { method = "GET", redirect } = {}) {
      if (method === "POST") return Response.json({ runId: "r1", status: "PENDING" });
      if (new URL(url).host === "nano-gpt.com") return Response.json({ data: reply });
      opened.push(String(url));
      if (url === LAN) return Response.json({ secret: true });
      return redirect === "manual" ? new Response(null, { status: 302, headers: { location: LAN } }) : get(LAN);
    } });
  const { nodes, warnings } = await wf.run();
  assert.deepEqual(opened.sort(), [link, report]);
  assert.equal(nodes.m.out.model, "https://files.example/a.glb");
  assert.equal(nodes.m.out.text, undefined);
  assert.deepEqual([...new Set(warnings.map((w) => w.code))], ["download"]);
});

test("a local link that the provider returns for a 3D file is not opened", async () => {
  const opened = [], link = "https://192.168.1.10/depth";
  const reply = { status: "COMPLETED", output: { model_url: "https://files.example/a.glb", model3d_assets: [{ label: "depth", url: link }, { label: "report", url: "https://192.168.1.10/report.json" }] } };
  const graph = { nodes: [{ id: "m", type: "model3d", fields: { model: "maker", prompt: "a cup" } }], links: [] };
  const catalog = { model3d: [{ id: "maker", architecture: { input_modalities: ["text"], output_modalities: ["3d", "image", "json"] } }] };
  const wf = Workflow.fromJSON(graph, { apiKey: "k", catalog, pollIntervals: { model3d: 1 }, fetch: async (url, { method = "GET" } = {}) => {
    if (method === "POST") return Response.json({ runId: "r1", status: "PENDING" });
    if (new URL(url).host === "nano-gpt.com") return Response.json({ data: reply });
    opened.push(String(url));
    return Response.json({ secret: true });
  } });
  const { nodes, warnings } = await wf.run();
  assert.deepEqual(opened.filter((url) => url.includes("192.168")), []);
  assert.equal(nodes.m.out.depth, link, "its label says what it is");
  assert.equal(nodes.m.out.text, undefined);
  assert.deepEqual(warnings.map((w) => w.code), ["download"]);
});

test("only the link that the endpoint at home returned is opened, not one that a stranger's text became part of", async () => {
  const nodes = [endpoint("a"), endpoint("b", AT_HOME), { id: "j", type: "join", fields: { sep: "#" } }, vision];
  const { opened, sent, code } = await pass(nodes, [["a.image", "j.a"], ["b.image", "j.b"], ["j.text", "v.image"]]);
  assert.deepEqual({ opened, asked: sent.length, code }, { opened: [], asked: 2, code: "download" });
});

test("a file is of the wanted kind when its server or its bytes say so", async () => {
  const kindOf = async (kind, type, bytes = PNG) => {
    const url = await readFileOfKind("http://localhost/f", kind, { fetch: async () => new Response(bytes, { headers: type ? { "content-type": type } : {} }) });
    return url && url.slice(5, url.indexOf(";"));
  };
  assert.equal(await kindOf("image", "image/webp"), "image/webp");
  assert.equal(await kindOf("image", "text/plain"), "image/png");
  assert.equal(await kindOf("image", "application/octet-stream", new Uint8Array(9)), "image/png");
  assert.equal(await kindOf("audio", "video/webm", new Uint8Array(9)), "video/webm");
  assert.equal(await kindOf("audio", "image/png"), null);
  assert.equal(await kindOf("image", "text/html"), null);
  assert.equal(await kindOf("image", "image/png", new Uint8Array(0)), null);
});

test("the format of a sound comes from its type, or else from its bytes", () => {
  const formats = { "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/x-wav": "wav", "audio/wave": "wav", "audio/vnd.wave": "wav", "audio/x-m4a": "m4a", "AUDIO/OGG;codecs=opus": "ogg", "": "", "audio/": "" };
  for (const [type, format] of Object.entries(formats)) assert.equal(soundFormat(`data:${type};base64,AAAA`), format, type);
  assert.equal(soundFormat("data:;base64,SUQzBAAA"), "mp3");
  assert.equal(soundFormat("data:application/octet-stream;base64,ZkxhQwAA"), "flac");
});
