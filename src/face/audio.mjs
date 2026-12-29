import { base64ToBytes, bytesToBase64, dataUrlBytes } from "../data-url.mjs";
import { invalid } from "./file.mjs";

/** Runs in an isolated browser page. Decoding into a 16 kHz offline context
 * handles PCM WAV, MP3 and other audio supported by the user's Chromium. */
export async function decodeVoice(encoded) {
  try {
    const text = atob(encoded);
    const context = new OfflineAudioContext(1, 1, 16000);
    const buffer = await context.decodeAudioData(Uint8Array.from(text, (c) => c.charCodeAt(0)).buffer);
    if (buffer.duration < 0.05 || buffer.duration > 60 || buffer.sampleRate !== 16000) return { length: true };
    const samples = new Float32Array(buffer.length);
    for (let i = 0; i < buffer.numberOfChannels; i++) {
      const c = buffer.getChannelData(i);
      for (let j = 0; j < samples.length; j++) samples[j] += c[j] / buffer.numberOfChannels;
    }
    if (!samples.every(Number.isFinite)) return {};
    const raw = new Uint8Array(samples.buffer);
    let s = "";
    for (let j = 0; j < raw.length; j += 16384) s += String.fromCharCode(...raw.subarray(j, j + 16384));
    return { pcm: btoa(s) };
  } catch {
    return {};
  }
}

function audioPage(encoded, decodeVoice) {
  const decode = () => decodeVoice(encoded);
  window.__kit = { decode };
  if (parent !== window) {
    addEventListener("message", async (e) => {
      if (e.source === parent && e.data?.kit === "decode")
        parent.postMessage({ kit: "done", value: await decode() }, "*");
    });
    parent.postMessage({ kit: "ready" }, "*");
  }
}

export function voiceFile(url) {
  if (typeof url !== "string" || url.length > 18 * 1024 * 1024) invalid("Use one audio file up to 12 MB.");
  const { mime, bytes } = dataUrlBytes(url);
  if (!/^audio\/[a-z0-9.+-]+$/i.test(mime) || !bytes.length || bytes.length > 12 * 1024 * 1024)
    invalid("Give Lip Sync 3D one audio file up to 12 MB, such as WAV or MP3.");
  const encoded = bytesToBase64(bytes);
  return { url: "data:" + mime.toLowerCase() + ";base64," + encoded, encoded };
}

export async function samplesOf(play, encoded) {
  const html =
    "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'\"><script>(" +
    audioPage +
    ')("' +
    encoded +
    '",' +
    decodeVoice +
    ")</script>";
  const result = await play(html, "decode", []);
  if (result?.length) invalid("Use a line of dialogue between 0.05 and 60 seconds.");
  if (typeof result?.pcm === "string" && result.pcm.length <= 5120000) {
    const data = base64ToBytes(result.pcm);
    if (data.length % 4 === 0 && data.length >= 3200) {
      const samples = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
      if (samples.every(Number.isFinite)) return samples;
    }
  }
  invalid("Could not decode this voice. Try a PCM WAV file.");
}
