/**
 * Draw 2D and Build 3D: a chat model writes a drawing or a 3D model as a small program, the host runs it,
 * and the model sees the result and improves its code with a Patchling diff. The result carries its code,
 * so a later step can change it with one more diff.
 *
 * The host supplies `chat` and `play(html, method, args)`, as for the Game step (game.mjs).
 */
import { NanoodleError } from "./errors.mjs";
import { craftPage } from "./craft-kit.mjs";
import { applyParts, EMPTY, GAME_REPAIR_MODEL } from "./game.mjs";
import { liveReport } from "./live.mjs";
import { CRAFT_ROUNDS } from "./model-rules.mjs";
import { CLIPS, SOLIDS } from "./stage-kit.mjs";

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
};

/** The code inside a reply: the longest fenced block that sets what we need, or bare code. */
export function craftCodeOf(reply, kind) {
  const sets = kind === "draw2d" ? /\bdrawing\s*=/ : /\bsculpture\s*=/;
  const blocks = [...String(reply).matchAll(/```[a-z]*[ \t]*\r?\n([\s\S]*?)(?:\r?\n```|$)/gi)].map((m) => m[1]).filter((b) => sets.test(b)).sort((a, b) => b.length - a.length);
  if (blocks[0]) return blocks[0];
  return !/```/.test(reply) && sets.test(reply) ? String(reply) : null;
}

/** Run the code and say what holds. */
export async function inspectCraft(play, code, kind, { art = {}, extras } = {}) {
  const k = KINDS[kind];
  let out, gone = "";
  try { out = (await play(craftPage(code, { art, three: !!k.three }), k.method, [extras])) || {}; } catch (error) {
    if (error?.code === "missing-tool" || error?.name === "AbortError") throw error;
    out = { errors: [String(error?.message || error).slice(0, 300)] };
    if (error?.code) [gone] = out.errors; // what the code does wrong has no code: the browser itself has ended
  }
  // The code is a model's work: take files from its page only as files, never as an address.
  const isText = (value, form) => typeof value === "string" && form.test(value);
  for (const key of ["image", "sheet", "look"]) if (!isText(out[key], /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/)) delete out[key];
  if (!isText(out.model, /^[A-Za-z0-9+/=]+$/)) delete out.model;
  const errors = out.errors || [], made = !!(out.image && (k.three ? out.model : out.sheet)), checks = { runs: made, clean: !errors.length }, why = {};
  for (const name of Object.keys(k.checks).slice(2)) { checks[name] = out.found?.[name]?.ok === true; if (!checks[name]) why[name] = out.found?.[name]?.why || ""; }
  return { ...out, errors, checks, why, gone, score: Object.values(checks).filter(Boolean).length };
}
export const craftFinished = (r) => Object.values(r.checks).every(Boolean);

export function craftReport(r, kind) {
  const lines = Object.entries(KINDS[kind].checks).map(([name, text]) => `${r.checks[name] ? "ok   " : "FAIL "} ${text}${r.checks[name] || !r.why[name] ? "" : ": " + r.why[name]}`);
  for (const e of r.errors) lines.push("error " + e);
  if (r.info) lines.push(`size ${r.info.size.join(" × ")} m, ${r.info.triangles} triangles`, ...r.info.clips.map((c) => `clip ${c.name}, ${c.seconds} s${c.loop === false ? ", plays once" : ""}`));
  if (r.layout) lines.push(`sheet: each frame is ${r.layout.cell.join(" × ")} pixels`, ...Object.entries(r.layout.clips).map(([name, c]) => `clip ${name}: row ${c.row + 1}, ${c.frames} frame${c.frames === 1 ? "" : "s"}, ${c.seconds} s${c.loop === false ? ", plays once" : ""}`));
  return lines.join("\n");
}

function picturesNote(count, inArt) {
  if (!count) return "";
  const many = count > 1, names = Array.from({ length: count }, (_, i) => "art.image" + (i ? i + 1 : "")).join(", ");
  const [show, them, are] = many ? ["s show", "them", "are"] : [" shows", "it", "is"];
  return `\n\nThe attached picture${show} what it should look like.` + (inArt ? ` The code can also draw ${them}: ${names} ${are} in window.art as a data: URL for an Image.` : "");
}
const goal = (k, brief, result, kind, { wish, failing, about, trouble, sees }) => `${FILE} makes a ${k.what} for the brief below. It was run, and this is what came out.

BRIEF
${brief}${about}

${k.contract}

RESULT
${craftReport(result, kind)}${trouble}
${wish ? `\nREQUESTED CHANGE\n${wish}\n\nMake the requested change completely and keep everything else as it is. Fix every failure.` : failing ? "\nFix every failure. Then improve what looks weakest." : "\nEverything runs. Now make it better to look at."}
${sees ? k.look + (wish ? "" : " Name for yourself the three weakest things, then change exactly those.") : ""}
Send small diffs of ${FILE}. If nothing needs to change, reply DONE.`;

/**
 * @param {object} job
 * @param {"draw2d"|"build3d"} job.kind
 * @param {string} job.brief what to make. With `start`, what to change.
 * @param {string} [job.start] code to change instead of writing new code
 * @param {string} [job.about] what the wired file holds, for the prompt
 * @param {Record<string, string>} [job.art] name → data: URL, for the page
 * @param {string[]} [job.images] pictures the model sees
 * @param {number} [job.pictures] how many of them, from the front, show what it should look like
 * @param {number} [job.rounds] looks and repairs at most
 * @param {(info: object) => void} [job.live] hears how it is coming along (live.mjs)
 * @param {(messages: object[], model?: string, onText?: Function) => Promise<string>} job.chat
 */
export async function craft({ kind, brief, start, about = "", art = {}, images = [], pictures = images.length, rounds = CRAFT_ROUNDS, sees = true, chat: send, play, patchling, progress = () => {}, live: tell, signal, extras }) {
  const live = liveReport(tell, kind, { signal }), k = KINDS[kind], see = images.map((url) => ({ type: "image_url", image_url: { url } }));
  const chat = async (messages, other) => {
    try { return await send(messages, other, other ? undefined : live.text); } catch (error) { throw error?.code === "empty-result" ? new NanoodleError(EMPTY, { code: error.code, cause: error }) : error; }
  };
  const seen = picturesNote(pictures, kind === "draw2d");
  const test = async (code) => { const result = await inspectCraft(play, code, kind, { art, extras: extras?.(code) }); live.picture(k.what, result.look); return result; };
  let code = start;
  if (!code) {
    progress(`making the ${k.what}…`); live.stage("write");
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
    const { buildEnvironment, generateDiff, smartapply } = await patchling();
    const answers = [], ask = (model) => async ({ messages }) => { const text = await chat(messages, model); answers.push(text); return { choices: [{ message: { content: text } }] }; };
    let diff;
    try {
      const look = sees && best.result.look ? [{ media_type: "image/jpeg", data: best.result.look.split(",")[1] }] : [];
      const refs = sees ? images.map((url) => ({ media_type: /^data:([^;,]+)/.exec(url)?.[1] || "image/png", data: url.split(",")[1] })) : [];
      diff = await generateDiff(buildEnvironment({ [FILE]: best.code }), goal(k, start ? "Keep it as it is, except for the requested change." : brief, best.result, kind, { wish, failing, about: about + seen, trouble, sees }),
        { model: "craft", apiKey: "host", callLlm: ask(), signal, images: look.length + refs.length ? [...look, ...refs] : null });
    } catch (error) {
      signal?.throwIfAborted();
      if (wish) throw error;
      stopped = String(error?.message || error).slice(0, 240); // what is there so far is paid for and stays
      break;
    }
    if (!diff.trim()) { if (/\bDONE\b/.test(answers[0] || "") && !wish) break; trouble = "\nYour last reply held no diff."; continue; }
    const { html: next, missed } = await applyParts(diff, best.code, smartapply, ask(GAME_REPAIR_MODEL), FILE);
    signal?.throwIfAborted();
    const left = missed.length ? "\nThese parts of your last diff match no lines of the file and are not in it. Copy the lines from the file exactly:\n" + missed.join("\n").slice(0, 6000) : "";
    if (!next || next === best.code) { trouble = left || "\nYour last diff changed nothing."; continue; }
    progress("looking at it again…"); live.stage(wish && round === 1 ? "look" : "again", { round, rounds });
    const result = await test(next);
    stopped = result.gone;
    if (result.score >= best.result.score || (wish && result.checks.runs)) { best = { code: next, result }; trouble = left; wish = ""; }
    else trouble = "\nYour last diff made it worse and was undone:\n" + craftReport(result, kind).split("\n").filter((line) => /^(?:FAIL|error)/.test(line)).join("\n");
  }
  live.end();
  if (wish) throw new NanoodleError("the change could not be made: " + (stopped || trouble.trim() || "the model sent no edit"), { code: stopped ? "media-failed" : "empty-result" });
  if (!best.result.checks.runs) throw new NanoodleError(`the ${k.what} does not run: ` + (best.result.errors[0] || "unknown error"), { code: stopped ? "media-failed" : "empty-result" });
  return { ...best, stopped };
}
