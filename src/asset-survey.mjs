/**
 * Runs in an empty, offline browser page. Only measurements and optional
 * reduced pictures come back. Nothing from the game runs in this page.
 */
export async function assetSurvey(previews = {}, videos = {}) {
  const round = (n) => +n.toFixed(3);
  function canvas(image, side) {
    const scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(image.naturalWidth * scale));
    c.height = Math.max(1, Math.round(image.naturalHeight * scale));
    return c.getContext("2d", { willReadFrequently: true });
  }
  function pixels(image, side) {
    const ctx = canvas(image, side);
    const { width, height } = ctx.canvas;
    ctx.drawImage(image, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height);
  }
  // Estimate the occupied rectangle and palette without ever reading back a
  // full-size canvas. Transparent padding should not count as a black border.
  function appearance(image) {
    const { data, width: w, height: h } = pixels(image, 96);
    const colors = new Map();
    let x0 = w, y0 = h, x1 = 0, y1 = 0, visible = 0, alpha = false;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 255) alpha = true;
      if (a < 12) continue;
      const x = (i / 4) % w, y = Math.floor(i / 4 / w);
      x0 = Math.min(x, x0); y0 = Math.min(y, y0);
      x1 = Math.max(x + 1, x1); y1 = Math.max(y + 1, y1);
      visible++;
      const key = (data[i] >> 5) * 64 + (data[i + 1] >> 5) * 8 + (data[i + 2] >> 5);
      const bucket = colors.get(key) || [0, 0, 0, 0];
      bucket[0] += a;
      for (let c = 0; c < 3; c++) bucket[1 + c] += a * data[i + c];
      colors.set(key, bucket);
    }
    const palette = [...colors.values()].sort((a, b) => b[0] - a[0]).slice(0, 4)
      .map(([n, ...rgb]) => "#" + rgb.map((v) => Math.round(v / n).toString(16).padStart(2, "0")).join(""));
    const sx = image.naturalWidth / w, sy = image.naturalHeight / h;
    const bounds = visible ? [Math.floor(x0 * sx), Math.floor(y0 * sy), Math.ceil(x1 * sx), Math.ceil(y1 * sy)] : null;
    return { palette, alpha, bounds, coverage: round(visible / (w * h)) };
  }
  async function picture(name, src) {
    const image = new Image();
    image.src = src;
    await image.decode();
    const info = { width: image.naturalWidth, height: image.naturalHeight };
    try { Object.assign(info, appearance(image)); } catch { /* still know the dimensions */ }
    if (!Object.hasOwn(previews, name)) return info;
    try {
      if (previews[name]) { image.src = previews[name]; await image.decode(); }
      const ctx = canvas(image, 640), { width, height } = ctx.canvas;
      ctx.fillStyle = "#888";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(image, 0, 0, width, height);
      info.preview = ctx.canvas.toDataURL("image/jpeg", .82);
    } catch { /* the model can still have the complete prepared picture */ }
    return info;
  }
  // Read the authored cue table in source sample units, before Web Audio
  // resamples or takes ownership of the buffer. Skip arbitrary comment data.
  function wave(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const tag = (i) => String.fromCharCode(...bytes.subarray(i, i + 4));
    if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return {};
    const uint = (i) => view.getUint32(i, true);
    const end = Math.min(bytes.length, 8 + uint(4));
    const points = [], labels = new Map();
    let rate, stride, size, channels, pcm;
    for (let p = 12; p + 8 <= end;) {
      const key = tag(p), len = uint(p + 4), a = p + 8, b = a + len;
      if (b > end) break;
      if (key === "fmt " && len >= 16) {
        pcm = [1, 3, 65534].includes(view.getUint16(a, true));
        channels = view.getUint16(a + 2, true);
        rate = uint(a + 4);
        stride = view.getUint16(a + 12, true);
      } else if (key === "data") size = len;
      else if (key === "cue " && len >= 4) {
        const count = Math.min(uint(a), 256 - points.length);
        for (let i = 0, k = a + 4; i < count && k + 24 <= b; i++, k += 24)
          if (tag(k + 8) === "data") points.push([uint(k), uint(k + 20)]);
      } else if (key === "LIST" && len >= 4 && tag(a) === "adtl") {
        for (let k = a + 4; k + 8 <= b && labels.size < 256;) {
          const n = uint(k + 4), next = k + 8 + n;
          if (next > b) break;
          if (tag(k) === "labl" && n > 4 && n <= 132) {
            const label = new TextDecoder().decode(bytes.subarray(k + 12, next)).replace(/\0+$/, "").trim();
            if (/^[\p{L}\p{N} _.,'-]{1,40}$/u.test(label)) labels.set(uint(k + 8), label);
          }
          k = next + (n & 1);
        }
      }
      p = b + (len & 1);
    }
    if (!rate || !channels || !stride || !size || !pcm) return {};
    const seconds = size / stride / rate;
    const cues = points.filter(([, sample]) => sample <= size / stride).map(([id, sample]) => ({
      id, time: round(sample / rate), ...(labels.has(id) && { label: labels.get(id) }),
    })).sort((a, b) => a.time - b.time);
    return { seconds: round(seconds), channels, ...(cues.length && { cues }) };
  }
  // Ten-millisecond RMS windows across all channels. These are estimates of
  // activity and sharp attacks, not a transcription, musical beats or words.
  function levels(buffer) {
    const step = Math.max(1, Math.round(buffer.sampleRate / 100));
    const samples = Array.from({ length: buffer.numberOfChannels }, (_, j) => buffer.getChannelData(j));
    const frames = new Float32Array(Math.ceil(buffer.length / step));
    let peak = 0;
    for (let i = 0; i < frames.length; i++) {
      const a = i * step, b = Math.min(buffer.length, a + step);
      let power = 0;
      for (const channel of samples) for (let j = a; j < b; j++) power += channel[j] ** 2;
      frames[i] = Math.sqrt(power / ((b - a) * samples.length));
      peak = Math.max(peak, frames[i]);
    }
    if (!Number.isFinite(peak)) return {};
    const seconds = (i) => round(Math.min(i * step / buffer.sampleRate, buffer.duration));
    const energy = Array.from({ length: Math.min(16, frames.length) }, (_, i) => {
      const n = Math.min(16, frames.length), start = Math.floor(i * frames.length / n), stop = Math.floor((i + 1) * frames.length / n);
      let sum = 0;
      for (let j = start; j < stop; j++) sum += frames[j] ** 2;
      return peak ? Math.round(9 * Math.sqrt(sum / (stop - start)) / peak) : 0;
    });
    const gate = Math.max(0.001, peak * .08), runs = [], attacks = [];
    let previous = 0;
    for (let i = 0; i < frames.length; i++) {
      const value = frames[i];
      if (value >= gate) {
        const last = runs.at(-1);
        if (!last || i - last[1] >= 10) runs.push([i, i + 1]);
        else last[1] = i + 1;
        if (value - previous > .14 * peak && value > previous * 1.7 && i - (attacks.at(-1) ?? -100) >= 10) attacks.push(i);
      }
      previous = Math.max(value, previous * .75);
    }
    // Cover the entire file, including a quiet ending, even on long tracks.
    const spread = (all, cap) => all.length <= cap ? all : Array.from({ length: cap }, (_, i) => all[Math.round(i * (all.length - 1) / (cap - 1))]);
    return { energy, activity: spread(runs, 128).map((r) => r.map(seconds)), onsets: spread(attacks, 256).map(seconds) };
  }
  // A metadata-only read gives a usable clock for long or compressed audio
  // without allocating the decoded waveform. The playtest clock is frozen.
  async function duration(src) {
    const audio = new Audio();
    audio.preload = "metadata";
    try {
      return await new Promise((resolve) => {
        const finish = () => resolve(Number.isFinite(audio.duration) && audio.duration > 0 ? { seconds: round(audio.duration) } : {});
        audio.onloadedmetadata = audio.onerror = finish;
        AbortSignal.timeout(2500).addEventListener("abort", finish, { once: true });
        audio.src = src;
      });
    } finally {
      audio.onerror = audio.onloadedmetadata = null;
      audio.removeAttribute("src");
      audio.load();
    }
  }
  async function sound(src) {
    const comma = src.indexOf(",");
    if (comma < 0 || !/;base64$/i.test(src.slice(0, comma))) return duration(src);
    const wav = src.slice(comma + 1, comma + 6) === "UklGR"; // RIFF
    const meta = wav ? {} : await duration(src);
    // Use a lower file-size limit for compressed files of unknown duration.
    if (meta.seconds > 600 || !wav && !meta.seconds && src.length > 16 * 1024 * 1024) return meta;
    const raw = atob(src.slice(comma + 1)), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = raw.charCodeAt(i);
    const info = wav ? wave(bytes) : meta;
    if (info.seconds > 600 || !info.seconds && bytes.length > 12 * 1024 * 1024) return info.seconds ? info : duration(src);
    try {
      const context = new OfflineAudioContext(1, 1, 16000);
      const audio = await context.decodeAudioData(bytes.buffer);
      if (!(audio.duration > 0) || !audio.numberOfChannels) return info;
      info.seconds = round(audio.duration);
      info.channels = audio.numberOfChannels;
      if (audio.duration <= 600) Object.assign(info, levels(audio));
    } catch { /* still use the metadata and the original playable audio */ }
    return info;
  }
  async function movie({ stills, seconds }) {
    const changes = [];
    let previous;
    for (let i = 0; i < stills.length; i++) {
      const frame = new Image();
      frame.src = stills[i];
      await frame.decode();
      const { data } = pixels(frame, 32);
      if (previous && data.length === previous.length) {
        let sum = 0;
        for (let k = 0; k < data.length; k += 4)
          for (let c = 0; c < 3; c++) sum += Math.abs(data[k + c] - previous[k + c]);
        const change = sum / (data.length * .75 * 255);
        if (change >= .06) changes.push([round(i * seconds / stills.length), round(change)]);
      }
      previous = data;
    }
    return { samples: stills.length, changes: changes.sort((a, b) => b[1] - a[1]).slice(0, 6).sort((a, b) => a[0] - b[0]) };
  }
  const result = {};
  for (const [name, src] of Object.entries(window.art)) {
    try { result[name] = name === "audio" ? await sound(src) : await picture(name, src); }
    catch { /* a failed measurement must not drop a usable reference */ }
  }
  for (const [name, video] of Object.entries(videos)) {
    try { result[name] = await movie(video); } catch { /* duration and dimensions remain */ }
  }
  return result;
}
