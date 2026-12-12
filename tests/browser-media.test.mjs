import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getEventListeners } from "node:events";
import { resolveObjectURL } from "node:buffer";
import {
  mediaArrayBuffer, combineBrowserVideos, tryTimedSoundtrack, recordCombinedVideo, MP4CAT,
} from "../src/browser.mjs";
import { waitForMedia } from "../src/browser-mp4.mjs";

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
