import { makeSpeller } from "../face/align.mjs";
import { convolve, decodeLayers } from "../face/temporal.mjs";
import { englishWords } from "./english.mjs";
import { articulator, particles } from "./network.mjs";

/** One clock for a line, the captions, oscillator periods and mouth contacts.
 * Use the same context windows and sub-phone centres as the training script. */
export function voicePlanner(data, phones) {
  const spell = makeSpeller(phones, phones.phones.length, decodeLayers, convolve);
  const parse = englishWords(spell, phones, data.common);
  const predict = articulator(data.filter), delivery = particles(data.delivery);
  const weak = new Set(data.weak.split(" "));
  const names = phones.phones, size = names.length + data.speakers.length + 16;
  const width = data.frequencies + 10, stride = 1 + data.steps * width;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  // A stop's release is reserve than one analysis window. Averaging the
  // different release times in training can erase it altogether. Restore a
  // short attack in the predicted spectrum, leaving the closure in place.
  function release(labels, frames) {
    const steps = data.steps;
    for (let j = 1; j < labels.length - 1; j++) {
      const phone = names[labels[j].id];
      if (!/^[bpdtgk]$/.test(phone)) continue;
      const initial = !labels[j - 1].id, final = !labels[j + 1].id;
      if (!initial && !final && labels[j].index !== 0) continue;
      const voiced = /^[bdg]$/.test(phone);
      const center = voiced ? 0.84 : final ? 0.72 : 0.64;
      const neighbor = (j + (final ? -1 : 1)) * steps * width;
      let level = -3.4;
      for (let k = 0; k < steps; k++) level = Math.max(level, frames[neighbor + k * width + 1]);
      const peak = Math.min(level, -1.55) - (final ? 1.92 : voiced ? 1.52 : 1.43);
      for (let k = 0; k < steps; k++) {
        const b = (j * steps + k) * width;
        const t = ((k + 0.5) / steps - center) / (voiced ? 0.19 : 0.23);
        const boost = clamp(peak - t * t - frames[b + 1], 0, 3.1);
        if (!boost) continue;
        frames[b + 1] += boost;
        for (let c = 10; c < width; c++) frames[b + c] += boost;
      }
    }
  }

  function features(phones, speaker, curve) {
    const input = new Float32Array(phones.length * size);
    // Each preset blends the filter's two corresponding reader channels.
    // Bright uses SLT and CLB. Warm uses BDL and RMS.
    const blend = speaker === 0 ? 0.18 : 0.26;
    let first = 0;
    for (const [j, phone] of phones.entries()) {
      const { id, stress, word, index = 0 } = phone;
      if (!id) first = j + 1;
      let end = j + 1;
      while (phones[end]?.id) end++;
      const p = clamp((j - 1) / Math.max(phones.length - 3, 1), 0, 1);
      function at(start, last) {
        const u = p * last, k = Math.min(last - 1, Math.floor(u));
        return curve[start + k] + (curve[start + k + 1] - curve[start + k]) * (u - k);
      }
      const offset = j * size;
      const last = word ? word.sounds.length - 1 : 0;
      input[offset + id] = 2;
      input[offset + names.length + speaker] = 1 - blend;
      input[offset + names.length + speaker + 2] = blend;
      input.set([
        +(index === 0), +(index === last), +(!!word && !word.key && weak.has(word.word)),
        +(stress === 1), +(stress === 2), index / Math.max(1, last), Math.min(1, last / 6),
        +/^[aeiou]/.test(names[id]), clamp((j - first) / 5, 0, 1), clamp((end - j - 1) / 5, 0, 1),
        +(phones[j - 1]?.id === 0), +(phones[j + 1]?.id === 0),
        2 * p - 1, at(0, 8) / 6, at(9, 4), at(14, 4) + 2.4,
      ], offset + size - 16);
    }
    return input;
  }

  return (text, settings, rate = 1) => {
    const { words, spoken } = parse(text, settings.pronunciations);
    const speaker = settings.speaker === "warm" ? 1 : 0;
    const mode = ["natural", "upbeat", "gentle"].indexOf(settings.delivery);
    const speed = settings.pace * rate / 100;
    const mouthCues = [], segments = [];
    let time = 0, pos = 0;

    // Split at punctuation and at word boundaries on long runs of text.
    // Each phrase gets a whole, coherent delivery from one learned particle.
    while (pos < words.length) {
      const labels = [{ id: 0 }];
      let mark;
      while (pos < words.length) {
        const word = words[pos];
        if (labels.length > 1 && labels.length + word.sounds.length > 56) break;
        pos++;
        for (const [index, [id, stress]] of word.sounds.entries()) labels.push({ id, word, index, stress });
        mark = word.mark;
        if (mark) break;
        if (pos < words.length) {
          const pause = word.key || word.nextKey ? 0.092 : word.acronym ? 0.037 : 0;
          if (pause) labels.push({ id: 0, pause });
        }
      }
      if (labels.at(-1).id === 0) labels.pop();
      labels.push({ id: 0 });
      const end = !mark && pos < words.length ? "," : mark;
      const cadence = end === "!" ? 1 : end === "?" ? 2 : end && end !== "." ? 3 : 0;
      const row = (mode * 4 + cadence) * 3 + (labels.length <= 14 ? 0 : labels.length <= 30 ? 1 : 2);
      const curve = delivery(row, 1);
      const x = features(labels, speaker, curve);
      const y = predict(x, size);
      // Faster speech shortens vowels more easily than it shortens the
      // burst of a K or the breath in an F. Reserve a little more of the
      // same phrase for those sounds. The requested duration stays exact.
      const reserve = 0.85 * clamp(speed - 1, 0, 0.25);
      let spokenTime = 0, adjusted = 0;
      const durations = labels.map(({ id, pause, word }, j) => {
        if (!id) return pause || (!j ? 0.054 : pos === words.length ? 0.105 : cadence === 3 ? 0.096 : 0.195);
        const predicted = 0.08 * clamp(Math.exp(y[j * stride]), 0.32, 3.2) * (word.key ? 1.13 : 1);
        const held = reserve && /^(hh|t|p|k|ch|f|th|s|sh)$/.test(names[id]) ? 1 + reserve : 1;
        spokenTime += predicted;
        adjusted += predicted * held;
        return predicted * held;
      });
      const scale = adjusted ? spokenTime / adjusted : 1;
      const times = new Float64Array(labels.length * data.steps);
      const frames = new Float32Array(times.length * width);
      for (const [j, label] of labels.entries()) {
        const { id, word, index } = label;
        const last = j === labels.length - 1;
        const offset = j * stride;
        const dt = durations[j] * (id ? scale : 1) / speed;
        if (word && index === 0) word.start = time;
        if (word && index === word.sounds.length - 1) word.end = time + dt;
        mouthCues.push({ id, value: phones.shapes[id], start: time, end: time + dt, mark: last ? end || "" : "" });
        for (let k = 0; k < data.steps; k++) {
          const step = j * data.steps + k;
          times[step] = time + (k + 0.5) / data.steps * dt;
          const a = offset + 1 + k * width, b = step * width;
          frames.set(y.subarray(a, a + width), b);
          frames[b] += x[(j + 1) * size - 3] * 6;
          if (!id) {
            frames[b + 1] = Math.min(-6, frames[b + 1]) - 2 * Math.sin(Math.PI * (k + 0.5) / data.steps);
            frames[b + 2] = 0;
            frames.fill(1, b + 3, b + 10);
          }
        }
        time += dt;
      }
      // The question particle's last pitch value belongs on the final vowel.
      // A following unvoiced consonant cannot carry a pitch rise.
      if (cadence === 2) {
        const peak = labels.findLastIndex(({ id }) => /^[aeiou]/.test(names[id]));
        if (peak > 0) {
          const pivot = peak * data.steps + (data.steps >> 1);
          const rise = clamp(curve[8] - frames[pivot * width], 0, 3);
          for (let k = pivot - data.steps; k < times.length; k++) {
            const u = clamp(1 + (k - pivot) / data.steps, 0, 1);
            frames[k * width] += rise * u * u * (3 - 2 * u);
          }
        }
      }
      release(labels, frames);
      segments.push({ times, frames, row });
    }
    return { duration: time, hz: data.speakers[speaker], mouthCues, expressions: [], spoken, words, segments };
  };
}
