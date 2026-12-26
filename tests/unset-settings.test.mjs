// Audit 2026-12-14, pricing-3 residual: a setting the run leaves out of its
// request must be priced exactly as an empty one. A duration of 0 was priced
// as the shortest listed length while the runner dropped it and the provider
// billed its own default length. These tests drive the real runner and client
// (a fetch that records the request body and refuses it: no network, nothing
// billed) and the estimate over the same empty-looking values, and check they
// agree. All compared values are small request bodies and price lines.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { estimateGraphCost } from "../src/index.mjs";
import { RUNNERS } from "../src/nodes.mjs";
import { avatarNeedsPortrait } from "../src/requirements.mjs";
import { NanoClient } from "../src/client.mjs";
import { isUnset } from "../src/unset.mjs";
import { videoEntry, videoPorts } from "../src/video-reference.mjs";
import { PNG_DATA_URL, WAV_DATA_URL } from "./harness/mock-server.mjs";

// Public catalog snapshot, not a payment receipt.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/audit-1214-catalog.json", import.meta.url)));

// Values that mean "nothing chosen". -0 arrives from JSON ("-0"); NaN and false from code or a form.
const EMPTY = [null, "", " ", false, NaN, 0, -0, "0", " 0 ", "00", "0.0", "-0"];
// Values that are not text or a number, and numbers a JSON request cannot
// carry. None is a length, size or cap the run can send, so they are empty
// too. MCP@4cfe6b6 checked a length with String(v), so [0] passed as "0"; the
// runner then sent a Music length of 0 and the video list as written, while
// the estimate priced the shortest length (audit verifier, pass 5).
const NOT_TEXT_OR_NUMBER = [[0], ["0"], [" 0 "], [[0]], ["00"], [], [""], ["5"], [5], {}, { value: 5 }, true, Infinity, -Infinity];
const UNSET = [...EMPTY, ...NOT_TEXT_OR_NUMBER];
const label = (v) => (Object.is(v, -0) ? "-0" : typeof v === "string" || (v && typeof v === "object") ? JSON.stringify(v) : String(v));

// Shapes the fixture does not cover: a length list with no default under the
// "seconds" wire name, a pricing-block default only, and a music model whose
// duration the runner sends (min/max_duration) at a per-second price.
const extra = {
  video: [
    { id: "test/seconds-no-default", supported_parameters: { parameters: { seconds: { type: "select", options: ["4", "8", "12"] } } },
      pricing: { per_second: 0.1 } },
    { id: "test/pricing-default", supported_parameters: { parameters: { duration: { type: "integer", min: 2, max: 20 } } },
      pricing: { per_second: 0.05, default_duration: 6 } },
    { id: "test/no-length-param", supported_parameters: { parameters: { resolution: { type: "select", default: "720p", options: ["720p"] } } },
      pricing: { per_second: 0.1 } },
    { id: "test/flat-no-length-param", supported_parameters: { parameters: {} }, pricing: { per_video: 0.3 } },
    { id: "test/resolution-no-default", supported_parameters: { parameters: { resolution: { type: "select", options: ["720p", "1080p"] } } },
      pricing: { per_second: 0.1 } },
    // Lengths spelt as text by the catalog itself (Luma Ray 3.2 and Veo 2 list "5s").
    { id: "test/spelt-lengths", supported_parameters: { parameters: { duration: { type: "select", default: "5s", options: [{ value: "5s" }, { value: "10s" }] } } },
      pricing: { per_second: 0.1 } },
  ],
  audio: [
    { id: "test/music-per-second", supported_parameters: { min_duration: 5, max_duration: 300 }, pricing: { per_second: 0.01, minimum: 0 } },
    { id: "test/remix-per-second", supported_parameters: { min_duration: 5, max_duration: 120 }, pricing: { per_second: 0.02, minimum: 0 } },
    { id: "test/remix-per-interval", supported_parameters: { min_duration: 3, max_duration: 600 },
      pricing: { per_billing_interval: 0.75, billing_interval_seconds: 60, minimum: 0.75 } },
    { id: "test/music-stated-default", supported_parameters: { min_duration: 5, max_duration: 300 },
      pricing: { per_second: 0.01, minimum: 0, default_duration: 45 } },
  ],
};
const cats = {
  ...fixture,
  video: [...fixture.video, ...extra.video],
  audio: [...fixture.audio, ...extra.audio],
};

// The JSON body the runner POSTs for one node, or null when it sent nothing.
async function sentBody(node, inp = {}) {
  let body = null;
  const client = new NanoClient({
    apiKey: "test-key",
    fetch: async (_url, init) => { body = JSON.parse(init.body); return new Response("{\"error\":\"test stops here\"}", { status: 400 }); },
  });
  const ctx = {
    catalog: cats, progress: () => {}, fitImage: async (u) => u,
    image: (a) => client.image(a),
    video: (m, p, o, i) => client.video(m, p, o, i),
    audio: (m, i, e) => client.audio(m, i, e),
    chat: (msgs, m, o) => client.chat(msgs, m, o),
  };
  await RUNNERS[node.type](node, inp, ctx).catch(() => {});
  return body;
}

// One node's price line, normal and strict.
function priced(node) {
  const line = (opts) => {
    const it = estimateGraphCost({ nodes: [node], links: [] }, cats, opts).items[0];
    return { usd: it.usd, basis: it.basis, guesses: it.guesses || [] };
  };
  return { loose: line({}), strict: line({ strict: true }) };
}

const withField = (node, field, v) => {
  const fields = { ...node.fields };
  if (v === undefined) delete fields[field]; else fields[field] = v;
  return { ...node, fields };
};

const avatarInputs = (model) => ({
  audio: "https://media.invalid/voice.mp3",
  ...(avatarNeedsPortrait(cats, model) ? { image: PNG_DATA_URL } : {}),
});

// A lip-sync model refuses a clip without the sound for the lips, and other models refuse the sound.
const editInputs = (model) => ({
  video: "https://media.invalid/in.mp4",
  ...(videoPorts("vedit", videoEntry(cats, model), {}).audio ? { audio: "https://media.invalid/voice.mp3" } : {}),
});

// For each empty value: the runner sends the same request as for the field
// left out, and the estimate prices it the same way (usd, basis, reasons).
async function assertEmptyAgrees(node, field, inp, values = UNSET) {
  const absentBody = await sentBody(withField(node, field, undefined), inp);
  assert.ok(absentBody, `${node.type} ${node.fields.model}: the runner sent a request`);
  const absentPrice = priced(withField(node, field, undefined));
  let checked = 0;
  for (const v of values) {
    const n = withField(node, field, v);
    const what = `${node.type} ${node.fields.model} ${field}=${label(v)}`;
    assert.deepStrictEqual(await sentBody(n, inp), absentBody, `${what}: the runner sends what it sends for an empty field`);
    assert.deepStrictEqual(priced(n), absentPrice, `${what}: priced as an empty field`);
    checked++;
  }
  return checked;
}

test("isUnset: empty, false, NaN, zero and anything not text or a number are unset; other values are settings", () => {
  for (const v of [undefined, ...UNSET, "+0", ".0", "0x0", 0n, 5n, () => 5, Symbol("x")]) assert.equal(isUnset(v), true, label(v));
  for (const v of [1, "1", " 5 ", "5s", "auto", "720p", "1024x1024", "0.5", -1, "-1", "NaN", "abc"]) {
    assert.equal(isUnset(v), false, label(v));
  }
});

test("pricing-3: every empty video duration, resolution and aspect is sent and priced as an empty field", async () => {
  let checked = 0;
  for (const m of cats.video) {
    for (const type of ["tvideo", "ivideo"]) {
      const node = { id: "v", type, fields: { model: m.id, prompt: "a fox" } };
      const inp = type === "ivideo" ? { image: PNG_DATA_URL } : {};
      for (const field of ["duration", "resolution", "aspect"]) checked += await assertEmptyAgrees(node, field, inp);
    }
  }
  assert.equal(checked, cats.video.length * 2 * 3 * UNSET.length);
});

test("pricing-3: an empty duration of a video edit or avatar step is sent and priced as an empty field", async () => {
  let checked = 0;
  for (const m of cats.video) {
    checked += await assertEmptyAgrees({ id: "v", type: "vedit", fields: { model: m.id, prompt: "x" } }, "duration",
      editInputs(m.id));
    checked += await assertEmptyAgrees({ id: "v", type: "lipsync", fields: { model: m.id, prompt: "x" } }, "duration",
      avatarInputs(m.id));
  }
  assert.equal(checked, cats.video.length * 2 * UNSET.length);
});

test("pricing-3: a video edit or avatar step's length that is not sent is only a hint: a guess, never catalog", async () => {
  // With no duration parameter the runner does not send the node's length
  // (videoSettings). The editor's estimate still follows it as a hint of the
  // input's length, but it is not the catalog's price for what is sent.
  let checked = 0;
  for (const m of cats.video) {
    const pp = (m.supported_parameters && m.supported_parameters.parameters) || {};
    if (pp.duration || pp.seconds || (m.pricing && m.pricing.unit === "input_video_second")) continue;
    for (const [type, inp] of [["vedit", editInputs(m.id)],
      ["lipsync", avatarInputs(m.id)]]) {
      const node = { id: "v", type, fields: { model: m.id, prompt: "x" } };
      for (const d of ["1", "3", "10"]) {
        const body = await sentBody(withField(node, "duration", d), inp);
        assert.ok(body && !("duration" in body), `${type} ${m.id} ${d}: no length is sent`);
        const p = priced(withField(node, "duration", d));
        if (p.loose.usd != null) {
          assert.equal(p.loose.basis, "guess", `${type} ${m.id} ${d}`);
          assert.ok(p.loose.guesses.some((g) => /does not send this length/.test(g)), `${type} ${m.id} ${d}`);
        }
        assert.equal(p.strict.usd, null, `${type} ${m.id} ${d}: strict refuses it`);
        checked++;
      }
    }
  }
  assert.ok(checked >= 6, `${checked}`);
});

test("pricing-3: a length sent to a model that lists no duration parameter is a guess where it changes the price", async () => {
  // Text/Image→Video sends the node's length anyway (videoSettings); the provider may ignore a parameter it does not list.
  for (const type of ["tvideo", "ivideo"]) {
    const inp = type === "ivideo" ? { image: PNG_DATA_URL } : {};
    const node = { id: "v", type, fields: { model: "test/no-length-param", prompt: "x", duration: "1" } };
    assert.equal((await sentBody(node, inp)).duration, "1");
    const p = priced(node);
    assert.ok(Math.abs(p.loose.usd - 0.1) < 1e-9, `${p.loose.usd}`);   // the editor still follows the length it sends
    assert.equal(p.loose.basis, "guess");
    assert.ok(p.loose.guesses.some((g) => /lists no duration parameter/.test(g)), JSON.stringify(p.loose.guesses));
    assert.equal(p.strict.usd, null);
    // A flat clip price does not depend on the length: still the catalog's price.
    const flat = priced({ id: "v", type, fields: { model: "test/flat-no-length-param", prompt: "x", duration: "1" } });
    assert.equal(flat.strict.basis, "catalog");
    // A model that lists its lengths in the pricing block (Hailuo 2.3 Pro, 5 s) keeps a listed length as "catalog".
    assert.equal(priced({ id: "v", type, fields: { model: "minimax-hailuo-23-pro", prompt: "x", duration: "5" } }).strict.basis, "catalog");
  }
});

test("pricing-3: a duration of 0 is priced as the provider's default length, not the shortest", async () => {
  // The verifier's cases: each was quoted at the shortest length while the provider billed its default.
  for (const [model, wire, usd, was] of [
    ["google/gemini-omni-flash/v1.1", "8", 1.04, 0.39],
    ["pruna-ai/p-video-2/text-to-video", "5", 0.125, 0.025],
    ["kling-4.0", "5", 1.2925, 0.7755],
    ["sand-ai/magi-2", "5", 0.40, 0.32],
    ["copycat/interview", "15", 2.2, 1.5],
  ]) {
    for (const v of [0, -0, "0", "00", " 0 ", false]) {
      const node = { id: "v", type: "tvideo", fields: { model, prompt: "a fox", duration: v } };
      const p = priced(node);
      assert.ok(Math.abs(p.loose.usd - usd) < 1e-9, `${model} ${label(v)}: ${p.loose.usd} != ${usd} (was ${was})`);
      assert.equal(p.strict.basis, "catalog", `${model} ${label(v)}`);
      assert.equal((await sentBody(node)).duration, wire, `${model} ${label(v)}: the runner sends the default length`);
    }
  }
  // No default anywhere: an empty length is the unstated-length guess, not the shortest listed length.
  const p = priced({ id: "v", type: "tvideo", fields: { model: "test/seconds-no-default", prompt: "x", seconds: 0, duration: 0 } });
  assert.ok(Math.abs(p.loose.usd - 1.2) < 1e-9, `${p.loose.usd}`);   // 12 s, the longest listed
  assert.equal(p.loose.basis, "guess");
  assert.equal(p.strict.usd, null);
});

test("pricing-3: a zero modelOpts duration is no length either", async () => {
  // A length list with no default: a modelOpts copy goes out when the node has no length.
  const base = { id: "v", type: "tvideo", fields: { model: "test/seconds-no-default", prompt: "x" } };
  const absent = priced(base);
  for (const v of [...EMPTY, Infinity, -Infinity]) {
    const p = priced({ ...base, fields: { ...base.fields, modelOpts: { seconds: v } } });
    assert.deepStrictEqual(p.loose, absent.loose, `modelOpts.seconds=${label(v)}`);
    // Strict mode prices no step that sends modelOpts.
    assert.equal(p.strict.usd, null, `modelOpts.seconds=${label(v)}`);
  }
  // modelOpts goes out as written (client.video), so a list, an object or true
  // there is still sent. The catalog cannot say what the provider bills for it:
  // a guess, never the catalog's price, and unpriced in strict mode. (Where the
  // node's own length or the parameter's default goes out, it replaces the
  // modelOpts copy, so that copy does not matter.)
  const listed = { id: "v", type: "tvideo", fields: { model: "test/resolution-no-default", prompt: "x" } };
  for (const [node, key] of [[base, "seconds"], [listed, "resolution"]]) {
    for (const v of [[0], ["0"], ["20"], [], {}, { value: 5 }, true]) {
      const p = priced({ ...node, fields: { ...node.fields, modelOpts: { [key]: v } } });
      const what = `${node.fields.model} modelOpts.${key}=${label(v)}`;
      assert.equal(p.strict.usd, null, what);
      assert.equal(p.loose.basis, "guess", what);
      assert.ok(p.loose.guesses.some((g) => /not text or a number/.test(g)), `${what}: ${p.loose.guesses.join("; ")}`);
    }
  }
});

test("pricing-3: a length in a list, or another value that is not text or a number, is not sent and is priced as none", async () => {
  // The verifier's cases (pass 5). Music: [0] went out as duration 0 and was
  // priced at the minimum, 0.0033, against 0.99 for the stated 30 s default.
  for (const v of [[0], ["0"], [" 0 "], [[0]], ["00"], [], [""], ["30"], true]) {
    const node = { id: "a", type: "music", fields: { model: "mirelo-ai/sfx2.0", prompt: "a song", duration: v } };
    assert.equal("duration" in await sentBody(node), false, `music ${label(v)}: no length is sent`);
    const p = priced(node);
    assert.ok(Math.abs(p.strict.usd - 0.99) < 1e-9, `music ${label(v)}: ${p.strict.usd} != 0.99`);
    assert.equal(p.strict.basis, "catalog", `music ${label(v)}`);
  }
  // Video: kling-4.0 [0] went out as [0] and was priced at the 3 s minimum,
  // 0.7755; kling-v30-std [] at 0.252. Both now send and price the default.
  for (const [model, wire, usd] of [["kling-4.0", "5", 1.2925], ["kling-v30-std", "5", 0.42]]) {
    for (const v of [[0], ["0"], ["4"], [], [""], true, {}]) {
      const node = { id: "v", type: "tvideo", fields: { model, prompt: "a fox", duration: v } };
      assert.equal((await sentBody(node)).duration, wire, `${model} ${label(v)}: the runner sends the default length`);
      const p = priced(node);
      assert.ok(Math.abs(p.strict.usd - usd) < 1e-9, `${model} ${label(v)}: ${p.strict.usd} != ${usd}`);
      assert.equal(p.strict.basis, "catalog", `${model} ${label(v)}`);
    }
  }
});

test("pricing-3: a video length that goes out as text other than a plain number is a guess, never the catalog's price", async () => {
  // The runner sends a video length as written to a model that lists none. "5s",
  // "-5" or "null" was read with parseFloat and priced at the shortest or first
  // listed length as "catalog", below the default the provider may bill instead
  // (audit verifier, pass 5, class C). A model that lists its lengths gets its
  // default instead.
  const reason = /not a plain number of seconds/;
  for (const type of ["tvideo", "ivideo"]) {
    const inp = type === "ivideo" ? { image: PNG_DATA_URL } : {};
    // "auto" is a choice kling-4.0 lists, but it names no length.
    for (const v of ["5s", "0s", "-5", -5, "0:0", "1e-9", "0x5", "null", "NaN", "off", "Infinity", "\uff15", "auto"]) {
      const listed = { id: "v", type, fields: { model: "kling-4.0", prompt: "a fox", duration: v } };
      if (v !== "auto") {
        assert.equal((await sentBody(listed, inp)).duration, "5", `${type} ${label(v)}: the default is sent`);
        assert.deepStrictEqual(priced(listed), priced(withField(listed, "duration", "5")), `${type} ${label(v)}: priced as the default`);
      }
      const node = v === "auto" ? listed : withField(withField(listed, "model", "test/no-length-param"), "duration", v);
      assert.equal((await sentBody(node, inp)).duration, v, `${type} ${label(v)}: sent as written`);
      const p = priced(node);
      assert.equal(p.strict.usd, null, `${type} ${label(v)}`);
      assert.equal(p.loose.basis, "guess", `${type} ${label(v)}`);
      assert.ok(p.loose.guesses.some((g) => reason.test(g)), `${type} ${label(v)}: ${p.loose.guesses.join("; ")}`);
    }
    for (const v of ["5", " 5 ", "10", 5, 10]) {
      const p = priced({ id: "v", type, fields: { model: "kling-4.0", prompt: "a fox", duration: v } });
      assert.equal(p.strict.basis, "catalog", `${type} ${label(v)}`);
    }
    // Plain digits too long for a number were read as no length and priced at the default.
    const huge = priced({ id: "v", type, fields: { model: "test/no-length-param", prompt: "a fox", duration: "9".repeat(400) } });
    assert.equal(huge.strict.usd, null, `${type} 400 digits`);
    assert.ok(huge.loose.guesses.some((g) => reason.test(g)), `${type} 400 digits`);
    // The catalog's own spelling of a length is the catalog's price; one it does not list goes out as the default.
    for (const [v, usd] of [["5s", 0.5], ["10s", 1]]) {
      const p = priced({ id: "v", type, fields: { model: "test/spelt-lengths", prompt: "a fox", duration: v } });
      assert.equal(p.strict.basis, "catalog", `${type} spelt ${v}`);
      assert.ok(Math.abs(p.strict.usd - usd) < 1e-9, `${type} spelt ${v}: ${p.strict.usd}`);
    }
    assert.ok(Math.abs(priced({ id: "v", type, fields: { model: "test/spelt-lengths", prompt: "a fox", duration: "7s" } }).strict.usd - 0.5) < 1e-9, `${type} spelt 7s goes out as 5s`);
  }
  // A modelOpts copy goes out as written too.
  const opts = priced({ id: "v", type: "tvideo", fields: { model: "test/seconds-no-default", prompt: "x", modelOpts: { seconds: "8s" } } });
  assert.equal(opts.strict.usd, null);
  assert.ok(opts.loose.guesses.some((g) => reason.test(g)), opts.loose.guesses.join("; "));
  const eight = priced({ id: "v", type: "tvideo", fields: { model: "test/seconds-no-default", prompt: "x", modelOpts: { seconds: "8" } } });
  assert.equal(eight.loose.basis, "catalog");
  assert.ok(Math.abs(eight.loose.usd - 0.8) < 1e-9, `${eight.loose.usd}`);
  assert.equal(eight.strict.usd, null);   // strict mode prices no step that sends modelOpts
  // A Music length goes out as a number, held to the model's range, so a negative one is the shortest it makes.
  for (const v of ["-5", -5, "-0.5"]) {
    const node = { id: "a", type: "music", fields: { model: "test/music-per-second", prompt: "x", duration: v } };
    assert.equal((await sentBody(node)).duration, 5, label(v));
    assert.ok(Math.abs(priced(node).strict.usd - 0.05) < 1e-9, label(v));
  }
});

test("pricing-3: a source length its own runner does not send is no hint for the step it feeds", () => {
  // An Avatar step's length follows its audio source, and a video edit billed by
  // the input's seconds follows its source clip. A source length that is not text
  // or a number is not sent, so the source makes its default length: the step it
  // feeds is priced exactly as with the source's length left empty.
  const line = (g) => estimateGraphCost(g, cats).items.map((x) => `${x.nodeId}:${x.usd}/${x.basis}`).join(" ");
  const avatar = (v) => ({
    nodes: [{ id: "a", type: "music", fields: { model: "mirelo-ai/sfx2.0", prompt: "x", duration: v } },
      { id: "l", type: "lipsync", fields: { model: "heygen/heygen-video-1", prompt: "x" } }],
    links: [{ id: "k", from: { node: "a", port: "audio" }, to: { node: "l", port: "audio" } }],
  });
  const upscale = { id: "test/input-seconds", supported_parameters: { parameters: {} }, pricing: { unit: "input_video_second", per_second_by_output_resolution: { "1080p": 0.08 }, default_resolution: "1080p" } };
  const cat2 = { ...cats, video: [...cats.video, upscale] };
  const edit = (v) => ({
    nodes: [{ id: "s", type: "tvideo", fields: { model: "kling-4.0", prompt: "x", duration: v } },
      { id: "e", type: "vedit", fields: { model: upscale.id, prompt: "x" } }],
    links: [{ id: "k", from: { node: "s", port: "video" }, to: { node: "e", port: "video" } }],
  });
  const editLine = (g) => estimateGraphCost(g, cat2).items.map((x) => `${x.nodeId}:${x.usd}/${x.basis}`).join(" ");
  for (const v of [["30"], [30], ["5"], true, { value: 30 }]) {
    assert.equal(line(avatar(v)), line(avatar(undefined)), `avatar audio ${label(v)}`);
    assert.equal(editLine(edit(v)), editLine(edit(undefined)), `edit source ${label(v)}`);
  }
  // A length that is sent still is the hint.
  assert.notEqual(line(avatar("30")), line(avatar(undefined)));
  assert.notEqual(editLine(edit("10")), editLine(edit(undefined)));
  // Clean voice quotes its source's length knob, else 30 s.
  const cat3 = { audio: [{ id: "test/clean", pricing: { per_second: 0.002 } }] };
  const cleaned = (v) => estimateGraphCost({
    nodes: [{ id: "s", type: "music", fields: { model: "x/gen", prompt: "x", duration: v } }, { id: "n", type: "cleanvoice", fields: { model: "test/clean" } }],
    links: [{ id: "k", from: { node: "s", port: "audio" }, to: { node: "n", port: "audio" } }],
  }, cat3).items.find((x) => x.nodeId === "n").usd;
  for (const v of [["20"], [20], true, { value: 20 }, 0, "0"]) assert.equal(cleaned(v), 0.06, `recording ${label(v)}`);
  assert.equal(cleaned("20"), 0.04);
});

test("pricing-3: an empty image size or variation count is sent and priced as an empty field", async () => {
  let checked = 0;
  for (const m of cats.image) {
    checked += await assertEmptyAgrees({ id: "i", type: "image", fields: { model: m.id, prompt: "a fox" } }, "size");
    // Only a number or its text is a count. A list holding one is unset, like any other
    // stored value that is not a number.
    checked += await assertEmptyAgrees({ id: "i", type: "image", fields: { model: m.id, prompt: "a fox" } }, "variations");
    checked += await assertEmptyAgrees({ id: "i", type: "edit", fields: { model: m.id, prompt: "a fox" } }, "size",
      { image: PNG_DATA_URL });
  }
  assert.equal(checked, cats.image.length * 3 * UNSET.length);
  // A seed goes out as given (0 is a seed) and never changes the price.
  for (const m of cats.image) {
    const node = { id: "i", type: "image", fields: { model: m.id, prompt: "a fox" } };
    const absent = priced(node);
    for (const v of [...UNSET, 7, "42"]) assert.deepStrictEqual(priced(withField(node, "seed", v)), absent, `${m.id} seed=${label(v)}`);
  }
});

test("pricing-3: an empty music or remix length is sent and priced as an empty field", async () => {
  let checked = 0;
  for (const m of cats.audio) {
    checked += await assertEmptyAgrees({ id: "a", type: "music", fields: { model: m.id, prompt: "a song", lyrics: "la" } }, "duration");
    checked += await assertEmptyAgrees({ id: "a", type: "remix", fields: { model: m.id, prompt: "a cover", lyrics: "la" } }, "duration",
      { audio: WAV_DATA_URL });
  }
  assert.equal(checked, cats.audio.length * 2 * UNSET.length);
  // A length the runner cannot read as a number ("30s") is not sent, so it is not priced either.
  for (const type of ["music", "remix"]) {
    const node = { id: "a", type, fields: { model: "test/music-per-second", prompt: "x" } };
    const inp = type === "remix" ? { audio: WAV_DATA_URL } : {};
    assert.equal("duration" in await sentBody(withField(node, "duration", "30s"), inp), false);
    assert.deepStrictEqual(priced(withField(node, "duration", "30s")), priced(node), `${type} "30s"`);
  }
  // A remix whose catalog bills no per-second rate does not send its length: priced as an empty one.
  const remix = { id: "a", type: "remix", fields: { model: "test/remix-per-interval", prompt: "x", duration: "300" } };
  assert.equal("duration" in await sentBody(remix, { audio: WAV_DATA_URL }), false);
  assert.deepStrictEqual(priced(remix), priced(withField(remix, "duration", undefined)));
  // With no length sent the provider makes its default length. The catalog does not state it here,
  // so the assumed 30 s is a guess (strict: unpriced); where it does state one, that is the price.
  const blank = priced({ id: "a", type: "music", fields: { model: "test/music-per-second", prompt: "x", duration: 0 } });
  assert.ok(Math.abs(blank.loose.usd - 0.30) < 1e-9, `${blank.loose.usd}`);
  assert.equal(blank.loose.basis, "guess");
  assert.equal(blank.strict.usd, null);
  const stated = priced({ id: "a", type: "music", fields: { model: "test/music-stated-default", prompt: "x", duration: "0" } });
  assert.ok(Math.abs(stated.loose.usd - 0.45) < 1e-9, `${stated.loose.usd}`);
  assert.equal(stated.strict.basis, "catalog");
  // A sent length stays the catalog's price.
  const sent = priced({ id: "a", type: "music", fields: { model: "test/music-per-second", prompt: "x", duration: "60" } });
  assert.ok(Math.abs(sent.strict.usd - 0.60) < 1e-9, `${sent.strict.usd}`);
  assert.equal(sent.strict.basis, "catalog");
});

test("pricing-3: an empty LLM token cap is sent and priced as no cap", async () => {
  let checked = 0;
  for (const m of cats.chat) {
    checked += await assertEmptyAgrees({ id: "c", type: "llm", fields: { model: m.id, prompt: "hi" } }, "maxTokens");
  }
  assert.equal(checked, cats.chat.length * UNSET.length);
  // A cap below one token goes out as sent, but no provider bills it as a cap:
  // the node is unpriced in both modes (it was priced below its input at "-5").
  let below = 0;
  for (const m of cats.chat) {
    for (const v of ["0.5", "-5", -100000, "-0.9"]) {
      const node = { id: "c", type: "llm", fields: { model: m.id, prompt: "hi", maxTokens: v } };
      const p = priced(node);
      assert.equal(p.loose.usd, null, `${m.id} ${label(v)}`);
      assert.equal(p.strict.usd, null, `${m.id} ${label(v)}`);
      below++;
    }
  }
  assert.equal(below, cats.chat.length * 4);
});

test("pricing-3: an audio switch left null or blank, or another audio-named key, is the catalog default, not off", () => {
  // wan-26-flash bills audio by default (0.05/s × 5 s); an explicit false keeps the silent rate.
  const one = (modelOpts) => priced({ id: "v", type: "tvideo", fields: { model: "wan-26-flash", prompt: "x", modelOpts } }).loose.usd;
  const on = one({});
  assert.ok(Math.abs(on - 0.25) < 1e-9, `${on}`);
  for (const v of [null, "", " "]) assert.equal(one({ generateAudio: v }), on, label(v));
  // A key the catalog does not list as the switch (a reference voice URL, a note) is ignored by the provider.
  for (const opts of [{ reference_audios: "https://media.invalid/voice.mp3" }, { audio_note: "quiet" }, { audio: false }]) {
    assert.equal(one(opts), on, JSON.stringify(opts));
  }
  for (const off of [false, "false", 0, "0", "off", "no"]) assert.ok(one({ generateAudio: off }) < on, label(off));
  assert.equal(one({ generateAudio: true }), on);
  // Any other value on the listed switch goes out as written, and the provider
  // may read it as on (a list or 2 is truthy): priced with audio, as a guess.
  for (const odd of [[false], [true], [], {}, 2, "maybe", "OFF"]) {
    const p = priced({ id: "v", type: "tvideo", fields: { model: "wan-26-flash", prompt: "x", modelOpts: { generateAudio: odd } } });
    assert.equal(p.loose.usd, on, label(odd));
    assert.equal(p.loose.basis, "guess", label(odd));
    assert.ok(p.loose.guesses.some((g) => /audio switch generateAudio/.test(g)), `${label(odd)}: ${p.loose.guesses.join("; ")}`);
    assert.equal(p.strict.usd, null, label(odd));
  }
});
