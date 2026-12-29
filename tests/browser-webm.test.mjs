import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webmTrack } from "../src/browser-webm.mjs";
import { frameSelection } from "../src/browser-assets/rotoscope-local.mjs";

const fixture = name => readFileSync(new URL("../conformance/cases/media/fixtures/" + name + ".webm", import.meta.url));

test("WebM supports odd display sizes and input views with a byte offset", () => {
  const file = fixture("odd"), padded = Buffer.concat([Buffer.alloc(11), file]);
  const track = webmTrack(padded.subarray(11));
  assert.deepEqual(track.webmConfig, { codec:"vp8", codedWidth:33, codedHeight:31 });
  assert.equal(track.samples.length, 10);
  assert.ok(track.samples[0].sync);
  for (const [i, s] of track.samples.entries()) {
    assert.equal(s.timestamp, i * 100000);
    assert.ok(s.offset > 0 && s.size > 0 && s.offset + s.size <= file.length);
  }
  assert.deepEqual(track.samples, webmTrack(file).samples);
  assert.equal(webmTrack(fixture("no-duration")).editEnd, 1000000);
});

test("WebM selects the picture on screen using packet timestamps, including uneven gaps", () => {
  const bytes = fixture("even");
  const { offset } = webmTrack(bytes).samples[1];
  // The second block now starts at 175 ms. The third still starts at 200 ms.
  bytes.writeInt16BE(175, offset - 3);
  const track = webmTrack(bytes);
  const { choose } = frameSelection(track);
  const picks = choose({ start:0, end:Infinity, count:6, gap:0.05, byTime:true });
  assert.deepEqual(picks.map(s => s.index), [0, 0, 0, 0, 2, 2]);
  assert.deepEqual(track.samples.slice(0, 2).map(s => s.dur), [175000, 25000]);
});

test("unsupported WebM layouts stay on the native path", () => {
  const bytes = fixture("even");
  const { samples } = webmTrack(bytes);
  const first = samples[0].offset, second = samples[1].offset;
  const changed = (pos, value) => {
    const file = Buffer.from(bytes);
    file[pos] = value;
    return file;
  };
  for (const file of [
    fixture("recorded"), // has an alpha channel
    bytes.subarray(0, -1),
    bytes.subarray(0, 3),
    changed(4, 0), // missing length marker
    changed(first - 1, 0), // no initial keyframe
    changed(second - 1, 2), // lacing
    changed(second - 1, 8), // invisible
    changed(second - 2, 0), // repeated timestamp
  ]) assert.throws(() => webmTrack(file), /Unsupported WebM/);
});
