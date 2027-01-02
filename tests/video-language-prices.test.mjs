// Offline excerpts of the public video list. A saved output length is never the source length.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { estimateGraphCost } from "../src/estimate.mjs";

const dub = { id: "veed/dubbing", pricing: { pricePerSecond: 0.11, maxSeconds: 600 } };
const pro = { id: "veed/dubbing/pro", pricing: { pricePerSecond: 0.18, maxSeconds: 600 } };
const reframe = { id: "veed/reframe", pricing: { pricePerMinute: 0.5, maxSeconds: 600 } };
const translate = { id: "ai-video-editor/video-translator", pricing: { pricePerMinute: 0.425, maxMinutes: 120 } };
const caption = { id: "ai-video-editor/video-captioner", pricing: { pricePerMinute: 0.08, maxMinutes: 120 } };
const subtitles = {
  id: "veed/subtitles",
  pricing: { unit: "USD/input_video_second", base_price_per_minute: 0.1, minimum_billable_seconds: 60,
    maximum_billable_seconds: 600, above_1080p_multiplier: 2, dynamic_preset_multiplier: 2, translation_surcharge_per_minute: 0.2 },
  supported_parameters: { parameters: { preset: { default: "simple", options: [
    { value: "simple", label: "simple" }, { value: "glass", label: "glass (dynamic, 2x)" }, { value: "new" },
  ] } } },
};
const silent = readFileSync(new URL("./fixtures/media/clipSilent.mp4", import.meta.url));
const inline = bytes => "data:video/mp4;base64," + bytes.toString("base64");

function quote(row, duration, source = {}, modelOpts = {}, strict = false) {
  const nodes = [
    { id: "s", type: "vupload", fields: { duration, ...source } },
    { id: "v", type: "vedit", fields: { model: row.id, duration: "3", modelOpts } },
  ];
  const links = [{ from: { node: "s", port: "video" }, to: { node: "v", port: "video" } }];
  return estimateGraphCost({ nodes, links }, { video: [row] }, { strict }).items.find(item => item.nodeId === "v");
}
function check(item, usd, basis = "catalog") {
  assert.equal(item.basis, basis);
  assert.ok(item.usd != null && Math.abs(item.usd - usd) < 1e-9, String(item.usd));
}

test("language jobs use the clip's own seconds and each model's rounding, cut-off and cap", () => {
  check(quote(dub, 8.1), 0.99);
  check(quote(pro, 8.1), 1.62);
  check(quote(reframe, 60.1), 0.5);
  check(quote(reframe, 60.5), 1);
  check(quote(translate, 60.1), 0.85);
  check(quote(caption, 7200.1), 9.6);
  check(quote(dub, 95, { video: inline(silent) }, {}, true), 0.11);
  for (const row of [dub, pro, reframe, subtitles, translate, caption]) {
    for (const seconds of [0, null, "5 sec"]) assert.equal(quote(row, seconds).usd, null);
    if (row !== caption) assert.equal(quote(row, row === translate ? 7200.1 : 600.1).usd, null);
  }
  assert.equal(quote({ ...dub, pricing: { ...dub.pricing, pricePerSecond: false } }, 3).usd, null);
});

test("subtitles bill each started second at the source tier, then add the translation rate", () => {
  const portrait = { width: 1080, height: 1920 };
  check(quote(subtitles, 1, portrait, {}, true), 0.10);
  check(quote(subtitles, 60.1, portrait), 61 * 0.10 / 60);
  check(quote(subtitles, 123, { resolution: "4k" }, { preset: "glass", translation_language: "es" }), 1.23);
  check(quote(subtitles, 123), 0.41, "guess");
  check(quote(subtitles, 123, portrait, { preset: "new" }), 0.41, "guess");
  assert.equal(quote(subtitles, 123, {}, {}, true).usd, null);
});

test("only a single MP4 video track with a usable display size settles the subtitle tier", () => {
  const price = (bytes, strict = false, resolution = "4k") => quote(subtitles, 95, { video: inline(bytes), resolution }, {}, strict);
  check(price(silent, true), 0.10); // 160 by 120, one second
  const header = silent.indexOf("tkhd") - 4, size = header + silent.readUInt32BE(header) - 8;
  const large = Buffer.from(silent), zero = Buffer.from(silent), fractional = Buffer.from(silent), invalid = Buffer.from(silent);
  large.writeUInt32BE(3840 * 65536, size);
  large.writeUInt32BE(2160 * 65536, size + 4);
  check(price(large, true, "720p"), 0.20);
  zero.writeUInt32BE(0, size);
  fractional.writeUInt16BE(1, size + 2);
  invalid[header + 8] = 1; // too short for a version 1 track header
  const movie = silent.indexOf("moov") - 4, track = silent.indexOf("trak") - 4, length = silent.readUInt32BE(track);
  const two = Buffer.concat([silent.subarray(0, track + length), silent.subarray(track)]);
  two.writeUInt32BE(silent.readUInt32BE(movie) + length, movie);
  for (const bytes of [zero, fractional, invalid, two]) {
    check(price(bytes), 0.20, "guess");
    assert.equal(price(bytes, true).usd, null);
  }
});
