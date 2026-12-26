import test from "node:test";
import assert from "node:assert/strict";
import { downloadMedia } from "../src/media.mjs";
import { checkedLink } from "../src/public-link.mjs";
import { Workflow } from "../src/index.mjs";

const FULL = "Use a full link that starts with https://.";
const OWN = "Only your own computer or network can open this link. Use a public one.";
const refusal = (link) => { try { checkedLink(link); return ""; } catch (e) { return `${e.code}: ${e.message}`; } };

test("a public link is spelled as a browser does", () => {
  for (const [link, sent = link] of [
    ["https://files.example/a.mp4?sig=a%2Fb&exp=1"], ["https://93.184.216.34/a.mp4"], ["https://172.32.0.1/a.mp4"],
    ["https://100.128.0.1/a.mp4"], ["https://[2606:4700::1111]/a.mp4"], ["https://localhost.example/a.mp4"],
    ["https://fc.example/a.mp4"], ["https://127.example/a.mp4"], [" HTTPS://Files.Example:443/a b.mp4\n", "https://files.example/a%20b.mp4"],
  ]) assert.equal(checkedLink(link), sent);
});

test("other links are refused, in any spelling", () => {
  for (const link of ["", null, "a.mp4", "files.example/a.mp4", "http://files.example/a.mp4", "ftp://files.example/a.mp4",
    "javascript:alert(1)", "data:audio/wav;base64,AAAA", "file:///etc/passwd", "https://", "https://1.2.3.256/a.mp4"]) {
    assert.equal(refusal(link), "invalid-input: " + FULL, String(link));
  }
  for (const host of ["localhost", "localhost:8787", "localhost.", "app.localhost", "127.0.0.1", "127.9.9.9", "2130706433", "0x7f.1",
    "0177.0.0.1", "0.0.0.0", "10.1.2.3", "10.1.2.3.", "172.16.0.1", "172.31.255.1", "192.168.1.20:9000", "169.254.169.254", "100.64.0.1",
    "100.127.0.1", "[::1]", "[::]", "[::ffff:192.168.1.1]", "[fc00::1]", "[fd00::1]", "[fe80::1]", "[febf::1]", "nas", "NAS.local",
    "nas.local.", "printer.lan", "db.internal", "pc.home", "box.corp", "router.home.arpa"]) {
    assert.equal(refusal(`https://${host}/a.mp4`), "invalid-input: " + OWN, host);
  }
});

/** A fetch that answers by address, and the addresses it was asked for. */
function server(answers) {
  const asked = [];
  const fetch = async (url, init) => {
    asked.push(url);
    assert.equal(init.redirect, "manual");
    const answer = answers[url] ?? answers["*"];
    return answer.to ? new Response(null, { status: 302, headers: { location: answer.to } }) : new Response(answer);
  };
  return { fetch, asked };
}

test("a download follows redirects, but not to the reader's own computer or network", async () => {
  const files = server({ "https://files.example/a": { to: "/b" }, "https://files.example/b": { to: "https://cdn.example/c" }, "https://cdn.example/c": "abc" });
  const { bytes } = await downloadMedia("https://files.example/a", { fetch: files.fetch });
  assert.equal(new TextDecoder().decode(bytes), "abc");

  for (const to of ["http://127.0.0.1:8787/secret", "http://169.254.169.254/latest", "https://nas.local/a", "//localhost/x"]) {
    const { fetch, asked } = server({ "https://files.example/a?sig=1": { to: "https://cdn.example/c" }, "https://cdn.example/c": { to } });
    await assert.rejects(downloadMedia("https://files.example/a?sig=1", { fetch }), (e) => {
      assert.equal(e.code, "download");
      assert.equal(e.url, "https://files.example/a?sig=1");
      assert.match(e.message, /files\.example leads to your own computer or network/);
      assert.doesNotMatch(e.message, /sig=1/);
      return true;
    });
    assert.deepEqual(asked, ["https://files.example/a?sig=1", "https://cdn.example/c"], "not followed, and not tried again");
  }
});

test("a download gives up on a server that keeps redirecting, or that does not say where to", async () => {
  const loop = server({ "*": { to: "https://files.example/again" } });
  await assert.rejects(downloadMedia("https://files.example/a", { fetch: loop.fetch }), { code: "download", message: /more than 20 times/ });
  assert.equal(loop.asked.length, 21);
  const broken = server({ "*": { to: "https://" } });
  await assert.rejects(downloadMedia("https://files.example/a", { fetch: broken.fetch }), { code: "download" });
});

test("a link to this computer that somebody typed into the file field still works", async () => {
  const fetch = async (url, init) => { assert.equal(init.redirect, undefined); return new Response("abc"); };
  assert.equal((await downloadMedia("http://127.0.0.1:8787/a", { fetch })).bytes.length, 3);
});

test("every step that opens a linked file itself goes through that check", async () => {
  const graph = (type, field, step, port, fields = {}) => ({
    nodes: [{ id: "in", type, fields: { [field]: "", url: "https://files.example/a" } }, { id: "s", type: step, fields }],
    links: [{ from: { node: "in", port: field }, to: { node: "s", port } }, ...(step === "composite" ? [{ from: { node: "in", port: field }, to: { node: "s", port: "image2" } }] : [])],
  });
  for (const g of [graph("upload", "image", "resize", "image", { width: 10 }), graph("upload", "image", "composite", "image"),
    graph("aupload", "audio", "trim", "audio"), graph("vupload", "video", "extractaudio", "video"), graph("vupload", "video", "vframes", "video")]) {
    const { fetch, asked } = server({ "https://files.example/a": { to: "https://192.168.1.20/a" } });
    await assert.rejects(Workflow.fromJSON(g, { apiKey: null, fetch, quiet: true }).run(), (e) => {
      assert.equal(e.code, "download", g.nodes[1].type);
      return true;
    });
    assert.ok(asked.every((url) => url === "https://files.example/a"));
  }
});
