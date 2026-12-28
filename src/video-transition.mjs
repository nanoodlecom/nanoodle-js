/** Join two clips on a common clock. A frame at 30 fps is exactly 1,600 audio samples at 48 kHz. */
import { throwIfAborted } from "./deadline.mjs";
import { NanoodleError } from "./errors.mjs";
import { ffmpeg, h264Args, readOutput, withTemp, writeInput } from "./ffmpeg.mjs";
import { videoTransitionEffect, videoOverlap } from "./video-transition-options.mjs";
import { bytesToDataUrl, mediaBytes } from "./media.mjs";
import { AAC, measureClip, SQUARE } from "./video-ops.mjs";
import { LONGEST, trimPlan } from "./video-trim.mjs";

const FPS = 30;
const failed = (message) => new NanoodleError(message, { code: "media-failed" });

export function videoTransitionPlan(clips, duration) {
  const sizes = clips.map(({ duration, presentation = 0, audio }) => {
    // Players count sound before the first picture and after the last.
    const length = audio ? Math.max(duration, presentation) : duration;
    if (length > LONGEST) throw failed("Each video can be 10 minutes long at most. Shorten it with a Trim video step.");
    if (!(Math.round(length * FPS) >= 2)) throw failed("Use two clips at least two frames long.");
    return Math.round(length * FPS);
  });
  const seconds = videoOverlap(duration);
  const overlap = Math.min(Math.round(seconds * FPS), sizes[0] - 1, sizes[1] - 1);
  const { width, height } = trimPlan({ ...clips[0], fps: FPS, size: 1920 });
  return { width, height, sizes, overlap };
}

/** Match frame rate, time base and pixel shape before xfade. A short audio track is padded in its own clip. */
function filters(clips, effect, { width, height, sizes, overlap }, audio) {
  const graph = [];
  for (const [i, c] of clips.entries()) {
    const offset = c.audio ? (c.soundBegins - c.begins) || 0 : 0;
    const hold = Math.min(sizes[i], Math.max(0, Math.round(-offset * FPS)));
    graph.push(`[${i}:V:0]setpts=PTS-STARTPTS,${SQUARE},scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv444p,fps=30,tpad=start_mode=clone:start=${hold}:stop_mode=clone:stop=-1,trim=end_frame=${sizes[i]}[v${i}]`);
    if (audio) {
      const late = Math.max(0, Math.round(offset * 48000));
      const source = c.audio
        ? `[${i}:a:0]asetpts=PTS-STARTPTS,aresample=48000,${c.mono ? "pan=stereo|c0=c0|c1=c0" : "aformat=channel_layouts=stereo"},` +
          `adelay=${Math.min(late, sizes[i] * 1600)}S:all=1,apad`
        : "anullsrc=r=48000:cl=stereo";
      graph.push(`${source},atrim=end_sample=${sizes[i] * 1600}[a${i}]`);
    }
  }
  graph.push(`[v0][v1]xfade=transition=${effect}:duration=${(overlap / FPS).toFixed(6)}:offset=${((sizes[0] - overlap) / FPS).toFixed(6)},format=yuv420p[v]`);
  if (audio) graph.push(`[a0][a1]acrossfade=ns=${overlap * 1600}[a]`);
  return graph.join(";");
}

export async function transitionVideo(first, second, fields, { fetch, onProgress, signal } = {}) {
  throwIfAborted(signal);
  const effect = videoTransitionEffect(fields.effect), duration = videoOverlap(fields.duration);
  return withTemp(async (dir) => {
    const inputs = ["-filter_complex_threads", "1"], clips = [];
    for (const [i, src] of [first, second].entries()) {
      onProgress?.(`reading clip ${i + 1}/2…`);
      const bytes = await mediaBytes(src, { fetch, signal, noPage: true });
      const file = await writeInput(dir, `clip${i}`, bytes, String(src?.url ?? src));
      clips.push(await measureClip(file, signal));
      inputs.push("-threads", "2", "-i", file);
    }
    const plan = videoTransitionPlan(clips, duration), audio = clips.some((c) => c.audio);
    const encoder = await h264Args({ width: plan.width, height: plan.height, fps: FPS, preset: "veryfast", crf: 18 }, { signal });
    const out = `${dir}/out.mp4`;
    onProgress?.("joining the clips…");
    await ffmpeg([...inputs, "-filter_complex", filters(clips, effect, plan, audio), "-map", "[v]", ...encoder, "-threads", "4",
      ...(audio ? ["-map", "[a]", ...AAC] : []), "-movflags", "+faststart", out], { signal, timeoutMs: 60 * 60_000 });
    return bytesToDataUrl(await readOutput(out), "video/mp4");
  });
}
