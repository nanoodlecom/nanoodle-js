// How long a file plays by its own bytes, where the kit cannot show it: files that were made to cost time or memory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MP4CAT } from "../src/mp4cat.mjs";
import { statedSeconds } from "../src/sound-length.mjs";

const { box, fullbox, u32 } = MP4CAT.writer, zeros = (n) => new Uint8Array(n), text = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
/** A track with `stts` as it is given: [count, ticks] pairs at `rate` ticks a second. `edit`: [length, start] in the same ticks. */
const track = (kind, times, edit, rate = 1000, offsets = []) => box("trak",
  ...(edit ? [box("edts", fullbox("elst", 0, 0, u32(1), ...edit.map(u32), u32(0x10000)))] : []),
  box("mdia", fullbox("mdhd", 0, 0, zeros(8), u32(rate), zeros(8)), fullbox("hdlr", 0, 0, zeros(4), text(kind), zeros(12)),
    box("minf", box("stbl", fullbox("stts", 0, 0, u32(times.length), ...times.flat().map(u32)),
      ...(offsets.length ? [fullbox("ctts", 0, 0, u32(offsets.length), ...offsets.flat().map(u32))] : [])))));
const film = (...tracks) => Uint8Array.from([...box("ftyp", text("M4A "), zeros(4)), ...box("moov", fullbox("mvhd", 0, 0, zeros(8), u32(1000), zeros(80)), ...tracks)]);
/** Bytes that all are `fill`, with something in front. */
function filled(length, head, fill = 0) { const bytes = new Uint8Array(length).fill(fill); bytes.set(head); return bytes; }
/** `count` frames of 7 bytes: AAC with 48,000 samples a second, `blocks` in each frame. */
function aac(count, blocks = 1) { const bytes = new Uint8Array(7 * count); for (let i = 0; i < count; i++) bytes.set([0xff, 0xf1, 0x4c, 0x40, 0, 0xff, 0xfc | (blocks - 1)], 7 * i); return bytes; }
const oggHead = [...text("OggS"), 0, 2, ...zeros(20), 1, 19, ...text("OpusHead"), 1, 1];

test("an MP4 plays as long as its longest track, and its sound as long as its edit list says", () => {
  const bytes = film(track("vide", [[40, 100]]), track("soun", [[2, 1000], [1, 500]], [2300, 50]), track("soun", [[9, 1000]]));
  assert.equal(statedSeconds(bytes), 9);
  assert.equal(statedSeconds(bytes, { onlySound: true }), 2.3);
  assert.equal(statedSeconds(film(track("vide", [[40, 100]])), { onlySound: true }), null, "no sound");
  assert.equal(statedSeconds(film(track("soun", []))), null, "nothing in it");
});

test("an MP4 edit offsets reordered frames without shortening their presentation", () => {
  // 91 frames at 10 fps. The first picture is presented two frames after decoding starts.
  const video = (length) => track("vide", [[91, 100]], [length, 200], 1000, [[1, 200], [1, 400], [2, 100], [87, 200]]);
  assert.equal(statedSeconds(film(video(9100))), 9.1);
  assert.equal(statedSeconds(film(video(7500))), 7.5, "a shorter edit still trims the clip");
  assert.equal(statedSeconds(film(track("soun", [[91, 100]], [9100, 200]))), 8.9, "audio priming remains excluded");
});

test("a file with a rate of 0 has no known length", () => {
  const vorbis = (rate) => Uint8Array.from([...text("OggS"), 0, 2, 0x80, 0xbb, ...zeros(18), 1, 30, 1, ...text("vorbis"), ...zeros(4), 1, rate & 255, rate >> 8, ...zeros(16)]); // 48,000 samples
  assert.equal(statedSeconds(vorbis(48000)), 1);
  assert.equal(statedSeconds(vorbis(0)), null);
  assert.equal(statedSeconds(film(track("soun", [[2, 1000]], undefined, 0))), null);
});

test("the frames of a bare AAC are counted, and anything between them is no guess", () => {
  assert.equal(statedSeconds(aac(375)), 8);
  assert.equal(statedSeconds(aac(375, 2)), 16);
  assert.equal(statedSeconds(aac(375).subarray(0, -3)), 374 * 1024 / 48000, "the last one is cut off");
  assert.equal(statedSeconds(Uint8Array.from([...aac(10), ...zeros(20), ...aac(10)])), null);
  assert.equal(statedSeconds(filled(100, [0xff, 0xf1, 0x4c, 0x40])), null, "a frame without a length");
});

test("a file that was made to cost time or memory costs neither", () => {
  const MB40 = 4e7;
  /** `head` and then the same bytes again and again. */
  const repeated = (part, head = []) => { const bytes = filled(MB40, head); for (let at = head.length; at + part.length <= MB40; at += part.length) bytes.set(part, at); return bytes; };
  const files = {
    "300 tracks that claim a million samples each": [film(...Array.from({ length: 300 }, () => track("soun", [[1e6, 5]]))), 5000],
    "more times than there are": [film(track("soun", [[0xffffffff, 1]])), 4294967.295],
    "millions of empty chunks": [filled(MB40, [...text("RIFF"), 0, 0, 0, 0, ...text("WAVE")]), null],
    "millions of empty boxes": [repeated(box("free"), film(track("soun", [[1, 1000]]))), 1],
    "an OGG without an end": [filled(MB40, oggHead), null],
    "an OGG full of false ends": [filled(MB40, oggHead, 79), null],
    "an MP3 of the smallest frames": [repeated([0xff, 0xf3, 0x14, 0xc0, ...zeros(20)]), 40000],
    "a bare AAC of the smallest frames": [aac(5e6), 5e6 * 1024 / 48000],
  };
  for (const [name, [bytes, expected]] of Object.entries(files)) {
    const before = process.cpuUsage(), found = statedSeconds(bytes), { user, system } = process.cpuUsage(before);
    assert.ok(expected === null ? found === null : Math.abs(found - expected) < 1, `${name}: ${found}`);
    assert.ok((user + system) / 1e6 < 5, `${name} took ${(user + system) / 1e6} s`); // well under one here, and minutes or all the memory before
  }
});
