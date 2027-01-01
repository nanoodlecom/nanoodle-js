/** Trim video: the plan, the same bytes in every run, and what the shared cases cannot see. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { h264Encoder, makeWithFfmpeg } from "../conformance/lib/media.mjs";
import { estimateGraphCost } from "../src/index.mjs";
import { trimPlan, trimVideo } from "../src/local-media.mjs";
import { bytesToDataUrl, coerceMediaInput, dataUrlBytes, MEDIA_INLINE_MAX } from "../src/media.mjs";
import { MP4CAT } from "../src/mp4cat.mjs";
import { assertNoVideoStamps } from "./harness/video-stamps.mjs";

const run = promisify(execFile);
const skip = await h264Encoder() ? false : "no ffmpeg with an H.264 encoder on PATH";

test("a longer part gets a smaller picture, and fits", () => {
  const plan = (width, height, seconds, more) => {
    const p = trimPlan({ width, height, seconds, ...more });
    if (more?.size === undefined) assert.ok(p.bitrate * seconds / 8 + (more?.sound ?? 0) <= 2.76e6 + 10);
    return `${p.width}x${p.height} at ${p.most}`;
  };
  assert.equal(plan(1920, 1080, 4, { fps: 60 }), "1920x1080 at 30");
  assert.equal(plan(1920, 1080, 8), "1280x720 at 30");
  assert.equal(plan(1080, 1920, 30), "360x640 at 30");
  assert.equal(plan(832, 480, 5, { fps: 24 }), "832x480 at 30");
  assert.equal(plan(1920, 1080, 90, { sound: 5e5 }), "360x202 at 30");
  assert.equal(plan(1000, 563, 60, { size: "keep", fps: 60 }), "1000x564 at 60");
  assert.equal(plan(1080, 1920, 60, { size: 1280 }), "720x1280 at 60");
  assert.equal(plan(640, 360, 60, { size: 1280 }), "640x360 at 60");
  assert.throws(() => plan(1920, 1080, 600), { code: "media-failed", message: /too long to fit in 3 MB/ });
});

test("the stamp check distinguishes metadata from bytes in a compressed frame", async () => {
  const source = await readFile(new URL("./fixtures/media/clipA.mp4", import.meta.url));
  const [video, audio] = MP4CAT.parseMp4(source).tracks;
  // The first picture has an x264 SEI. The first sound packet names Lavc.
  const single = (track, index) => ({ ...track, samples: [{ ...track.samples[index], bufIdx: 0 }] });
  const movie = (v = 1, a = 1) => Buffer.from(MP4CAT.writer.writeMp4([source], [single(video, v), single(audio, a)], true));
  assert.throws(() => assertNoVideoStamps(movie()), /compressor name/);
  video.stsdRaw.fill(0, 66, 98);
  assert.throws(() => assertNoVideoStamps(movie(0)), /SEI/);
  assert.throws(() => assertNoVideoStamps(movie(1, 0)), /AAC encoder tag/);
  const plain = movie(), { tracks } = MP4CAT.parseMp4(plain);
  const { offset } = tracks[0].samples[0];
  const fill = tracks[1].samples[0].offset;
  plain.write("\xca\x00Lavc", fill, "latin1"); // only five fill bytes
  assertNoVideoStamps(plain);
  plain[fill] = 0xcc; // six fill bytes contain the complete name
  assert.throws(() => assertNoVideoStamps(plain), /AAC encoder tag/);
  plain[fill] = 0xca;
  plain.write("lAVcmvhd", offset + 5); // leave the length and NAL header alone
  assertNoVideoStamps(plain);
  for (const box of ["mvhd", "tkhd", "mdhd"]) for (const field of [8, 12]) {
    const dated = Buffer.from(plain);
    dated[dated.indexOf(box) + field] = 1;
    assert.throws(() => assertNoVideoStamps(dated), /date/);
  }
  const tag = MP4CAT.writer.box("udta", Buffer.from("Lavf"));
  assert.throws(() => assertNoVideoStamps(Buffer.concat([plain, tag])), /Lavf/);
});

test("separate processes make the same file, with no date and no name of a program in it", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "trim-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const clip = join(dir, "clip.mp4");
  // PCM sound in a MOV, so that both the pictures and the sound are encoded.
  await writeFile(clip, await makeWithFfmpeg(["-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=2,noise=alls=12:allf=t", "-f", "lavfi", "-i", "sine=440:d=2",
    "-c:v", "mpeg4", "-q:v", "4", "-c:a", "pcm_s16le"], "mov"));
  const script = `
    import { readFileSync } from "node:fs";
    import { bytesToDataUrl } from ${JSON.stringify(new URL("../src/media.mjs", import.meta.url).href)};
    import { trimVideo } from ${JSON.stringify(new URL("../src/local-media.mjs", import.meta.url).href)};
    const clip = bytesToDataUrl(readFileSync(process.argv[1]), "video/mp4");
    process.stdout.write(await trimVideo(clip, { start: 0.5, size: process.argv[2] }));`;
  for (const size of ["send", "320"]) {
    const files = [];
    for (let i = 0; i < 3; i++) {
      const { stdout } = await run(process.execPath, ["--input-type=module", "-e", script, clip, size], { maxBuffer: 2 ** 26 });
      files.push(Buffer.from(dataUrlBytes(stdout).bytes));
    }
    const hashes = new Set(files.map((file) => createHash("sha256").update(file).digest("hex")));
    assert.equal(hashes.size, 1, `size ${size}`);
    assertNoVideoStamps(files[0]);
  }
});

test("sound that cannot be decoded fails the step", { skip }, async () => {
  const clip = await makeWithFfmpeg(["-f", "lavfi", "-i", "color=red:s=32x32:r=5:d=1", "-f", "lavfi", "-i", "sine=440:d=1", "-c:v", "mpeg4", "-c:a", "alac"], "mp4");
  const strange = Buffer.from(clip.toString("latin1").replaceAll("alac", "zzzz"), "latin1");
  await assert.rejects(trimVideo(bytesToDataUrl(strange, "video/mp4"), { start: 0.4 }), { code: "media-failed", message: /read this video’s sound/ });
});

test("a part without a picture says so", { skip }, async () => {
  const late = await readFile(new URL("../conformance/cases/media/fixtures/pictures-late.mp4", import.meta.url));
  for (const part of [{ length: 0.3 }, { start: 1, length: 0.0005 }]) {
    await assert.rejects(trimVideo(bytesToDataUrl(late, "video/mp4"), part), { code: "media-failed", message: /no picture in this part/ });
  }
});

test("a run that was stopped ends the step", { skip }, async () => {
  const video = await readFile(new URL("./fixtures/media/picture.mp4", import.meta.url));
  await assert.rejects(trimVideo(bytesToDataUrl(video, "video/mp4"), { start: 0.1 }, { signal: AbortSignal.abort(new Error("stop")) }), /stop/);
});

test("the step is free, and what is too large to send says which step helps", () => {
  const { total, items } = estimateGraphCost({ nodes: [{ id: "v", type: "vupload", fields: {} }, { id: "x", type: "trimvideo", fields: {} }],
    links: [{ id: "1", from: { node: "v", port: "video" }, to: { node: "x", port: "video" } }] }, {});
  assert.deepEqual([total ?? 0, (items ?? []).length], [0, 0]);
  const large = (type) => `data:${type};base64,${"A".repeat(MEDIA_INLINE_MAX)}`;
  assert.throws(() => coerceMediaInput(large("video/mp4"), "Clip"), /too large to send.*Trim video step/);
  assert.throws(() => coerceMediaInput(large("audio/mpeg"), "Song"), /too large to send.*Trim audio step/);
  assert.throws(() => coerceMediaInput(large("image/png"), "Poster"), /use fewer or smaller pictures/);
});
