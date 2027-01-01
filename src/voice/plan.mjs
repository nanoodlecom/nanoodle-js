import { makeSpeller } from "../face/align.mjs";
import { convolve, decodeLayers } from "../face/temporal.mjs";
import { englishWords } from "./english.mjs";
import { articulator, particles, pulseBank, sequenceLayers, voiceKey, voiceLayers } from "./network.mjs";

/** One clock for a line, the captions, oscillator periods and mouth contacts.
 * Use the same context windows and sub-phone centres as the training script. */
export function voicePlanner(data, phones, bank = pulseBank(data), reportGesture) {
  const spell = makeSpeller(phones, phones.phones.length, layers => {
    const select = sequenceLayers(phones, voiceLayers(phones.counts)(layers));
    return word => select(voiceKey(word));
  }, convolve);
  const parse = englishWords(spell, phones, data.common);
  const predict = articulator(data.filter), delivery = particles(data.delivery);
  const accent = data.accents && particles(data.accents);
  const gestures = new Map();
  // Global scalars learned on separate readings. The phrase and syllable
  // trajectories themselves always come from the actor's ParticleGAN rows.
  const { timing = 1, stress = 0, phraseEnd = 0, articulation = 1, melody = 1,
    emphasis = 1, movement = data.accents?.movement ?? 1, landing = 0,
    dynamics = 0, accentGain = 0, linkage = 0, phrasing = 0, projection = 0, register = 0 } = data.performance || {};
  const { sLength = 0, sValley = 0, stopRelease = 0, stopFocus = 0, stopHold = 1 } = data.performance || {};
  const weak = new Set(data.weak.split(" "));
  const forms = new Set(data.reductions || []);
  const names = phones.phones, size = names.length + data.profiles.length + 16;
  const width = data.frequencies + 10, stride = 1 + data.steps * width;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  const curves = new Map();
  const classes = data.delivery.cues?.kinds?.map(group => new Set(group.split(" ")));
  const ranker = data.delivery.cues?.layers && decodeLayers(data.delivery.cues.layers);
  const beats = data.accents?.rank?.layers && decodeLayers(data.accents.rank.layers);
  for (const net of [ranker, beats]) {
    if (net) for (const layer of net.slice(0, -1)) layer.slope = 0.1;
  }
  // A speech-sound model can rank the available performances instead of a
  // fixed list of sound groups. Only the winning ParticleGAN row is played.
  function preparePreference(x, speaker) {
    const length = x.length / size, count = length - 2;
    for (let i = 0; i < length; i++) {
      const offset = i * size + names.length;
      x.fill(0, offset, offset + data.profiles.length);
      x[offset + speaker] = 1;
      x.set([Math.min(count / 45, 1.5), Math.log1p(count) / 4, 1], (i + 1) * size - 3);
    }
    return count;
  }

  function preference(x, speaker) {
    const count = preparePreference(x, speaker);
    const y = convolve(x, size, ranker);
    const { sigma, center } = data.delivery.cues;
    const target = new Float64Array(19);
    for (let k = 0; k < target.length; k++) {
      const col = k < 9 ? 0 : k < 14 ? 1 : 2;
      const pos = k - [0, 9, 14][col];
      let sum = 0, mass = 0;
      for (let j = 0; j < count; j++) {
        const z = (j * (col ? 4 : 8) / Math.max(1, count - 1) - pos) / sigma;
        const w = Math.exp(-0.5 * z * z);
        sum += y[(j + 1) * 3 + col] * w;
        mass += w;
      }
      target[k] = sum / Math.max(1e-9, mass) - center[k];
    }
    return target;
  }
  const takeSize = data.delivery.mean.length;
  const { pitchDetail = 0.6, paceDetail = 0.5, levelDetail = 0.6 } = data.performance || {};
  // The 35-value delivery generator couples the original 19 targets
  // with 16 finer gestures. Each deviation peaks halfway between two
  // targets and has zero slope at their centres.
  function between(curve, start, last, p) {
    const u = p * last, k = Math.min(last - 1, Math.floor(u));
    const base = curve[start + k] + (curve[start + k + 1] - curve[start + k]) * (u - k);
    if (curve.length !== 35) return base;
    const pos = start === 0 ? 19 : start === 9 ? 27 : 31;
    const gain = start === 0 ? pitchDetail : start === 9 ? paceDetail : levelDetail;
    return base + gain * curve[pos + k] * Math.sin(Math.PI * (u - k)) ** 2;
  }
  // Rank alternate performances by fit, then reward a perceptible change
  // from every earlier choice. Keep an entire ParticleGAN row each time.
  // Do not reseed the pulse bank or trade the character for another one.
  function alternate(takes, count, first, costs, ordinal) {
    const { variety = 1.45, pace = 1, ending = 1 } = data.alternates || {};
    const picked = [first];
    const nearest = new Float64Array(count).fill(Infinity);
    const penalty = new Float64Array(count);
    for (let turn = 0; turn < ordinal; turn++) {
      const base = picked[turn] * takeSize;
      let best = Infinity, candidate = first;
      for (let i = 0; i < count; i++) {
        if (picked.includes(i)) continue;
        const p = i * takeSize;
        let pitch = 0, timing = 0, level = 0, rate = 0;
        for (let k = 0; k < 19; k++) {
          const d = takes[p + k] - takes[base + k];
          if (k < 9) pitch += d * d / 9;
          else if (k < 14) { timing += d * d / 5; rate += d / 5; }
          else level += d * d / 5;
        }
        if (takeSize === 20) pitch += (register * (takes[p + 19] - takes[base + 19])) ** 2;
        const distance = pitch + 16 * timing + 0.42 * level;
        nearest[i] = Math.min(nearest[i], distance);
        if (!turn) {
          const end = takes[p + 8] - takes[base + 8];
          penalty[i] = (costs ? costs[i] - costs[first] : 0.55 * distance)
            + ending * 0.21 * end * end + pace * 125 * rate * rate;
        }
        const score = penalty[i] + variety * 4 * Math.exp(-nearest[i] / 1.65);
        if (score < best) { best = score; candidate = i; }
      }
      picked.push(candidate);
    }
    return picked[ordinal];
  }

  function chooseTake(labels, timbre, speaker, mode, cadence, slot, length, ordinal) {
    const n = data.delivery.gain.length / data.profiles.length;
    const { context = 1, accentRange = 1, inflection = 0.64, elasticity = 0.36 } = data.performance || {};
    const ranked = context && data.delivery.cues;
    if (!ranked && !ordinal) return speaker * n + slot + length;
    if (!curves.has(speaker)) curves.set(speaker, delivery(speaker * n, n, speaker));
    const takes = curves.get(speaker);
    if (!ranked) return speaker * n + alternate(takes, n, slot + length, null, ordinal);
    const { center, weight, scale, expansion } = data.delivery.cues;
    // Use the same normalized word and vowel cues as cadence.py. This only
    // ranks actual generated takes. Never synthesize a target or blend rows.
    const x = features(labels, timbre, new Float32Array(19));
    const count = labels.length - 2;
    const points = [Math.min(count / 45, 1.5), Math.log1p(count) / 4];
    const target = ranker && preference(x, speaker);
    for (let t = 0; !ranker && t < 9; t++) {
      let mass = 0;
      const block = new Float64Array(classes ? 8 + classes.length : 6);
      for (let i = 0; i < count; i++) {
        const j = (i + 2) * size - 16;
        const d = (i * 8 / Math.max(1, count - 1) - t) / 0.68;
        const w = Math.exp(-0.5 * d * d);
        mass += w;
        block[0] += w * x[j + 7];
        block[1] += w * x[j + 3];
        block[2] += w * x[j + 3] * (1 - x[j + 2]);
        block[3] += w * x[j + 2];
        block[4] += w * x[j + 6];
        block[5] += w * (x[j] + x[j + 1]);
        if (classes) {
          block[6] += w * (x[j] - x[j + 1]);
          block[7] += w * x[j + 4];
          const name = names[labels[i + 1].id];
          for (let k = 0; k < classes.length; k++) if (classes[k].has(name)) block[8 + k] += w;
        }
      }
      for (const value of block) points.push(value / Math.max(1e-6, mass));
    }
    const desired = new Float64Array(19);
    for (let k = 0; k < desired.length; k++) {
      let baseline = 0, correction = 0;
      for (let s = 0; s < 3; s++) baseline += takes[(slot + s) * takeSize + k] / 3;
      if (ranker) correction = target[k];
      else for (let i = 0; i < points.length; i++) correction += weight[i][k] * (points[i] - center[i]);
      let bound = k < 9 ? 2.1 : k < 14 ? 0.16 : 0.35;
      if (classes || ranker) {
        // A conditional mean loses much of the pitch range. Set the ranking
        // scale from voice training data. The chosen PG row stays untouched.
        const amount = k < 9 ? inflection : elasticity;
        correction *= scale[k] * expansion[k] ** amount;
        bound *= 1 + 0.93 * amount;
      }
      desired[k] = baseline + context * clamp(correction, -bound, bound);
      if (k < 9) desired[k] *= accentRange;
    }
    const wh = /^(what|where|which|who|whose|why|how|when)$/.test(labels[1].word?.word);
    desired[8] += [ -0.55, -0.8, wh ? -1.6 : 1.45, 0.4 ][cadence];
    let best = Infinity, row = slot + length;
    const costs = ordinal && new Float64Array(n);
    for (let s = 0; s < n; s++) {
      const base = s * takeSize;
      let loss = 0, rate = 0, turn = 0;
      for (let k = 0; k < desired.length; k++) {
        const err = takes[base + k] - desired[k];
        if (k >= 9 && k < 14) rate += err / 5;
        if (k > 0 && k < 9) turn += (err - (takes[base + k - 1] - desired[k - 1])) ** 2;
        loss += (k < 8 ? 1 / 9 : k === 8 ? 0.42 : k < 14 ? 2.6 : 0.36) * err * err;
      }
      loss += 0.026 * turn + (mode ? 101 : 56) * rate ** 2;
      if (costs) costs[s] = loss;
      if (loss < best) { best = loss; row = s; }
    }
    return speaker * n + (ordinal ? alternate(takes, n, row, costs, ordinal) : row);
  }

  // A coda in a cluster can disappear before a second dental or alveolar
  // consonant ("walked twice"). Estimate its clear release with one extra
  // acoustic pass. The vowel is a context cue for that estimate only.
  // Do not emit it, change the speaker, or choose another gesture.
  function finalStops(labels, y, timbre, curve, emphasis, key) {
    const ends = [];
    for (let j = 2; j + 2 < labels.length; j++) {
      if (labels[j].index === 0 || !/^[td]$/.test(names[labels[j].id])) continue;
      if (/^[aeiou]/.test(names[labels[j - 1].id])) continue;
      const next = labels[j + 1];
      if (next.index === 0 && /^(t|d|th|dh)$/.test(names[next.id])) ends.push(j);
    }
    if (!ends.length) return;
    const context = labels.slice();
    for (const j of ends) context[j + 1] = { ...labels[j + 1], id: names.indexOf("ax") };
    const clearer = predict(features(context, timbre, curve), size, emphasis, key);
    for (const j of ends) {
      const start = j * stride;
      // Limit the extension to about 110 ms for the whole phone at normal
      // speed. Leave the existing pitch track in place through the closure.
      // In clusters like /nd/ the model can already predict a strong,
      // voiced release. Concentrate the change on quieter stops. Give
      // short closures more room without drawing out longer ones.
      let level = 0;
      for (let k = data.steps - 4; k < data.steps; k++) level += y[start + 2 + k * width] / 4;
      const amount = stopRelease * (1 - stopFocus * clamp((level + 4.15) / 1.85, 0, 1));
      const extra = Math.min(Math.log(1.37) - y[start], 2 * (clearer[start] - y[start]));
      y[start] += amount * stopHold * Math.max(0, extra);
      for (let k = 0; k < data.steps; k++) {
        const at = start + 1 + k * width;
        for (let c = at + 1; c < at + width; c++) y[c] += amount * (clearer[c] - y[c]);
      }
    }
  }

  // A stop's release is shorter than one analysis window. Averaging the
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
        frames[b + 1] += boost * articulation;
        for (let c = 10; c < width; c++) frames[b + c] += boost * articulation;
      }
    }
  }

  // Small calibration at the beginning, middle and end of each sound.
  // Values are hundredths of a decibel, relative to a whole line. Smooth
  // the joins without moving the speaker's pitch or word boundaries.
  function adjustColour(labels, frames, speaker) {
    const {
      consonantColour = 0, vowelColour = 0, colourMotion = 1, colourLevel = 1
    } = { ...data.performance, ...data.tuning?.[speaker] };
    if (!consonantColour && !vowelColour) return;
    const { centers, offsets } = data.colour;
    const scale = offsets[speaker], channels = centers.length + 1;
    const positions = Float64Array.from({ length: data.frequencies }, (_, j) => {
      const freq = 950 * Math.expm1(Math.log1p(8000 / 950) * j / (data.frequencies - 1));
      let k = 0;
      while (k < centers.length - 2 && freq > centers[k + 1]) k++;
      return k + clamp((freq - centers[k]) / (centers[k + 1] - centers[k]), 0, 1);
    });
    const values = new Float64Array(channels);
    for (let i = 0; i < labels.length; i++) {
      const id = labels[i].id;
      if (!id) continue;
      const gain = /^[aeiou]/.test(names[id]) ? vowelColour : consonantColour;
      if (!gain) continue;
      const base = (id * 3 + 1) * channels;
      for (let j = 0; j < data.steps; j++) {
        const x = (j + 0.5) / data.steps;
        const tilt = clamp((x - 0.5) / 0.3, -1, 1);
        const near = base + Math.sign(tilt) * channels;
        const weight = Math.min(1, x / 0.14, (1 - x) / 0.14) * gain * Math.LN10 / 2000;
        for (let c = 0; c < channels; c++) {
          const v = scale[base + c];
          values[c] = weight * (v + Math.abs(tilt) * colourMotion * (scale[near + c] - v));
        }
        const idx = (i * data.steps + j) * width;
        frames[idx + 1] += values[0] * colourLevel;
        for (let k = 0; k < positions.length; k++) {
          const at = positions[k], b = Math.floor(at), f = at - b;
          frames[idx + 10 + k] += (1 - f) * values[1 + b] + f * values[Math.min(channels - 1, 2 + b)]
            + (colourLevel - 1) * values[0];
        }
      }
    }
  }

  // Adjacent s sounds share a single jet of air. Allow a small level
  // change at the new word while keeping the noise source continuous.
  function boundariesOfSounds(labels, times, frames) {
    const steps = data.steps;
    for (let i = 2; i + 1 < labels.length; i++) {
      const previous = labels[i - 1], next = labels[i];
      if (next.index !== 0 || names[next.id] !== "s" || names[previous.id] !== "s") continue;
      const at = i * steps;
      const time = 0.5 * (times[at - 1] + times[at]);
      for (let j = at - steps; j < at + steps; j++) {
        const z = (times[j] - time) / 0.011;
        const change = sValley * Math.exp(-0.5 * z * z);
        const b = j * width;
        frames[b + 1] -= change;
        for (let c = 10; c < width; c++) frames[b + c] -= change;
      }
    }
  }

  // Preference for a whole ParticleGAN gesture, estimated from the
  // selected phrase performance, the nucleus and the two adjoining phones.
  function preferences(input, labels, i) {
    const { center, weight, scale, gain, kinds } = data.accents.rank;
    const at = i * size, last = at + size;
    const a = Math.max(0, i - 3) * size, b = Math.min(labels.length - 1, i + 3) * size;
    const points = Array.from(input.subarray(at, last - 3));
    for (let j = 0; j < names.length; j++) points[j] *= 0.5;
    points.push(...kinds[labels[i - 1].id], ...kinds[labels[i + 1].id]);
    for (let j = size - 3; j < size; j++) points.push(input[at + j]);
    for (let j = size - 3; j < size; j++) points.push(2 * (input[at + j] - input[a + j]));
    for (let j = size - 3; j < size; j++) points.push(2 * (input[b + j] - input[at + j]));
    return scale.map((factor, k) => {
      let u = 0;
      for (let j = 0; j < points.length; j++) u += (points[j] - center[j]) * weight[j][k];
      const bound = k < 3 ? 1.8 : k === 3 ? 0.16 : 0.24;
      return clamp(u * factor * gain[k], -bound, bound);
    });
  }

  // Estimate how much each vowel should stand out in this word context.
  // The scorer sees linguistic features only. Remove the accent that the
  // chosen phrase and acoustic model would already supply before scoring
  // the available syllable particles. These values never enter the frames.
  function beatCues(input, vowels, speaker, y) {
    const { radius, scale, gain } = data.accents.rank;
    const x = input.slice();
    preparePreference(x, speaker);
    const relative = convolve(x, size, beats);
    const present = vowels.map(i => {
      const base = i * stride, row = [0, 0, 0, y[base], 0];
      const pitch = input[(i + 1) * size - 3] * 6 * melody;
      for (let step = 0; step < data.steps; step++) {
        const k = base + 1 + step * width;
        row[Math.floor(step / 3)] += (y[k] + pitch) / 3;
        if (step >= 2 && step < 7) row[4] += y[k + 1] / 5;
      }
      return row;
    });
    return vowels.map((i, index) => {
      const mean = [0, 0, 0, 0, 0];
      let mass = 0;
      for (const [j, pos] of vowels.entries()) {
        const z = (pos - i) / radius, w = Math.exp(-0.5 * z * z);
        mass += w;
        for (let k = 0; k < 5; k++) mean[k] += w * present[j][k];
      }
      mean[0] = mean[1] = mean[2] = (mean[0] + mean[1] + mean[2]) / 3;
      return mean.map((v, k) => {
        const goal = relative[5 * i + k] * scale[k] * gain[k];
        const bound = k < 3 ? 2.35 : k === 3 ? 0.18 : 0.27;
        return clamp(goal - (present[index][k] - v / mass), -bound, bound);
      });
    });
  }

  // Learn the compatibility of the local sounds with each available
  // ParticleGAN row. The score can change the path through that table.
  // It cannot generate values or interpolate between alternative rows.
  const rule = data.accents?.affinity;
  const contextNet = rule && voiceLayers(rule.counts)(rule.layers);
  const shapeCache = new Map();
  if (contextNet) for (const layer of contextNet.slice(0, -1)) layer.slope = 0.1;
  const selectContext = contextNet && sequenceLayers(rule, contextNet);
  function preferencesByContext(input, speaker, key) {
    const x = input.slice();
    for (let i = 0; i < x.length; i += size) {
      const at = i + names.length;
      x.fill(0, at, at + data.profiles.length);
      x[at + speaker] = 1;
      if (rule.plain) x.fill(0, i + size - 3, i + size);
    }
    return convolve(x, size, selectContext(key));
  }

  function shapeCodes(label, takes) {
    if (!shapeCache.has(label)) {
      const rows = takes.map(v => {
        const values = [v[4], v[2] - v[6], v[3] - v[5], v[4] - 0.5 * (v[3] + v[5]),
          v[2] - v[1], v[7] - v[6], v[9], v[10], v[11],
          v[13], v[12] - v[14], v[13] - 0.5 * (v[12] + v[14])];
        return values.map((v, i) => clamp((v - rule.center[i]) / rule.scale[i], -2.6, 2.6));
      });
      shapeCache.set(label, rows);
    }
    return shapeCache.get(label);
  }

  function compatibility(context, phone, code) {
    let s = 0;
    for (let i = 0; i < code.length; i++) s += context[phone * code.length + i] * code[i];
    return clamp(s / Math.sqrt(code.length), -2, 2);
  }

  // One path through the ParticleGAN rows for this line. Each row predicts
  // from the previous vowel to the next, so two adjacent choices overlap.
  // Score the shared part, then backtrack to avoid a jump between syllables.
  function connectedAccents(labels, vowels, speaker, mode, cadence, y, input, key) {
    const n = vowels.length, rows = data.accents.syllables, size = data.accents.mean.length;
    if (!n) return;
    const states = [], amount = movement;
    const { accentPitch = 0, accentWeight = 0, accentBend = 0 } = data.performance || {};
    const desired = beats && (accentPitch || accentWeight || accentBend) && beatCues(input, vowels, speaker, y);
    const affinity = data.performance?.affinity ?? 0;
    const contextScores = contextNet && affinity && preferencesByContext(input, speaker, key);
    const consistency = size === 27 ? data.performance?.consistency ?? 1 : 0;
    const drive = amount * [1, 1.17, 0.74][mode];
    const strongest = vowels.map(i => labels[i].stress === 1 && !weak.has(labels[i].word.word));
    const start = strongest.indexOf(true), focus = strongest.lastIndexOf(true);
    const wh = /^(what|where|which|who|whose|why|how|when)$/.test(labels[1].word?.word);
    const question = cadence === 2 && !wh;
    const square = v => v * v;
    // The longer ParticleGAN rows include both neighbouring nuclei. Score
    // the two predictions of a shared vowel in semitones and log units.
    // Only the centre is realized. No interpolation of different takes.
    function difference(source, offset, other) {
      return 0.108 * square(source[offset] - other[3])
        + 0.16 * square(source[offset + 1] - other[4])
        + 0.108 * square(source[offset + 2] - other[5])
        + 1.45 * square(source[offset + 3] - other[9])
        + 0.98 * square(source[offset + 4] - other[13]);
    }
    const importance = vowels.map((i, p) => {
      if (!strongest[p]) return labels[i].stress ? -0.1 : -0.44;
      if (p === focus) return cadence === 1 ? 2.4 : 1.38;
      if (p === start) return 1.8;
      return strongest[p - 1] || strongest[p + 1] ? 0.12 : 0.97;
    });
    for (const [p, i] of vowels.entries()) {
      const strong = strongest[p], last = p === n - 1;
      const label = speaker * 4 + Number(strong) + 2 * Number(last);
      if (!gestures.has(label)) gestures.set(label, accent(label * rows, rows, label));
      const bank = gestures.get(label), previous = states.at(-1);
      const cost = new Float64Array(rows), from = new Int32Array(rows);
      const takes = Array.from({ length: rows }, (_, k) => bank.subarray(k * size, (k + 1) * size));
      const codes = contextScores && shapeCodes(label, takes);
      const peak = importance[p] * emphasis;
      const fall = last && (cadence === 0 || cadence === 1 || wh);
      let left = question && last ? -1.0 : peak * (fall ? 1.05 : 0.38);
      let centre = question && last ? 0.65 : peak * (fall ? 0.12 : 1);
      let right = last ? (question ? 2.55 : fall ? -1.72 : 0.8) : peak * 0.4;
      let length = (p === focus ? 0.12 : strong ? 0.04 : -0.05) + (last ? 0.035 : 0);
      let weight = peak * 0.13;
      if (desired) {
        const cue = desired[p];
        // Punctuation and actor intent are absent from the neural
        // scorer's input. Retain the explicit last-syllable inflection.
        const mix = accentPitch * (last && (question || fall) ? 0.23 : 1);
        left += mix * (cue[0] - left);
        centre += mix * (cue[1] - centre);
        right += mix * (cue[2] - right);
        // Rank the attack and release of a vowel separately from the height
        // of the note. Carry the end of a question and the actor's stress.
        if (accentBend) {
          const gain = accentBend * (last && (question || fall) ? 0.25 : 1);
          left += gain * clamp(cue[0] - cue[1], -1.95, 1.95);
          right += gain * clamp(cue[2] - cue[1], -1.95, 1.95);
        }
        length += accentWeight * (cue[3] - length);
        weight += accentWeight * (cue[4] - weight);
      } else if (data.accents.rank && !beats) {
        const cue = preferences(input, labels, i);
        left += cue[0] * accentPitch;
        centre += cue[1] * accentPitch;
        right += cue[2] * accentPitch;
        length += cue[3] * accentWeight;
        weight += cue[4] * accentWeight;
      }
      const before = p === 0 ? 0 : strongest[p - 1] ? 1 : -1;
      const after = last ? 0 : strongest[p + 1] ? 1 : -1;
      for (const [k, v] of takes.entries()) {
        const local = 0.4 * square(v[2] - left) + 0.7 * square(v[4] - centre) + 0.46 * square(v[6] - right)
          + 0.16 * square(v[5] - v[3] - 0.7 * (right - left))
          + (accentBend ? 0.56 * accentBend * (square(v[5] - v[3] - 0.65 * (right - left))
              + 0.58 * square(v[4] - 0.5 * (v[3] + v[5]) - 0.72 * (centre - 0.5 * (left + right)))) : 0)
          + 7 * square(v[9] - length) + 3 * square(v[13] - weight)
          + 0.9 * (square(v[10]) + square(v[11]))
          - (codes ? affinity * (last && question ? 0.35 : 1) * (compatibility(contextScores, i, codes[k]) + (rule.offsets?.[label][k] ?? 0)) : 0)
          + (consistency ? 0.3 * consistency * (square(v[20] - before) + square(v[26] - after)) : 0);
        if (!previous) { cost[k] = local; continue; }
        let best = Infinity;
        for (const [q, u] of previous.takes.entries()) {
          const link = 0.1 * (square(u[8] - v[4]) + square(u[4] - v[0]))
            + 0.24 * square(u[7] - v[1]) + 0.45 * square(u[11] - v[10]);
          const context = consistency ? consistency * (difference(u, 21, v) + difference(v, 15, u)) : 0;
          const total = previous.cost[q] + link + context;
          if (total < best) { best = total; from[k] = q; }
        }
        cost[k] = local + best;
      }
      states.push({ takes, cost, from });
    }
    const path = [];
    const terminal = states.at(-1).cost;
    let at = terminal.indexOf(Math.min(...terminal));
    for (let j = n - 1; j >= 0; j--) {
      path[j] = states[j].takes[at];
      at = states[j].from[at];
    }
    const steps = data.steps, samples = labels.length * steps;
    const pitch = new Float32Array(samples), mass = new Float32Array(samples);
    for (const [p, i] of vowels.entries()) {
      const v = path[p];
      // Optional offline counts. Passing only the condition and the local
      // index keeps this observer out of selection and synthesis.
      if (reportGesture) {
        reportGesture(Number(strongest[p]) + 2 * Number(p === n - 1), states[p].takes.indexOf(v), rows);
      }
      const a = Math.max(i - 3, vowels[p - 1] ?? 0), b = Math.min(i + 3, vowels[p + 1] ?? labels.length - 1);
      const low = a + 0.5, high = b + 0.5;
      const points = [low, (low + i) * 0.5, i, i + 0.25, i + 0.5, i + 0.75, i + 1, (i + 1 + high) * 0.5, high];
      y[i * stride] += clamp(v[9] * drive, -0.17, 0.23);
      for (let j = a + 1; j < b; j++) {
        if (i !== j && labels[j].id) y[j * stride] += clamp(v[j < i ? 10 : 11] * 0.26 * drive, -0.075, 0.09);
      }
      let idx = 0;
      for (let j = a * steps; j < (b + 1) * steps; j++) {
        const u = (j + 0.5) / steps;
        if (u < low || u > high) continue;
        while (idx < 7 && u > points[idx + 1]) idx++;
        const t = (u - points[idx]) / (points[idx + 1] - points[idx]);
        const w = u < i ? (u - low) / (i - low) : u > i + 1 ? (high - u) / (high - i - 1) : 1;
        const value = v[idx] + t * (v[idx + 1] - v[idx]);
        const fade = w * w * (3 - 2 * w);
        pitch[j] += fade * clamp(value, -3.25, 3.25);
        mass[j] += fade;
        const m = clamp((u - i) * 3 - 0.5, 0, 2), k = Math.min(1, Math.floor(m));
        const gain = v[12 + k] + (m - k) * (v[13 + k] - v[12 + k]);
        const offset = Math.floor(j / steps) * stride + 1 + j % steps * width;
        y[offset + 1] += Math.max(0, 1 - Math.abs(u - i - 0.5) / 0.95) * drive * clamp(gain, -0.23, 0.24);
      }
    }
    for (let i = 0; i < samples; i++) {
      const offset = Math.floor(i / steps) * stride + 1 + i % steps * width;
      y[offset] += drive * pitch[i] / Math.max(1, mass[i]);
    }
  }

  // Add one short ParticleGAN gesture around each vowel. The generator
  // sees speaker, word stress and position in the phrase. The text selects
  // the movement, so a repeated line always has the same rhythm and voice.
  function accents(labels, speaker, mode, cadence, y, input, key) {
    const vowels = [];
    for (let i = 1; i < labels.length - 1; i++) {
      if (/^[aeiou]/.test(names[labels[i].id])) vowels.push(i);
    }
    if (data.accents.syllables) return connectedAccents(labels, vowels, speaker, mode, cadence, y, input, key);
    const count = labels.length * data.steps;
    const pitch = new Float32Array(count), mass = new Float32Array(count);
    const drive = (data.accents.movement ?? 1) * [1, 1.22, 0.67][mode];
    let prominent = 0;
    for (const [position, i] of vowels.entries()) {
      const { word, stress } = labels[i];
      const stressed = stress === 1 && !weak.has(word.word);
      const final = position === vowels.length - 1;
      const label = speaker * 4 + Number(stressed) + 2 * Number(final);
      // Neutral, peak, fall, rise and dip, all real rows of the learned prior.
      let move = 0;
      if (final) move = cadence === 2 ? 3 : cadence === 3 ? 0 : 2;
      else if (stressed) move = (prominent++ % 3) === 1 && mode !== 1 ? 0 : 1;
      else if (position > 0 && prominent && !stress) move = 4;
      const row = label * 5 + move;
      if (!gestures.has(row)) gestures.set(row, accent(row, 1, label));
      const take = gestures.get(row);
      const weight = drive * (stressed || final ? 1 : 0.65);
      y[i * stride] += clamp(take[9] * weight, -0.12, 0.17);
      const center = i * data.steps + (data.steps >> 1);
      for (let k = -12; k <= 12; k++) {
        const j = center + k, a = (k + 12) / 3, b = Math.min(7, Math.floor(a));
        const value = take[b] + (take[b + 1] - take[b]) * (a - b);
        const fade = 0.5 + 0.5 * Math.cos(k * Math.PI / 13);
        pitch[j] += fade * weight * clamp(value, -2.35, 2.35);
        mass[j] += fade;
        const offset = Math.floor(j / data.steps) * stride + 1 + j % data.steps * width;
        y[offset + 1] += Math.max(0, 1 - Math.abs(k)/7) * weight * clamp(take[10], -0.14, 0.17);
      }
    }
    for (let i = 0; i < count; i++) {
      const offset = Math.floor(i / data.steps) * stride + 1 + i % data.steps * width;
      y[offset] += pitch[i] / Math.max(1, mass[i]);
    }
  }

  function features(phones, timbre, curve) {
    const input = new Float32Array(phones.length * size);
    let first = 0;
    for (const [j, phone] of phones.entries()) {
      const { id, stress, word, index = 0 } = phone;
      if (!id) first = j + 1;
      let end = j + 1;
      while (phones[end]?.id) end++;
      const p = clamp((j - 1) / Math.max(phones.length - 3, 1), 0, 1);
      const at = (start, last) => between(curve, start, last, p);
      const offset = j * size;
      const last = word ? word.sounds.length - 1 : 0;
      input[offset + id] = 2;
      input.set(timbre, offset + names.length);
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

  // Use the level the model predicts at each vowel nucleus. Widen its
  // local range around the phrase average, keeping the shape of the
  // generated syllable. Interpolate across the intervening consonants.
  function prominence(labels, frames, cadence) {
    const steps = data.steps;
    const vowels = [], levels = [], accents = [];
    let total = 0;
    for (let i = 1; i < labels.length - 1; i++) {
      const { id, stress, word } = labels[i];
      if (!/^[aeiou]/.test(names[id])) continue;
      const pivot = i * steps + (steps >> 1);
      const high = stress === 1 && !weak.has(word.word);
      const level = Math.max(-5, Math.min(-0.8, (frames[(pivot - 1) * width + 1]
        + frames[pivot * width + 1] + frames[(pivot + 1) * width + 1]) / 3));
      total += level;
      levels.push(level);
      vowels.push(pivot);
      accents.push(high ? 0.55 : stress === 2 ? 0 : -0.45);
    }
    if (!vowels.length) return;
    if (dynamics || accentGain) {
      const amount = levels.map((v, i) =>
        clamp(dynamics * (v - total / levels.length) + accentGain * accents[i], -0.44, 0.4));
      let j = 0;
      for (let k = steps; k < (labels.length - 1) * steps; k++) {
        while (j + 1 < vowels.length && k >= vowels[j + 1]) j++;
        const u = j + 1 < vowels.length ? clamp((k - vowels[j]) / (vowels[j + 1] - vowels[j]), 0, 1) : 0;
        const delta = amount[j] + u * u * (3 - 2 * u) * ((amount[j + 1] ?? amount[j]) - amount[j]);
        const offset = k * width;
        frames[offset + 1] += delta;
        for (let b = 10; b < width; b++) frames[offset + b] += delta;
      }
    }
    // Only ease an existing fall. Leave questions, rises and single notes
    // intact. Keep the same pitch at the onset and avoid a jump at release.
    if (landing && (cadence === 0 || cadence === 1)) {
      const first = vowels.at(-1) - (steps >> 1), last = first + steps - 1;
      const fall = clamp(frames[first * width] - frames[last * width], 0, 6);
      for (let k = first; k < labels.length * steps; k++) {
        const u = Math.min(1, (k - first) / (last - first));
        frames[k * width] += landing * fall * u * u * (3 - 2 * u);
      }
    }
  }

  // Change how much the pitch turns during a vowel separately from
  // the interval between vowels. Use the two sides of the same generated
  // contour, so the middle note, pitch direction and phone times stay put.
  function vowelTurns(labels, times, frames, amount) {
    const n = data.steps, changes = new Float32Array(times.length);
    let previous = -1;
    for (let j = 1; j + 1 < labels.length; j++) {
      if (!/^[aeiou]/.test(names[labels[j].id])) continue;
      const a = j * n, b = a + n - 1;
      for (let k = 0; k < (n >> 1); k++) {
        const d = 0.5 * (frames[(a + k) * width] - frames[(b - k) * width]);
        const shift = amount * clamp(d, -1.8, 1.8);
        changes[a + k] = shift;
        changes[b - k] = -shift;
      }
      if (a === previous + 1) {
        // For two touching vowels bring the two corrections together.
        changes[previous] = changes[a] = 0.5 * (changes[previous] + changes[a]);
      }
      previous = b;
    }
    const fade = dt => {
      const t = clamp(1 - dt / 0.046, 0, 1);
      return t * t * (3 - 2 * t);
    };
    // Carry a turn a short way into a voiced consonant. Fade across
    // longer intervals and retain the original pitch away from the vowel.
    let left = -1;
    for (let j = 0; j <= labels.length; j++) {
      if (j < labels.length && !/^[aeiou]/.test(names[labels[j].id])) continue;
      const right = j * n;
      for (let i = left + 1; i < right; i++) {
        const a = left < 0 ? 0 : fade(times[i] - times[left]);
        const b = right === times.length ? 0 : fade(times[right] - times[i]);
        const sum = a * (changes[left] || 0) + b * (changes[right] || 0);
        changes[i] = sum / Math.max(1, a + b);
      }
      left = right + n - 1;
    }
    for (let k = 0; k < times.length; k++) frames[k * width] += changes[k];
  }

  // Most of the silence at a comma is often included in the neighbouring
  // phone alignment. The targets here are quiet intervals measured on the
  // audio itself. See scripts/voice/pauses.py for the training features.
  function commas(words, speaker) {
    if (!data.pauses) return [];
    const { pauseJoin = 0.51 } = data.performance || {};
    const info = [];
    const sonorant = phone => /^(m|n|ng|l|r|w|y)$/.test(phone);
    let start = 0;
    for (let stop = 0; stop < words.length; stop++) {
      const end = words[stop].mark;
      if (stop + 1 < words.length && (!end || end === ",")) continue;
      const cuts = [start - 1];
      for (let i = start; i < stop; i++) if (words[i].mark === ",") cuts.push(i);
      cuts.push(stop);
      for (let j = 1; j < cuts.length - 1; j++) {
        const i = cuts[j], u = words[i], v = words[i + 1];
        if (u.key || v.key || u.acronym || v.acronym) continue;
        const prev = names[u.sounds.at(-1)[0]], next = names[v.sounds[0][0]];
        const a = i - cuts[j - 1], b = cuts[j + 1] - i;
        const points = [1, speaker === 0, speaker === 1, speaker === 2, speaker === 3,
          Math.min(a, 6) / 6, Math.min(b, 6) / 6, Math.min(stop - start + 1, 12) / 12,
          Math.min(cuts.length - 2, 3) / 3, a === 1, b === 1, a <= 2, b <= 2,
          /^(oh|well|now|yes|no|please|why|wait|hey|look|here|come|stop)$/.test(u.word),
          weak.has(u.word), weak.has(v.word), /^(and|but|so|or|yet|for|nor|then)$/.test(v.word),
          /^(who|where|that|how|when|which|while|as|if|whose|unless|because)$/.test(v.word),
          /^[aeiou]/.test(prev), sonorant(prev), /^[aeiou]/.test(next), sonorant(next),
          prev === next, stop === i + 1, stop === i + 2];
        let z = 0;
        for (let k = 0; k < points.length; k++) z += points[k] * data.pauses[k];
        const chance = 1 / (1 + Math.exp(-z));
        info[i] = { chance, carry: chance < pauseJoin };
      }
      start = stop + 1;
    }
    return info;
  }

  // Use the same length range as pack_readers.py. For a long run,
  // choose an actual word boundary with a high predicted chance of
  // a break. Avoid separating just a last word from its phrase.
  function phrases(words, commas) {
    const { values, words: weights } = data.breaks;
    function score(i, start, end) {
      let sum = values[0];
      for (let j = 0; j < 4; j++) {
        const pos = i - 1 + j;
        if (pos < start || pos >= end) continue;
        const w = words[pos].word;
        sum += values[j + 1] * Math.min(9, w.length) / 9;
        if (weak.has(w)) sum += values[j + 5];
        if (Object.hasOwn(weights, w)) sum += weights[w][j];
      }
      return sum;
    }
    const breaks = new Set();
    const counts = [0];
    for (const w of words) {
      counts.push(counts.at(-1) + w.sounds.length + Number(!!(w.key || w.nextKey || w.acronym)));
    }
    let start = 0;
    for (let end = 1; end <= words.length; end++) {
      if (end < words.length && (!words[end - 1].mark || commas[end - 1]?.carry)) continue;
      while (counts[end] - counts[start] > 64) {
        const total = counts[end] - counts[start], target = Math.min(46, total - 20);
        let cut = start + 1, best = -Infinity;
        for (let next = start + 1; next < end; next++) {
          const left = counts[next] - counts[start];
          if (left > 62) break;
          if (best === -Infinity) cut = next;
          if (left < 23 || total - left < 16) continue;
          const strength = score(next - 1, start, end) - 0.055 * Math.abs(left - target)
            + (words[next - 1].mark === "," ? 2.5 : 0);
          if (strength > best) { cut = next; best = strength; }
        }
        if (cut === end) break;
        breaks.add(cut);
        start = cut;
      }
      start = end;
    }
    return breaks;
  }

  return (text, settings, rate = 1, take = 1) => {
    const { words, spoken } = parse(text, settings.pronunciations);
    if (data.connected || forms.size) {
      // Apply common weak forms only inside the phrase. Keep full readings
      // at either edge and next to controller labels. Never edit the
      // dictionary cache or change the words used by the captions.
      const reduced = { to: "t ax", for: "f er", of: "ax v", was: "w ax z", can: "k ax n",
        are: "er", your: "y uh1 r", "we're": "w er1", the: "dh iy", her: "hh er", his: "hh ih z" };
      for (let i = 1; i + 1 < words.length; i++) {
        const word = words[i], key = word.word;
        if (!(forms.has(key) || key === "to" && data.connected)) continue;
        const next = words[i + 1], prev = words[i - 1];
        if (word.mark || prev.mark || next.key || prev.key || next.acronym || prev.acronym) continue;
        const vowel = /^[aeiou]/.test(names[next.sounds[0][0]]);
        if (key === "the" ? !vowel : vowel && /^(to|are|for)$/.test(key)) continue;
        if (!Object.hasOwn(reduced, key)) continue;
        word.sounds = reduced[key].split(" ").map(s => [names.indexOf(s.replace(/1$/, "")), +s.endsWith("1")]);
      }
    }
    const speaker = data.profiles.indexOf(settings.speaker);
    if (speaker < 0) throw new Error("Unknown Voice Network speaker.");
    const { hz, timbre } = bank(speaker);
    const mode = ["natural", "upbeat", "gentle"].indexOf(settings.delivery);
    const speed = settings.pace * rate / 100;
    const mouthCues = [], segments = [];
    const first = Number.isInteger(take) && take >= 1 && take <= 4 ? take - 1 : 0;
    const key = voiceKey(spoken.toLowerCase(), first);
    // Repeated words advance within this utterance only. Separate calls
    // remain deterministic, including a prepared line played much later.
    const repeats = data.alternates?.repeat && new Map();
    const boundaries = commas(words, speaker);
    const breaks = data.breaks && phrases(words, boundaries);
    let time = 0, pos = 0, pickup = 0.054;

    // Split at punctuation and at word boundaries on long runs of text.
    // Each phrase gets a whole, coherent delivery from one learned particle.
    while (pos < words.length) {
      const labels = [{ id: 0 }];
      let mark;
      while (pos < words.length) {
        const word = words[pos];
        if (!breaks && labels.length > 1 && labels.length + word.sounds.length > 56) break;
        pos++;
        for (const [index, [id, stress]] of word.sounds.entries()) labels.push({ id, word, index, stress });
        mark = word.mark;
        if (breaks?.has(pos)) break;
        if (mark) {
          if (!boundaries[pos - 1]?.carry) break;
          // No detached consonants on either side of a short comma.
          // Keep the original punctuation and caption text on the word.
          if (!breaks && labels.length + words[pos].sounds.length > 56) break;
          mark = "";
        }
        if (pos < words.length) {
          const pause = word.key || word.nextKey ? 0.092 : word.acronym ? 0.037 : 0;
          if (pause) labels.push({ id: 0, pause });
        }
      }
      if (labels.at(-1).id === 0) labels.pop();
      labels.push({ id: 0 });
      const end = !mark && pos < words.length ? "," : mark;
      const cadence = end === "!" ? 1 : end === "?" ? 2 : end && end !== "." ? 3 : 0;
      let ordinal = first;
      if (repeats) {
        const key = cadence + "/" + labels.map(p => p.id + "." + (p.stress || 0)).join("-");
        ordinal = repeats.get(key) ?? first;
        repeats.set(key, (ordinal + 1) % 4);
      }
      const row = chooseTake(labels, timbre, speaker, mode, cadence, (mode * 4 + cadence) * 3,
        labels.length <= 14 ? 0 : labels.length <= 30 ? 1 : 2, ordinal);
      const curve = delivery(row, 1, speaker);
      // Optional register is one coordinate of the delivery particle. It
      // describes the line's typical note relative to this reader's median.
      // Scale the selected performance in response to delivery and "!". Use
      // the range of the actual take. Keep character, words and clock intact.
      const effort = projection * (cadence === 1 ? [1, 1.28, 0.35] : [0, 0.86, -0.67])[mode];
      const notes = effort && curve.subarray(0, 9);
      const span = effort && Math.max(...notes) - Math.min(...notes);
      const height = (takeSize === 20 ? register * clamp(curve[19], -2.4, 2.4) : 0)
        + effort * clamp(0.19 * span, 0.48, 1.4);
      const x = features(labels, timbre, curve);
      const emphasis = data.filter.guided && accent && new Float32Array(labels.length * stride);
      if (emphasis) accents(labels, speaker, mode, cadence, emphasis, x, key);
      const y = predict(x, size, emphasis, key);
      if (stopRelease) finalStops(labels, y, timbre, curve, emphasis, key);
      if (accent && !emphasis) accents(labels, speaker, mode, cadence, y, x, key);
      // Faster speech shortens vowels more easily than it shortens the
      // burst of a K or the breath in an F. Reserve a little more of the
      // same phrase for those sounds. The requested duration stays exact.
      const reserve = 0.85 * clamp(speed - 1, 0, 0.25);
      let spokenTime = 0, adjusted = 0, nextPickup = 0.054;
      const boundaryInfo = end === "," && boundaries[pos - 1];
      const durations = labels.map(({ id, pause, word }, j) => {
        if (!id) {
          if (pause) return pause;
          if (!j) return pickup;
          if (pos === words.length) return 0.105;
          if (boundaryInfo) {
            const speed = 1 + phrasing * clamp(curve[13] - 0.11, -0.35, 0.30);
            const amount = (data.performance?.pauseLength ?? 1) * speed;
            const gap = clamp((0.032 + 0.21 * (boundaryInfo.chance - 0.5)) * amount, 0.025, 0.18);
            nextPickup = 0.4 * gap;
            return gap - nextPickup;
          }
          const base = cadence === 3 ? 0.096 : 0.195;
          // Breathing room follows the rate chosen for the end of the
          // phrase, with shorter spaces on brief interjections.
          return base * (1 + phrasing * clamp(curve[13] - (labels.length < 9 ? 0.36 : 0.11), -0.55, 0.35));
        }
        const vowel = /^[aeiou]/.test(names[id]);
        const accent = vowel ? labels[j].stress === 1 && !weak.has(word.word) ? 1 : -0.82 : 0;
        const boundary = vowel && j >= labels.length - 4 && !labels.slice(j + 1).some(v => /^[aeiou]/.test(names[v.id]));
        const linked = linkage && !boundary && labels[j].index === 0 && j > 1
          && names[labels[j - 1].id] === names[id];
        let adjust = 1;
        if (data.rhythm && !word.key) {
          const [phone, role, previous, next, accent, position] = data.rhythm;
          const v = Number(vowel), left = labels[j - 1].id, right = labels[j + 1].id;
          const first = left ? Number(labels[j].index === 0) : 2;
          const final = Number(labels[j].index === word.sounds.length - 1);
          const category = 2 * Number(weak.has(word.word)) + Number(labels[j].stress === 1);
          const shift = phone[id] + role[speaker * names.length + id]
            + previous[v * names.length + left] + next[v * names.length + right]
            + accent[4 * v + category] + position[6 * v + first + 3 * final];
          const amount = vowel ? data.performance?.vowelTiming : data.performance?.consonantTiming;
          adjust = Math.exp((amount ?? 0) * clamp(shift / 1000, -0.28, 0.28));
        }
        const stretch = adjust * timing * (1 + stress * accent) * (boundary ? 1 + phraseEnd : 1)
          * (linked ? 1 - linkage : 1);
        let predicted = 0.08 * clamp(Math.exp(y[j * stride]), 0.32, 3.2) * (word.key ? 1.13 : 1) * stretch;
        if (sLength && names[id] === "s") {
          // Keep an audible difference between "cost seven" and
          // "costs seven" without inserting a pause or duplicating cues.
          const pair = (labels[j + 1].index === 0 && labels[j + 1].id === id)
            || (labels[j].index === 0 && labels[j - 1].id === id);
          if (pair) {
            const extra = sLength * clamp(0.096 * timing - predicted, 0.012, 0.045);
            predicted += Math.min(extra, Math.max(0, 0.13 * timing - predicted));
          }
        }
        const held = reserve && /^(hh|t|p|k|ch|f|th|s|sh)$/.test(names[id]) ? 1 + reserve : 1;
        spokenTime += predicted;
        adjusted += predicted * held;
        return predicted * held;
      });
      pickup = nextPickup;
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
          if (data.delivery.expressive) {
            // Evaluate the nine pitch targets at sub-phone centres.
            const pos = j - 1.5 + (k + 0.5) / data.steps;
            const u = 8 * clamp(pos / Math.max(1, labels.length - 3), 0, 1);
            frames[b] += melody * between(curve, 0, 8, u / 8);
          } else frames[b] += melody * x[(j + 1) * size - 3] * 6;
          if (effort || height) frames[b] = frames[b] * (1 + 0.16 * effort) + height;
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
      if (landing || dynamics || accentGain) prominence(labels, frames, cadence);
      const turns = data.tuning?.[speaker]?.vowelTurn ?? data.performance?.vowelTurn;
      if (turns) vowelTurns(labels, times, frames, turns);
      if (data.colour) adjustColour(labels, frames, speaker);
      release(labels, frames);
      if (sValley) boundariesOfSounds(labels, times, frames);
      segments.push({ times, frames, row });
    }
    return { duration: time, speaker, hz, timbre, key, mouthCues, expressions: [], spoken, words, segments };
  };
}
