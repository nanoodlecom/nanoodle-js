/**
 * Draw 2D, Build 3D and Train Network: a chat model writes a drawing, a 3D model or the examples for a network as a small program, the host runs it,
 * and the model sees the result and improves its code with a Patchling diff. The result carries its code,
 * so a later step can change it with one more diff.
 *
 * The host supplies `chat` and `play(html, method, args)`, as for the Game step (game.mjs).
 */
import { attachments, patchPictures, pictureNotes, restBounds } from "./asset-references.mjs";
import { editableSource, withoutMedia } from "./edit-source.mjs";
import { NanoodleError } from "./errors.mjs";
import { craftPage } from "./craft-kit.mjs";
import { applyParts, EMPTY, GAME_REPAIR_MODEL, inFence } from "./game.mjs";
import { liveReport } from "./live.mjs";
import { CRAFT_ROUNDS } from "./model-rules.mjs";
import { CLIPS, SOLIDS } from "./stage-kit.mjs";
import { examplesSetup } from "./trainnet/examples-kit.mjs";

export const CRAFT_ROUNDS_MAX = 6;
const FILE = "art.js";

const KINDS = {
  draw2d: {
    method: "drawing", what: "drawing",
    build: `You are an illustrator who draws with code on a canvas. Plan the shapes, the light and one limited palette. Build figures from filled curves with a clear outline shape, shade them, and give them detail where the eye goes. Animate with real poses: legs that step, bodies that lean, squash and settle, cloth and tails that follow.`,
    contract: `HOW THE CODE MUST WORK
1. Plain JavaScript, no HTML. No network, libraries, fonts from the web, clock or Math.random in draw. If you need chance, use your own seeded function.
2. It sets
   window.drawing = {
     width: 512, height: 512,      // pixels, 16 to 2048
     clips: { idle: { frames: 8, seconds: 1 }, walk: { frames: 8, seconds: 0.8 } },      // the first clip's first frame is the picture. A still picture has one clip with frames: 1
     draw(ctx, clip, t) {}      // paints the whole picture for moment t of a clip, 0 <= t < 1. The canvas starts empty. The same clip and t always give the same picture
   };
3. A clip repeats: the moment after its last frame is its first. Set loop: false on a clip that plays once.
4. A figure, an object or an icon stands on a see-through background, does not touch the edge in any frame, and keeps its feet on the same line. A scene fills the whole picture.
5. All clips show the same figure at the same size. Up to 16 clips of up to 32 frames.`,
    checks: { runs: "the code runs", clean: "no errors", painted: "something is painted", steady: "the same moment gives the same picture", inside: "nothing is cut off at the edge", moves: "every clip moves", loops: "every clip repeats without a jump" },
    look: "The picture shows your drawing, one row for each clip. Look at it as a demanding art director: the outline of the figure, its proportions, limbs that join well, the poses, light, color, and detail.",
  },
  build3d: {
    method: "sculpture", what: "3D model", three: true,
    build: `You are a 3D artist who models with code. Plan the proportions first. Build the figure from many well-placed solids that overlap, so that no gaps show, with large, middle and small shapes and one limited palette. Give everything that can move its own named group, placed at its joint. Animate with weight: hips and body move too, and everything follows with a delay.`,
    contract: `HOW THE CODE MUST WORK
1. Plain JavaScript, no HTML. No network, libraries, clock or Math.random.
2. It sets
   window.sculpture = {
     build({ group, box, ball, tube, lathe, extrude, pipe, ring, mesh, base }) { return group({ name: "robot" }, ...); },
     clips: { idle: { ... }, walk: { ... } }      // {} for a model that does not move
   };
3. ${SOLIDS}
4. ${CLIPS}
5. Every part that a clip moves has a name of its own. The model stands on y = 0 around x = 0, z = 0. Under 60000 triangles.
6. \`detail: 8\` to 32 sets how round a solid is.`,
    checks: { runs: "the code runs", clean: "no errors", solid: "it has a surface and not too many triangles", grounded: "it stands on the ground", parts: "clips move parts that exist, and names are used once", moves: "every clip moves", loops: "every clip repeats without a jump" },
    look: "The picture shows your model from four sides, then one row for each clip. Look at it as a demanding art director: proportions, gaps between parts, limbs that join well, poses, silhouette, color, and detail.",
  },
  trainnet: {
    method: "examples", what: "set of examples for a small neural network", setup: examplesSetup,
    build: `You prepare the lessons of a small neural network. You write a program that makes endless examples of one thing. The network then learns from hundreds of them on this computer, and a browser game uses it to make new ones of its own while it is played: another wave, flame, floor or creature each time. The network learns what your examples share and how they differ, so their quality and their variety decide everything.
First choose what the game needs from it and what should vary. Build each example from causes that belong together, such as one wind that sets height, direction and speed of all waves. Two examples should differ as clearly as two finds of the same kind in nature.`,
    contract: `HOW THE CODE MUST WORK
1. Plain JavaScript, no HTML. No network, libraries, images, text, clock or Math.random.
2. It sets
   window.examples = {
     title: "Ocean swell",      // a short name
     summary: "...",      // one sentence: what the network shows
     use: "...",      // one to three sentences for the person or the model that builds the game: where and how a game should use it, and what each trait is good for
     values: ["height"],      // what each pixel holds, see 4
     colors: ["#06223f", "#2f8fb3", "#ffffff"],      // see 4
     frames: 1,      // 1 for a still, 8 for a clip
     seconds: 2, loop: true,      // of a clip. loop: false for one that plays once, such as an explosion
     wrap: [true, true],      // [up and down, left and right]: true where the picture must continue at the opposite edge, for a ground or a sea that is laid out as tiles. false for a figure or an object
     edges: "soft",      // "hard" for tiles, pixel art and machines
     traits: { wind: "flat water to high waves" },      // 1 to 4 things a game will want to choose, in small letters
     sample(random) { ... return { traits: { wind: 0.7 }, at(x, y, t) { return 0.5; } }; }
   };
3. sample(random) makes one example. random() gives a number from 0 to 1. Use it only inside sample, never inside at or draw. Each trait is a number from 0 to 1 that is spread evenly over the examples, and its effect must be easy to see. Everything else that varies is free.
4. Give either at or draw:
   - at(x, y, t) gives the value of a point: x from left to right, y from top to bottom, both 0 to 1, and t the moment of a clip, 0 <= t < 1. With one value, such as height or heat, it returns a number from 0 to 1, and colors names 2 to 8 colors from value 0 to value 1 (#rrggbb, or #rrggbbaa for see-through). Choose this for water, fire, smoke, clouds, ground heights, caves and every pattern: one value is learned best, and a game can also read it as a number. With several values it returns them as an array, in the order of values.
   - draw(ctx, t) paints on a canvas where the square from 0, 0 to 1, 1 is the whole picture. Choose this for figures, plants, things and tiles with their own colors. Leave colors out. For ground, tiles and whole scenes, values is ["red", "green", "blue"]. For everything that stands in the world of the game, such as a creature, a plant, a thing or a glow, values is ["red", "green", "blue", "alpha"], and you paint no background at all: the game draws it over its own world, where a background would be a box.
5. The network sees 32 × 32 pixels and draws a little softer than your examples. Draw large, simple, clear shapes: nothing that matters is thinner than 3 pixels (0.1). Small parts such as eyes get lost, so make them big or leave them out. No noise from pixel to pixel, no small text, no fine lines. Moving pictures in full color are the hardest to learn: give them few parts in few colors.
6. A clip starts at the same point of its movement in every example. With loop: true everything repeats: use sin(2π(n t + phase)) with a whole number n. With wrap use whole numbers of waves and tiles.
7. All examples show the same kind of thing at the same place and scale. The size may vary if it is a trait.
8. One example may take 30 ms.`,
    checks: { runs: "the code runs", clean: "no errors", steady: "the same random numbers give the same example", inside: "all values are from 0 to 1", varied: "the examples differ from each other", learnable: "the shapes are large enough to be learned", wraps: "the edges meet where they have to", free: "nothing stands on a plain background", moves: "every clip moves", loops: "every clip repeats without a jump", traits: "the traits use their whole range", quick: "an example is made quickly" },
    look: "The picture shows examples made by your code, as the network will see them. Look at it as a demanding art director and as a teacher: is it clear what each one shows, do they look good at this size, do they differ enough, does each trait do what its name says, would a game be proud of them?",
  },
};

/** The code inside a reply: the longest fenced block that sets what we need, or bare code. */
export function craftCodeOf(reply, kind) {
  const sets = { draw2d: /\bdrawing\s*=/, build3d: /\bsculpture\s*=/, trainnet: /\bexamples\s*=/ }[kind];
  const blocks = [...String(reply).matchAll(/```[a-z]*[ \t]*\r?\n([\s\S]*?)(?:\r?\n```|$)/gi)].map((m) => m[1]).filter((b) => sets.test(b)).sort((a, b) => b.length - a.length);
  if (blocks[0]) return blocks[0];
  return !/```/.test(reply) && sets.test(reply) ? String(reply) : null;
}

/** Run the code and say what holds. */
export async function inspectCraft(play, code, kind, { art = {}, extras } = {}) {
  const k = KINDS[kind];
  let out, gone = "";
  try { out = (await play(craftPage(code, { art, three: !!k.three, setup: k.setup }), k.method, [extras])) || {}; } catch (error) {
    if (error?.code === "missing-tool" || error?.name === "AbortError") throw error;
    out = { errors: [String(error?.message || error).slice(0, 300)] };
    if (error?.code) [gone] = out.errors; // what the code does wrong has no code: the browser itself has ended
  }
  // The code is a model's work: take files from its page only as files, never as an address.
  const isText = (value, form) => typeof value === "string" && form.test(value);
  for (const key of ["image", "sheet", "look"]) if (!isText(out[key], /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/)) delete out[key];
  if (!isText(out.model, /^[A-Za-z0-9+/=]+$/)) delete out.model;
  const errors = out.errors || [], made = !!(out.image && (k.three ? out.model : out.sheet) && (kind !== "trainnet" || out.facts)), checks = { runs: made, clean: !errors.length }, why = {};
  for (const name of Object.keys(k.checks).slice(2)) { checks[name] = out.found?.[name]?.ok === true; if (!checks[name]) why[name] = out.found?.[name]?.why || ""; }
  return { ...out, errors, checks, why, gone, score: Object.values(checks).filter(Boolean).length };
}
export const craftFinished = (r) => Object.values(r.checks).every(Boolean);

export function craftReport(r, kind) {
  const lines = Object.entries(KINDS[kind].checks).map(([name, text]) => `${r.checks[name] ? "ok   " : "FAIL "} ${text}${r.checks[name] || !r.why[name] ? "" : ": " + r.why[name]}`);
  for (const e of r.errors) lines.push("error " + e);
  if (r.info) lines.push(`size ${r.info.size.join(" × ")} m, ${r.info.triangles} triangles`, ...r.info.clips.map((c) => `clip ${c.name}, ${c.seconds} s${c.loop === false ? ", plays once" : ""}`));
  if (r.facts) lines.push(`${r.facts.frames} frame${r.facts.frames === 1 ? "" : "s"} of 32 × 32 pixels with ${r.facts.values.join(", ")}`);
  if (r.layout) lines.push(`sheet: each frame is ${r.layout.cell.join(" × ")} pixels`, ...Object.entries(r.layout.clips).map(([name, c]) => `clip ${name}: row ${c.row + 1}, ${c.frames} frame${c.frames === 1 ? "" : "s"}, ${c.seconds} s${c.loop === false ? ", plays once" : ""}`));
  return lines.join("\n");
}

function views(sees, references, inArt, baseLook, result, compare) {
  const { urls, present } = attachments(sees);
  const current = present(result?.look);
  const show = (view) => (compare || !current) && present(view);
  let text = current ? "\n\nThe current result is " + current + "." : "";
  if (references.length) {
    text += "\n\nVISUAL REFERENCES\n" + pictureNotes(references, show, inArt);
    if (inArt) text += "\nThe code can draw these data URLs from window.art with an Image. Never copy the file contents.";
  }
  const model = show(baseLook);
  if (model) text += "\nThe base model from the front, side and in its clips is " + model + ".";
  return { urls, text, current };
}

const goal = (k, brief, result, kind, { wish, failing, about, trouble, sees }) => `${FILE} makes a ${k.what} for the brief below. It was run, and this is what came out.

BRIEF
${brief}${about}

${k.contract}

RESULT
${withoutMedia(craftReport(result, kind))}${result.info ? restBounds(result.info) : ""}${trouble}
${wish ? `\nREQUESTED CHANGE\n${wish}\n\nMake the requested change completely and keep everything else as it is. Fix every failure.` : failing ? "\nFix every failure. Then improve what looks weakest." : "\nEverything runs. Now make it better to look at."}
${sees ? k.look + (wish ? "" : " Name for yourself the three weakest things, then change exactly those.") : ""}
Send small diffs of ${FILE}. If nothing needs to change, reply DONE.`;

/**
 * @param {object} job
 * @param {"draw2d"|"build3d"|"trainnet"} job.kind
 * @param {string} job.brief what to make. With `start`, what to change.
 * @param {string} [job.start] code to change instead of writing new code
 * @param {string} [job.about] what the wired file holds, for the prompt
 * @param {Record<string, string>} [job.art] name → data: URL, for the page
 * @param {object[]} [job.references] measured pictures with optional previews
 * @param {string} [job.baseLook] views of the model to build on
 * @param {number} [job.rounds] looks and repairs at most
 * @param {(info: object) => void} [job.live] hears how it is coming along (live.mjs)
 * @param {(messages: object[], model?: string, onText?: Function) => Promise<string>} job.chat
 */
export async function craft({ kind, brief, start, about = "", art = {}, references = [], baseLook, rounds = CRAFT_ROUNDS, sees = true, chat: send, play, patchling, progress = () => {}, live: tell, signal, extras }) {
  const live = liveReport(tell, kind, { signal }), k = KINDS[kind];
  const chat = async (messages, other) => {
    try { return await send(messages, other, other ? undefined : live.text); } catch (error) { throw error?.code === "empty-result" ? new NanoodleError(EMPTY, { code: error.code, cause: error }) : error; }
  };
  const describe = (result, compare) => views(sees, references, kind === "draw2d", baseLook, result, compare);
  const test = async (code) => { const result = await inspectCraft(play, code, kind, { art, extras: extras?.(code) }); live.picture(k.what, result.look); return result; };
  let code = start;
  if (!code) {
    progress(`making the ${k.what}…`); live.stage("write");
    const { urls, text: seen } = describe();
    const see = urls.map((url) => ({ type: "image_url", image_url: { url } }));
    const text = "BRIEF\n" + brief + about + seen;
    const system = `${k.build}\n\n${k.contract}\n\nReply with the complete code in one \`\`\`js block and nothing after it.`;
    const reply = await chat([
      { role: "system", content: system },
      { role: "user", content: see.length ? [{ type: "text", text }, ...see] : text },
    ]);
    code = craftCodeOf(reply, kind);
    if (!code) throw new NanoodleError(`the model answered without code for a ${k.what}. Try again, or choose a stronger model`, { code: "empty-result" });
  }
  progress("looking at it…"); live.stage("look");
  let best = { code, result: await test(code) }, wish = start ? brief : "", reviewed = !!start, trouble = "";
  // Without the browser no repair can be checked, so none is paid for.
  let stopped = best.result.gone;
  for (let round = 1; round <= rounds && !stopped; round++) {
    signal?.throwIfAborted();
    const failing = !craftFinished(best.result);
    if (!wish && !failing && reviewed) break;
    if (!wish && !failing) reviewed = true;
    progress(wish ? "making the change…" : failing ? `repair ${round} of ${rounds}…` : "improving it…"); live.stage(wish && round === 1 ? "change" : "repair", { round, rounds });
    const engine = await patchling(), { buildEnvironment, generateDiff } = engine;
    const answers = [], ask = (model) => async ({ messages }) => { const text = await chat(messages, model); answers.push(text); return { choices: [{ message: { content: text } }] }; };
    const source = editableSource(best.code, FILE);
    let diff;
    try {
      const { urls, text, current } = describe(best.result, wish || !failing);
      const task = goal(k, start ? "Keep it as it is, except for the requested change." : brief, best.result, kind,
        { wish, failing, about: about + text + source.note, trouble, sees: !!current });
      diff = await generateDiff(buildEnvironment({ [FILE]: source.text }), task,
        { model: "craft", apiKey: "host", callLlm: ask(), signal, images: patchPictures(urls) });
    } catch (error) {
      signal?.throwIfAborted();
      if (wish) throw error;
      stopped = String(error?.message || error).slice(0, 240); // what is there so far is paid for and stays
      break;
    }
    if (!diff.trim()) { if (/\bDONE\b/.test(answers[0] || "") && !wish) break; trouble = "\nYour last reply held no diff."; continue; }
    const { html: edited, missed } = await applyParts(source.patch(inFence(diff, answers[0])), source.text, engine, ask(GAME_REPAIR_MODEL), FILE);
    const next = source.restore(edited);
    if (next === null) { trouble = "\nYour last diff changed an inline media token. Keep each one exactly once."; continue; }
    signal?.throwIfAborted();
    const left = missed.length ? "\nThese parts of your last diff match no lines of the file, or several places in it, and are not in it. Copy the lines from the file exactly, with enough of them around each change to fit one place only:\n" + withoutMedia(missed.join("\n")).slice(0, 6000) : "";
    if (!next || next === best.code) { trouble = left || "\nYour last diff changed nothing."; continue; }
    progress("looking at it again…"); live.stage(wish && round === 1 ? "look" : "again", { round, rounds });
    const result = await test(next);
    stopped = result.gone;
    if (result.score >= best.result.score || (wish && result.checks.runs)) { best = { code: next, result }; trouble = left; wish = ""; }
    else trouble = "\nYour last diff made it worse and was undone:\n" + withoutMedia(craftReport(result, kind)).split("\n").filter((line) => /^(?:FAIL|error)/.test(line)).join("\n");
  }
  live.end();
  if (wish) throw new NanoodleError("the change could not be made: " + (stopped || trouble.trim() || "the model sent no edit"), { code: stopped ? "media-failed" : "empty-result" });
  if (!best.result.checks.runs) throw new NanoodleError(`the ${k.what} does not run: ` + (best.result.errors[0] || "unknown error"), { code: stopped ? "media-failed" : "empty-result" });
  return { ...best, stopped };
}
