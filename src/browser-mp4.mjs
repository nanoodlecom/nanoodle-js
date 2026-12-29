// For short H.264 edits, take timing from the sample tables. Replaying each
// source into a real-time MediaRecorder can stretch a 15 s sequence to 20 s
// on a busy computer. The caller keeps that fallback for other formats.
// Leave the recorder available if a browser advertises a codec that stalls.
const STALL_MS = 30000;

export class MediaStallError extends Error {
  constructor() {
    super("The browser stopped processing the video. Keep this tab visible and try again with a shorter clip.");
  }
}

// A platform codec can stop responding before it settles its promise. Abort
// promptly on Stop and release listeners on success, failure or timeout.
export async function waitForMedia(work, signal, timeout = STALL_MS, progress) {
  let timer, abort;
  const limit = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once:true });
    // A slow flush may still be delivering frames. Only expire an idle codec.
    let last = progress?.();
    function check() {
      const count = progress?.();
      if (count === last) return reject(new MediaStallError());
      last = count;
      timer = setTimeout(check, timeout);
    }
    timer = setTimeout(check, timeout);
  });
  try { return await Promise.race([work, limit]); }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

// Yield while the codec drains. Do not wait for output before flush, since
// codecs may hold a few frames internally until the end of the stream.
async function waitForRoom(full, signal) {
  const start = performance.now();
  while (full()) {
    if (performance.now() - start > STALL_MS) throw new MediaStallError();
    await new Promise(resolve => setTimeout(resolve, 4));
    signal?.throwIfAborted();
  }
}

const RATE = 48000;
const opus = { codec:"opus", sampleRate:RATE, numberOfChannels:2, bitrate:128000 };

function indexClip(mp4, bytes, skip) {
  const { tracks:[track], sound } = mp4.parseMp4(bytes, true);
  const { width, height, timescale, codecCfg:cfg, samples } = track;
  const ticks = samples[0]?.dur;
  if (track.transformed || !timescale || !ticks || !samples[0].sync || timescale / ticks > 60 ||
      !width || !height || width % 2 || height % 2 || width * height > 1920 * 1080 ||
      !cfg || String.fromCharCode(...cfg.subarray(4, 8)) !== "avcC") throw new Error("Unsupported video track");
  // Accept only complete constant-rate tracks. An edit list may account for
  // B-frame preroll but must not cut the start or end of the shot.
  const start = samples[0].cts;
  const indices = new Set();
  for (const [i, s] of samples.entries()) {
    const pts = i * ticks + s.cts;
    const frame = (pts - start) / ticks;
    if (s.dur !== ticks || !Number.isInteger(frame) || frame < 0 || frame >= samples.length ||
        indices.has(frame) || pts < track.editStart || pts >= track.editEnd ||
        s.offset + s.size > bytes.length) throw new Error("Unsupported frame timing");
    indices.add(frame);
  }
  const codec = "avc1." + Array.from(cfg.subarray(9, 12), n => n.toString(16).padStart(2, "0")).join("");
  const drop = skip && samples.length > 1 ? 1 : 0;
  return { bytes, track, sound, config:{codec, description:cfg.subarray(8)}, drop, count:samples.length - drop,
    fps:timescale / ticks, ticks };
}

function append(buffers, chunk, dur) {
  const bytes = new Uint8Array(chunk.byteLength);
  chunk.copyTo(bytes);
  return { bufIdx:buffers.push(bytes)-1, offset:0, size:bytes.length, dur, cts:0, sync:chunk.type === "key" };
}

// Feed samples in decode order and consume frames in presentation order.
// A frame belongs to the callback only until it returns, including on Stop.
async function decodePictures(clip, signal, paint, encoder) {
  const { samples, width, height } = clip.track;
  let shown = 0, failure;
  const decoder = new VideoDecoder({
    error(e) { failure = e; },
    output(frame) {
      try {
        if (signal?.aborted || failure) return;
        const index = shown++;
        if (index < clip.drop) return;
        if (frame.displayWidth !== width || frame.displayHeight !== height) throw new Error("Unexpected display size");
        paint(frame, index);
      } catch (e) { failure = e; }
      finally { frame.close(); }
    },
  });
  try {
    decoder.configure(clip.config);
    const full = () => !failure && (decoder.decodeQueueSize > 8 || encoder?.encodeQueueSize > 8);
    for (const [index,s] of samples.entries()) {
      signal?.throwIfAborted();
      if (full()) await waitForRoom(full, signal);
      if (failure) throw failure;
      const timestamp = s.timestamp ?? Math.round((index + (s.cts - samples[0].cts) / clip.ticks) * 1e6 / clip.fps);
      decoder.decode(new EncodedVideoChunk({ timestamp, type:s.sync ? "key" : "delta",
        data:clip.bytes.subarray(s.offset, s.offset+s.size) }));
    }
    await waitForMedia(decoder.flush(), signal, STALL_MS, () => shown);
    signal?.throwIfAborted();
    if (failure) throw failure;
    if (shown !== samples.length) throw new Error("Some frames did not decode");
  } finally { if (decoder.state !== "closed") decoder.close(); }
}

// Some paused WebKit video surfaces give Game the same green picture after
// every seek. Read the original samples of short clips in a single pass.
export async function gameVideoStills(mp4, bytes, { count, side, signal, parseWebM }) {
  signal?.throwIfAborted();
  if (!globalThis.VideoDecoder || bytes.length > 64 * 1024 * 1024) return null;
  const webm = bytes[0] === 0x1a ? parseWebM(bytes) : null;
  const clip = webm ? { bytes, track:webm, config:webm.webmConfig, sound:webm.sound, drop:0 } : indexClip(mp4, bytes, false);
  const { width, height } = clip.track;
  const duration = webm ? webm.editEnd / webm.timescale : clip.count / clip.fps;
  if (duration > 60) return null;
  const scale = Math.min(1, side / Math.max(width, height));
  const canvas = document.createElement("canvas"), stills = [];
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently:true });
  // Match native seeks at i * duration / count. A short clip can use a
  // picture more than once, without retaining decoded frames or resizing twice.
  let cursor = 0;
  function wanted() {
    if (!webm) return Math.floor(stills.length * clip.count / count);
    // WebM need not have a constant frame rate. Move to the last picture
    // at or before each requested time, walking the timeline only once.
    const time = stills.length * webm.editEnd / count;
    while (cursor + 1 < webm.samples.length && webm.samples[cursor + 1].timestamp <= time) cursor++;
    return cursor;
  }
  await decodePictures(clip, signal, (frame, index) => {
    // Decoding can continue after the last selected picture. Asking for
    // time == duration would append a spurious final WebM frame and shift
    // the timeline of every cue that uses the number of samples.
    if (stills.length >= count || index !== wanted()) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
    if (!ctx.getImageData(0, 0, 1, 1).data[3]) throw new Error("Could not draw the decoded picture");
    const picture = canvas.toDataURL("image/jpeg", 0.8);
    do { stills.push(picture); } while (stills.length < count && index === wanted());
  });
  if (stills.length !== count) return null;
  return { width, height, seconds:Math.round(duration * 100) / 100, sound:clip.sound, stills };
}

async function encodeShots(clips, buffers, writer, signal, progress) {
  const { fps, ticks, track:{width, height, timescale} } = clips[0];
  const settings = { codec:"avc1.42E034", width, height, framerate:fps,
    bitrate:Math.max(200000, width * height * fps / 5), avc:{format:"avc"}, latencyMode:"quality" };
  if (!(await waitForMedia(VideoEncoder.isConfigSupported(settings), signal)).supported) throw new Error("No H.264 encoder");
  const output = [], canvas = new OffscreenCanvas(width,height);
  const ctx = canvas.getContext("2d", {alpha:false});
  let failure, description, frames = 0;
  const error = e => { failure = e; };
  const time = n => Math.round(n * 1e6 / fps);
  const encoder = new VideoEncoder({ error, output(chunk, meta) {
    if (meta.decoderConfig?.description) description = new Uint8Array(meta.decoderConfig.description);
    // WebKit may truncate 1041667 µs to 1041666 on a 24 fps clip.
    // Check the sequence here. The output durations still use exact MP4 ticks.
    if (!Number.isSafeInteger(chunk.timestamp) || Math.abs(chunk.timestamp - time(output.length)) > 1)
      return error(new Error("Unexpected encoder frame order"));
    output.push(append(buffers, chunk, ticks));
  }});
  try {
    encoder.configure(settings);
    for (const [i,clip] of clips.entries()) {
      signal?.throwIfAborted();
      progress?.(`combining clip ${i+1}/${clips.length}…`);
      await decodePictures(clip, signal, (frame, index) => {
        if (failure) throw failure;
        const w = frame.displayWidth, h = frame.displayHeight;
        if (w !== width || h !== height) {
          const scale = Math.min(width / w, height / h);
          ctx.fillRect(0,0,width,height);
          ctx.drawImage(frame,(width-w*scale)/2,(height-h*scale)/2,w*scale,h*scale);
        }
        const source = w === width && h === height ? frame : canvas;
        const next = new VideoFrame(source, { timestamp:time(frames), duration:time(frames+1)-time(frames) });
        try { encoder.encode(next, { keyFrame:index === clip.drop }); }
        finally { next.close(); }
        frames++;
      }, encoder);
    }
    await waitForMedia(encoder.flush(), signal, STALL_MS, () => output.length);
  } finally { if (encoder.state !== "closed") encoder.close(); }
  if (failure) throw failure;
  if (output.length !== frames || !description) throw new Error("Incomplete video");
  const { box, fullbox, u16, u32 } = writer;
  const avc1 = box("avc1", new Uint8Array(6), u16(1), new Uint8Array(16),
    u16(width), u16(height), u32(0x480000), u32(0x480000), u32(0), u16(1),
    new Uint8Array(32), u16(24), u16(0xffff), box("avcC",description));
  return { kind:"video", width, height, timescale, samples:output,
    stsdRaw:fullbox("stsd",0,0,u32(1),avc1) };
}


async function encodeSound(clips, music, loop, duration, buffers, writer, signal) {
  const context = new OfflineAudioContext(2, Math.round(duration * RATE), RATE);
  let start = 0;
  for (const clip of clips) {
    signal?.throwIfAborted();
    const length = clip.count / clip.fps;
    if (music || clip.audio) {
      const src = context.createBufferSource();
      const data = music || clip.bytes;
      src.buffer = await waitForMedia(context.decodeAudioData(data.slice().buffer), signal);
      src.loop = !!music && loop;
      src.connect(context.destination);
      src.start(start, clip.drop / clip.fps, length);
    }
    start += length;
  }
  const mix = await waitForMedia(context.startRendering(), signal);
  const samples = [];
  let failure, preSkip;
  const encoder = new AudioEncoder({ error:e => { failure = e; }, output(chunk, meta) {
    const header = meta.decoderConfig?.description;
    if (header) preSkip = new DataView(header).getUint16(10, true); // OpusHead is little endian.
    const ticks = Math.min(960, mix.length - samples.length * 960);
    if (ticks > 0) samples.push(append(buffers, chunk, ticks));
  }});
  try {
    encoder.configure(opus);
    // One 20 ms Opus packet per block. The final packet may contain padding.
    const pcm = new Float32Array(1920);
    // A minute of audio is 3,000 packets. Submit at most 640 ms at a time.
    const full = () => !failure && encoder.encodeQueueSize >= 32;
    for (let offset = 0; offset < mix.length; offset += 960) {
      signal?.throwIfAborted();
      if (full()) await waitForRoom(full, signal);
      if (failure) throw failure;
      pcm.fill(0);
      for (let c = 0; c < 2; c++) mix.copyFromChannel(pcm.subarray(960*c,960*(c+1)), c, offset);
      const data = new AudioData({ format:"f32-planar", sampleRate:RATE, numberOfFrames:960, numberOfChannels:2,
        timestamp:offset * 1e6 / RATE, data:pcm });
      try { encoder.encode(data); } finally { data.close(); }
    }
    await waitForMedia(encoder.flush(), signal, STALL_MS, () => samples.length);
  } finally { if (encoder.state !== "closed") encoder.close(); }
  if (failure) throw failure;
  if (preSkip == null || samples.length !== Math.ceil(mix.length / 960)) throw new Error("Incomplete audio");
  // Stereo mapping family 0. https://opus-codec.org/docs/opus_in_isobmff.html
  const { box, fullbox, u16, u32 } = writer;
  const dOps = box("dOps", Uint8Array.of(0,2), u16(preSkip), u32(RATE), u16(0), Uint8Array.of(0));
  const entry = box("Opus", new Uint8Array(6), u16(1), new Uint8Array(8),
    u16(2), u16(16), u32(0), u32(RATE*65536), dOps);
  return { kind:"audio", timescale:RATE, stsdRaw:fullbox("stsd",0,0,u32(1),entry), samples };
}

/** Return a timed MP4, or null when this job needs the real-time recorder. */
export async function editMp4Timeline(mp4, inputs, { dedup, music, loop, signal, onProgress } = {}) {
  signal?.throwIfAborted();
  if (!inputs.length || !globalThis.VideoDecoder || !globalThis.VideoEncoder || !globalThis.OffscreenCanvas ||
      inputs.reduce((sum,b) => sum+b.length, music?.length || 0) > 64 * 1024 * 1024) return null;
  const clips = inputs.map((b,i) => indexClip(mp4, b, dedup && i > 0));
  const { fps,track } = clips[0];
  const duration = clips.reduce((sum,c) => sum + c.count / c.fps, 0);
  if (duration > 60 || clips.some(c => c.fps !== fps)) return null;
  if (!music) for (const c of clips) {
    c.audio = mp4.parseMp4(c.bytes).tracks.some(t => t.kind === "audio");
  }
  // A B-frame track may start decoding before its first visible frame. Keep its
  // edit only when it starts exactly there. indexClip has checked every frame.
  if (music && (clips.length !== 1 || track.samples[0].cts !== (track.edit?.start ?? 0))) return null;
  const buffers = [], tracks = [];
  if (music || clips.some(c => c.audio)) {
    if (!globalThis.AudioEncoder || !document.createElement("video").canPlayType('video/mp4;codecs="avc1.42E01E,opus"') ||
        !(await waitForMedia(AudioEncoder.isConfigSupported(opus), signal)).supported) return null;
    tracks.push(await encodeSound(clips, music, !!loop, duration, buffers, mp4.writer, signal));
  }
  if (music) {
    // Soundtrack can retain the picture without a second generation loss.
    track.start = track.samples[0].cts;
    const bufIdx = buffers.push(inputs[0])-1;
    for (const s of track.samples) s.bufIdx = bufIdx;
    tracks.unshift(track);
  } else {
    tracks.unshift(await encodeShots(clips, buffers, mp4.writer, signal, onProgress));
  }
  signal?.throwIfAborted();
  return mp4.writer.writeMp4(buffers, tracks);
}
