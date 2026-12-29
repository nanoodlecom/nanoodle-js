import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getEventListeners } from "node:events";
import { resolveObjectURL } from "node:buffer";
import {
  mediaArrayBuffer, watchLocalVideo, extractBrowserFrames, combineBrowserVideos, tryTimedSoundtrack, recordCombinedVideo, MP4CAT, NanoClient, RUNNERS,
} from "../src/browser.mjs";
import { editMp4Timeline, waitForMedia } from "../src/browser-mp4.mjs";
import { browserStills } from "../src/browser-media.mjs";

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

function installPlatform(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
    Object.defineProperty(globalThis, name, { value, configurable:true });
  }
}

test("an encoder can keep flushing while it delivers packets, then time out if delivery stops", async t => {
  t.mock.timers.enable({ apis:["setTimeout"] });
  const { signal } = new AbortController();
  let packets = 0;
  const task = waitForMedia(new Promise(() => {}), signal, 30, () => packets);
  for (let i = 1; i <= 3; i++) {
    packets++;
    t.mock.timers.tick(30);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(getEventListeners(signal, "abort").length, 1);
  }
  t.mock.timers.tick(30);
  await assert.rejects(task, /stopped processing/);
  assert.equal(getEventListeners(signal, "abort").length, 0);
});

function installAudio(t, AudioEncoder) {
  installPlatform(t, {
    document:{ createElement:() => ({ canPlayType:() => "probably" }) },
    VideoEncoder:class {}, VideoDecoder:class {}, OffscreenCanvas:class {},
    AudioEncoder, AudioData:class { close() {} }, MediaRecorder:undefined,
    OfflineAudioContext:class {
      constructor(_, length) { this.length = length; }
      createBufferSource() { return { connect() {}, start() {} }; }
      async decodeAudioData() { return {}; }
      async startRendering() { return { length:this.length, copyFromChannel() {} }; }
    },
  });
}

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test("Soundtrack leaves a delayed picture without a matching edit to the recorder", async t => {
  installAudio(t, class { static isConfigSupported() { assert.fail("unexpected encoding"); } });
  const bytes = new Uint8Array(await readFile(new URL("./fixtures/media/clipA.mp4", import.meta.url)));
  const [track] = MP4CAT.parseMp4(bytes, true).tracks;
  assert.ok(track.editStart > 0);
  assert.equal(track.editStart, track.samples[0].cts);
  for (const sample of track.samples) sample.bufIdx = 0;
  const unedited = MP4CAT.writer.writeMp4([bytes], [{ ...track, start: 0 }]);
  assert.equal(await editMp4Timeline(MP4CAT, [unedited], { music: new Uint8Array(1) }), null);
});

test("a stalled soundtrack can resume from local bytes and bounds outstanding audio work", async t => {
  let attempts = 0, peak = 0, closed = 0;
  const bytes = await readFile(new URL("./fixtures/media/clipSilent.mp4", import.meta.url));
  const silent = "data:video/mp4;base64," + bytes.toString("base64");
  installAudio(t, class {
    static async isConfigSupported() {
      if (++attempts === 1) return new Promise(() => {});
      return { supported:true };
    }
    encodeQueueSize = 0;
    constructor({output}) { this.output = output; }
    configure() {}
    encode() {
      peak = Math.max(peak, ++this.encodeQueueSize);
      queueMicrotask(() => {
        this.encodeQueueSize--;
        this.output({ type:"key", byteLength:1, copyTo() {} },
          { decoderConfig:{ description:new ArrayBuffer(19) } });
      });
    }
    async flush() {}
    close() { closed++; }
  });
  t.mock.method(globalThis, "fetch", assert.fail);
  t.mock.timers.enable({ apis:["setTimeout"] });
  const result = tryTimedSoundtrack(silent, "data:audio/wav;base64,AA==", true);
  await nextTurn();
  t.mock.timers.tick(30000);
  await nextTurn();
  t.mock.timers.tick(100);
  const url = await result;
  try {
    assert.equal(attempts, 2);
    assert.equal(closed, 1);
    assert(peak > 0 && peak <= 32);
    const out = new Uint8Array(await resolveObjectURL(url).arrayBuffer());
    const [video, audio] = MP4CAT.parseMp4(out).tracks;
    assert.equal(video.samples.length, 25);
    assert.equal(audio.samples.length, 50);
    assert.equal(audio.samples.reduce((sum,s) => sum+s.dur, 0), audio.timescale);
  } finally { if (url) URL.revokeObjectURL(url); }
});

test("Stop releases the audio encoder and source handles even when the queue never drains", async t => {
  const ctl = new AbortController(), media = prepare();
  let queued = 0, closed = 0;
  installAudio(t, class {
    static async isConfigSupported() { return { supported:true }; }
    get encodeQueueSize() { return queued; }
    configure() {}
    encode() { queued++; }
    async flush() { assert.fail("the queue should fill before flush"); }
    close() { closed++; }
  });
  t.mock.timers.enable({ apis:["setTimeout"] });
  const job = combineBrowserVideos(clips, {
    ...media, dedup:true, signal:ctl.signal, record:assert.fail,
  });
  await nextTurn();
  assert.equal(queued, 32);
  ctl.abort();
  t.mock.timers.tick(4);
  await assert.rejects(job, { name:"AbortError" });
  assert.equal(closed, 1);
  assert.deepEqual(media.released, clips);
});

test("a stalled join retries once without a recorder, supports Stop and preserves the recorder fallback", async t => {
  let probes = 0;
  installAudio(t, class {
    static isConfigSupported() { probes++; return new Promise(() => {}); }
  });
  t.mock.timers.enable({ apis:["setTimeout"] });
  for (const mode of ["persistent", "cancel", "recorder"]) {
    const ctl = new AbortController(), media = prepare(), messages = [];
    probes = 0;
    if (mode === "recorder") installPlatform(t, { MediaRecorder:class {} });
    const job = combineBrowserVideos(clips, {
      ...media, dedup:true, signal:ctl.signal,
      onProgress(msg) { messages.push(msg); if (mode === "cancel") ctl.abort(); },
      record() { return "recorded"; },
    });
    await nextTurn();
    assert.equal(probes, 1);
    t.mock.timers.tick(30000);
    if (mode === "persistent") {
      await nextTurn();
      assert.equal(probes, 2);
      t.mock.timers.tick(30000);
      await assert.rejects(job, /stopped processing.*try again/i);
    } else if (mode === "cancel") {
      await assert.rejects(job, { name:"AbortError" });
      assert.equal(probes, 1);
    } else {
      assert.equal(await job, "recorded");
      assert.equal(probes, 1);
    }
    assert.equal(messages.filter(m => /retrying/.test(m)).length, mode === "recorder" ? 0 : 1);
    assert.deepEqual(media.loaded, clips);
    assert.deepEqual(media.released, clips);
    assert.equal(getEventListeners(ctl.signal, "abort").length, 0);
  }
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
  installPlatform(t, fake);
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

test("a local MP4 can fail at zero after a picture loads and Play starts", async t => {
  const { fetch, readers, preview } = mockLocalPreview(t);
  for (const cached of [false, true]) {
    const video = preview();
    if (!cached) watchLocalVideo(video);
    Object.assign(video, { readyState:4, videoWidth:848, videoHeight:480 });
    if (cached) watchLocalVideo(video);
    else video.dispatchEvent(new Event("loadeddata"));
    await video.play();
    video.dispatchEvent(new Event("timeupdate")); // clock is still at zero
    video.error = { code:2 };
    video.dispatchEvent(new Event("error"));
    video.dispatchEvent(new Event("error"));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(readers.length, 1, "retry the failed preview once");
    const { reader } = readers.shift();
    reader.result = "data:video/mp4;base64,Y3V0";
    reader.onload();
    assert.equal(video.src, reader.result);
    assert.equal(video.plays, 2, "resume playback of the same bytes");
  }
  assert.equal(fetch.mock.callCount(), 2);
});

test("a playing preview never restarts from zero after the clock advances", async t => {
  const { fetch, preview } = mockLocalPreview(t);
  for (const notified of [true, false]) {
    const video = preview();
    watchLocalVideo(video);
    Object.assign(video, { readyState:4, videoWidth:848, videoHeight:480 });
    video.dispatchEvent(new Event("loadeddata"));
    await video.play();
    video.currentTime = 0.25;
    if (notified) video.dispatchEvent(new Event("timeupdate"));
    video.error = { code:2 };
    video.dispatchEvent(new Event("error"));
  }
  assert.equal(fetch.mock.callCount(), 0);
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

function mockPicture(t, overrides = {}) {
  let time = 0, painted = 0, jpeg, pending = false, frameRequested;
  const draws = [];
  const video = {
    videoWidth:32, videoHeight:32, duration:1, readyState:4,
    set src(value) { this.onloadedmetadata?.(); this.onloadeddata?.(); },
    removeAttribute() {},
    load() {},
    set currentTime(value) { time = value; this.onseeked?.(); },
    get currentTime() { return time; },
    requestVideoFrameCallback(fn) {
      frameRequested?.();
      // The first delivery belongs to the old position. Request another
      // picture to see the result of the current seek.
      return setImmediate(() => {
        const target = Math.floor(time * 60);
        if (pending) painted = target;
        pending = painted !== target;
        fn(0, { mediaTime:painted / 60 });
      });
    },
    cancelVideoFrameCallback:clearImmediate,
  };
  const canvas = {
    getContext() {
      return {
        clearRect() {},
        getImageData() { return { data:[0,0,0,255] }; },
        drawImage() { draws.push(painted); jpeg = "image:" + painted; },
        ...overrides,
      };
    },
    toDataURL() { return jpeg; },
  };
  for (const [name, value] of Object.entries({
    document:{ createElement(tag) { if (tag === "video") return video; assert.equal(tag, "canvas"); return canvas; } },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
    globalThis[name] = value;
  }
  return {
    video, draws,
    nextSeek:() => new Promise(resolve => { frameRequested = resolve; }),
    sample:(fields, options) => extractBrowserFrames("blob:movie", fields, { localize:async src=>({ src }), ...options }),
  };
}

test("Game frees decoded frames, retries failed codecs with native seeks and honors Stop", async t => {
  const { video } = mockPicture(t);
  const release = t.mock.method(video, "load");
  const stop = new AbortController(), { signal } = stop;
  let closed = 0, frames = 0, cancel = false;
  installPlatform(t, {
    EncodedVideoChunk: class {},
    VideoDecoder: class {
      constructor({ output }) { this.output = output; }
      configure() {}
      decode() {
        if (cancel) stop.abort();
        this.output({ displayWidth:160, displayHeight:120, close() { frames++; } });
        if (!cancel) throw new Error("decoder unavailable");
      }
      close() { closed++; }
    },
  });
  const result = await browserStills(clips[0], { count:2, signal });
  assert.deepEqual(result.stills, ["image:0", "image:30"]);
  assert.deepEqual([closed, frames, release.mock.callCount()], [1, 1, 1]);
  cancel = true;
  await assert.rejects(browserStills(clips[0], { count:2, signal }), { name:"AbortError" });
  assert.deepEqual([closed, frames, release.mock.callCount()], [2, 2, 1]);
  assert.equal(getEventListeners(signal, "abort").length, 0);
});

test("native seeks wait for paint and a zero gap or clamped time reuses the picture", async t => {
  const { sample, draws } = mockPicture(t);
  await assert.rejects(sample({}, { count:49 }), /1 and 48 frames/);
  const reverse = await sample({ dir:"end", gap:0.1 }, { count:3 });
  assert.deepEqual(reverse, { frame1:"image:59", frame2:"image:53", frame3:"image:47" });
  const forward = await sample({ dir:"start", gap:1 }, { count:4 });
  assert.deepEqual(forward, { frame1:"image:0", frame2:"image:59", frame3:"image:59", frame4:"image:59" });
  const still = await sample({ gap:0 }, { count:2 });
  assert.deepEqual(still, { frame1:"image:59", frame2:"image:59" });
  assert.deepEqual(draws, [59,53,47,0,59,59]);
});

test("stopping a native seek, a missing picture or a decoder error never publishes a blank image", async t => {
  const { video, draws, sample, nextSeek } = mockPicture(t);
  const controller = new AbortController();
  const { signal } = controller;
  const first = nextSeek();
  const work = sample({}, { count:1, signal });
  await first;
  controller.abort();
  await assert.rejects(work, { name:"AbortError" });
  assert.equal(getEventListeners(signal, "abort").length, 0);
  const second = nextSeek();
  const failed = sample({}, { count:1 });
  await second;
  video.onerror();
  await assert.rejects(failed, /could not decode/);
  assert.equal(video.onseeked, null);
  assert.equal(video.onerror, null);
  video.readyState = 1;
  await assert.rejects(sample({}, { count:1 }), /not ready/);
  video.videoHeight = 0;
  await assert.rejects(sample({}, { count:1 }), /picture track/);
  assert.deepEqual(draws, []);
});

test("a transparent video surface retries through a VideoFrame and closes it even on failure", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "VideoFrame");
  t.after(() => original ? Object.defineProperty(globalThis, "VideoFrame", original) : delete globalThis.VideoFrame);
  let closed = 0, valid = true, alpha;
  globalThis.VideoFrame = class {
    format = "I420";
    close() { closed++; }
  };
  const { sample } = mockPicture(t, {
    drawImage(source) { alpha = valid && source instanceof VideoFrame ? 255 : 0; },
    getImageData() { return { data:[0,0,0,alpha] }; },
  });
  await sample({}, { count:1 });
  assert.equal(closed, 1, "opaque black is a valid picture");
  valid = false;
  await assert.rejects(sample({}, { count:1 }), /could not draw/);
  assert.equal(closed, 2);
});

test("a linked MP4 uses one local handle for indexed or native decoding, released on success and failure", async t => {
  const { sample, video } = mockPicture(t);
  const events = [];
  const localize = async url => {
    events.push("load " + url);
    return { src:"blob:local", revoke:()=>events.push("release") };
  };
  for (const outcome of ["indexed","native","error"]) {
    events.length = 0;
    const read = sample({}, {
      count:1, localize,
      indexedFrames:async (url, fields, { count, parseMp4, decodeData }) => {
        events.push("index " + url);
        assert.equal(count,1);
        assert.equal(typeof parseMp4,"function");
        assert.equal(typeof decodeData,"function");
        if (outcome === "error") throw new Error("decoder error");
        return outcome === "indexed" ? { frame1:"direct" } : null;
      },
    });
    if (outcome === "error") await assert.rejects(read, /decoder error/);
    else assert.deepEqual(await read, { frame1:outcome === "indexed" ? "direct" : "image:59" });
    assert.deepEqual(events, ["load blob:movie", "index blob:local", "release"]);
  }
  assert.equal(video.onloadedmetadata, null);
  const exact = { count:1, exact:true, localize:assert.fail };
  const indexedFrames = async url => ({ frame1:url });
  assert.deepEqual(await sample({ stride:1 }, { ...exact, indexedFrames }), { frame1:"blob:movie" });
  await assert.rejects(sample({ stride:1 }, exact), /reader could not load/);
});

test("an LLM gets a clip or a sound that a browser step made (blob:) inline", async () => {
  const blob = (bytes, type) => URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type }));
  const client = new NanoClient({ apiKey: "k", baseUrl: "http://127.0.0.1:9" });
  let content;
  await RUNNERS.llm({ type: "llm", fields: { model: "m", prompt: "see" } },
    { video: blob([1, 2, 3], "video/webm"), audio: blob([4, 5, 6], "audio/wav") },
    { fetchMedia: (url) => client.fetchMediaDataUrl(url), chat: async (messages) => { content = messages.at(-1).content; return "ok"; } });
  assert.deepEqual(content, [
    { type: "text", text: "see" },
    { type: "input_audio", input_audio: { data: "BAUG", format: "wav" } },
    { type: "video_url", video_url: { url: "data:video/webm;base64,AQID" } },
  ]);
});
