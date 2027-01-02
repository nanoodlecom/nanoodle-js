import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { estimateGraphCost } from "../src/index.mjs";

// Public video catalog terms. Input metadata and the prices below are local.
const depth = {
  currency: "USD", unit: "job", minimum_price: 0.3,
  note: "USD 0.10 per started processing credit. Bill ceil(measured input seconds) × 30 processing frames, divided by 13.0208 at 720p/1080p or 5.9589 at 2K/4K, then round credits up once per job. Minimum USD 0.30 (1-second job at 720p/1080p); maximum 300 seconds.",
};
const color = {
  currency: "USD", unit: "job", minimum_price: 0.1,
  note: "USD 0.10 per started processing credit. Bill ceil(measured input seconds) × 30 processing frames, divided by 518 at 1080p or 129 at 2K/4K, then round credits up once per job. Maximum 15 seconds.",
};
const creative = {
  currency: "USD", unit: "job", minimum_price: 0.1,
  note: "USD 0.10 per started processing credit, rounded once per job. Credits depend on actual input frames, dimensions, algorithm and output settings. Input metadata must be measured before billing.",
};

function cost(job, pricing, duration, resolution, { strict = false, video, source = "vupload" } = {}) {
  const id = "topaz/video/" + job;
  const sizes = ["1080p", "2k", "4k", "8k", ...(job === "bit-depth" ? ["720p"] : [])];
  const parameters = { resolution: { default: "1080p", options: sizes.map((value) => ({ value })) } };
  const graph = {
    nodes: [
      { id: "src", type: source, fields: { duration, video } },
      { id: "out", type: "vedit", fields: { model: id, duration: "7", resolution } },
    ],
    links: [{ from: { node: "src", port: "video" }, to: { node: "out", port: "video" } }],
  };
  const catalog = { video: [{ id, pricing, supported_parameters: { parameters } }] };
  return estimateGraphCost(graph, catalog, { strict }).items.find((item) => item.nodeId === "out");
}

test("Topaz rounds the source to seconds, then rounds credits once per job", () => {
  for (const [seconds, tier, usd] of [[1, "720p", 0.3], [1.01, undefined, 0.5], [4.01, "2k", 2.6],
    [300, "1080p", 69.2], [300, "4k", 151.1]]) {
    assert.equal(cost("bit-depth", depth, seconds, tier).usd, usd);
  }
  for (const [seconds, tier, usd] of [[15, undefined, 0.1], [4.01, "2k", 0.2], [15, "4k", 0.4]]) {
    assert.equal(cost("colorize", color, seconds, tier).usd, usd);
  }
});

test("Topaz marks a hint as a guess, and trusts measured video over it", () => {
  const video = "data:video/mp4;base64," + readFileSync(new URL("./fixtures/media/clipSilent.mp4", import.meta.url)).toString("base64");
  assert.equal(cost("bit-depth", depth, 300, "4k").basis, "catalog");
  assert.equal(cost("bit-depth", depth, 300, "4k", { source: "tvideo" }).basis, "guess");
  assert.equal(cost("bit-depth", depth, 300, "4k", { source: "tvideo", strict: true }).usd, null);
  const known = cost("bit-depth", depth, 300, "4k", { video, strict: true });
  assert.equal(known.usd, 0.6);
  assert.equal(known.basis, "catalog");
});

test("Topaz never quotes a floor for unknown terms, unsupported tiers or refused lengths", () => {
  for (const [job, pricing, seconds, tier] of [
    ["bit-depth", depth, null, "4k"], ["bit-depth", depth, 300.01, "4k"], ["colorize", color, 15.01, "2k"],
    ["colorize", color, 5, "8k"], ["bit-depth", { ...depth, currency: "EUR" }, 5, "4k"],
    ["bit-depth", { ...depth, note: depth.note.replace("5.9589", "6") }, 5, "4k"],
    ["upscale", { unit: "job", currency: "USD" }, 10, "4k"],
  ]) assert.equal(cost(job, pricing, seconds, tier).usd, null, job + " " + tier);
  for (const job of ["upscale-creative", "upscale-generative", "denoise", "deblur", "hdr", "frame-interpolation"]) {
    assert.equal(cost(job, creative, 10, "4k").usd, null, job);
  }
});
