/**
 * The Game step: a model builds a whole browser game, the host plays it, and the model repairs its own
 * page from what the playtest saw. Edits are Patchling diffs. The best version so far is kept, so a
 * repair can never make the result worse.
 *
 * The host supplies two things (ctx): `chat`, and `play(html, method, args)`, which opens the page
 * fresh, with the play kit in front, and returns what `window.__kit[method](...args)` answers.
 */
import { NanoodleError } from "./errors.mjs";
import { gamePage, modelNames, videoNames } from "./game-kit.mjs";
import { liveReport } from "./live.mjs";
import { GAME_ROUNDS } from "./model-rules.mjs";
import { CLIPS, SOLIDS } from "./stage-kit.mjs";
import { patchPictures } from "./asset-references.mjs";
import { gameReferences, previewSheet } from "./game-references.mjs";
import { editableSource, withoutMedia } from "./edit-source.mjs";

export const GAME_ROUNDS_MAX = 8;
/** Mends a hunk that no longer fits its place. It gets a few lines, never the whole job. */
export const GAME_REPAIR_MODEL = "tencent/hy4-flash";

// The host has already built the character and injected the renderer.
// The normal drawing brief leads some models to implement a second engine.
const characterBrief = (file) => `Write a compact, complete browser game for the existing Nanoodle 3D engine. The page already has window.kit3d and window.art before your one script runs. They are real, required and ready. Never define, replace or simulate either. Load the supplied character once and animate its existing clips. Make the scenery and other objects with kit3d.build. Give the game a clear goal, feedback, an ending and real playtests.

Use these declarations once at the top of the script.
const k = window.kit3d, hero = k.model(window.art.${file}), view = k.view(960,540,{antialias:false});
const {group, box, ball, tube, lathe, extrude, pipe, ring, mesh} = k.build;
const ctx = document.getElementById("game").getContext("2d");

Adapt this draw function to your scene.
const tree = (x) => group({at:[x,0,-2]}, tube(.09,.14,2,{color:"#844529"},{at:[0,1,0]}),ball(.8,{color:"#569344"},{at:[0,2,0]}));
const ground = k.make(group({}, box([24,.2,5],{color:"#bc814b"},{at:[6,-.1,0]}),tree(1),tree(4)));
const item = k.make(group({}, ball(.22,{color:"#ffcc25"},{at:[0,.22,0]})));
function paint(x,clip,seconds,previous) {
  ctx.drawImage(view.draw({eye:[x,2,5],look:[x,1,0],things:[
    {model:ground}, {model:item,at:[3,0,0]}, {model:hero,at:[x,0,0],scale:1.7/hero.size[1],turn:90,clip,time:seconds,from: previous,blend: Math.min(1, seconds / 0.13)}
  ]}),0,0);
}
Every model in things must come from k.make or k.model. Never put raw shapes or functions there. Draw decorative sparks and text in 2D on ctx after copying the view. Always give box its dimensions as one array [width,height,depth]. Group raw parts, then call k.make once at the outermost level. Never pass a finished model into group. Put each k.make result directly in things as {model:item,at:[3,0,0]}. Use the real hero in title, play and cast views. Keep it visible. Use a few suitable moves. Measure the world in metres. Advance the clip clock by dt seconds every frame. Restart the clip clock at zero only when the move changes or a new strike starts. When changing moves, save that actor's last {clip,time} as previous. Keep it fixed during the short blend. Clear it after 0.13 seconds to avoid blending again when a loop wraps. Begin without a previous pose. Let each strike finish. Keep an idle clock running on the title.
Check displacement in metres against speed and elapsed time. Adapt the rightward movement test to your speed and direction. Begin every play with Enter. A key hold ends with a release and one extra frame, so check movement or the previously recorded stride when the actor returns to Idle. Support a tap anywhere to start or restart and simultaneous touch controls during play.
The game and every play must work from frame one. Supply at least four plays. Each check returns true for success or a message on failure. Use exactly "win" as the winning play's name. Its first keys on the title screen must include Enter. Here is a simple example to adapt.
{ name:"win", seconds:30, steps:(s,i)=>s.scene==="title"?["Enter"]:s.scene==="play"?["ArrowRight","Space"]:null, check:(a,b)=>b.scene==="won"||"goal missed" }
Keep the code short enough to finish.`;

const contract = (file) => `HOW THE PAGE MUST WORK
1. One HTML document with everything inline. No network, libraries, web fonts, storage, alert or prompt. Use captions for dialogue. Only speak with a supplied voice or recording. Never use system speech synthesis.
2. One <canvas id="game" width="960" height="540">. CSS scales it to fit the window and keeps its shape. Draw everything on it. Text is at least 16 px.
3. Arrow keys and WASD move, Space is the main action, Enter starts and restarts. Touch also works. Text never touches other text, a picture or the edge of its box: measure it with measureText first, also in show().
4. requestAnimationFrame drives the game. Movement uses elapsed time, capped at 50 ms per frame. Use performance.now, setTimeout and Math.random normally.
5. Set window.game before the first frame:
   window.game = {
     state(),     // plain JSON: { scene: "title" | "play" | "won" | "lost", player: { x, y, ... }, ... } with everything the plays need
     show(name),  // stops the loop and draws one picture that fills the canvas.
                  // "map": the whole world, scaled to fit, using the game's own drawing code.
                  // "cast": every character, creature and moving object, one labelled row each, with ${file ? "a few representative poses" : "the frames of each animation"} side by side.
     plays: [     // 4 to 6 scripted playtests. Each runs on a freshly loaded page with a virtual clock and a fixed random seed.
${file ? `       { name: "move right at 3 m/s", steps: [["tap","Enter"],["ArrowRight",500]],
         check: (a,b) => (b.player.x-a.player.x > 1 && b.player.x-a.player.x < 2) || "expected 1.5 m right" },
       // Also test a boundary, an action, a loss and a win like the example above.` : `       { name: "walls stop the player", steps: [["tap","Enter"],["ArrowRight",800],["wait",300],["ArrowUp+Space",200]],
         check: (before, after) => after.player.x < 400 || "walked through the wall, x = " + after.player.x },
       { name: "win", seconds: 240, steps: (state, tick) => ["ArrowRight"], check: (before, after) => after.scene === "won" || "stuck at ..." }`}
     ]
   };
   Each play may take up to 300 seconds of game time. Steps are holds [keys, milliseconds], ["tap", key], ["wait", ms] or ["click", x, y] in canvas pixels.
   Keys use KeyboardEvent.code names.
   Steps can also be an autopilot function. It gets a copy of state() every 100 ms and returns the keys to hold, or null to stop. It runs for at most \`seconds\`.
   One play named "win" must use an autopilot that starts on the title screen and really wins by pressing keys. Its key presses are recorded and replayed without it, so it cannot touch the game's variables. Give it path finding over the map if it needs to steer.
   Also test movement, a wall or edge, the main action and a way to lose.`;

const STANDARD_BRIEF = `You build small, finished browser games and do the whole job yourself. Plan the world as real map data. Draw the terrain, characters and objects in code, with a consistent style, light and depth. Animate them with real poses: legs that step, bodies that lean, squash and settle, water and plants that move. Then write the rules, the feedback and the ending, and scripted plays that prove it works.`;

const build = (file) => `${file ? characterBrief(file) : STANDARD_BRIEF}

${contract(file)}

Reply with the complete page in one \`\`\`html block and nothing after it.`;

export const EMPTY = "the model sent an empty answer. It may have thought for too long. Ask for less and add the rest with another step, lower the reasoning effort, or choose a model that is marked for games";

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

const VOICE_CHECKS = { ...CHECKS, voice: "a playtest triggers spoken dialogue with kitNetwork.voice after player input" };
const DIALOGUE_CHECKS = { ...VOICE_CHECKS, dialogue: "each Game dialogue character speaks on screen during a playtest" };
const checksFor = (result) => Object.hasOwn(result.checks, "dialogue") ? DIALOGUE_CHECKS : Object.hasOwn(result.checks, "voice") ? VOICE_CHECKS : CHECKS;

const kit3dNote = (file) => `3D KIT
The page already has window.kit3d. Draw the world in 3D with it and copy its picture onto the canvas. Text, bars and buttons go on top in 2D.
  const hero = kit3d.model(art.${file || "model"});      // { size: [w, h, d], min, max, clips: [{ name, seconds, loop }] }. Read each file once
  kit3d.bounds(hero, { clip: "${file ? "Walk" : "walk"}", time: seconds })      // local pose min, max, size. Sample sparingly for reach and hitboxes
  const view = kit3d.view(960, 540);      // one for the whole game
  ctx.drawImage(view.draw({ eye: [0, 2, 5], look: [0, 1, 0], fov: 45, sky: ["#9bd7ef", "#ffefd6"], sun: { from: [4, 7, 5], color: "#fff1dc", power: 2.2 }, light: ["#fafafa", "#77718a"],
    fog: { color: "#ffefd6", near: 14, far: 36 }, shadowSize: 20,      // how far around look shadows reach
    things: [{ model: hero, at: [x, y, z], turn: 90, scale: 1, clip: "${file ? "Walk" : "walk"}", time: seconds, from: { clip: "${file ? "Idle" : "idle"}", time: 0 }, blend: 0.6, tint: "#ffffff", alpha: 1, hide: false }] }), 0, 0);
  view.project([x, y, z])      // [x, y, in front of the camera] on the canvas after the last draw, for labels and bars
  kit3d.make(root, clips)      // a new model out of solids: ground, trees, walls, coins, enemies
Use the actual clip names listed for each model. Colors are six-digit hex strings. The two light colors come from above and below. y is up. turn: 0 faces +z and turn: 90 faces +x, so a thing that moves by (dx, dz) has turn = Math.atan2(dx, dz) * 180 / Math.PI. from and blend fade from one clip into the next: raise blend from 0 to 1 in about 0.2 s.
Give things the size they need with scale, from model.size. ${file ? "Place each finished model in things. Reuse one model for many copies." : "Build everything that stands still as one model, and use one model for all things that look the same."} At most 60 things and 150000 triangles in a picture.
The hero stays inside the picture everywhere, also next to walls and in corners: if the camera has to stop, look still follows the hero.
Never lose the hero behind something: when a wall, a roof or a tall thing stands between the camera and the hero, raise or turn the camera, or draw that thing with alpha 0.3. For that it has to be a model of its own.
The playtest measures both, so state().player has the hero's x, y and z in the world.
const { group, box, ball, tube, lathe, extrude, pipe, ring, mesh } = kit3d.build. ${SOLIDS}
${CLIPS}
show("map") draws the world with this kit from high above (flat: metres makes a view without perspective), and show("cast") places the characters in rows.`;

/** The page inside a reply: the longest fenced block that looks like one, or a bare document. */
export function gamePageOf(reply) {
  const blocks = [...String(reply).matchAll(/```(?:html)?[ \t]*\r?\n([\s\S]*?)(?:\r?\n```|$)/g)].map((m) => m[1])
    .filter((block) => /<canvas|<script/i.test(block)).sort((a, b) => b.length - a.length);
  if (blocks[0]) return blocks[0];
  const at = String(reply).search(/<!doctype html|<html[\s>]/i);
  return at < 0 ? null : String(reply).slice(at);
}

/** Play a page and say what holds. `play` is the host's. seen(label, picture) hears of each picture as it comes in. */
export async function playtestGame(play, html, { art = {}, videos = {}, sprites = {}, artInfo = {}, networks = {}, speech, signal, seen } = {}) {
  const voice = networks.voice;
  const page = gamePage(html, { art, videos, sprites, artInfo, networks, playtest: true });
  let gone = "";
  const call = async (method, ...args) => {
    signal?.throwIfAborted();
    try { return (await play(page, method, args)) || { failed: true, errors: ["the page gave no answer"] }; }
    catch (error) {
      signal?.throwIfAborted();
      if (error?.code === "missing-tool") throw error;
      const message = String(error?.message || error).slice(0, 300);
      if (error?.code) gone = message; // what a page does wrong has no code: the browser itself has ended
      return { failed: true, errors: [message] };
    }
  };
  const info = await call("info");
  // The page is a model's work: take pictures from it only as pictures.
  const picture = (src) => (typeof src === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(src) ? src : null);
  const none = { basics: {}, map: {}, cast: {}, plays: [], passed: 0, winLog: null };
  if (info.failed) return { ...none, checks: { runs: false }, score: 0, info, gone, errors: info.errors || [] };
  const count = Math.min(8, info.plays?.length || 0);
  const show = (label, key) => (r) => { seen?.(label, picture(r[key])); return r; };
  const [basics, map, cast, ...plays] = await Promise.all([call("basics").then(show("title", "title")), call("view", "map").then(show("map", "picture")), call("view", "cast").then(show("cast", "picture")),
    ...Array.from({ length: count }, (_, i) => call("play", i).then(show(String(info.plays[i]).slice(0, 60), "picture")))]);
  for (const r of [basics, map, cast, ...plays]) for (const key of ["title", "start", "end", "picture"]) if (key in r) r[key] = picture(r[key]);
  plays.forEach((p, i) => { p.name = String(p.name ?? info.plays[i]).slice(0, 80); if (p.failed) { p.ok = false; p.why = p.errors?.[0]; } });
  // A win counts when its recorded keys win again without the autopilot.
  const pilot = plays.find((p) => p.log?.length && p.after?.scene === "won");
  const again = pilot && await call("replay", pilot.log);
  const winnable = again?.state?.scene === "won";
  const errors = [...new Set([info, basics, map, cast, ...plays].flatMap((r) => r.errors || []))].slice(0, 12);
  if (art.audio && !basics.failed && ![basics, ...plays].some((r) => r.sound)) errors.push(speech
    ? "no playtest heard art.audio: play the voice once on user input and sync speech to its clock"
    : "art.audio is there and no playtest heard it: play it in a loop after the first key press");
  for (const name of modelNames(art)) if (!basics.failed && ![basics, ...plays].some((r) => r.shown?.includes(name))) errors.push(`art.${name} is there and no playtest saw it: draw it with kit3d`);
  for (const name of videoNames(art)) if (!basics.failed && ![basics, ...plays].some((r) => r.shown?.includes(name))) errors.push(`art.${name} is there and no playtest saw it: show it with kitVideo(art.${name}) and draw its picture`);
  for (const kind of Object.keys(networks)) {
    if (kind === "voice") continue; // Check actual speech after input below.
    if (!basics.failed && ![basics, ...plays].some((r) => r.shown?.includes("kitNetwork." + kind)))
      errors.push(`no playtest used kitNetwork.${kind}: use it in gameplay and add a play that reaches it`);
  }
  const part = (share, name) => `for ${Math.round(share * 100)}% of the play "${name}"`;
  for (const p of plays) {
    if (p.lost > .1) errors.push(`the hero was outside the picture ${part(p.lost, p.name)}. Point the camera's look at the hero, and check it at every wall and corner of the world`);
    if (p.hidden > .15) errors.push(`something stood between the camera and the hero ${part(p.hidden, p.name)}. Move the camera, leave out walls, floors and roofs on its side, or draw them with alpha 0.3 while they are in the way`);
  }
  const speakers = modelNames(art).filter(name => artInfo[name]?.face?.dialogue === true);
  const checks = {
    runs: !basics.failed, clean: !errors.length, painted: (basics.colors || 0) >= 12, alive: (basics.idle || 0) > 0.002,
    answers: (basics.moved || 0) > 0 || (basics.seen || 0) > 0,
    map: !!map.ok && map.colors >= 8, cast: !!cast.ok && cast.colors >= 6,
    plays: count >= 3 && plays.every((p) => p.ok), winnable,
    ...(voice && { voice: [basics, ...plays].some(r => r.voiced) }),
    ...(voice && speakers.length && { dialogue: speakers.every(name => [basics, ...plays].some(r => r.spoken?.includes(name))) }),
  };
  const passed = plays.filter((p) => p.ok).length;
  return { checks, score: Object.values(checks).filter(Boolean).length + (count ? passed / count : 0), info, basics, map, cast, plays, passed, gone, errors, winLog: winnable ? pilot.log : null };
}

export const gameFinished = (result) => Object.keys(checksFor(result)).every((name) => result.checks[name]);

/** What the playtest found, in words. The model reads it, and it is the step's `report`. */
export function gameReport(result) {
  return [
    ...Object.keys(result.checks).map((name) => `${result.checks[name] ? "ok  " : "FAIL"}  ${checksFor(result)[name]}`),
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

const fixGoal = (brief, files, result, trouble, wish, playtest, file) => `This page is a game made for the brief below. It was played in a real browser. ${wish ? "Make the requested change." : "Improve it."}

BRIEF
${brief}${files}

${contract(file)}

PLAYTEST
${withoutMedia(gameReport(result))}${result.plays.filter((p) => !p.ok && p.after).map((p) => `\nstate after "${withoutMedia(p.name)}": ${withoutMedia(JSON.stringify(p.after)).slice(0, 700)}`).join("")}${trouble}
${wish ? `\nREQUESTED CHANGE\n${wish}\n` : ""}
${playtest ? "The playtest is in " + playtest + ". Look at it as a player would. " : ""}${wish ? "Make the requested change completely, and add or adjust the plays so that they prove it. Fix every failure." : "First fix every failure. Then improve the one or two things that hurt the game most: a map that is hard to read, stiff or missing animation, weak drawing, unclear goals, poor feel."} Keep what already works. Change index.html with small hunks and copy the context lines exactly. If nothing is worth changing, answer DONE without a diff.`;

const NEWLINE = /\r\n|\r|\n/, NUMBERED = /^@@ -(\d+)((?:,(\d+))?(?: \+(\d+)(?:,\d+)?)? @@)/, EMPTY_END = /(?:\n[ \t]*)+$/;
/** Lines that only name a file. */
const HEADER = /^(?:(?:[-+]{3,}|diff --git|index) .*(?:\n|$))+$/;
/** The lines of a hunk as they stand in the page before it (without "+") or after it (without "-"). */
const side = (text, without) => text.split(NEWLINE).slice(1).filter((line) => line[0] !== without && line[0] !== "\\").map((line) => line.replace(/^[ +-]/, ""));

/** The open parts that no part in `done` mends. The lines a part adds tell which one it is, because its other lines were quoted anew. */
function partsLeft(open, done) {
  const lines = (part, sign) => part.split(NEWLINE).slice(1).filter((line) => line[0] === sign).map((line) => line.slice(1));
  const told = (list) => { const words = list.map((line) => line.replace(/\s+/g, "")).filter(Boolean); return words.length ? words : [""]; }; // "": it only removes
  const adds = (part) => { const old = lines(part, "-"); return told(lines(part, "+").filter((line) => !old.includes(line))); };
  const own = open.map(adds), all = own.flat(), got = done.flatMap((part) => (adds(part)[0] ? told(lines(part, "+")) : [""]));
  const count = (list, line) => list.filter((other) => other === line).length;
  return open.filter((_, i) => {
    // Parts that add the same cannot be told apart. They are done when there is one for each.
    const alone = own[i].some((line) => count(all, line) === count(own[i], line));
    return own[i].some((line) => count(got, line) < count(alone ? own[i] : all, line));
  });
}

/** A hunk that only removes lines. That shows in the page when the lines above and below them have met. */
const REMOVES = /^.*\n(?: .*)?\n(?:[^+\n].*\n|\n)*(?: .*)?$/;
/** The rows from which these lines stand in the page. */
const placesOf = (lines, page) => page.flatMap((_, at) => (lines.every((line, i) => line === page[at + i]) ? [at] : []));
/** Whether the line `row` clearly means one of the places `some`, and none of the `others`. */
const nearer = (some, others, row) => {
  const nearest = (list) => Math.min(...list.map((at) => Math.abs(at + 1 - row)));
  return some.length > 0 && 2 * nearest(some) < nearest(others);
};

/**
 * Whether the change of a hunk is in the page already, at the line `row` or so near to it that the hunk cannot mean a
 * place that still has its old lines. `hunks`: all of the diff.
 */
function alreadyIn({ text }, row, page, hunks) {
  const old = side(text, "+"), next = side(text, "-"), before = placesOf(old, page);
  const adds = text.includes("\n+");
  if (!old.length || !(adds || REMOVES.test(text))) return false;
  // When both sides match, count only a new suffix already in place.
  // A move or an explicit copy of a context line still needs its insertion.
  const edits = new Set(hunks.flatMap((hunk) => hunk.text.split("\n")));
  const grown = next.length > old.length && next.slice(old.length).every((line) => line.trim() && !old.includes(line) && !edits.has("-" + line));
  const after = placesOf(next, page).filter((at) => (adds ? grown || !before.includes(at) : at + 1 === row && !before.includes(at)));
  return nearer(after, before.filter((at) => !after.includes(at)), row);
}

/**
 * Apply the hunks of a reply that fit. Patchling places them, with these rules on top:
 * - A hunk whose change is at its line already is done. It never goes to another copy of its lines.
 * - A hunk that fits several places goes to the nearest one if its line number is clear about it. Without a number, it goes nowhere.
 * - The page is the only file, whatever the reply calls it.
 * → the page, the hunks that are `done`, those that are `missed`, and how to ask for these again
 */
function fit(applyPartial, reply, page, file) {
  const run = (text, html) => applyPartial(text, { [file]: html }, { accept: ["whitespace", "names", "context", "line_number"] });
  const patch = (...hunks) => `--- a/${file}\n+++ b/${file}\n${hunks.join("\n")}\n`;
  const at = (text, line) => (line ? text.replace(NUMBERED, (_, was, rest, count) => `@@ -${count === "0" ? line - 1 : line}${rest}`) : text);
  let { files: { [file]: html = page }, hunks } = run(reply, page);
  const lines = page.split(NEWLINE), there = [];
  // A numbered hunk that the reply repeats is one edit.
  hunks = hunks.filter((hunk, i) => !HEADER.test(hunk.text) && !(NUMBERED.test(hunk.text) && hunks.findIndex((other) => other.text === hunk.text) < i));
  for (const hunk of hunks) {
    // The first hunk of an Update File may have no @@ line. An edit block has its path in front.
    if (/^[-+ ]/.test(hunk.text)) hunk.text = "@@\n" + hunk.text;
    else if (!hunk.text.startsWith("@@") && hunk.path) hunk.text = hunk.path + "\n" + hunk.text;
  }
  let shift = 0; // by what is there. When the new number of a hunk confirms it, the diff was written for the page before that.
  for (const hunk of hunks) {
    const [, line, , , to] = NUMBERED.exec(hunk.text) || [];
    if (!line || !(alreadyIn(hunk, +line, lines, hunks) || (shift && +line + shift === +to && alreadyIn(hunk, +to, lines, hunks)))) continue;
    there.push(hunk);
    shift += side(hunk.text, "-").length - side(hunk.text, "+").length;
  }
  // Outside the fence of the diff, cut off by the end of the reply, or for a file that is not there.
  const astray = (hunk) => ["outside_fence", "cut_off"].includes(hunk.reason) || (hunk.path && !hunk.path.endsWith(file) && !side(hunk.text, "+").length);
  // For Patchling, the order of the hunks can tell which one of several places is meant. That is not enough here.
  const bare = (hunk) => /^@@[ @.…]*$/.test(hunk.text.split("\n")[0]);
  // Nor can it tell whether lines are gone already, when those around them have met.
  const gone = ({ text }) => REMOVES.test(text) && nearer(placesOf(side(text, "-"), lines), bare({ text }) ? [] : placesOf(side(text, "+"), lines), NUMBERED.exec(text)?.[1] ?? 1);
  const guessed = (hunk) => (hunk.places.length > 1 && bare(hunk)) || gone(hunk);
  hunks = hunks.filter((hunk) => !there.includes(hunk));
  // If Patchling put one of them in, at another place, start again without it.
  if (there.concat(hunks.filter(guessed)).some((hunk) => hunk.status === "applied")) {
    const fine = hunks.filter((hunk) => !guessed(hunk) && !astray(hunk)), again = run(fine.length ? patch(...fine.map((hunk) => hunk.text)) : "", page);
    html = again.files[file];
    hunks = hunks.map((hunk) => (fine.includes(hunk) ? again.hunks[fine.indexOf(hunk)] : { ...hunk, status: "refused" }));
  }
  const moved = [], now = (row) => moved.reduce((to, { from, by }) => (to >= from ? to + by : to), row);
  /** Put in a hunk that was refused. → whether that worked */
  const put = ({ text, declared }) => {
    const row = declared && now(declared), before = html.split(NEWLINE).length, free = patch(text.replace(NUMBERED, "@@")), size = side(text, "+").length;
    let { files, hunks: [hunk] } = run(patch(at(text, row)), html);
    if (hunk.status === "refused" && row) {
      // Without the number it can fit one place, where the lines are spelled otherwise. The number is right if it is among
      // them, and does not matter if the page has the removed lines once.
      // Of several places the nearest is meant, because models miscount lines, unless the next one is at most twice as far away.
      const off = (place) => Math.abs(place - row), { hunks: [{ line: only }] } = run(free, html);
      const [near, next] = only ? [only] : [...hunk.places].sort((a, b) => off(a) - off(b));
      const cut = text.split(NEWLINE).filter((one) => one[0] === "-").map((one) => one.slice(1));
      const once = /\w/.test(cut) && placesOf(cut, html.split(NEWLINE)).length === 1;
      if (!near || off(next) <= 2 * off(near) || (only && off(only) >= size && !once)) return false;
      // Show it the lines of that place alone.
      const rows = html.split(/(?<=\n|\r(?!\n))/), part = rows.slice(near - 1, near - 1 + size).join("");
      ({ files, hunks: [hunk] } = run(free, part));
      files[file] = [...rows.slice(0, near - 1), files[file], ...rows.slice(near - 1 + size)].join("");
      hunk.line = near;
      // Brackets alone do not tell the place when the lines around them are others, and the number is wrong too.
      if (hunk.method === "context" && off(near) && /\n-/.test(text) && !/\n-.*\w/.test(text)) return false;
    }
    if (hunk.status === "refused") return false;
    html = files[file];
    if (hunk.status === "applied") moved.push({ from: hunk.line, by: html.split(NEWLINE).length - before });
    return true;
  };
  const done = [...there], missed = [];
  for (const hunk of hunks) {
    const { text } = hunk, edits = text.startsWith("@@"), less = text.replace(EMPTY_END, "");
    if (edits && side(text, "+").join("\n") === side(text, "-").join("\n")) continue; // it changes nothing
    const fits = !astray(hunk) && (hunk.status !== "refused" || (edits && !gone(hunk) &&
      (put(hunk) || (less !== text && put({ ...hunk, text: less }))))); // an empty line at the end can also be one between two hunks
    (fits ? done : missed).push(hunk);
  }
  // A small model cannot know how a part goes on that was cut off, or what another file is for.
  const asked = missed.filter((hunk) => !astray(hunk)).map(({ text, declared }) => at(text, declared && now(declared)));
  return { html, done: done.map((hunk) => hunk.text), missed: missed.map((hunk) => hunk.text), asked };
}

/** The diff of a reply as it stood there: in a fence, which the end of the reply may have cut off. */
export const inFence = (diff, reply) => "```diff\n" + diff + (/^\s*```\s*$/m.test(reply.split(/^\s*```\s*diff\s*$/m).at(-1)) ? "\n```" : "");

/**
 * Apply a diff to the page. When one part does not fit, the others go in without it, and a small
 * model gets the page and the parts that are left, to quote their lines again as they stand there.
 * It never writes the page itself. → the page, and the parts that are not in it, because they fit
 * nowhere or several places equally well.
 */
export async function applyParts(diff, html, patchling, ask, file = "index.html") {
  // The Patchling of a host can be older than 0.4.0. Then the one in this package applies the diff.
  const { applyPartial } = patchling.applyPartial ? patchling : await import("./patchling/index.js");
  const first = fit(applyPartial, diff, html, file), { missed } = first;
  if (!first.asked.length) return { html: first.html, missed };
  const content = `The parts of a diff below do not fit the file, because their context lines or removed lines are not quoted exactly, or stand in several places. Write them again as a unified diff of ${file}. Copy every context line and removed line from the file character by character, with enough of them around a change to fit one place only, and keep each change as it was meant. Leave out a part whose change is already in the file, or whose place you cannot tell. Reply with the diff only.

FILE ${file}
${first.html}

PARTS THAT DO NOT FIT
${withoutMedia(first.asked.join("\n"))}`;
  try {
    const reply = await ask({ messages: [{ role: "user", content }] });
    const again = fit(applyPartial, reply.choices[0].message.content, first.html, file);
    // What the reply leaves out, or quotes wrong again, is still open.
    return { html: again.html, missed: partsLeft(missed, again.done) };
  } catch { return { html: first.html, missed }; /* the main model hears of them */ }
}

/**
 * @param {object} job
 * @param {string} job.brief what to build. With `start`, what to change.
 * @param {string} [job.start] a finished page to change instead of building one
 * @param {Record<string, string>} [job.art] name → data: URL, for the page
 * @param {Record<string, string>} [job.images] new pictures prepared for the model, by name in art
 * @param {{ words: string, look: string | null, moveset?: string, face?: boolean, speech?: boolean }} [job.three] what the 3D models in art hold. The page then has the 3D kit
 * @param {Record<string, { width: number, height: number, seconds: number, sound?: boolean, stills: string[] }>} [job.videos] what the videos in art are. The page then has the video kit
 * @param {Record<string, string|Array<[string,string]>>} [job.clips] previews by name in art
 * @param {(info: object) => void} [job.live] hears how it is coming along (live.mjs)
 * @param {boolean} [job.sees] the model can look at pictures
 * @param {number} [job.rounds] how many repairs at most. It stops as soon as every check holds.
 * @param {(messages: object[], model?: string, onText?: (said: { text: string, reasoning: string }) => void) => Promise<string>} job.chat
 * @param {(html: string, method: string, args: any[]) => Promise<any>} job.play
 * @param {() => Promise<object>} job.patchling
 */
export async function buildGame({ brief, start, art = {}, images = {}, three = null, videos = {}, clips = {}, networks = {}, rounds = GAME_ROUNDS, sees = true, chat: send, play, patchling, progress = () => {}, live: tell, signal }) {
  const changing = !!start, live = liveReport(tell, "game", { signal });
  // A playtest can echo the whole character via pictures, names, errors or
  // state. A face rig has a closed set of public controls and yes/no checks.
  const showPlay = sees && !three?.face;
  const feedback = (r) => three?.face ? {
    checks: Object.fromEntries(Object.keys(checksFor(r)).map(k => [k, r.checks[k] === true])), plays: [], errors: [],
  } : r;
  const { sprites, artInfo, forCall } = await gameReferences({ art, images, three, videos, clips, networks, sees, play, signal, kit3d: kit3dNote(three?.moveset) });
  const chat = (...request) => send(...request).catch((error) => {
    if (error?.code === "empty-result") error.message = EMPTY; // it keeps what the error knows about the bill
    throw error;
  });
  let html = start;
  if (!html) {
    progress("building the game…"); live.stage("write");
    const { text: files, urls: look } = forCall("build");
    const text = "BRIEF\n" + brief + files;
    const reply = await chat([{ role: "system", content: build(three?.moveset) }, { role: "user", content: look.length
      ? [{ type: "text", text }, ...look.map((url) => ({ type: "image_url", image_url: { url } }))] : text }], undefined, live.text);
    html = gamePageOf(reply);
    if (!html) throw new NanoodleError(reply.trim() ? "the model answered without a page. Choose a model that builds games on its own" : EMPTY, { code: "empty-result" });
  }
  const test = (page) => playtestGame(play, page, { art, videos, sprites, artInfo, networks, speech: three?.speech, signal, seen: live.picture });
  progress("playing it…"); live.stage("look");
  let best = { html, result: await test(html) }, trouble = "", wish = changing ? brief : "";
  // Without the browser no repair can be checked, so none is paid for.
  let stopped = best.result.gone;
  for (let round = 1; round <= rounds && !stopped && (wish || !gameFinished(best.result)); round++) {
    signal?.throwIfAborted();
    const failing = Object.values(best.result.checks).filter((ok) => !ok).length;
    progress(wish ? "making the change…" : `repair ${round} of ${rounds}: ${failing} check${failing === 1 ? "" : "s"} left…`);
    const checks = Object.keys(checksFor(best.result)).length;
    const at = { round, rounds, passed: checks - failing, checks }; live.stage(wish && round === 1 ? "change" : "repair", at);
    const engine = await patchling(), { buildEnvironment, generateDiff } = engine;
    const answers = [], ask = (model) => async ({ messages }) => {
      const text = await chat(messages, model, model ? undefined : live.text);
      answers.push(text);
      return { choices: [{ message: { content: text } }] };
    };
    const source = editableSource(best.html);
    let diff;
    try {
      if (showPlay && best.result.sheet === undefined) best.result.sheet = await previewSheet(play, pictures(best.result), signal);
      const { text: files, urls, playtest } = forCall(wish ? "change" : "repair", best.result.sheet);
      const goal = fixGoal(changing ? "Keep the game as it is, except for the requested change." : brief, files + source.note, feedback(best.result), trouble, wish, playtest, three?.moveset);
      diff = await generateDiff(buildEnvironment({ "index.html": source.text }), goal,
        { model: "game", apiKey: "host", callLlm: ask(), signal, images: patchPictures(urls) });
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
    const { html: edited, missed } = await applyParts(source.patch(inFence(diff, answers[0])), source.text, engine, ask(GAME_REPAIR_MODEL));
    const next = source.restore(edited);
    if (next === null) { trouble = "\nYour last diff changed an inline media token. Keep each one exactly once."; continue; }
    signal?.throwIfAborted();
    const left = missed.length ? "\nThese parts of your last diff match no lines of the file, or several places in it, and are not in it. Copy the lines from the file exactly, with enough of them around each change to fit one place only:\n" + withoutMedia(missed.join("\n")).slice(0, 6000) : "";
    if (left && next === best.html) { trouble = left; continue; }
    if (!next || next === best.html) { trouble = "\nYour last diff changed nothing in index.html."; continue; }
    progress("playing it again…"); live.stage(wish && round === 1 ? "look" : "again", at);
    const result = await test(next);
    stopped = result.gone;
    // A wish may cost a check for one round; the repairs that follow bring it back.
    if (result.score >= best.result.score || (wish && result.checks.runs)) { best = { html: next, result }; trouble = left; wish = ""; }
    else trouble = "\nYour last diff made it worse and was undone:\n" + withoutMedia(gameReport(feedback(result))).split("\n").filter((line) => /^(?:FAIL|error)/.test(line)).join("\n");
  }
  live.end();
  if (wish) throw new NanoodleError("the change could not be made: " + (stopped || trouble.trim() || "the model sent no edit"), { code: stopped ? "media-failed" : "empty-result" });
  return { ...best, stopped, sprites, artInfo };
}
