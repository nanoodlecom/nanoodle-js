/** The checks before a run where the shared cases in conformance/cases cannot look. */
import test from "node:test";
import assert from "node:assert/strict";
import { NODE_TYPES } from "../src/graph.mjs";
import { sureLinks } from "../src/link-only.mjs";
import { isStillRender } from "../src/missing-outputs.mjs";
import { glbSetting } from "../src/model3d-request.mjs";
import { checkNeeds, checkPortCap, incompatibleVideoInput } from "../src/model-needs.mjs";
import { checkEachOption } from "../src/open-options.mjs";

const FILE = "data:video/mp4;base64,AAAA", LINK = "https://cdn.example/v.mp4", OWN = "http://192.168.1.2/v.mp4";
/** A graph as the checks see it: steps { id: [type, fields] }, wires "from>to.port", and the fields that a wire decides. */
const graphOf = (steps, wires = [], pending = []) => ({
  order: Object.entries(steps).map(([id, [type]]) => ({ id, type })),
  stepOf: (id) => ({ id, type: steps[id][0] }),
  fieldsOf: (id) => steps[id][1] ?? {},
  isPending: (id, field) => pending.includes(`${id}.${field}`),
  wiresTo: (id) => wires.map((wire) => wire.split(/[>.]/)).filter(([, to]) => to === id).map(([from, to, port]) => ({ from: { node: from }, to: { node: to, port } })),
  isOpened: (link) => link === OWN,
  isJoined: ({ type }) => type === "tts",
});

test("every step that makes a file here is known to make one", () => {
  // These hand on what they hold or what comes in, or call a server.
  const other = new Set(["upload", "aupload", "vupload", "mupload", "trimvideo", "endpoint"]);
  const media = new Set(["image", "audio", "video"]);
  for (const [type, { outputs, network }] of Object.entries(NODE_TYPES)) {
    if (network || !outputs.some((port) => media.has(port.type))) continue;
    const graph = graphOf({ a: [type], n: ["cleanvoice"] }, ["a>n.audio"]);
    assert.equal(sureLinks(graph.order, graph)("n", "audio"), other.has(type) ? undefined : "file", type);
  }
});

test("a file is certain only when every way to it brings one", () => {
  const at = (steps, wires, pending) => { const graph = graphOf({ ...steps, n: ["cleanvoice"] }, wires, pending); return sureLinks(graph.order, graph)("n", "video"); };
  assert.equal(at({ a: ["vupload", { video: FILE }] }, ["a>n.video"]), "file");
  assert.equal(at({ a: ["vupload", { video: LINK }] }, ["a>n.video"]), "https");
  assert.equal(at({ a: ["vupload", { video: FILE }] }, ["a>n.video"], ["a.video"]), undefined);
  assert.equal(at({ a: ["vupload", { video: FILE }], b: ["vupload", { video: LINK }] }, ["a>n.video", "b>n.video"]), "https", "the best of several counts");
  assert.equal(at({ a: ["vupload", { video: FILE }], b: ["combine"] }, ["a>n.video", "b>n.video"]), "file");
  const cut = (video, start, more = [], pending) => at({ a: ["vupload", { video }], t: ["trimvideo", { start }] }, ["a>t.video", "t>n.video", ...more], pending);
  assert.equal(cut(LINK, "0.009"), undefined);
  assert.equal(cut(LINK, "0.01"), "file");
  assert.equal(cut(LINK, "2", ["w>t.start"], ["t.start"]), undefined, "a wire still has to say it");
  assert.equal(cut(LINK, "2", ["w>t.start"]), "file", "the text of the wire is known");
  assert.equal(cut(FILE, ""), "file");
  assert.equal(at({ a: ["vupload", { video: OWN }] }, ["a>n.video"]), "file", "a paid step gets the file behind it");
  assert.equal(at({ a: ["tts"] }, ["a>n.video"]), "file", "the parts of a long text are joined here");
});

test("a stack is a still picture only when it is sure to have one pose", () => {
  const still = (fields, slice, pending) => isStillRender("r", graphOf({ s: slice, r: ["sprite-stack-render", fields] }, ["s>r.sheet"], pending));
  assert.equal(still({}, ["slice-3d"]), true);
  assert.equal(still({}, ["slice-3d", { frames: "1" }]), true);
  assert.equal(still({ turntable: "true" }, ["slice-3d"]), false);
  assert.equal(still({}, ["slice-3d", { frames: "8" }]), false);
  assert.equal(still({}, ["slice-3d"], ["s.frames"]), false);
  assert.equal(still({}, ["slice-3d"], ["r.turntable"]), false);
  assert.equal(still({}, ["upload", { image: FILE }]), false, "the picture can be a strip of poses");
});

test("up to 500 sets of open options are tried", () => {
  const menu = { type: "select", options: ["1", "2", "3", "4"].map((value) => ({ value })) };
  const catalog = { video: [{ id: "m1", supported_parameters: { parameters: { a: menu, b: menu, c: menu, d: menu } } }] };
  const node = { type: "tvideo", fields: { model: "m1", modelOpts: { a: "4" } } };
  const tried = (keys, works = () => false) => {
    let count = 0, message = "";
    try { checkEachOption(node, new Set(keys.map((key) => `modelOpts.${key}`)), catalog, (options) => { count++; if (!works(options)) throw new Error(`refused ${JSON.stringify(options)}`); }); } catch (e) { message = e.message; }
    return [count, message];
  };
  assert.deepEqual(tried([]), [1, 'refused {"a":"4"}']);
  assert.deepEqual(tried(["a"]), [5, 'refused {"a":"4"}'], "the saved value first, and its problem is the one that is told");
  assert.deepEqual(tried(["a", "b", "c"]), [125, 'refused {"a":"4"}']);
  assert.deepEqual(tried(["a", "b", "c", "d"]), [0, ""], "625 are left to the turn of the step");
  assert.deepEqual(tried(["a", "b"], ({ a, b }) => a === "2" && b === "3")[1], "");
});

test("the file that a next step opens is asked for", () => {
  const setting = (param, readers, opts = {}, model = "m1") => glbSetting(opts, { model3d: [{ id: model, supported_parameters: { parameters: { target_formats: param } } }] }, model, readers.map((reads) => ({ name: "Next", reads })))?.value;
  const choice = (...options) => ({ type: "select", options: options.map((value) => ({ value })), default: options[0] });
  const render = ["GLB", "GLTF"], game = ["GLB"];
  assert.equal(setting(choice("FBX", "glb", "GLTF"), [render]), "glb");
  assert.equal(setting(choice("FBX", "GLTF"), [render]), "GLTF");
  assert.equal(setting(choice("FBX", "GLTF"), [game]), undefined);
  assert.equal(setting(choice("FBX", "GLTF"), [game, render]), "GLTF");
  assert.equal(setting(choice("FBX", "GLB"), []), undefined);
  assert.deepEqual(setting({ ...choice("fbx", "gltf"), type: "multiselect", default: ["fbx"] }, [render]), ["fbx", "gltf"]);
  assert.equal(setting(choice("FBX", "GLTF"), [render], { quad: true }, "tripo3d/p2"), undefined, "a quad mesh is an FBX whatever is asked for");
  assert.equal(setting(choice("FBX", "GLTF"), [render], { quad: "false" }, "tripo3d/p2"), "GLTF");
});

test("wires count, and not the numbers of their ports", () => {
  const over = (cap, ...wired) => { try { checkPortCap(wired, { cap, model: "M", nameOf: (port) => port, kind: "image" }); return ""; } catch (e) { return e.message; } };
  assert.equal(over(2, "ref9", "ref"), "");
  assert.match(over(2, "ref12", "ref", "ref2"), /limit for M is 2\. Remove the wire to “ref12”/);
  assert.match(over(0, "ref3"), /can’t send “ref3” to M/);
});

test("the step that a refusal names takes the model", () => {
  const video = (id, modality, flags, more) => ["video", { id, architecture: { modality }, capabilities: Object.fromEntries(["text_to_video", "image_to_video", "video_to_video", "audio_input"].map((flag) => [flag, flags.includes(flag)])), ...more }];
  const rows = [
    ["image", { id: "acme/upscaler" }, { image: "Edit" }],
    ["image", { id: "acme/inpainting" }, { image: "Inpaint", edit: "Inpaint" }],
    [...video("avatar", "image+audio->video", ["image_to_video", "audio_input"], { tags: ["avatar", "Audio-Driven"] }), { tvideo: "Avatar / lipsync", ivideo: "Avatar / lipsync", vedit: "Avatar / lipsync" }],
    [...video("animate", "image->video", ["image_to_video"]), { tvideo: "Image→Video" }],
    [...video("character", "image+video->video", ["image_to_video", "video_to_video"]), { tvideo: "Video edit", ivideo: "Video edit", lipsync: "Video edit" }],
    [...video("lengthen", "text->video", ["text_to_video", "video_to_video"], { supported_parameters: { parameters: { task: { options: [{ value: "extend" }] } } } }), { tvideo: "Video edit", ivideo: "Video edit", lipsync: "Video edit" }],
    [...video("words", "text->video", ["text_to_video"]), { ivideo: "Text→Video", lipsync: "Text→Video", vedit: "Text→Video" }],
    [...video("plain", "text+image->video", ["text_to_video", "image_to_video"]), {}],
  ];
  const steps = { image: ["image", "edit"], video: ["tvideo", "ivideo", "vedit", "lipsync"] };
  for (const [kind, row, expected] of rows) {
    const named = {};
    for (const type of steps[kind]) {
      try { checkNeeds(type, row); } catch (e) { named[type] = /Use it on the (.+) step\.$/.exec(e.message)?.[1] ?? e.message; }
      if (kind === "video") assert.equal(incompatibleVideoInput(type, row), Object.hasOwn(named, type), `${row.id} on ${type}`);
    }
    assert.deepEqual(named, expected, row.id);
    for (const title of Object.values(named)) assert.ok(!Object.keys(named).some((type) => NODE_TYPES[type].title === title), `${row.id} on ${title}`);
  }
});

test("video inputs remain available when the text-only declaration is incomplete or an alternative is listed", () => {
  const capabilities = { text_to_video: true, image_to_video: false, video_to_video: false, audio_input: false };
  const row = { id: "plain", architecture: { modality: "text->video" }, capabilities };
  const params = (parameters) => ({ supported_parameters: { parameters } });
  for (const [type, alternatives] of [
    ["ivideo", [
      { capabilities: { text_to_video: true } }, { i2v: true }, { architecture: { modality: "text->video", input_modalities: ["text", "image"] } },
      params({ imageUrl: {} }), params({ start: { aliases: ["startPhoto"] } }), params({ mode: { options: ["image-to-video"] } }),
      params({ generation_mode: { options: [{ value: "reference-to-video" }] } }), { tags: ["image-to-video"] }, { pricing: { included_reference_images: 1 } },
    ]],
    ["lipsync", [
      { capabilities: { ...capabilities, audio_input: undefined } }, { id: "stock-avatar" }, params({ sound: { aliases: ["audioDataUrl"] } }),
      params({ generation_mode: { options: ["talking-avatar"] } }), params({ left_audio: {}, right_audio: {} }),
    ]],
    ["vedit", [
      { capabilities: { ...capabilities, video_to_video: true } }, { supported_tasks: ["generate", "extend"] },
      params({ source: { aliases: ["videoUrl"] } }), params({ task: { options: [{ value: "edit" }] } }),
    ]],
  ]) {
    assert.throws(() => checkNeeds(type, row), { code: "unsupported-model-input", message: /Use it on the Text→Video step/ });
    assert.equal(incompatibleVideoInput(type, row), true);
    for (const other of [{ architecture: {} }, ...alternatives]) {
      const candidate = { ...row, ...other };
      assert.doesNotThrow(() => checkNeeds(type, candidate));
      assert.equal(incompatibleVideoInput(type, candidate), false, JSON.stringify(candidate));
    }
  }
});
