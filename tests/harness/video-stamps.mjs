import assert from "node:assert/strict";
import { MP4CAT } from "../../src/mp4cat.mjs";

// A compressed picture can spell "lAVc" or even "mvhd". Check the fields
// that carry dates and program names, and the messages in each sample.
export function assertNoVideoStamps(file) {
  const { tracks } = MP4CAT.parseMp4(file);
  const seen = { mvhd: 0, tkhd: 0, mdhd: 0 };
  // MP4CAT writes 32-bit box sizes and version-zero time fields.
  function checkBoxes(start, end) {
    for (let at = start; at < end;) {
      const size = file.readUInt32BE(at), type = file.toString("latin1", at + 4, at + 8);
      assert.ok(size >= 8 && at + size <= end, "complete MP4 box");
      if (["moov", "trak", "mdia"].includes(type)) checkBoxes(at + 8, at + size);
      if (Object.hasOwn(seen, type)) {
        seen[type]++;
        assert.ok(size >= 20, `complete ${type} dates`);
        assert.equal(file[at + 8], 0, `${type} version`);
        assert.equal(file.readBigUInt64BE(at + 12), 0n, `${type} has no creation or modification date`);
      }
      if (["udta", "meta", "hdlr", "uuid"].includes(type)) {
        assert.doesNotMatch(file.toString("latin1", at + 8, at + size), /x264|openh264|Lavc|Lavf/i);
      }
      at += size;
    }
  }
  checkBoxes(0, file.length);
  assert.deepEqual(seen, { mvhd: 1, tkhd: tracks.length, mdhd: tracks.length });

  const video = tracks.find(t => t.kind === "video");
  assert.ok(video?.samples.length, "expected pictures");
  assert.equal(video.stsdRaw.toString("latin1", 20, 24), "avc1");
  assert.deepEqual(video.stsdRaw.subarray(66, 98), Buffer.alloc(32), "empty AVC compressor name");
  assert.equal(video.codecCfg.toString("latin1", 4, 8), "avcC");
  const lengthBytes = (video.codecCfg[12] & 3) + 1; // avcC lengthSizeMinusOne
  for (const { offset, size } of video.samples) {
    assert.ok(size > lengthBytes, "nonempty H.264 sample");
    for (let pos = offset; pos < offset + size;) {
      const length = file.readUIntBE(pos, lengthBytes);
      pos += lengthBytes;
      assert.ok(length > 0 && pos + length <= offset + size, "complete H.264 unit");
      assert.notEqual(file[pos] & 31, 6, "no H.264 SEI messages");
      pos += length;
    }
  }
  // Without bitexact, FFmpeg writes Lavc in a leading AAC fill element.
  for (const { offset, size } of tracks.find(t => t.kind === "audio")?.samples ?? []) {
    if (file[offset] >> 5 !== 6) continue;
    const count = (file[offset] >> 1) & 15;
    const name = offset + (count === 15 ? 3 : 2); // extended fill length
    // The fill starts one bit before a byte boundary. Five bytes of
    // fill stop just short of a four-letter tag after the first byte.
    if (count >= 6 && name + 4 <= offset + size) {
      assert.notEqual(file.toString("latin1", name, name + 4).toLowerCase(), "lavc", "no AAC encoder tag");
    }
  }
}
