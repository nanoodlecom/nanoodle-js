import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NanoodleError, decodeShareUrl, decodeShareFragment, shareFragmentOf } from "../src/index.mjs";
import * as browser from "../src/browser.mjs";

// Audit 2026-12-14, intake-1 and intake-5: share links a paid server reads
// for an anonymous caller. The server must be able to (1) tell, with the
// engine's own rule, whether a link would be resolved over the network,
// (2) forbid resolving short links outright, and (3) decode without the
// best-effort salvage, whose cost used to grow with the square of the link.

const SHARE_DIR = fileURLToPath(new URL("./fixtures/share/", import.meta.url));
const goldens = readdirSync(SHARE_DIR).filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(SHARE_DIR + f, "utf8")));
const starter = goldens.find((x) => x.name === "g-starter");
const b64u = (buf) => Buffer.from(buf).toString("base64url");
// Same corruption as share-decode.test.mjs: a char inside the gzip CRC32/ISIZE trailer.
const corruptTrailer = (url) => {
  const i = url.length - 6;
  return url.slice(0, i) + (url[i] === "A" ? "B" : "A") + url.slice(i + 1);
};

const countingFetch = () => {
  const calls = [];
  const f = async (url) => { calls.push(String(url)); return { status: 200, headers: { get: () => null } }; };
  return { f, calls };
};

/* ---- intake-1: one fragment rule, and a switch that never fetches ---- */

test("shareFragmentOf: the first '#' must start the share fragment", () => {
  const frag = starter.url.slice(starter.url.indexOf("#"));
  assert.equal(shareFragmentOf(starter.url), frag);
  assert.equal(shareFragmentOf(frag), frag);                // bare "#g=…"
  assert.equal(shareFragmentOf(frag.slice(1)), frag.slice(1)); // bare "g=…"
  assert.equal(shareFragmentOf("  " + starter.url + "  "), frag);
  // The audit's bypasses: a share-looking fragment that is not the first one.
  assert.equal(shareFragmentOf("http://10.0.0.5/admin##g="), null);
  assert.equal(shareFragmentOf("http://127.0.0.1:41021/x#y#g=AAAA"), null);
  assert.equal(shareFragmentOf("http://169.254.169.254/latest/meta-data/##g="), null);
  assert.equal(shareFragmentOf("http://example.com/a?b=#c#j=e30"), null);
  assert.equal(shareFragmentOf("https://da.gd/abc"), null);
  assert.equal(shareFragmentOf("https://nanoodle.com/"), null);
  assert.equal(shareFragmentOf("not a link"), null);
  assert.equal(shareFragmentOf(""), null);
  assert.equal(shareFragmentOf(null), null);
  assert.equal(shareFragmentOf(undefined), null);
  // The browser build exports the same predicate.
  assert.equal(browser.shareFragmentOf, shareFragmentOf);
});

test("decodeShareUrl agrees with shareFragmentOf: a null fragment is exactly when it would fetch", async () => {
  const urls = [
    starter.url,
    "http://10.0.0.5/admin##g=",
    "http://127.0.0.1:41021/x#y#g=AAAA",
    "https://da.gd/abc",
    "HTTPS://EXAMPLE.COM/#x=1",
    "https://example.com/#ga=abc",
  ];
  for (const url of urls) {
    const { f, calls } = countingFetch();
    try { await decodeShareUrl(url, { fetch: f }); } catch { /* only whether it fetched matters here */ }
    assert.equal(calls.length > 0, shareFragmentOf(url) === null, url);
  }
});

test("followShortLinks:false refuses a short link before any request", async () => {
  for (const url of ["https://da.gd/abc", "http://10.0.0.5/admin##g=", "http://127.0.0.1:1/x#y#g=AAAA", "http://[::1]:8080/"]) {
    const { f, calls } = countingFetch();
    await assert.rejects(() => decodeShareUrl(url, { fetch: f, followShortLinks: false }), (e) => {
      assert.ok(e instanceof NanoodleError);
      assert.equal(e.code, "short-link");
      assert.doesNotMatch(e.message, /answered|could not resolve/);
      return true;
    });
    assert.equal(calls.length, 0, url);
  }
  // A direct link still decodes, offline.
  const { f, calls } = countingFetch();
  const r = await decodeShareUrl(starter.url, { fetch: f, followShortLinks: false });
  assert.deepEqual(r.graph, starter.graph);
  assert.equal(calls.length, 0);
});

test("default behaviour is unchanged: short links are still followed when allowed", async () => {
  const frag = starter.url.slice(starter.url.indexOf("#"));
  const f = async (url) => url === "https://da.gd/abc"
    ? { status: 302, headers: { get: (k) => (k === "location" ? "https://nanoodle.com/" + frag : null) } }
    : { status: 404, headers: { get: () => null } };
  const r = await decodeShareUrl("https://da.gd/abc", { fetch: f });
  assert.deepEqual(r.graph, starter.graph);
});

/* ---- intake-5: strict decoding, and salvage that stays linear ---- */

const quadraticPayload = (reps) => '"nodes":['.repeat(reps);

test("salvage:false refuses a damaged link instead of salvaging it", async () => {
  // Damage in a cosmetic key: the default salvages it, strict mode refuses.
  const json = JSON.stringify({ ...starter.graph, view: { panX: 1 } }).replace('"view":{', '"view"{');
  assert.equal((await decodeShareFragment("#j=" + b64u(json))).recovered, true);
  await assert.rejects(() => decodeShareFragment("#j=" + b64u(json), { salvage: false }), NanoodleError);
  await assert.rejects(() => decodeShareUrl("https://nanoodle.com/#j=" + b64u(json), { salvage: false }), /not valid JSON/);
  // A corrupted gzip trailer: strict mode does not inflate laxly.
  const corrupt = corruptTrailer(starter.url);
  assert.equal((await decodeShareUrl(corrupt)).recovered, true);
  await assert.rejects(() => decodeShareUrl(corrupt, { salvage: false }), NanoodleError);
  // #a= takes the option too.
  const app = goldens.find((x) => x.name.startsWith("a-") && !x.url.includes("#a=u"));
  const bad = corruptTrailer(app.url);
  assert.equal((await decodeShareUrl(bad)).recovered, true);
  await assert.rejects(() => decodeShareUrl(bad, { salvage: false }), NanoodleError);
  // Pristine links decode the same either way.
  for (const gl of goldens) assert.deepEqual((await decodeShareUrl(gl.url, { salvage: false })).graph, gl.graph);
});

test("salvage:false never runs the salvage scan, even on the audit's 602-character link", async () => {
  const url = "https://nanoodle.com/#g=" + b64u(gzipSync(quadraticPayload(22000)));
  const t0 = performance.now();
  await assert.rejects(() => decodeShareUrl(url, { salvage: false }), NanoodleError);
  assert.ok(performance.now() - t0 < 500);
});

// A decode bomb: '"nodes":[' repeated.
// Each occurrence used to re-scan to the end of the text, so 198 kB took
// 8-13 s. The work is now bounded by a small multiple of the text length.
test("salvage of an unbalanced, repeated key is linear, not quadratic", async () => {
  const time = async (reps) => {
    const frag = "#g=" + b64u(gzipSync(quadraticPayload(reps)));
    const t0 = performance.now();
    await assert.rejects(() => decodeShareFragment(frag), NanoodleError);
    return performance.now() - t0;
  };
  await time(1000); // warm up
  const small = await time(22000);   // 198 kB, the 602-character link
  assert.ok(small < 1000, `22000 repetitions took ${small.toFixed(0)} ms`);
  const big = await time(200000);    // 1.8 MB: quadratic would be ~80x slower than 22000
  assert.ok(big < 3000, `200000 repetitions took ${big.toFixed(0)} ms`);
});

test("salvage stays bounded for the other shapes a hostile link could take", async () => {
  const shapes = {
    // Balanced at every level, so every occurrence parses its whole tail and fails late.
    nestedObjects: '{"x":'.repeat(1) + '{"nodes":'.repeat(30000) + "1" + "}".repeat(30000) + "x",
    // Brackets inside strings flip the scanner's string state on every occurrence.
    quoted: '"'.repeat(1) + '"nodes":["'.repeat(30000),
    // Whitespace runs between key and value.
    spaced: ('"nodes"' + " ".repeat(50) + ":[").repeat(20000),
    // #a= salvage reads "graph" before "nodes" and "links".
    app: '"graph":{'.repeat(30000),
  };
  for (const [name, text] of Object.entries(shapes)) {
    for (const frag of ["#j=" + b64u(text), "#a=u" + b64u(text), "#g=" + b64u(gzipSync(text))]) {
      const t0 = performance.now();
      try { await decodeShareFragment(frag); } catch (e) { assert.ok(e instanceof NanoodleError, `${name}: ${e}`); }
      const ms = performance.now() - t0;
      assert.ok(ms < 1500, `${name} ${frag.slice(0, 4)}: ${ms.toFixed(0)} ms`);
    }
  }
});

test("bounded salvage still recovers the damaged links it recovered before", async () => {
  // Several damaged "nodes" occurrences before the intact one.
  const nodes = starter.graph.nodes, links = starter.graph.links;
  const text = '{"note":"nodes": [1,{"nodes":[ broken, "v":1,"nodes":' + JSON.stringify(nodes) + ',"links":' + JSON.stringify(links) + ',"view":{';
  const r = await decodeShareFragment("#j=" + b64u(text));
  assert.equal(r.recovered, true);
  assert.deepEqual(r.graph.nodes, nodes);
  assert.deepEqual(r.graph.links, links);
});

// Second verification: the opt-outs were checked with `=== false`, so a server
// passing "false", 0 or null from its configuration still fetched and salvaged.
// Only true, or leaving the option out, keeps the permissive default.
test("an opt-out that is not exactly true refuses short links and salvage", async () => {
  const json = JSON.stringify({ ...starter.graph, view: { panX: 1 } }).replace('"view":{', '"view"{');
  for (const off of ["false", 0, null, "", "no", "true", 1]) {
    const { f, calls } = countingFetch();
    await assert.rejects(() => decodeShareUrl("https://da.gd/abc", { fetch: f, followShortLinks: off }),
      (e) => e instanceof NanoodleError && e.code === "short-link", String(off));
    assert.equal(calls.length, 0, String(off));
    await assert.rejects(() => decodeShareFragment("#j=" + b64u(json), { salvage: off }), NanoodleError, String(off));
    await assert.rejects(() => decodeShareUrl("https://nanoodle.com/#j=" + b64u(json), { salvage: off }), /not valid JSON/, String(off));
  }
  // true and an absent option keep following and salvaging.
  for (const on of [true, undefined]) {
    const frag = starter.url.slice(starter.url.indexOf("#"));
    const f = async (url) => url === "https://da.gd/abc"
      ? { status: 302, headers: { get: (k) => (k === "location" ? "https://nanoodle.com/" + frag : null) } }
      : { status: 404, headers: { get: () => null } };
    assert.equal((await decodeShareUrl("https://da.gd/abc", { fetch: f, followShortLinks: on })).graph.nodes.length, starter.graph.nodes.length);
    assert.equal((await decodeShareFragment("#j=" + b64u(json), { salvage: on })).recovered, true);
  }
});
