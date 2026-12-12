import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getEventListeners } from "node:events";
import { resolveObjectURL } from "node:buffer";
import {
  mediaArrayBuffer, watchLocalVideo, combineBrowserVideos, tryTimedSoundtrack, recordCombinedVideo, MP4CAT,
} from "../src/browser.mjs";
import { editMp4Timeline, waitForMedia } from "../src/browser-mp4.mjs";

const clips = await Promise.all(["clipA", "clipB"].map(async name => {
  const file = await readFile(new URL("./fixtures/media/" + name + ".mp4", import.meta.url));
  return "data:video/mp4;base64," + file.toString("base64");
}));

function prepare() {
  const loaded = [], released = [];
  const localize = async src => {
    loaded.push(src);
    return { src, revoke() { released.push(src); } };
  };
  return { loaded, released, localize };
}

test("local data URLs can be combined under a policy blocking fetch(data:)", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected request"); });
  const media = prepare();
  const result = await combineBrowserVideos(clips, {
    ...media, record:assert.fail, dedup:false,
  });
  try {
    const out = new Uint8Array(await resolveObjectURL(result).arrayBuffer());
    const [track] = MP4CAT.parseMp4(out, true).tracks;
    assert.equal(track.samples.length, 50);
    assert.equal(track.timescale, track.samples.reduce((s, f) => s + f.dur, 0) / 2);
    assert.deepEqual(media.loaded, clips);
    assert.deepEqual(media.released, clips);
    assert.equal(fetch.mock.callCount(), 0);
  } finally { URL.revokeObjectURL(result); }
});

test("matching clips still go to the recorder for a trim without WebCodecs", async () => {
  const media = prepare();
  const out = await combineBrowserVideos(clips, {
    ...media, dedup:true,
    async record(handles, trim) {
      assert.equal(trim, true);
      assert.deepEqual(handles.map(h => h.src), clips);
      assert.equal(media.released.length, 0);
      return "trimmed";
    },
  });
  assert.equal(out, "trimmed");
  assert.deepEqual(media.released, clips);
});

test("a remote-only player can stream a clip directly without retrying a blocked fetch", async t => {
  const fetch = t.mock.method(globalThis, "fetch", assert.fail);
  const sources = [clips[0], "https://cdn.example/second.mp4"];
  const media = prepare();
  await assert.rejects(combineBrowserVideos(sources, {
    ...media, record(handles) {
      assert.deepEqual(handles.map(h => h.src), sources);
      throw new Error("browser could not play the clip");
    },
  }), /could not play/);
  assert.deepEqual(media.loaded, sources);
  assert.deepEqual(media.released, sources);
  assert.equal(await tryTimedSoundtrack(sources[1], "data:audio/wav;base64,AA==", true), null);
  assert.equal(fetch.mock.callCount(), 0);
});

test("cancellation releases every localized clip and never restarts through the recorder", async () => {
  const media = prepare();
  const stop = new AbortController();
  const { signal } = stop;
  await assert.rejects(combineBrowserVideos(clips, {
    signal, async localize(src) {
      if (src === clips[1]) stop.abort();
      return media.localize(src);
    },
    record:assert.fail,
  }), { name:"AbortError" });
  assert.deepEqual(media.released, clips);
  await assert.rejects(tryTimedSoundtrack(...clips, true, signal), { name:"AbortError" });
  await assert.rejects(recordCombinedVideo([], { signal }), { name:"AbortError" });
  await assert.rejects(mediaArrayBuffer(clips[0], signal), { name:"AbortError" });
});

test("a failed read reports the HTTP status and keeps cancellation attached", async t => {
  const { signal } = new AbortController();
  t.mock.method(globalThis, "fetch", async (_, init) => {
    assert.equal(init.signal, signal);
    return { ok:false, status:404 };
  });
  await assert.rejects(mediaArrayBuffer("blob:gone", signal), /HTTP 404/);
});

test("a stalled codec can time out or be stopped and never leaves an abort listener", async () => {
  const never = new Promise(() => {});
  const ctl = new AbortController();
  const { signal } = ctl;
  const clean = () => assert.equal(getEventListeners(signal, "abort").length, 0);
  assert.equal(await waitForMedia(Promise.resolve("done"), signal), "done");
  clean();
  await assert.rejects(waitForMedia(Promise.reject(new Error("codec failed")), signal), /codec failed/);
  clean();
  await assert.rejects(waitForMedia(never, signal, 5), /stopped processing/);
  clean();
  const stopped = waitForMedia(never, signal);
  ctl.abort();
  await assert.rejects(stopped, { name:"AbortError" });
  clean();
});

test("a one-microsecond codec rounding error preserves all frames, a skipped or reordered frame fails", async t => {
  // Exercise the actual timestamp checks and MP4 writer without a hardware
  // encoder. Reuse the fixture's 25 samples twice at the train video's 24 fps.
  const inputs = clips.map(src => Buffer.from(src.split(",")[1], "base64"));
  const mp4 = { ...MP4CAT, parseMp4(bytes) {
    const [video] = MP4CAT.parseMp4(bytes, true).tracks;
    return { tracks:[{ ...video, timescale:24 * video.samples[0].dur }] };
  }};
  const description = mp4.parseMp4(inputs[0]).tracks[0].codecCfg.subarray(8);
  let offset;
  class Codec {
    static async isConfigSupported() { return { supported:true }; }
    constructor({output}) { this.output = output; }
    configure() {}
    async flush() {}
    close() {}
  }
  const fake = {
    OffscreenCanvas: class { getContext() { return {}; } },
    EncodedVideoChunk: class { constructor(init) { Object.assign(this, init); } },
    VideoFrame: class { constructor(source, { timestamp }) { this.timestamp = timestamp; } close() {} },
    VideoDecoder: class extends Codec {
      decode() { this.output({ displayWidth:160, displayHeight:120, close() {} }); }
    },
    VideoEncoder: class extends Codec {
      encode({timestamp}) {
        if (timestamp === 1041667) {
          if (offset === "omit") return;
          timestamp += offset;
        }
        this.output({ timestamp, type:"key", byteLength:1, copyTo() {} },
          { decoderConfig:{ description } });
      }
    },
  };
  for (const [name, value] of Object.entries(fake)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
    Object.defineProperty(globalThis, name, { value, configurable:true });
  }
  for (offset of [-1, 0, 1]) {
    const joined = await editMp4Timeline(mp4, inputs);
    const [track] = MP4CAT.parseMp4(joined, true).tracks;
    assert.equal(track.samples.length, 50);
    assert(track.samples.every(sample => sample.dur * 24 === track.timescale));
  }
  for (offset of [-41667, 41667, -2, 2, NaN, "omit"]) {
    await assert.rejects(editMp4Timeline(mp4, inputs), /Unexpected encoder frame order/);
  }
});


test("a local animation restarts on completion and stays paused on user input", () => {
  let plays = 0;
  const video = Object.assign(new EventTarget(), {
    loop:true, isConnected:true, getAttribute() { return "data:video/mp4;base64,AA=="; },
    async play() { plays++; },
  });
  watchLocalVideo(video);
  assert.equal(video.loop, false);
  video.dispatchEvent(new Event("pause"));
  assert.equal(plays, 0);
  video.ended = true;
  video.dispatchEvent(new Event("ended"));
  assert.equal(plays, 1);
  video.isConnected = false;
  video.dispatchEvent(new Event("ended"));
  assert.equal(plays, 1);
});

function mockLocalPreview(t) {
  const timer = t.mock.method(globalThis, "setTimeout", () => 43);
  t.mock.method(globalThis, "clearTimeout", () => {});
  const fetch = t.mock.method(globalThis, "fetch", async (src, options) => {
    assert.equal(src, "blob:result");
    assert.equal(options.credentials, "omit");
    return { ok:true, headers:new Headers(), blob:async () => new Blob(["cut"], { type:"video/mp4" }) };
  });
  const readers = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
  t.after(() => original ? Object.defineProperty(globalThis, "FileReader", original) : delete globalThis.FileReader);
  globalThis.FileReader = class {
    readAsDataURL(blob) { readers.push({ reader:this, blob }); }
  };
  const preview = (src = "blob:result") => Object.assign(new EventTarget(), {
    src, isConnected:true, getAttribute() { return this.src; }, paused:true,
    readyState:0, currentTime:0, videoWidth:0, videoHeight:0, plays:0,
    async play() { this.plays++; this.paused=false; },
  });
  return { fetch, readers, preview, timer };
}

test("a stalled local preview retries once without replacing a newer result or reading remote media", async t => {
  const { fetch, readers, preview, timer } = mockLocalPreview(t);
  for (const src of ["https://cdn.example/clip.mp4", "data:video/mp4;base64,AA=="]) {
    const video = preview(src);
    watchLocalVideo(video);
    video.dispatchEvent(new Event("error"));
  }
  assert.equal(timer.mock.callCount(), 0);
  const ready = preview();
  watchLocalVideo(ready);
  Object.assign(ready, { readyState:1, videoWidth:848, videoHeight:480 });
  ready.dispatchEvent(new Event("loadedmetadata"));
  ready.readyState = 2;
  ready.dispatchEvent(new Event("loadeddata"));
  ready.dispatchEvent(new Event("error"));
  const gone = preview();
  watchLocalVideo(gone);
  gone.isConnected = false;
  gone.dispatchEvent(new Event("error"));
  assert.equal(fetch.mock.callCount(), 0);
  for (const failed of [true, false]) {
    const video = preview();
    watchLocalVideo(video);
    if (failed) video.dispatchEvent(new Event("error"));
    else await timer.mock.calls.at(-1).arguments[0]();
    video.dispatchEvent(new Event("error"));
    await new Promise(resolve => setImmediate(resolve));
    const { reader, blob } = readers.shift();
    assert.equal(await blob.text(), "cut");
    reader.result = "data:video/mp4;base64,Y3V0";
    if (failed) video.src = "blob:newer";
    reader.onload();
    assert.equal(video.src, failed ? "blob:newer" : reader.result);
  }
  assert.equal(fetch.mock.callCount(), 2);
});

test("a fully loaded zero-size MP4 that ends at zero resumes once from the same bytes", async t => {
  const { fetch, readers, preview } = mockLocalPreview(t);
  const video = preview();
  video.loop = true;
  watchLocalVideo(video);
  // WebKit sometimes reports HAVE_ENOUGH_DATA with no picture on a blob.
  // It then sends play, playing, pause and ended with the clock still at zero.
  video.readyState = 4;
  for (const name of ["resize", "loadedmetadata", "loadeddata", "canplay", "play", "playing", "pause", "ended"]) {
    video.ended = name === "ended";
    video.dispatchEvent(new Event(name));
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetch.mock.callCount(), 1, "an empty picture still needs a fallback");
  assert.equal(video.plays, 0, "avoid restarting the broken URL in a loop");
  const { reader, blob } = readers.shift();
  assert.equal(await blob.text(), "cut");
  reader.result = "data:video/mp4;base64,Y3V0";
  reader.onload();
  assert.equal(video.src, reader.result);
  assert.equal(video.plays, 1);
  assert.equal(fetch.mock.callCount(), 1);
});

test("stale dimensions after a blob error cannot suppress the local MP4 fallback", async t => {
  const { fetch, readers, preview } = mockLocalPreview(t);
  for (const metadata of [false, true]) {
    const video = preview();
    watchLocalVideo(video);
    if (metadata) {
      Object.assign(video, { readyState:1, videoWidth:848, videoHeight:480 });
      video.dispatchEvent(new Event("loadedmetadata"));
    }
    Object.assign(video, { readyState:0, error:{ code:4 } });
    video.dispatchEvent(new Event("error"));
    // Some WebKit decoders expose a size after the request has failed.
    Object.assign(video, { videoWidth:848, videoHeight:480 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(readers.length, 1, "a size alone is not a decoded picture");
    const { reader } = readers.shift();
    reader.result = "data:video/mp4;base64,Y3V0";
    reader.onload();
    assert.equal(video.src, reader.result);
    assert.equal(video.plays, 0);
  }
  assert.equal(fetch.mock.callCount(), 2);
});

test("a late picture wins over the fallback, and a paused preview stays paused", async t => {
  const { readers, preview, timer } = mockLocalPreview(t);
  for (const recovered of [true, false]) {
    const video = preview();
    video.readyState = 4;
    watchLocalVideo(video);
    await timer.mock.calls.at(-1).arguments[0]();
    const { reader } = readers.shift();
    if (recovered) Object.assign(video, { videoWidth:848, videoHeight:480 });
    reader.result = "data:video/mp4;base64,Y3V0";
    reader.onload();
    assert.equal(video.src, recovered ? "blob:result" : reader.result);
    assert.equal(video.plays, 0);
  }
});
