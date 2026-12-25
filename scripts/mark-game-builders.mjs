#!/usr/bin/env node
/**
 * Finds out whether a model builds a whole game on its own, for GAME_BUILDERS in src/model-rules.mjs.
 * SPENDS REAL MONEY: about 0.05 to 2 USD for each game. Never run by CI.
 *
 *   NANOGPT_API_KEY=... node scripts/mark-game-builders.mjs [--effort medium] [--out dir] <model>...
 *
 * Every model gets the same games at the same time. A game counts when all its checks hold after at
 * most GAME_ROUNDS repairs, and one of the checks is a win that the player repeats from its keys. A
 * model earns its row when both games count. Look at the saved pictures before you add the row: the
 * checks see that a game works, not that it looks good.
 *
 * Try --effort low for a model whose request ends without a page. It goes in its row.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { Workflow } from "../src/index.mjs";
import { dataUrlBytes } from "../src/media.mjs";
import { GAME_BUILDERS, GAME_ROUNDS } from "../src/model-rules.mjs";

const BRIEFS = {
  harbor: `Lantern Harbor, seen from above. A lighthouse keeper's apprentice carries lamp oil from the boathouse to the lighthouse before dark.
One island about three screens wide and two tall: beach, village lane, pine wood and cliff steps. Houses, trees and water block the way. The boathouse is locked and a villager has the key.
The apprentice has walk cycles in four directions. Gulls fly, water moves, villagers idle.
A clear win, a way to lose, two to four minutes to finish.`,
  fox: `Fox Courier, a side-scrolling platformer. A fox carries a letter through a birch forest, across rooftops and up a snowy pass to an owl's post office.
Three areas with their own look and parallax backgrounds, about eight screens long. Moving platforms, one patrolling enemy type, checkpoints, and letters to collect.
The fox has idle, run, jump, fall and land animations with a tail that follows. Jumping feels good: variable height and a little forgiveness at ledges.
A clear win, a way to lose, two to four minutes to finish.`,
};

const { values, positionals: models } = parseArgs({
  allowPositionals: true,
  options: { effort: { type: "string" }, out: { type: "string", default: "game-marks" } },
});
const apiKey = process.env.NANOGPT_API_KEY;
if (!models.length || !apiKey) {
  console.error("usage: NANOGPT_API_KEY=... node scripts/mark-game-builders.mjs [--effort medium] [--out dir] <model>...\nThis makes LIVE paid calls.");
  process.exit(2);
}

async function build(model, name) {
  const dir = join(values.out, model.replaceAll("/", "_"), name);
  await mkdir(dir, { recursive: true });
  const fields = { model, prompt: BRIEFS[name], rounds: String(GAME_ROUNDS), ...(values.effort && { reasoningEffort: values.effort }) };
  let repairs = 0;
  const onProgress = (event) => {
    const step = /^repair (\d+)/.exec(event.message || "");
    if (step) repairs = +step[1];
    if (event.message) console.error(`${model} ${name}: ${event.message}`);
  };
  try {
    const run = await Workflow.fromJSON({ v: 1, nodes: [{ id: "g", type: "game", fields }], links: [] }, { apiKey }).run({}, { onProgress });
    const { out } = run.nodes.g;
    for (const [port, value] of Object.entries(out)) {
      const file = port === "report" ? "report.txt" : port + (port === "game" ? ".html" : ".jpg");
      await writeFile(join(dir, file), port === "report" ? value : dataUrlBytes(value).bytes);
    }
    return { name, finished: out.report.startsWith("finished"), repairs, cost: run.costUsd };
  } catch (error) {
    return { name, finished: false, repairs, cost: error.result?.costUsd, error: String(error.message).slice(0, 300) };
  }
}

await Promise.all(models.map(async (model) => {
  const found = { ...(values.effort && { effort: values.effort }) };
  GAME_BUILDERS[model] = { games: 0, repairs: 0, ...found }; // the step reads its row, so test with the new one
  const games = await Promise.all(Object.keys(BRIEFS).map((name) => build(model, name)));
  for (const game of games) console.log(`${model} ${game.name}: ${game.finished ? "finished" : "not finished"}, ${game.repairs} repairs, ${game.cost == null ? "cost unknown" : game.cost.toFixed(3) + " USD"}${game.error ? ", " + game.error : ""}`);
  const row = { games: games.length, repairs: Math.max(...games.map((game) => game.repairs)), ...found };
  console.log(games.every((game) => game.finished) ? `  ${JSON.stringify(model)}: ${JSON.stringify(row)},` : `${model}: no row`);
}));
