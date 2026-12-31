import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Workflow } from "../src/index.mjs";
import { NODE_TYPES, wireIssue } from "../src/graph.mjs";
import { ASSET_STEPS, MOTION_FILMS } from "../src/io-specs.mjs";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const format = read("docs/SPEC-format.md"), readme = read("README.md"), design = read("docs/DESIGN.md");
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
    assert.equal(script(block(design, "js")), block(design, "text"));
    assert.equal(script(block(readme.split("## Quickstart (library)")[1], "js")), "Hello, reader!");
    // Keep the browser example offline. Supply the same file as a page fetch.
    const setup = `import { readFileSync } from "node:fs";
      globalThis.fetch = async url => {
        if (url !== "./greeting.json") throw new Error("Unexpected request");
        return new Response(readFileSync(url));
      };\n`;
    assert.equal(script(setup + block(design.split("## Run the greeting in a browser")[1], "js")), "Hello, reader!");

    // The estimate of the starter workflow, with the prices in the example.
    const estimate = read("docs/ESTIMATE.md");
    writeFileSync(join(dir, "noodle-graph.json"), read("templates/starter-graph.json"));
    assert.equal(script(block(estimate, "js")), /it prints `([^`]+)`/.exec(estimate)[1]);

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

test("the loader accepts every input port in the node tables", () => {
  const tables = format.split("### Local steps")[1];
  for (const line of tables.split("\n").filter(l => l.startsWith("| `"))) {
    const [key, , inputs] = line.slice(2, -2).split(" | ");
    const type = key.slice(1, -1);
    assert.ok(NODE_TYPES[type], type);
    const byId = new Map([["source", { type: "text" }], ["file", { type: "dupload" }], ["picture", { type: "upload" }], ["clip", { type: "vupload" }], ["voice", { type: "aupload" }], ["model", { type: "mupload" }], ["step", { type }]]);
    for (const kind of ["collision", "effects", "steering"]) byId.set(kind, { type: kind + "net" });
    for (const name of inputs === "—" ? [] : inputs.split(", ")) {
      // The first and a later wire of a numbered family such as ref1…
      const ports = name.endsWith("…") ? [name.slice(0, -1), name.slice(0, -2) + "3"] : [name];
      for (const port of ports) {
        // Supply a document, a picture or a video to a port that checks the wire's type.
        const from = port === "document" ? { node: "file", port }
          : ["skeleton", "localskeleton", "moveset"].includes(type) ? { node: "model", port: "model" }
          : type === "game" && ["collision", "effects", "steering"].includes(port) ? { node: port, port: "network" }
          : type === "transitionvideo" ? { node: "clip", port: "video" }
            : type === "lipsync3d" && port === "audio" ? { node: "voice", port: "audio" }
            : ["animated", "facerig", "lipsync3d"].includes(type) && port === "mesh" ? { node: "model", port: "model" }
            : MOTION_FILMS.includes(type) || ASSET_STEPS.includes(type) || type === "animated" ? { node: "picture", port: "image" } : { node: "source", port: "text" };
        const wire = { from, to: { node: "step", port } };
        assert.equal(wireIssue(wire, byId), undefined, type + "." + port);
      }
    }
  }
});
