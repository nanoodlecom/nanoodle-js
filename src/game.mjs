/**
 * The Game step: a model builds a whole browser game, the host plays it, and the model repairs its own
 * page from what the playtest saw. Edits are Patchling diffs. The best version so far is kept, so a
 * repair can never make the result worse.
 *
 * The host supplies two things (ctx): `chat`, and `play(html, method, args)`, which opens the page
 * fresh, with the play kit in front, and returns what `window.__kit[method](...args)` answers.
 */
import { NanoodleError } from "./errors.mjs";
import { gamePage } from "./game-kit.mjs";
import { GAME_ROUNDS } from "./model-rules.mjs";

export const GAME_ROUNDS_MAX = 8;
/** Mends a hunk that no longer fits its place. It gets a few lines, never the whole job. */
export const GAME_REPAIR_MODEL = "tencent/hy4-flash";

const CONTRACT = `HOW THE PAGE MUST WORK
1. One HTML document with everything inline. No network, libraries, web fonts, storage, alert or prompt.
2. One <canvas id="game" width="960" height="540">. CSS scales it to fit the window and keeps its shape. Draw everything on it. Text is at least 16 px.
3. Arrow keys and WASD move, Space is the main action, Enter starts and restarts. Touch also works. Text never touches other text, a picture or the edge of its box: measure it with measureText first, also in show().
4. requestAnimationFrame drives the game. Movement uses elapsed time, capped at 50 ms per frame. Use performance.now, setTimeout and Math.random normally.
5. Set window.game before the first frame:
   window.game = {
     state(),     // plain JSON: { scene: "title" | "play" | "won" | "lost", player: { x, y, ... }, ... } with everything the plays need
     show(name),  // stops the loop and draws one picture that fills the canvas.
                  // "map": the whole world, scaled to fit, using the game's own drawing code.
                  // "cast": every character, creature and moving object, one labelled row each, with the frames of each animation side by side.
     plays: [     // 4 to 6 scripted playtests. Each runs on a freshly loaded page with a virtual clock and a fixed random seed.
       { name: "walls stop the player", steps: [["tap","Enter"],["ArrowRight",800],["wait",300],["ArrowUp+Space",200]],
         check: (before, after) => after.player.x < 400 || "walked through the wall, x = " + after.player.x },
       { name: "win", seconds: 240, steps: (state, tick) => ["ArrowRight"], check: (before, after) => after.scene === "won" || "stuck at ..." }
     ]
   };
   Each play may take up to 300 seconds of game time. Steps are holds [keys, milliseconds], ["tap", key], ["wait", ms] or ["click", x, y] in canvas pixels.
   Keys use KeyboardEvent.code names.
   Steps can also be an autopilot function. It gets a copy of state() every 100 ms and returns the keys to hold, or null to stop. It runs for at most \`seconds\`.
   One play named "win" must use an autopilot that starts on the title screen and really wins by pressing keys. Its key presses are recorded and replayed without it, so it cannot touch the game's variables. Give it path finding over the map if it needs to steer.
   Also test movement, a wall or edge, the main action and a way to lose.`;

const BUILD = `You build small, finished browser games and do the whole job yourself. Plan the world as real map data. Draw the terrain, characters and objects in code, with a consistent style, light and depth. Animate them with real poses: legs that step, bodies that lean, squash and settle, water and plants that move. Then write the rules, the feedback and the ending, and scripted plays that prove it works.

${CONTRACT}

Reply with the complete page in one \`\`\`html block and nothing after it.`;

const EMPTY = "the model sent an empty answer. It may have thought for too long. Ask for less and add the rest with another Game step, lower the reasoning effort, or choose a model that is marked for games";

const CHECKS = {
  runs: "the page loads and answers",
  clean: "no errors",
  painted: "the canvas is painted",
  alive: "something moves without input",
  answers: "the arrow keys change something after Enter and Space",
  map: 'show("map") draws a picture',
  cast: 'show("cast") draws a picture',
  plays: "at least 3 plays, all pass",
  winnable: "the recorded keys of the win play win again on a fresh page",
};

/** The files a game can use, as the model reads about them. */
function artNote(art) {
  const names = Object.keys(art);
  if (!names.length) return "";
  return `\n\nFILES\nThe page already has window.art, an object of data: URLs. Use every one of these:\n${names.map((name) =>
    `- art.${name}: ${name === "audio" ? "a sound file. Loop it quietly as music after the first key press." : "a picture, attached in this order. Draw it in the game (as a sprite, a background or a texture), or cut parts out of it. If its background is one flat color, make that color transparent."}`).join("\n")}\nWait until pictures are decoded before the first frame. Never copy the data into the page.`;
}

/** The page inside a reply: the longest fenced block that looks like one, or a bare document. */
export function gamePageOf(reply) {
  const blocks = [...String(reply).matchAll(/```(?:html)?[ \t]*\r?\n([\s\S]*?)(?:\r?\n```|$)/g)].map((m) => m[1])
    .filter((block) => /<canvas|<script/i.test(block)).sort((a, b) => b.length - a.length);
  if (blocks[0]) return blocks[0];
  const at = String(reply).search(/<!doctype html|<html[\s>]/i);
  return at < 0 ? null : String(reply).slice(at);
}

/** Play a page and say what holds. `play` is the host's. */
export async function playtestGame(play, html, { art = {}, signal } = {}) {
  const page = gamePage(html, { art, playtest: true });
  const call = async (method, ...args) => {
    signal?.throwIfAborted();
    try { return (await play(page, method, args)) || { failed: true, errors: ["the page gave no answer"] }; }
    catch (error) {
      signal?.throwIfAborted();
      if (error?.code === "missing-tool") throw error;
      return { failed: true, errors: [String(error?.message || error).slice(0, 300)] };
    }
  };
  const info = await call("info");
  // The page is a model's work: take pictures from it only as pictures.
  const picture = (src) => (typeof src === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(src) ? src : null);
  const none = { basics: {}, map: {}, cast: {}, plays: [], passed: 0, winLog: null };
  if (info.failed) return { ...none, checks: { runs: false }, score: 0, info, errors: info.errors || [] };
  const count = Math.min(8, info.plays?.length || 0);
  const [basics, map, cast, ...plays] = await Promise.all([call("basics"), call("view", "map"), call("view", "cast"),
    ...Array.from({ length: count }, (_, i) => call("play", i))]);
  for (const r of [basics, map, cast, ...plays]) for (const key of ["title", "start", "end", "picture"]) if (key in r) r[key] = picture(r[key]);
  plays.forEach((p, i) => { p.name = String(p.name ?? info.plays[i]).slice(0, 80); if (p.failed) { p.ok = false; p.why = p.errors?.[0]; } });
  // A win counts when its recorded keys win again without the autopilot.
  const pilot = plays.find((p) => p.log?.length && p.after?.scene === "won");
  const again = pilot && await call("replay", pilot.log);
  const winnable = again?.state?.scene === "won";
  const errors = [...new Set([info, basics, map, cast, ...plays].flatMap((r) => r.errors || []))].slice(0, 12);
  if (art.audio && !basics.failed && ![basics, ...plays].some((r) => r.sound)) errors.push("art.audio is there and no playtest heard it: play it in a loop after the first key press");
  const checks = {
    runs: !basics.failed, clean: !errors.length, painted: (basics.colors || 0) >= 12, alive: (basics.idle || 0) > 0.002,
    answers: (basics.moved || 0) > 0 || (basics.seen || 0) > 0,
    map: !!map.ok && map.colors >= 8, cast: !!cast.ok && cast.colors >= 6,
    plays: count >= 3 && plays.every((p) => p.ok), winnable,
  };
  const passed = plays.filter((p) => p.ok).length;
  return { checks, score: Object.values(checks).filter(Boolean).length + (count ? passed / count : 0), info, basics, map, cast, plays, passed, errors, winLog: winnable ? pilot.log : null };
}

export const gameFinished = (result) => Object.keys(CHECKS).every((name) => result.checks[name]);

/** What the playtest found, in words. The model reads it, and it is the step's `report`. */
export function gameReport(result) {
  return [
    ...Object.keys(result.checks).map((name) => `${result.checks[name] ? "ok  " : "FAIL"}  ${CHECKS[name]}`),
    ...result.plays.map((p) => `${p.ok ? "ok  " : "FAIL"}  play "${p.name}"${p.ok ? "" : ": " + p.why}${p.log ? ` (autopilot, ${Math.round(p.seconds)} s, ended in scene ${p.after?.scene})` : ""}`),
    ...result.errors.map((error) => "error: " + error),
  ].join("\n");
}

function pictures(result, max = 9) {
  const all = [["title screen", result.basics.title], ["after Enter + Space", result.basics.start],
    ...result.plays.map((p) => [(p.ok ? "PASS " : "FAIL ") + p.name, p.picture]),
    ["show(map)", result.map.picture], ["show(cast)", result.cast.picture]].filter(([, src]) => src);
  return all.length > max ? [...all.slice(0, max - 2), ...all.slice(-2)] : all;
}

const fixGoal = (brief, files, result, trouble, wish, sees) => `This page is a game made for the brief below. It was played in a real browser. ${wish ? "Make the requested change." : "Improve it."}

BRIEF
${brief}${files}

${CONTRACT}

PLAYTEST
${gameReport(result)}${result.plays.filter((p) => !p.ok && p.after).map((p) => `\nstate after "${p.name}": ${JSON.stringify(p.after).slice(0, 700)}`).join("")}${trouble}
${wish ? `\nREQUESTED CHANGE\n${wish}\n` : ""}
${sees ? "The picture shows what the playtest saw. Look at it as a player would. " : ""}${wish ? "Make the requested change completely, and add or adjust the plays so that they prove it. Fix every failure." : "First fix every failure. Then improve the one or two things that hurt the game most: a map that is hard to read, stiff or missing animation, weak drawing, unclear goals, poor feel."} Keep what already works. Change index.html with small hunks and copy the context lines exactly. If nothing is worth changing, answer DONE without a diff.`;

/**
 * Apply a diff to the page. When one part does not fit, the others go in without it, and a small
 * model gets the page and the parts that are left, to quote their lines again as they stand there.
 * It never writes the page itself. → the page, and the parts that fit nowhere.
 */
export async function applyParts(diff, html, smartapply, ask) {
  const refuse = async () => { throw new Error("does not fit"); };
  const apply = async (patch, page) => (await smartapply(patch, { "index.html": page }, { model: GAME_REPAIR_MODEL, apiKey: "host", callLlmForApply: refuse }))["index.html"] || page;
  try {
    const whole = await apply(diff, html);
    if (whole !== html) return { html: whole, missed: [] };
  } catch { /* part by part */ }
  const partsOf = (text) => text.split(/^(?=@@ )/m).filter((part) => part.startsWith("@@ ")).map((part) => part.replace(/\n(?:```|diff --git |--- )[\s\S]*$/, "\n"));
  const each = async (parts) => {
    const missed = [];
    for (const part of parts) {
      try { html = await apply("--- a/index.html\n+++ b/index.html\n" + part.trimEnd() + "\n", html); } catch { missed.push(part.trimEnd()); }
    }
    return missed;
  };
  let missed = await each(partsOf(diff));
  if (!missed.length) return { html, missed };
  const content = `The parts of a diff below do not fit the file, because their context lines or removed lines are not quoted exactly. Write them again as a unified diff of index.html. Copy every context line and removed line from the file character by character, and keep each change as it was meant. Leave out a part whose change is already in the file. Reply with the diff only.

FILE index.html
${html}

PARTS THAT DO NOT FIT
${missed.join("\n")}`;
  try {
    const reply = await ask({ messages: [{ role: "user", content }] });
    const again = partsOf(reply.choices[0].message.content);
    // Nothing usable came back: the parts are still open.
    if (again.length) missed = await each(again);
  } catch { /* the main model hears of them */ }
  return { html, missed };
}

/**
 * @param {object} job
 * @param {string} job.brief what to build. With `start`, what to change.
 * @param {string} [job.start] a finished page to change instead of building one
 * @param {Record<string, string>} [job.art] name → data: URL, for the page
 * @param {string[]} [job.images] what the model sees of them
 * @param {boolean} [job.sees] the model can look at pictures
 * @param {number} [job.rounds] how many repairs at most. It stops as soon as every check holds.
 * @param {(messages: object[], model?: string) => Promise<string>} job.chat
 * @param {(html: string, method: string, args: any[]) => Promise<any>} job.play
 * @param {() => Promise<object>} job.patchling
 */
export async function buildGame({ brief, start, art = {}, images = [], rounds = GAME_ROUNDS, sees = true, chat: send, play, patchling, progress = () => {}, signal }) {
  const files = artNote(art), changing = !!start;
  const chat = (...request) => send(...request).catch((error) => {
    if (error?.code === "empty-result") error.message = EMPTY; // it keeps what the error knows about the bill
    throw error;
  });
  let html = start;
  if (!html) {
    progress("building the game…");
    const text = "BRIEF\n" + brief + files;
    const reply = await chat([{ role: "system", content: BUILD }, { role: "user", content: images.length
      ? [{ type: "text", text }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))] : text }]);
    html = gamePageOf(reply);
    if (!html) throw new NanoodleError(reply.trim() ? "the model answered without a page. Choose a model that builds games on its own" : EMPTY, { code: "empty-result" });
  }
  const test = async (page) => {
    const result = await playtestGame(play, page, { art, signal });
    result.sheet = await Promise.resolve(play(gamePage("", { playtest: true }), "sheet", [pictures(result)])).catch(() => null);
    return result;
  };
  progress("playing it…");
  let best = { html, result: await test(html) }, trouble = "", wish = changing ? brief : "";
  let stopped = "";
  for (let round = 1; round <= rounds && (wish || !gameFinished(best.result)); round++) {
    signal?.throwIfAborted();
    const failing = Object.values(best.result.checks).filter((ok) => !ok).length;
    progress(wish ? "making the change…" : `repair ${round} of ${rounds}: ${failing} check${failing === 1 ? "" : "s"} left…`);
    const { buildEnvironment, generateDiff, smartapply } = await patchling();
    const answers = [], ask = (model) => async ({ messages }) => {
      const text = await chat(messages, model);
      answers.push(text);
      return { choices: [{ message: { content: text } }] };
    };
    const sheet = best.result.sheet;
    let diff;
    try {
      diff = await generateDiff(buildEnvironment({ "index.html": best.html }), fixGoal(changing ? "Keep the game as it is, except for the requested change." : brief, files, best.result, trouble, wish, sees),
      { model: "game", apiKey: "host", callLlm: ask(), signal, images: sheet && sees ? [{ media_type: "image/jpeg", data: sheet.split(",")[1] }] : null });
    } catch (error) {
      signal?.throwIfAborted();
      // The game so far is paid for. A repair that cannot be asked for does not lose it.
      if (wish) throw error;
      stopped = String(error?.message || error).slice(0, 240);
      break;
    }
    if (!diff.trim()) {
      if (/\bDONE\b/.test(answers[0] || "")) break;
      trouble = "\nYour last reply held no diff.";
      continue;
    }
    const { html: next, missed } = await applyParts(diff, best.html, smartapply, ask(GAME_REPAIR_MODEL));
    signal?.throwIfAborted();
    const left = missed.length ? "\nThese parts of your last diff match no lines of the file and are not in it. Copy the lines from the file exactly:\n" + missed.join("\n").slice(0, 6000) : "";
    if (left && next === best.html) { trouble = left; continue; }
    if (!next || next === best.html) { trouble = "\nYour last diff changed nothing in index.html."; continue; }
    progress("playing it again…");
    const result = await test(next);
    // A wish may cost a check for one round; the repairs that follow bring it back.
    if (result.score >= best.result.score || (wish && result.checks.runs)) { best = { html: next, result }; trouble = left; wish = ""; }
    else trouble = "\nYour last diff made it worse and was undone:\n" + gameReport(result).split("\n").filter((line) => /^(?:FAIL|error)/.test(line)).join("\n");
  }
  if (wish) throw new NanoodleError("the change could not be made: " + (trouble.trim() || "the model sent no edit"), { code: "empty-result" });
  return { ...best, stopped };
}
