import test from "node:test";
import assert from "node:assert/strict";
import {
  RUNNERS, SETTING_SPECS, Workflow, buildCreature, checkDesignLink, designSettings,
  generateCreature, generateSpell, generateWorld, stageKit,
} from "../src/browser.mjs";
import { chatLimit } from "../src/makers.mjs";
import { readParent } from "../src/atelier/creature/parent.mjs";
import { sourcesOf } from "../src/graph.mjs";

const local = ["creaturebreeder", "spellforge", "livingworlds"];
const job = (fields = {}) => ({ id: "d", type: "artdirector", fields: { model: "google/gemini-4-helium", prompt: "An icy island", target: "livingworlds", ...fields } });
const edit = (old, next, file = "design.json") => `--- a/${file}\n+++ b/${file}\n@@\n-  "biome": "${old}",\n+  "biome": "${next}",`;
const user = { type: "livingworlds" };

test("only the director can request an edit, even when a file contains old craft settings", () => {
  for (const type of [...local, "artdirector"]) assert.equal(chatLimit({ type, rounds: 40 }), type === "artdirector" ? 1 : 0);
});

test("one edit changes an existing plan and excludes local files, parents and model controls", async () => {
  let calls = 0;
  const result = await RUNNERS.artdirector(job({ plan: "{", reasoningEffort: "high", parentA: "LOCAL", temperature: 1, color: "#f98bed" }),
    { prompt: "Paint my island", plan: '{"forest":32}' }, {
      async chat(messages, model, options, onText) {
        calls++;
        assert.equal(model, "google/gemini-4-helium");
        assert.deepEqual(options, { temperature: 0, reasoning_effort: "low" });
        assert.equal(onText, undefined);
        assert.match(messages[1].content, /Paint my island\nFile: design.json/);
        assert.doesNotMatch(JSON.stringify(messages), /#f98bed|LOCAL|An icy island/);
        return edit("meadow", "frost");
      },
    });
  assert.equal(calls, 1);
  assert.deepEqual(JSON.parse(result.plan), { ...designSettings("livingworlds", { forest: 32 }), biome: "frost" });
});

test("a malformed, unrelated or ineffective edit never triggers a second chat", async () => {
  for (const answer of [edit("meadow", "frost", "motion.json"), edit("meadow", "frost") + "\n--- a/x\n+++ b/x\n@@\n-x\n+y",
    edit("meadow", "meadow"), edit("meadow", "unknown"), edit("lagoon", "frost"), "Just use frost.",
    '--- a/design.json\n+++ b/design.json\n@@\n-  "biome": "meadow",']) {
    let calls = 0;
    await assert.rejects(RUNNERS.artdirector(job(), {}, { chat: async () => { calls++; return answer; } }), { code: "empty-result" });
    assert.equal(calls, 1);
  }
  const failed = Object.assign(new Error("could not connect"), { code: "offline" });
  await assert.rejects(RUNNERS.artdirector(job(), {}, { chat: async () => { throw failed; } }), err => err === failed);
});

test("invalid target, files in a brief or model, malformed plans and cancellation do no paid work", async () => {
  const ctx = { patchling: () => assert.fail("loaded Patchling"), chat: () => assert.fail("sent a request") };
  for (const target of ["", "world", null, 0, ["livingworlds"]])
    await assert.rejects(RUNNERS.artdirector(job({ target }), {}, ctx), { code: "invalid-setting" });
  for (const prompt of ["data:image/png;base64,AAA", "blob:example", JSON.stringify(generateCreature().dna)])
    for (const key of ["prompt", "model"]) await assert.rejects(RUNNERS.artdirector(job({ [key]: prompt }), {}, ctx), { code: "invalid-input" });
  await assert.rejects(RUNNERS.artdirector(job(), { plan: "[]" }, ctx), { code: "invalid-setting" });
  const signal = AbortSignal.abort(new Error("stop"));
  await assert.rejects(RUNNERS.artdirector(job(), {}, { ...ctx, signal }), /stop/);
});

test("all settings accept their stated boundaries, including fractional seconds only on a duration", () => {
  for (const type of local) {
    for (const { f, min, max, options, kind } of SETTING_SPECS[type]) {
      if (kind === "number") {
        for (const n of [min, max]) assert.equal(designSettings(type, { [f]: String(n) })[f], n);
        for (const n of [min - 1, max + 1, NaN, Infinity, ...(f === "duration" ? [] : [min + .2])])
          assert.throws(() => designSettings(type, { [f]: n }), { code: "invalid-setting" });
      }
      for (const o of options ?? []) assert.equal(designSettings(type, { [f]: o })[f], o);
    }
    const plan = designSettings(type, { seed: 12, plan: '{"seed":0,"color":"#BA3450"}' });
    assert.deepEqual([plan.color, plan.seed], ["#ba3450", 0]);
    for (const invalid of ['[]','null','{"seed":null}','{"seed":"7"}','{"phase":1}','{"seed":7,"se\\u0065d":8}',
      '{"__proto__":1}','{"parentB":1}','{"color":"#123"}',' '.repeat(16385)]) {
      assert.throws(() => designSettings(type, { plan: invalid }), { code: "invalid-setting" });
    }
  }
  assert.equal(designSettings("spellforge", { duration: "1.75" }).duration, 1.75);
});

test("plans, parents and motion have distinct wire purposes, and conditional plans are tagged", () => {
  const breeder = { type: "creaturebreeder" }, motion = { type: "motiondirector" };
  assert.equal(checkDesignLink(breeder, "dna", breeder, "parentB"), undefined);
  assert.equal(checkDesignLink(job(), "plan", user, "plan"), undefined);
  for (const [a, from, b, to] of [[job(), "plan", breeder, "plan"], [breeder, "dna", job(), "prompt"], [job(), "plan", user, "forest"],
    [motion, "text", job(), "plan"], [breeder, "plan", motion, "plan"]]) assert.ok(checkDesignLink(a, from, b, to));
  for (const source of [breeder, job()]) {
    const [wire] = sourcesOf([{from:{node:"n",port:"plan"},to:{node:"m",port:"plan"}}], "plan", () => source, () => ({}), () => false);
    assert.equal(wire.conditional, true);
  }
});

test("a completed plan hides the irrelevant settings, while a partial manual plan keeps them editable", () => {
  const step = {id:"c",type:"creaturebreeder",fields:{plan:{ears:40}}};
  const graph = {v:1,nodes:[step],links:[]};
  assert.ok(Workflow.fromJSON(graph).settings.some(s => s.key === "c.ears"));
  const wired = { ...graph, nodes:[job({target:"creaturebreeder"}),step], links:[{from:{node:"d",port:"plan"},to:{node:"c",port:"plan"}}] };
  assert.deepEqual(Workflow.fromJSON(wired).settings.filter(s => s.nodeId === "c").map(s => s.field), ["parentA","parentB"]);
});

test("a creature with two parents inherits motifs, accepts its own record and reproduces its GLB", () => {
  const a = generateCreature({family:"frost", seed:5}).dna, b = generateCreature({family:"storm", seed:7}).dna;
  const { dna } = generateCreature({ parentA:JSON.stringify(a), parentB:JSON.stringify(b), family:"storm", seed:23, ears:85, color:"#f4a261" });
  assert.deepEqual([dna.family,dna.ears,dna.crown,dna.tail,dna.color],["storm","frost","frost","storm","#f4a261"]);
  assert.deepEqual(readParent(JSON.stringify(dna)),dna);
  const copy = generateCreature({parentA:JSON.stringify(dna),mutation:0}).dna;
  const scratch = {}; stageKit(scratch);
  const file = buildCreature(scratch.kit3d,dna), parsed = scratch.kit3d.model(file);
  assert.deepEqual(file, buildCreature(scratch.kit3d,copy));
  assert.deepEqual(parsed.json.asset.extras.nanoodleCreature,dna);
  assert.deepEqual(parsed.clips.map(c=>c.name).sort(),["Cast","Idle","Jump","Run"]);
  for (const bad of [{...dna,kind:"world"}, {...dna,traits:[0]}, {...dna,url:"hidden"}, {...dna,color:"red"}])
    assert.throws(()=>readParent(JSON.stringify(bad)), /DNA/);
});

test("the world embeds a matching walkable map, and generator choices respond to seeds", () => {
  const cfg = { biome:"sakura", seed:31, river:80, forest:80, village:30 };
  const { model, map } = generateWorld(cfg), scratch = {}; stageKit(scratch);
  const file = scratch.kit3d.model(model);
  assert.deepEqual(file.json.asset.extras.nanoodleWorld.map, map);
  assert.deepEqual(file.clips.map(c=>c.name),["Breeze"]);
  assert.equal(map.heights.length,map.tiles.length);
  assert.ok(map.tiles.some(row=>row.includes("=")));
  assert.notDeepEqual(generateSpell({seed:7}).controls, generateSpell({seed:8}).controls);
  assert.deepEqual(generateSpell({seed:7}), generateSpell({seed:7}));
  assert.deepEqual(model,generateWorld(cfg).model);
});

test("palette decode failures close the host without replacing explicit color or sending a chat", async () => {
  let attempts = 0;
  const ctx = { playGame: async (_,method)=>{assert.equal(method,"palette");attempts++; return "";}, chat:()=>assert.fail() };
  for (const type of local)
    await assert.rejects(RUNNERS[type]({id:"x",type,fields:{color:"#ffaa66"}},{image:"data:image/png;base64,AA=="},ctx),{code:"invalid-input"});
  assert.equal(attempts,3);
});
