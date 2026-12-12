import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Workflow } from "../src/index.mjs";
import { NODE_TYPES, MAX_FRAMES, wireIssue } from "../src/graph.mjs";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const format = read("docs/SPEC-format.md"), io = read("docs/SPEC-io.md");
const readme = read("README.md"), design = read("docs/DESIGN.md");
const block = (md, language) => md.split("```" + language + "\n")[1].split("\n```")[0];

test("run the greeting and the exact settings example from the references", async () => {
  // Keep the sample script inside the package scope for the self import.
  const dir = mkdtempSync(new URL("../.docs-test-", import.meta.url));
  try {
    const file = join(dir, "greeting.json");
    writeFileSync(file, block(format, "json"));
    const wf = await Workflow.load(file);
    assert.deepEqual(wf.warnings, []);
    assert.equal((await wf.run()).get("Greeting"), "Hello, world!");
    assert.equal((await wf.run({ "n2.text": "reader!" })).get("n3"), "Hello, reader!");
    for (const sep of ["", "\n"]) {
      const result = await wf.run({}, { settings: { "n3.sep": sep } });
      assert.equal(result.get("Greeting"), "Hello" + sep + "world!");
    }
    assert.equal((await wf.run()).get("Greeting"), "Hello, world!");
    const run = (...args) => execFileSync(process.execPath, args, {
      cwd: dir, encoding: "utf8", stdio: "pipe", timeout: 15000, env: { ...process.env, NANOGPT_API_KEY: "" },
    }).trim().replaceAll("\r\n", "\n");
    const script = code => {
      writeFileSync(join(dir, "greet.mjs"), code);
      return run("greet.mjs");
    };
    assert.equal(script(block(io, "js")), block(io, "text"));
    assert.equal(script(block(readme.split("## Quickstart (library)")[1], "js")), "Hello, reader!");
    // Keep the browser example offline. Supply the same file as a page fetch.
    const setup = `import { readFileSync } from "node:fs";
      globalThis.fetch = async url => {
        if (url !== "./greeting.json") throw new Error("Unexpected request");
        return new Response(readFileSync(url));
      };\n`;
    assert.equal(script(setup + block(design, "js")), "Hello, reader!");

    const commands = block(design, "bash");
    assert.ok(readme.includes(commands));
    assert.equal(commands, 'npx nanoodle inspect greeting.json\nnpx nanoodle run greeting.json --input "n2.text=reader!"');
    const cli = join(dir, "..", "bin", "nanoodle.mjs");
    const inspect = run(cli, "inspect", "greeting.json");
    for (const key of ["n1.text", "n2.text", "n3.sep", "Greeting"]) assert.ok(inspect.includes(key), key);
    const help = run(cli, "--help");
    assert.match(help, /--save-step ID/);
    const keep = block(readme.split("### Keep a step")[1], "bash");
    assert.equal(keep, commands.split("\n")[1] + " --save-step n2 --out ./review");
    const report = JSON.parse(run(cli, "run", "greeting.json", "--input", "n2.text=reader!",
      "--save-step", "n2", "--out", "./review"));
    assert.equal(report.outputs.Greeting, "Hello, reader!");
    assert.equal(readFileSync(join(dir, report.stepFiles.n2.text), "utf8"), "reader!");
    const skill = read("docs/agent-skills.md");
    assert.ok(skill.includes(commands));
    assert.match(run(cli, "run", "greeting.json", "--input", "n2.text=Rosa!"), /Hello, Rosa!/);
    for (const command of commands.split("\n")) assert.ok(help.includes(command.slice(4)), command);
    assert.match(run(cli, "run", "greeting.json", "--input", "n2.text=reader!"), /Hello, reader!/);
    // A local workflow can exercise every invoice example without an invoice.
    assert.match(run(cli, "run", "greeting.json", "--input", "n2.text=reader!", "--pay"), /Hello, reader!/);
    for (const name of ["pay-with-qr", "pay-with-wallet"]) {
      const example = join(dir, "..", "examples", "x402", name + ".mjs");
      assert.match(run(example, "greeting.json", "Welcome"), /Welcome, world!/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the README invoice example ignores an existing account key on both model requests", () => {
  const dir = mkdtempSync(new URL("../.docs-test-", import.meta.url));
  try {
    const starter = readFileSync(new URL("../templates/starter-graph.json", import.meta.url));
    writeFileSync(join(dir, "noodle-graph.json"), starter);
    const code = block(readme.split("## No account at all")[1], "js");
    // Isolate the environment and replace fetch before constructing the client.
    const before = `import assert from "node:assert/strict";
      import { PNG_B64 } from "../tests/harness/mock-server.mjs";
      const paths = [];
      globalThis.fetch = async (url, options) => {
        const headers = new Headers(options.headers);
        assert.equal(headers.has("authorization"), false);
        assert.equal(headers.has("x-api-key"), false);
        assert.equal(headers.get("x-x402"), "true");
        paths.push(new URL(url).pathname);
        if (paths.length === 1) return Response.json({ choices: [{ message: { content: "A poster" } }] });
        return Response.json({ data: [{ b64_json: PNG_B64 }] });
      };\n`;
    const after = `
      assert.deepEqual(paths, []);
      const result = await wf.run();
      assert.equal(result.get("Image").mime, "image/png");
      assert.deepEqual(paths, ["/api/v1/chat/completions", "/v1/images/generations"]);`;
    writeFileSync(join(dir, "invoice.mjs"), before + code + after);
    const out = execFileSync(process.execPath, ["invoice.mjs"], {
      cwd: dir, encoding: "utf8", timeout: 15000, env: { ...process.env, NANOGPT_API_KEY: "dummy" },
    });
    assert.match(out, /Image/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the port table lists every runner operation once and distinguishes network calls", () => {
  const seen = [];
  let group;
  for (const line of format.split("\n")) {
    if (line.startsWith("### ")) group = line.slice(4);
    if (!line.startsWith("| `")) continue;
    const [key, title, inputs, outputs, fields] = line.slice(2, -2).split(" | ");
    const type = key.slice(1, -1), rule = NODE_TYPES[type];
    assert.ok(rule && fields, type);
    seen.push(type);
    assert.equal(group, type === "endpoint" ? "Custom service" : rule.network ? "Model calls" : "Local steps", type);
    assert.equal(title, rule.title, type);
    for (const name of rule.inputs) {
      if (type === "llm" && name === "video") continue; // accepted on load, unavailable here
      assert.ok(inputs.split(", ").includes(name), type + "." + name);
    }
    // Ask the loader about each name in the table, including the
    // first and a later wire in a numbered family such as ref1, ref3.
    const byId = new Map([["source", { type: "text" }], ["step", { type }], ["sink", { type: "join" }]]);
    for (const name of inputs === "—" ? [] : inputs.split(", ")) {
      const ports = name.endsWith("…") ? [name.slice(0, -1), name.slice(0, -2) + "3"] : [name];
      for (const port of ports) {
        const wire = { from: { node: "source", port: "text" }, to: { node: "step", port } };
        assert.equal(wireIssue(wire, byId), undefined, type + "." + port);
      }
    }
    const expected = [...rule.outputs.map(p => p.name), ...(rule.extraSourcePorts || [])];
    if (type === "model3d") {
      expected.push("model2…");
      const wire = { from: { node: "step", port: "model2" }, to: { node: "sink", port: "a" } };
      assert.equal(wireIssue(wire, byId), undefined);
    }
    if (type === "vframes") expected[0] = "frame1…frame" + MAX_FRAMES;
    assert.deepEqual(outputs === "—" ? [] : outputs.split(", ").sort(), expected.sort(), type);
  }
  assert.deepEqual(seen.sort(), Object.keys(NODE_TYPES).sort());
});
