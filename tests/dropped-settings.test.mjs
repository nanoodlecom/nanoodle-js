/**
 * Settings that used to get lost between the graph and the request: the language of speech, the
 * frame rate of a video and the shape of a picture. And an avatar's sound, which used to be cut.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { Workflow, NanoodleError } from "../src/index.mjs";
import { RUNNERS } from "../src/nodes.mjs";
import { startMockServer, mockOpts, PNG_DATA_URL } from "./harness/mock-server.mjs";

const step = (type, fields) => ({ id: "n", type, fields: { model: "m", prompt: "p", ...fields } });

/* ---------- speech ---------- */

const HEYGEN = { values: ["ar", "en"], autodetect_when_omitted: true };
async function speak(language, listed, extraJson) {
  const notes = [];
  let sent;
  await RUNNERS.tts(step("tts", { language, extraJson }), {}, {
    catalog: listed && { audio: [{ id: "m", supported_parameters: { language: listed } }] },
    audio: async (model, text, params) => { sent = params; return "https://cdn.example/a.mp3"; },
    note: (code, message) => notes.push({ code, message }),
  });
  return { sent, notes };
}

test("Speech sends a chosen language, and nothing when the model should find out", async () => {
  const listed = { values: ["Auto", "English", "French"], default: "Auto" };
  assert.deepEqual((await speak(" French ", listed)).sent, { language: "French" });
  for (const none of ["", "  ", null, undefined, 7, "Auto", "auto", "AUTO"]) {
    assert.deepEqual(await speak(none, listed), { sent: {}, notes: [] }, String(none));
  }
  assert.deepEqual((await speak("French", { default: "" })).sent, {}, "a row without a list");
  assert.deepEqual((await speak("French", { values: [], default: "" })).sent, {});
});

test("Speech never sends the language that the editor filled in by itself", async () => {
  const { sent, notes } = await speak("ar", HEYGEN);
  assert.deepEqual(sent, {});
  assert.deepEqual(notes.map((n) => n.code), ["setting-dropped"]);
  assert.match(notes[0].message, /\{"language": "ar"\} into extraJson/);
  assert.deepEqual(await speak("en", HEYGEN), { sent: { language: "en" }, notes: [] });
  assert.deepEqual(await speak("ar", HEYGEN, '{"language":"ar"}'), { sent: { language: "ar" }, notes: [] });
});

/* ---------- pictures ---------- */

test("Image, Edit and Inpaint send the shape to a model that lists sizes and ratios", async () => {
  const tiers = { resolutions: ["1k", "2k"], aspect_ratio: ["1:1", "9:16"] };
  const shape = async (type, supported_parameters, fields = {}) => {
    let sent, dropped = 0;
    await RUNNERS[type](step(type, { aspect: "9:16", ...fields }), { image: PNG_DATA_URL, mask: PNG_DATA_URL }, {
      catalog: supported_parameters && { image: [{ id: "m", supported_parameters }] },
      image: async (request) => { sent = request.extra; return [PNG_DATA_URL]; },
      note: (code) => { assert.equal(code, "setting-dropped"); dropped++; },
    });
    return [sent.aspect_ratio, dropped];
  };
  for (const type of ["image", "edit", "inpaint"]) {
    assert.deepEqual(await shape(type, tiers), ["9:16", 0], type);
    assert.deepEqual(await shape(type, tiers, { modelOpts: { aspect_ratio: "1:1" } }), ["9:16", 1], type + ": the step's own wins");
    assert.deepEqual(await shape(type, tiers, { aspect: "", modelOpts: { aspect_ratio: "9:16" } }), ["9:16", 0], type + ": only modelOpts has one");
    assert.deepEqual(await shape(type, tiers, { aspect: "" }), ["1:1", 0], type + ": nothing chosen");
    assert.deepEqual(await shape(type, null), [undefined, 1], type + ": no catalog");
    assert.deepEqual(await shape(type, { resolutions: ["1:1", "9:16"], aspect_ratio: ["", "9:16"] }), [undefined, 0], type + ": size has it");
    assert.deepEqual(await shape(type, { aspect_ratio: ["9:16"] }), [undefined, 0], type + ": nothing to choose from");
  }
});

/* ---------- avatars ---------- */

const refusal = (message) => Object.assign(new NanoodleError(message, { code: "http" }), { status: 400 });
/** Run one Avatar step against a host that measures requests like the client does. */
async function avatar({ image, audio, answers = [], ctx = {} }) {
  const sent = [], notes = [], trims = [];
  const video = async (model, prompt, options, picture) => {
    if (JSON.stringify({ ...options, picture }).length > 4.4 * 1024 * 1024) throw new NanoodleError("too large", { code: "body-too-large" });
    sent.push({ audio: options.audioDataUrl ?? options.audioUrl, picture });
    const answer = answers.shift();
    if (answer) throw answer;
    return "https://cdn.example/v.mp4";
  };
  let error = null;
  try {
    await RUNNERS.lipsync(step("lipsync"), { image, audio }, { video, note: (code, message) => notes.push({ code, message }),
      trimAudio: async (url, start, seconds) => { trims.push(seconds); return "data:audio/wav;base64,AAAA"; }, ...ctx });
  } catch (e) { error = e; }
  return { sent, notes, trims, error };
}
const inline = (type, length) => `data:${type};base64,`.padEnd(length, "A");
/** The length of what a Trim step makes of this many seconds: 16-bit mono WAV at 16 kHz. */
const trimmed = (seconds) => 22 + 4 * Math.ceil((44 + 32000 * seconds) / 3);
/** A PNG of random pixels, some of them see-through when there are four channels. */
const noise = async (width, height, channels) => "data:image/png;base64,"
  + (await sharp(randomBytes(width * height * channels), { raw: { width, height, channels } }).png({ compressionLevel: 1 }).toBuffer()).toString("base64");
const same = (a, b, what) => { assert.equal(a?.length, b.length, what); assert.ok(a === b, what); };

test("Avatar asks the host for a smaller portrait when it does not fit beside the sound", async () => {
  const audio = inline("audio/wav", 3_000_000), image = inline("image/png", 2_000_000);
  const asked = [];
  const fitImage = async (url, { budget, onShrink }) => {
    if (url.length <= budget) return url;
    asked.push(budget);
    onShrink({ from: { w: 2000, h: 1000 }, to: { w: 1000, h: 500 } });
    return inline("image/jpeg", 900_000);
  };
  const { sent, notes, trims, error } = await avatar({ image, audio, ctx: { fitImage } });
  assert.equal(error, null);
  assert.equal(sent.length, 1);
  same(sent[0].audio, audio, "the sound goes out whole");
  assert.equal(sent[0].picture.length, 900_000);
  assert.deepEqual(trims, []);
  assert.equal(asked.length, 1);
  assert.ok(asked[0] + audio.length < 4.4 * 1024 * 1024);
  assert.deepEqual(notes.map((n) => n.code), ["image-resized"]);
});

test("Avatar refuses for free a sound that cannot go out, and says how many seconds would", async () => {
  for (const [image, length, seconds] of [["https://cdn.example/i.png", 4_700_000, 105], [PNG_DATA_URL, 4_700_000, 105], [await noise(700, 500, 3), 4_475_000, 92],
    // Not a picture that anything can make smaller: it keeps all of its characters.
    [inline("image/png", 1_000_000), 4_475_000, 81]]) {
    const { sent, trims, error } = await avatar({ image, audio: inline("audio/wav", length) });
    assert.equal(error?.code, "body-too-large");
    assert.match(error.message, new RegExp(`About ${seconds} seconds fit: put a Trim audio step`));
    assert.deepEqual([sent.length, trims.length], [0, 0]);
  }
});

test("Avatar: as many seconds as it says do fit, also beside a see-through portrait", async () => {
  // At its smallest the first is a small JPEG, and the second a PNG of more than the usual share.
  for (const image of [await noise(1300, 1200, 3), await noise(1100, 1000, 4)]) {
    const said = [];
    for (const seconds of [110, 92]) {
      const { sent, error } = await avatar({ image, audio: inline("audio/wav", trimmed(seconds)) });
      if (!error) { said.push(seconds); continue; }
      assert.equal(sent.length, 0);
      assert.equal(error.code, "body-too-large");
      said.push(+/About (\d+) seconds fit: put a Trim audio step/.exec(error.message)?.[1]);
    }
    assert.equal(said[0], said[1], "a longer and a shorter sound get the same advice");
    const audio = inline("audio/wav", trimmed(said[0]));
    const { sent, error, trims } = await avatar({ image, audio });
    assert.equal(error, null);
    assert.deepEqual([sent.length, trims.length], [1, 0]);
    same(sent[0].audio, audio, "the sound goes out whole");
  }
});

test("Avatar: a cut sound goes out with the same portrait, or not at all when that leaves too little room", async () => {
  const audio = "https://cdn.example/a.mp3", image = await noise(700, 500, 4), answers = () => [refusal("INVALID_AUDIO_DURATION: audio up to 120 seconds")];
  const short = await avatar({ image, audio, answers: answers() });
  assert.equal(short.error, null);
  same(short.sent[1].picture, image);
  const { sent, error } = await avatar({ image, audio, answers: answers(), ctx: { trimAudio: async () => inline("audio/wav", 3_900_000) } });
  assert.match(error?.message, /up to 120 seconds/, "the answer of the provider");
  assert.equal(sent.length, 1);
});

test("Avatar cuts the sound only to a length the provider named, and leaves a warning", async () => {
  const image = "https://cdn.example/i.png", audio = inline("audio/wav", 5000);
  const known = await avatar({ image, audio, answers: [refusal("INVALID_AUDIO_DURATION: audio up to 30 seconds")] });
  assert.deepEqual([known.error, known.sent.length, known.trims], [null, 2, [29.9]]);
  assert.deepEqual(known.notes.map((n) => n.code), ["audio-trimmed"]);
  assert.match(known.notes[0].message, /first 29\.9 s .* at most 30 s/);

  const long = await avatar({ image, audio, answers: [refusal("INVALID_AUDIO_DURATION: audio up to 300 seconds")] });
  assert.deepEqual(long.trims, [60]);
  assert.match(long.notes[0].message, /first 60 s .* at most 300 s .* 60 s fit/);

  for (const message of ["the payload is too large", "FUNCTION_PAYLOAD_TOO_LARGE", "audio over the ~4 MB inline limit"]) {
    const { error, sent, trims, notes } = await avatar({ image, audio, answers: [refusal(message)] });
    assert.equal(error?.message, message);
    assert.deepEqual([sent.length, trims.length, notes.length], [1, 0, 0], message);
  }
});

test("a sound given for one run is refused for an avatar before an earlier step is paid for", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  const seeThrough = await noise(1100, 1000, 4);
  // An avatar that is sure to run, one whose failure would be skipped, and one behind a Decide step.
  for (const [avatarFields, gate] of [[{}], [{ onError: "skip" }], [{}, { id: "g", type: "decide", fields: { model: "d", mode: "yesno", question: "ok?", gate: true } }]]) {
    for (const [picture, seconds] of [["https://cdn.example/i.png", [105, 105]], [null, [92, 92]], [seeThrough, [60, 91]]]) {
      const wires = [["a.audio", "v.audio"], ["i.image", "v.image"], ...(gate ? [["w.text", "g.text"], ["g.text", "v.prompt"]] : [["w.text", "v.prompt"]])];
      const wf = Workflow.fromJSON({
        nodes: [{ id: "w", type: "llm", fields: { model: "m", prompt: "hi" } }, { id: "a", type: "aupload", name: "Song", fields: {} },
          picture ? { id: "i", type: "upload", fields: { image: picture } } : { id: "i", type: "image", fields: { model: "m", prompt: "a face" } },
          { id: "v", type: "lipsync", fields: { model: "m", ...avatarFields } }, ...(gate ? [gate] : [])],
        links: wires.map(([from, to], i) => ({ id: "l" + i,
          from: { node: from.split(".")[0], port: from.split(".")[1] }, to: { node: to.split(".")[0], port: to.split(".")[1] } })),
      }, mockOpts(srv));
      await assert.rejects(wf.run({ Song: inline("audio/wav", 4_800_000) }), (e) => {
        assert.deepEqual([e.code, e.nodeId], ["body-too-large", "v"], e.message);
        const said = +/About (\d+) seconds/.exec(e.message)?.[1];
        assert.ok(said >= seconds[0] && said <= seconds[1], e.message);
        return true;
      });
      assert.equal(srv.requests.length, 0);
    }
  }
});
