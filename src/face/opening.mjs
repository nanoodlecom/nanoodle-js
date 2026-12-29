/** Predict a lip separation curve from the resolved mouth cues, including
 * any user edits. The data are paired audio and upper/lower lip sensors.
 * Only the jaw is influenced. The rig still owns the articulation and seal. */
import { OPENING } from "../page-assets/face/opening.mjs";
import { decodeLayers, convolve } from "./temporal.mjs";

let layers;
const clamp = (x) => Math.min(1, Math.max(0, x));

export function openingEnvelope(rows, pcm, rms, signal) {
  if (rms < 0.0001 || !rows.some((r) => r.pose?.jawOpen)) return;
  const { names } = OPENING;
  layers ??= decodeLayers(OPENING.layers);
  const channels = names.length + 1,
    n = Math.ceil(pcm.length / 160);
  const x = new Float32Array(n * channels);
  for (let i = 0, c = 0; i < n; i++) {
    while (c + 1 < rows.length && i * 0.01 >= rows[c].end) c++;
    const j = i * channels;
    x[j + names.indexOf(rows[c].value)] = 1;
    let power = 0;
    const start = Math.max(0, i * 160 - 200);
    const end = Math.min(pcm.length, i * 160 + 200);
    for (let k = start; k < end; k++) power += pcm[k] * pcm[k];
    const log = Math.log(Math.sqrt(power / 400) / rms + 0.015) * 0.48;
    x[j + names.length] = Math.min(1, Math.max(-1, log));
  }
  const opening = convolve(x, channels, layers, signal);
  // One low-pass binomial pass suppresses frame-level flicker. Read at the
  // voice clock, including sub-frame edits, without adding a time offset.
  const smooth = opening.map((v, i) => clamp(((opening[i - 1] ?? v) + 2 * v + (opening[i + 1] ?? v)) * 0.25));
  return (time) => {
    const a = Math.min(n - 1, time * 100);
    const k = Math.floor(a);
    return smooth[k] + (a - k) * ((smooth[k + 1] ?? smooth[k]) - smooth[k]);
  };
}
