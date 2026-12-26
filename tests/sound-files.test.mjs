// Sound files read and joined by their bytes, and the room that sounds share in a request. The numbers of the sharing are the editor's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { shareRoom } from "../src/fitted-sound.mjs";
import { encodeWavMono } from "../src/local-media.mjs";
import { joinSounds, mp3Frames } from "../src/sound-files.mjs";
import { statedSeconds } from "../src/sound-length.mjs";

const text = (s) => [...s].map((c) => c.charCodeAt(0));
/** An MP3 of silent frames: MPEG 1, 44.1 kHz, 128 kbit/s, mono, 417 bytes each. `tag` goes into a first frame that describes the file. */
function mp3(count, tag) {
  const frame = (fill) => { const bytes = new Uint8Array(417); bytes.set([0xff, 0xfb, 0x90, 0xc0]); bytes.set(fill ?? [], 21); return bytes; };
  return Uint8Array.from([...(tag ? [frame(tag)] : []), ...Array.from({ length: count }, () => frame())].flatMap((bytes) => [...bytes]));
}
const wav = (seconds, rate = 8000) => encodeWavMono(new Float32Array(seconds * rate), rate);
/** An OGG file with one packet in its first page, whose last page counts `samples`. */
function ogg(packet, samples) {
  const page = (count, data) => { const bytes = new Uint8Array(28 + data.length), dv = new DataView(bytes.buffer); bytes.set(text("OggS")); dv.setBigInt64(6, BigInt(count), true); bytes[26] = 1; bytes[27] = data.length; bytes.set(data, 28); return [...bytes]; };
  return Uint8Array.from([...page(0, packet), ...page(samples, [1, 2, 3])]);
}
const opus = ogg([...text("OpusHead"), 1, 1, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0], 96312);
const vorbis = ogg([1, ...text("vorbis"), 0, 0, 0, 0, 1, 0x44, 0xac, 0, 0, ...new Array(15).fill(0)], 88200);
const flac = Uint8Array.from([...text("fLaC"), 0, 0, 0, 34, 16, 0, 16, 0, 0, 0, 0, 0, 0, 0, 0x0a, 0xc4, 0x40, 0xf0, 0, 1, 0x58, 0x88, ...new Array(16).fill(0)]);
/** What an encoder wrote about itself: 576 samples in front and 1000 behind. */
const encoder = [...text("Info"), 0, 0, 0, 0, ...text("LAME3.100"), ...new Array(12).fill(0), 0x24, 0x03, 0xe8];

test("the bytes of a file say how long it plays", () => {
  assert.equal(statedSeconds(wav(1.5)), 1.5);
  assert.equal(statedSeconds(mp3(100)).toFixed(6), (100 * 1152 / 44100).toFixed(6));
  assert.equal(statedSeconds(mp3(100, encoder)).toFixed(6), ((100 * 1152 - 1576) / 44100).toFixed(6), "without what the encoder added");
  assert.equal(statedSeconds(opus), 2);
  assert.equal(statedSeconds(vorbis), 2);
  assert.equal(statedSeconds(flac), 2);
  assert.equal(statedSeconds(Uint8Array.from(text("no sound at all, only words"))), null);
});

test("a file that is cut off anywhere is no reason to fail", () => {
  for (const whole of [wav(0.01), mp3(3, encoder), opus, vorbis, flac]) {
    for (let length = 0; length < Math.min(whole.length, 1400); length++) {
      const seconds = statedSeconds(whole.slice(0, length));
      assert.ok(seconds === null || seconds >= 0, `${length} bytes gave ${seconds}`);
    }
  }
});

test("MP3s of one kind become one with all their frames and a first one that describes it", async () => {
  const { bytes, type } = await joinSounds([mp3(30, encoder), mp3(20), mp3(50, [...text("Xing"), 0, 0, 0, 0])].map((part) => ({ bytes: part, type: "audio/mpeg" })));
  assert.equal(type, "audio/mpeg");
  assert.equal(mp3Frames(bytes).frames.length, 100);
  assert.equal(statedSeconds(bytes).toFixed(6), (100 * 1152 / 44100).toFixed(6));
  const at = 21, dv = new DataView(bytes.buffer), places = bytes.subarray(at + 16, at + 116);
  assert.equal(String.fromCharCode(...bytes.subarray(at, at + 4)), "Info");
  assert.equal(dv.getUint32(at + 8), 100);
  assert.equal(dv.getUint32(at + 12), bytes.length);
  assert.ok(places.every((place, i) => i === 0 || place >= places[i - 1]));
  assert.ok(Math.abs(places[50] - 128) < 3);
});

test("WAVs with the same format become one, others are put together as far as anything can read them", async () => {
  const both = await joinSounds([wav(0.5), wav(0.25)].map((bytes) => ({ bytes, type: "audio/wav" })));
  assert.equal(both.type, "audio/wav");
  assert.equal(statedSeconds(both.bytes), 0.75);
  const unread = [Uint8Array.from(text("one")), Uint8Array.from(text("two"))];
  const { bytes, type } = await joinSounds(unread.map((part) => ({ bytes: part, type: "audio/x-raw" })));
  assert.equal(new TextDecoder().decode(bytes), "onetwo");
  assert.equal(type, "audio/x-raw");
});

test("sounds share the room as in the editor", () => {
  const ROOM = 4482662, sound = (seconds, rate, channels) => ({ seconds, rate, channels, full: Math.round(seconds * rate * channels * 2 * 4 / 3) + 100 });
  const share = (sounds, pictures = []) => shareRoom(sounds, ROOM, pictures);
  assert.deepEqual(share([sound(10, 48000, 2)]), [0]);
  assert.deepEqual(share([sound(30, 48000, 2)]), [44100]);
  assert.deepEqual(share([sound(30, 48000, 2), sound(30, 48000, 2)]), [24000, 24000]);
  assert.deepEqual(share([sound(3, 48000, 2), sound(60, 48000, 2)]), [0, 16000]);
  assert.deepEqual(share([sound(20, 48000, 2)], [3000000]), [24000]);
  assert.deepEqual(share([sound(104, 48000, 1), { seconds: 200, rate: 48000, channels: 2, full: 9e6 }]), [16000, 0]);
});
