/** Only a Voice Network wire installs this kit in a game. The editor
 * audition, virtual playtest and offline page use the same score. */
import { base64ToBytes } from "../data-url.mjs";
import { makeSpeller } from "../face/align.mjs";
import { convolve, decodeLayers } from "../face/temporal.mjs";
import { faceTrack } from "../face/track.mjs";
import { PHONES } from "../page-assets/face/phones.mjs";
import { VOICE } from "../page-assets/face/voice.mjs";
import { englishWords } from "./english.mjs";
import { articulator, particles, pulseBank, pulseProfile, sequenceLayers, voiceKey, voiceLayers } from "./network.mjs";
import { voicePlanner } from "./plan.mjs";
import { voiceSettings } from "./settings.mjs";
import { transforms, voiceSources } from "./source.mjs";
import { vocalFilter } from "./wave.mjs";

function voiceEngine(data, phones, warm) {
  const bank = pulseBank(data);
  const plan = voicePlanner(data, phones, bank);
  let filter = warm && vocalFilter(data, bank);
  return ({ text, settings, rate, audio, take }) => {
    const line = plan(text, settings, rate, take);
    const words = line.words.map(({ index: offset, word, start, end }, index) =>
      ({ text: line.spoken.slice(offset, offset + word.length), index, start, end }));
    const { duration, expressions, mouthCues } = line;
    const score = { duration, expressions, mouthCues, words };
    if (audio && duration) {
      filter ||= vocalFilter(data, bank);
      score.samples = filter(line);
    }
    return score;
  };
}

function voiceWorker() {
  let synth;
  self.onmessage = ({ data }) => {
    if (data.model) {
      synth = voiceEngine(data.model, data.phones, true);
      return;
    }
    const result = synth(data);
    self.postMessage({ id: data.id, result }, result.samples ? [result.samples.buffer] : []);
  };
}

function processorSource() {
  return [base64ToBytes, decodeLayers, convolve, makeSpeller, englishWords, voiceLayers, voiceKey, sequenceLayers, particles, pulseProfile, pulseBank, articulator,
    voicePlanner, transforms, voiceSources, vocalFilter, voiceEngine, voiceWorker].join("\n");
}

/** Sound and control data stay on the device. Render off the game loop
 * when local workers are supported. Use identical inference inline otherwise. */
function voiceProcessor(view, data, phones, playtest) {
  let worker, local, serial = 0, total = 0, busy = false;
  const cache = new Map(), pending = new Map();
  function inline(request) {
    local ??= voiceEngine(data, phones, false);
    request.done(local(request.job));
  }
  function retire(event) {
    event?.preventDefault?.();
    worker?.terminate();
    worker = null;
    for (const req of pending.values()) if (req.ready) inline(req);
    pending.clear();
  }
  // Only send one job at a time. A score can change much faster than the
  // worker can render it. Forget obsolete lines before they cost CPU time.
  function dispatch() {
    if (!worker || busy || !pending.size) return;
    // A live event always goes ahead of waiting prepare() hints.
    const [id, req] = [...pending].find(([, item]) => item.ready) || pending.entries().next().value;
    busy = true;
    try { worker.postMessage({ ...req.job, id }); }
    catch { retire(); }
  }
  if (!playtest && view.Worker && view.Blob && view.URL?.createObjectURL) {
    let url;
    try {
      const file = new view.Blob([processorSource(), "\nvoiceWorker();"], { type: "text/javascript" });
      url = view.URL.createObjectURL(file);
      worker = new view.Worker(url);
      worker.onerror = worker.onmessageerror = retire;
      worker.onmessage = ({ data: reply }) => {
        const req = pending.get(reply.id);
        pending.delete(reply.id);
        busy = false;
        req?.done(reply.result);
        dispatch();
      };
      worker.postMessage({ model: data, phones });
    } catch { retire(); }
    finally { if (url) view.URL.revokeObjectURL(url); }
  }

  return (job, ready) => {
    const key = JSON.stringify(job);
    const old = cache.get(key);
    if (old) { ready?.(old); return; }
    // A hint alone never runs the synthesizer on the game thread. Limit
    // speculative work and reuse the same job if the game needs it now.
    if (!ready && (!worker || pending.size >= 6)) return;
    for (const [id, item] of pending) {
      if (item.key !== key) continue;
      if (!ready) return;
      if (!item.ready) {
        item.ready = ready;
        return () => pending.delete(id);
      }
    }
    const req = {
      job, key, ready,
      done(result) {
        // A game can retain its current word. Keep cached cues immutable.
        for (const word of result.words) Object.freeze(word);
        // Bound the working set even for a scoreboard with new numbers every time.
        const size = result.samples?.length || 0;
        if (size <= 480000) {
          while (cache.size >= 12 || total + size > 960000) {
            const first = cache.keys().next().value;
            total -= cache.get(first).samples?.length || 0;
            cache.delete(first);
          }
          if (!cache.has(key)) { cache.set(key, result); total += size; }
        }
        req.ready?.(result);
      },
    };
    if (!worker) return inline(req);
    const id = ++serial;
    pending.set(id, req);
    dispatch();
    return () => pending.delete(id);
  };
}

export function voicePlayer(view, data, phones, playtest = false, warm = true, onSpeech) {
  const clock = () => view.performance.now() / 1000;
  let render = warm ? voiceProcessor(view, data, phones, playtest) : null;
  let context, talking, heard = false, interacted = !playtest;
  if (playtest) for (const event of ["keydown", "pointerdown", "mousedown", "touchstart", "click"])
    view.addEventListener?.(event, () => { interacted = true; }, { once: true, capture: true });

  function device() {
    const Audio = view.AudioContext || view.webkitAudioContext;
    if (!Audio) return;
    try {
      if (!context || context.state === "closed") context = new Audio();
      if (context.state === "suspended") {
        if (view.navigator?.userActivation?.hasBeenActive === false) return;
        context.resume()?.catch(() => {});
      }
      return context;
    } catch { /* Captions and mouth cues work without audio. */ }
  }

  // One audio context and one synthesis worker for the whole cast. Give
  // overlapping lines headroom, then bring the last speaker back to full level.
  let mix;
  function connect(ctx, source) {
    if (!ctx.createGain) {
      source.connect(ctx.destination);
      return () => {};
    }
    if (mix?.context !== ctx) {
      const output = ctx.createGain();
      output.connect(ctx.destination);
      mix = { context: ctx, output, count: 0 };
    }
    const bus = mix;
    source.connect(bus.output);
    if (++bus.count > 1) bus.output.gain.setTargetAtTime(1 / bus.count, ctx.currentTime, 0.008);
    return () => {
      if (--bus.count) bus.output.gain.setTargetAtTime(1 / bus.count, ctx.currentTime, 0.035);
    };
  }

  function speaker(settings, model, id) {
    const rig = model?.json?.asset?.extras?.nanoodleFace;
    if (model != null && (!model.face || !rig?.poses))
      throw new Error("Pass a Face Rig or Lip Sync 3D model to kitNetwork.voice(), or omit it for a narrator.");
    const prefs = rig?.dialogue || {};
    const movement = {
      strength: Number.isFinite(prefs.strength) ? Math.min(1.5, Math.max(0.25, prefs.strength)) : 1,
      expression: ["happy", "worried", "surprised", "focused"].includes(prefs.expression) ? prefs.expression : "neutral",
      blink: prefs.blink !== false,
    };
    let line;
    function stop() {
      const old = line;
      line = null;
      if (old && talking === old) talking = null;
      old?.forget?.();
      old?.cancel?.();
    }
    function elapsed() {
      if (!line) return 0;
      const wall = clock() - line.start;
      if (line.waiting) return 0;
      if (!line.duration) {
        if (wall > 12) stop();
        return 0;
      }
      let t = wall;
      if (line.audio?.state === "running") t = Math.max(0, line.audio.currentTime - line.origin);
      else if (line.audio && wall > 0.25) {
        line.cancel();
        line.audio = null;
      }
      if (t >= line.duration || wall > line.duration + 2) stop();
      return t;
    }
    // Follow the same clock as the face, including silent play. Word intervals
    // can have gaps when the speaker pauses between phrases or button names.
    function cue(track) {
      const t = elapsed();
      const rows = line?.[track];
      let lo = 0, hi = rows?.length || 0;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1, row = rows[mid];
        if (t < row.start) hi = mid;
        else if (t >= row.end) lo = mid + 1;
        else return row;
      }
      return null;
    }
    function lineJob(value, rate, delivery, take) {
      const text = String(value ?? "").trim().slice(0, 320);
      if (!/[a-z0-9]/i.test(text.normalize("NFKD"))) return;
      rate = Number.isFinite(rate) ? Math.max(0.5, Math.min(2, rate)) : 1;
      const style = ["natural", "upbeat", "gentle"].includes(delivery) ? delivery : settings.delivery;
      const alternate = Number.isInteger(take) && take >= 2 && take <= 4;
      return { text, rate, settings: { ...settings, delivery: style }, audio: true, ...(alternate && { take }) };
    }
    function prepare(value, { rate = 1, delivery, take } = {}) {
      if (playtest || !view.Worker) return;
      const job = lineJob(value, rate, delivery, take);
      if (!job) return;
      render ??= voiceProcessor(view, data, phones, false);
      render(job);
    }
    function say(value, { muted = false, rate = 1, delivery, take } = {}) {
      stop();
      const job = lineJob(value, rate, delivery, take);
      if (!job) return;
      // Resume in the user gesture, before waiting for the worker.
      const gesture = view.navigator?.userActivation?.isActive;
      const ctx = !playtest && !muted && device();
      const current = line = { text: job.text, start: clock(), stop, spoken: false };
      if (!id && (ctx || (playtest && interacted && !muted))) {
        talking?.stop();
        talking = current;
      }
      render ??= voiceProcessor(view, data, phones, playtest);
      job.audio = !!ctx;
      // Start the deadline with the gesture, even if rendering is still in progress.
      // A cold audio device can take longer to start than a prepared line.
      let waitingSamples, blocked = false;
      if (ctx && ctx.state !== "running") {
        const limit = gesture ? 2500 : 250;
        const deadline = current.start + limit / 1000;
        const events = ["pointerdown", "keydown", "pagehide", "visibilitychange"];
        current.waiting = true;
        function settle(ready) {
          if (!current.waiting) return;
          current.waiting = false;
          current.cancel = null;
          view.clearTimeout?.(timer);
          ctx.removeEventListener?.("statechange", resumed);
          for (const e of events) view.removeEventListener?.(e, cancel, true);
          blocked = !ready || clock() > deadline;
          current.start = clock();
          if (!blocked && line === current && waitingSamples) play(waitingSamples);
          waitingSamples = null;
        }
        function cancel() { settle(false); }
        function resumed() {
          if (ctx.state === "running") settle(true);
          else if (ctx.state === "closed") cancel();
        }
        // Never let a later interaction unlock an old line.
        current.cancel = cancel;
        const timer = view.setTimeout?.(cancel, limit);
        for (const e of events) view.addEventListener?.(e, cancel, true);
        ctx.addEventListener?.("statechange", resumed);
      }
      current.forget = render(job, plan => {
        if (line !== current) return;
        if (!plan.duration) return stop();
        // A narrator saying a line must not give credit to a silent face.
        current.spoken = interacted && !muted;
        if (current.spoken) { heard = true; onSpeech?.(); }
        current.duration = plan.duration;
        current.words = plan.words;
        current.mouthCues = plan.mouthCues;
        if (model) {
          const rows = plan.mouthCues.map(c => ({ ...c, pose: c.value === "rest" ? null : rig.poses[c.value] }));
          current.frame = faceTrack(plan, rows, movement, rig.poses);
        }
        current.start = clock();
        if (!ctx || !plan.samples || blocked) return;
        if (current.waiting) waitingSamples = plan.samples;
        else if (ctx.state === "running") play(plan.samples);
      });
      function play(samples) {
        try {
          const buffer = ctx.createBuffer(1, samples.length, data.hz);
          buffer.getChannelData(0).set(samples);
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          const leave = connect(ctx, source);
          source.onended = () => { if (line === current) stop(); };
          function suspended() {
            if (ctx.state !== "running") current.cancel?.();
          }
          current.cancel = () => {
            current.cancel = null;
            leave();
            ctx.removeEventListener?.("statechange", suspended);
            current.audio = null;
            source.onended = null;
            try { source.stop(); } catch { /* already stopped */ }
          };
          current.origin = ctx.currentTime;
          source.start();
          current.audio = ctx;
          ctx.addEventListener?.("statechange", suspended);
        } catch { current.cancel?.(); /* Captions and motion follow the page clock. */ }
      }
    }
    return {
      model, id, speaker: settings.speaker, say, stop, prepare,
      get text() { elapsed(); return line?.text || ""; },
      get word() { return cue("words"); },
      get viseme() { return cue("mouthCues")?.value || "rest"; },
      get active() { elapsed(); return !!line; },
      get spoken() { elapsed(); return !!line?.spoken; },
      get weights() { const t = elapsed(); return line?.frame?.(t); },
    };
  }
  return { speaker, get spoken() { return heard; } };
}

const players = new WeakMap();
export function voicePreview(view, fields = {}, model) {
  const settings = voiceSettings(fields);
  if (!players.has(view)) players.set(view, voicePlayer(view, VOICE, PHONES, false, false));
  return players.get(view).speaker(settings, model);
}

/** Private audition. The line lives in the input, outside the graph and its history. */
export function voiceControls(input, button, fields, { play = "Try voice", stop = "Stop", onError, cast } = {}) {
  const doc = input.ownerDocument, view = doc.defaultView;
  let person, frame;
  function finish() {
    if (frame) view.cancelAnimationFrame(frame);
    person?.stop();
    person = null;
    button.textContent = play;
    button.setAttribute("aria-pressed", "false");
    doc.removeEventListener("visibilitychange", finish);
  }
  function watch() {
    if (!input.isConnected || !person?.active) return finish();
    frame = view.requestAnimationFrame(watch);
  }
  // Keep the audition choice out of saved fields. Re-read live text wires
  // when showing the list and before an audition.
  function updateCast() {
    if (!cast) return;
    const previous = cast.value;
    let entries = [];
    try { entries = voiceSettings(fields()).cast?.split("\n") || []; }
    catch { /* Report malformed settings only when the user asks to play. */ }
    while (cast.options.length > 1) cast.remove(1);
    for (const line of entries) {
      const option = doc.createElement("option");
      const [id, profile] = line.split(" = ");
      option.value = id;
      option.textContent = id + " · " + profile;
      cast.append(option);
      if (id === previous) option.selected = true;
    }
    cast.hidden = !entries.length;
  }
  function start() {
    finish();
    if (!/[a-z0-9]/i.test(input.value.normalize("NFKD"))) { input.focus(); return; }
    try {
      const settings = voiceSettings(fields());
      if (cast?.value) {
        const named = new Map(settings.cast?.split("\n").map(line => line.split(" = ")));
        settings.speaker = named.get(cast.value) || settings.speaker;
      }
      person = voicePreview(view, settings);
      person.say(input.value);
      button.textContent = stop;
      button.setAttribute("aria-pressed", "true");
      doc.addEventListener("visibilitychange", finish);
      watch();
    } catch (error) { finish(); onError?.(error); }
  }
  input.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); start(); }
    if (e.key === "Escape") finish();
  });
  input.addEventListener("input", finish);
  button.onclick = () => person?.active ? finish() : start();
  if (cast) {
    cast.addEventListener("focus", updateCast);
    cast.addEventListener("change", finish);
    finish.updateCast = updateCast;
    updateCast();
  }
  finish();
  return finish;
}

// Install the same method alongside the other wired networks in the browser and in saved games.
function withVoice(kit, config, view, model, phones, playtest) {
  const player = voicePlayer(view, model, phones, playtest, true, () => kit.used.add("voice"));
  const settings = Object.freeze({ ...kit.settings, voice: Object.freeze(config) });
  const cast = new Map(config.cast?.split("\n").map(line => line.split(" = ")));
  const people = new Map();
  function voice(name, actor) {
    if (typeof name !== "string") return player.speaker(settings.voice, name);
    const id = name.trim().toLowerCase();
    if (!cast.has(id)) throw new Error("Use a name from Cast in the connected Voice Network.");
    if (!people.has(id)) {
      const profile = { ...config, speaker: cast.get(id) };
      people.set(id, Object.freeze(player.speaker(profile, actor, id)));
    }
    const person = people.get(id);
    if (actor != null && person.model !== actor) throw new Error("This cast member is already bound to another actor.");
    return person;
  }
  voice.names = Object.freeze([...cast.keys()]);
  Object.defineProperty(voice, "spoken", { get: () => player.spoken });
  return Object.freeze({ ...kit, settings, voice: Object.freeze(voice) });
}

export function voiceKit(kit, config) {
  return withVoice(kit, config, globalThis, VOICE, PHONES, false);
}

/** An expression inside the one Network script. Only a connected Voice Network includes the models. */
export function voiceScript(kit, config, playtest) {
  const { notice, ...model } = VOICE;
  const data = obj => JSON.stringify(obj).replace(/</g, "\\u003c");
  return "\n/* " + notice + "\n*/\n(kit => {\n" + processorSource() + "\n" +
    [processorSource, faceTrack, voiceProcessor, voicePlayer, withVoice].join("\n") +
    "\nreturn withVoice(kit, " + data(config) + ", window, " + data(model) + ", " + data(PHONES) + ", " + !!playtest + ");\n})(" + kit + ")";
}
