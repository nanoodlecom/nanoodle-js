/** The docs against the program: schema, codes, node tables, settings, examples, links and free commands. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cliFolder, runCli } from "./harness/cli.mjs";
import { chatJson, startMockServer } from "./harness/mock-server.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), "utf8").replaceAll("\r\n", "\n");
const schema = JSON.parse(read("docs/report.schema.json"));
const { nodes: NODES, neverWired } = JSON.parse(read("conformance/nodes.json"));
const SPECS = readdirSync(join(ROOT, "docs")).filter((f) => /^SPEC-.*\.md$/.test(f)).map((f) => "docs/" + f);
const jsonBlocks = (md) => [...md.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]));

/* ---------- a JSON Schema checker for the keywords that report.schema.json uses ---------- */

const KNOWN = new Set(["$schema", "$id", "$ref", "$defs", "title", "description", "type", "const", "enum", "anyOf", "required",
  "properties", "additionalProperties", "items", "pattern", "minimum", "minLength"]);
const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

function violations(value, rule, at = "report") {
  for (const key of Object.keys(rule)) assert.ok(KNOWN.has(key), `the checker does not know "${key}"`);
  if (rule.$ref) return violations(value, schema.$defs[rule.$ref.split("/").pop()], at);
  const out = [], bad = (what) => out.push(`${at}: ${what}, got ${JSON.stringify(value)?.slice(0, 80)}`);
  const type = typeOf(value);
  if (rule.type && ![rule.type].flat().includes(type)) return [`${at}: expected ${rule.type}, got ${type}`];
  if ("const" in rule && value !== rule.const) bad(`expected ${rule.const}`);
  if (rule.enum && !rule.enum.includes(value)) bad(`expected one of ${rule.enum}`);
  if (rule.anyOf && !rule.anyOf.some((one) => !violations(value, one, at).length)) {
    // Report the option whose type fits, not "expected null".
    const wrongType = (found) => found[0].startsWith(`${at}: expected`) && /, got [a-z]+$/.test(found[0]);
    out.push(...rule.anyOf.map((one) => violations(value, one, at)).sort((a, b) => wrongType(a) - wrongType(b) || a.length - b.length)[0]);
  }
  if (type === "string" && rule.pattern && !new RegExp(rule.pattern).test(value)) bad(`expected ${rule.pattern}`);
  if (type === "string" && value.length < (rule.minLength ?? 0)) bad("expected text");
  if (type === "number" && value < (rule.minimum ?? -Infinity)) bad(`expected at least ${rule.minimum}`);
  if (type === "array" && rule.items) value.forEach((item, i) => out.push(...violations(item, rule.items, `${at}[${i}]`)));
  if (type === "object") {
    for (const key of rule.required ?? []) if (!Object.hasOwn(value, key)) out.push(`${at}: no "${key}"`);
    for (const [key, item] of Object.entries(value)) {
      const next = rule.properties && Object.hasOwn(rule.properties, key) ? rule.properties[key] : rule.additionalProperties;
      if (next) out.push(...violations(item, next, `${at}.${key}`));
    }
  }
  return out;
}

const RUN = { $ref: "#/$defs/run" }, INSPECT = { $ref: "#/$defs/inspect" };
const fits = (value, kind, label) => assert.deepEqual(violations(value, kind), [], label);

const GREETING = jsonBlocks(read("docs/SPEC-format.md"))[0];
const wire = (id, from, port, to, target) => ({ id, from: { node: from, port }, to: { node: to, port: target } });
const llm = (id, name, fields = {}) => ({ id, type: "llm", name, fields: { model: "m1", ...fields } });
const ASK = { nodes: [{ id: "t", type: "text", fields: { text: "hi" } }, llm("a", "Answer")], links: [wire("1", "t", "text", "a", "prompt")] };
const GATE = {
  nodes: [ASK.nodes[0], { id: "d", type: "decide", name: "Check", fields: { model: "judge", mode: "yesno", question: "Kind?", gate: true } }, llm("a", "Answer")],
  links: [wire("1", "t", "text", "d", "text"), wire("2", "d", "text", "a", "prompt")],
};

test("the schema tells a good report from a broken one", () => {
  const good = jsonBlocks(read("docs/SPEC-report.md"))[0];
  fits(good, RUN);
  for (const [break_, expected] of [
    [(r) => delete r.costUsd, /no "costUsd"/],
    [(r) => { r.costExact = "yes"; }, /costExact: expected boolean/],
    [(r) => { r.errors = [{ nodeId: "a", name: "A", message: "x" }]; }, /no "code"/],
    [(r) => { r.runError = { code: "ENOENT", message: "x" }; }, /runError.code/],
    [(r) => { r.nodes.n1.status = "ok"; }, /nodes.n1.status/],
  ]) {
    const report = structuredClone(good);
    break_(report);
    assert.match(violations(report, RUN).join("\n"), expected);
  }
  fits({ ...good, somethingNew: 1 }, RUN, "extra keys are allowed");
});

test("the reports of real runs fit the schema", async (t) => {
  const srv = await startMockServer();
  t.after(() => srv.close());
  srv.script("POST /api/v1/decisions", { json: { answers: { answer: { type: "noul", noul: 0.1 } }, usage: { cost: 0.002 } } });
  const noModel = structuredClone(ASK);
  delete noModel.nodes[1].fields.model;
  const cwd = await cliFolder(t, { "greeting.json": GREETING, "ask.json": ASK, "gate.json": GATE, "no-model.json": noModel, "broken.json": "{" });
  const cli = (...args) => runCli([...args, "--json"], { cwd, env: { NANOGPT_API_KEY: "test-key", NANOGPT_BASE_URL: srv.url } });
  const check = async (kind, status, args, look) => {
    const result = await cli(...args);
    assert.equal(result.status, status, args.join(" ") + "\n" + result.stderr);
    fits(result.report, kind, args.join(" "));
    look(result.report);
  };

  await check(RUN, 0, ["run", "greeting.json", "--save-step", "n2", "--out", "out"], (r) => assert.ok(r.stepFiles.n2.text));
  srv.script("POST /api/v1/chat/completions", chatJson("fine"));
  await check(RUN, 0, ["run", "ask.json"], (r) => assert.equal(r.outputs.Answer, "fine"));
  srv.script("POST /api/v1/chat/completions", { status: 503, json: { error: "busy" } });
  await check(RUN, 1, ["run", "ask.json"], (r) => assert.equal(r.runError.code + r.costExact, "httpfalse"));
  await check(RUN, 0, ["run", "gate.json"], (r) => assert.deepEqual(r.gated[0].skipped, ["a"]));
  const sent = srv.requests.length;
  await check(RUN, 1, ["run", "no-model.json"], (r) => assert.equal(r.runError.code, "no-model"));
  await check(RUN, 1, ["run", "missing.json"], (r) => assert.equal(r.runError.code, "file-not-found"));
  await check(INSPECT, 0, ["inspect", "gate.json"], (r) => assert.equal(r.nodes.length, 3));
  await check(INSPECT, 1, ["inspect", "broken.json"], (r) => assert.equal(r.runError.code, "invalid-json"));
  assert.equal(srv.requests.length, sent, "a refused run and inspect send nothing");
});

test("the examples in SPEC-report.md fit the schema, one for each outcome", () => {
  const reports = jsonBlocks(read("docs/SPEC-report.md"));
  for (const report of reports) fits(report, "nodes" in report && Array.isArray(report.nodes) ? INSPECT : RUN);
  const runs = reports.filter((r) => !Array.isArray(r.nodes));
  assert.deepEqual(runs.map((r) => r.runError?.code ?? (r.gated.length ? "gated" : "success")),
    ["success", "http", "no-model", "gated", "cancelled"]);
  assert.equal(reports.length - runs.length, 2);
});

test("every error and warning code in the source is in SPEC-report.md", () => {
  const spec = read("docs/SPEC-report.md");
  // Words on the same lines that are no codes, and one code that never leaves the library.
  const other = new Set(["payment", "failed", "nothing", "string", "function", "mp4", "exit", "close", "decide-gate", "material", "background"]);
  const missing = new Set();
  let found = 0;
  const look = (file, lines) => {
    for (const line of lines) {
      if (/^\s*(\/\/|\*)/.test(line)) continue;
      for (const [, word] of line.matchAll(/"([a-z][a-z0-9]*(?:-[a-z0-9]+)*)"/g)) {
        found++;
        if (!other.has(word) && !spec.includes("`" + word + "`")) missing.add(`${word} (${file})`);
      }
    }
  };
  for (const dir of ["src", "bin"]) {
    for (const file of readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".mjs"))) {
      look(file, read(`${dir}/${file}`).split("\n").filter((line) => /\bcode\b|Code\(/.test(line)));
    }
  }
  look("index.d.mts", read("src/index.d.mts").split("export type ErrorCode =")[1].split(";")[0].split("\n"));
  assert.ok(found > 100, "the search still finds codes");
  assert.deepEqual([...missing], []);
});

/** Rows of the Markdown tables in a section, as arrays of cells. */
const rows = (md, from, to) => md.split(from)[1].split(to)[0].split("\n")
  .filter((line) => line.startsWith("| `")).map((line) => line.slice(2, -2).split(" | "));
const names = (cell) => (cell === "—" ? [] : cell.split(", "));
const plain = (cell) => cell.replaceAll("`", "");

test("the node tables in SPEC-format.md are conformance/nodes.json", () => {
  const format = read("docs/SPEC-format.md"), seen = [];
  for (const [from, to, runs] of [["### Local steps", "### Model calls", "local"], ["### Model calls", "### Custom service", "network"], ["### Custom service", "\n## ", null]]) {
    for (const [key, title, inputs, outputs, fields] of rows(format + "\n## ", from, to)) {
      const type = plain(key), node = NODES[type];
      assert.ok(node, type);
      seen.push(type);
      assert.equal(title, node.title, type);
      if (runs) assert.equal(node.runs, type === "comment" ? "never" : runs, type);
      // A family is written "img1…". Its first member and a later one must fit the pattern.
      const families = node.inputPortFamilies.map((p) => new RegExp(p)), covered = new Set();
      const single = [];
      for (const name of names(inputs)) {
        const stem = name.endsWith("…") ? name.slice(0, -2) : name;
        const family = families.findIndex((re) => re.test(name.replace("…", "")) && re.test(stem.replace(/\d*$/, "") + "3"));
        if (family < 0 || node.inputPorts.includes(name)) single.push(name);
        else covered.add(family);
      }
      assert.deepEqual(single.sort(), node.inputPorts.filter((p) => !node.unsupportedInputPorts.includes(p)).sort(), type + " input ports");
      assert.equal(covered.size, families.length, type + " input port families");
      const made = [...node.outputs.map((o) => o.name), ...node.extraOutputPorts];
      const expected = node.outputNames ? ["one for each [name](#split-text)"] : type === "vframes" ? ["frame1…frame48"]
        : node.outputPortFamilies.length ? [...made, type === "model3d" ? "model2…" : "picture1…picture99"] : made;
      assert.deepEqual(names(outputs).sort(), expected.sort(), type + " output ports");
      const known = new Set([...node.settings, ...node.inputs, ...(node.conditionalSettings ?? [])].map((s) => s.field).concat(node.wireableFields));
      for (const common of ["timeoutMs", "optional"]) known.delete(common);
      if (node.wireableFieldFamilies?.some((p) => new RegExp(p).test("modelOpts.quality"))) known.add("modelOpts.<key>");
      // Fields that only the file can set, so that nodes.json does not list them.
      for (const fixed of { decide: ["branch"], edit: ["matchSource"], inpaint: ["matchSource"], split: ["names"] }[type] ?? []) known.add(fixed);
      assert.deepEqual(names(fields).sort(), [...known].sort(), type + " fields");
    }
  }
  assert.deepEqual(seen.sort(), Object.keys(NODES).sort());
  assert.deepEqual(neverWired, ["onError", "branch", "target"]);
});

test("the settings table in SPEC-io.md is conformance/nodes.json", () => {
  const show = (v) => (v == null ? "—" : v === "" ? "blank" : "`" + String(v).replaceAll("\n", "\\n") + "`");
  const allowed = (s) => (s.options ? (s.open ? "suggested: " : "") + s.options.map((o) => o || "blank").join(", ")
    : s.min != null ? (s.max != null ? `${s.min} to ${s.max}` : `${s.min} or more`)
    : s.kind === "boolean" ? "true, false" : "—") + (s.when ? ` (when ${[s.when].flat().join(" is ")}${s.always ? ` or ${s.always} is wired` : ""})` : "")
    + (s.needs ? ` (when ${s.needs} is wired)` : "")
    + (s.onlySet ? " (when the workflow sets it)" : s.unlessSet ? ` (unless ${s.unlessSet.join(" and ")} ${s.unlessSet.length > 1 ? "are" : "is"} set)` : "");
  const expected = Object.entries(NODES).flatMap(([type, node]) => [...node.settings, ...(node.conditionalSettings ?? [])]
    .filter((s) => s.field !== "model" || s.default)
    .map((s) => `| \`${type}\` | ${s.field} | ${s.kind} | ${show(s.default)} | ${allowed(s)} |`));
  const io = read("docs/SPEC-io.md");
  const table = io.split("| Step | Setting | Kind | Default | Allowed |")[1].split("\n\n")[0].split("\n").slice(2);
  assert.deepEqual(table, expected);
  for (const [type, node] of Object.entries(NODES)) {
    if (node.defaultModel) assert.ok(io.includes(`\`${node.defaultModel}\` for \`${type}\``), type);
  }
});

/* ---------- links ---------- */

/** GitHub's anchor for a heading. */
const slug = (heading) => heading.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");
const anchors = (md) => {
  const count = new Map();
  return new Set(md.replace(/```[\s\S]*?```/g, "").split("\n").filter((l) => /^#{1,6} /.test(l)).map((l) => {
    const s = slug(l.replace(/^#+ /, "")), n = count.get(s) ?? 0;
    count.set(s, n + 1);
    return n ? `${s}-${n}` : s;
  }));
};
const DOCS = [...SPECS, "docs/DESIGN.md", "docs/ESTIMATE.md", "docs/agent-skills.md", "docs/vector-and-video-workflows.md", "AGENTS.md", "README.md", "conformance/README.md"];
const packed = JSON.parse(read("package.json")).files;
const isPacked = (path) => packed.some((p) => path === p || path.startsWith(p + "/") || (p === "docs/*.md" && /^docs\/[^/]+\.md$/.test(path)));

test("links between the docs lead somewhere, also in the npm package", () => {
  const bad = [];
  for (const doc of DOCS) {
    for (const [, target] of read(doc).replace(/```[\s\S]*?```/g, "").matchAll(/\]\(([^)\s]+)\)/g)) {
      const own = target.replace(/^https:\/\/github\.com\/nanoodlecom\/nanoodle-js\/(?:blob|tree)\/main\//, "/");
      if (/^[a-z]+:/.test(own)) continue;
      const [path, anchor] = own.split("#");
      const file = !path ? doc : path.startsWith("/") ? path.slice(1) : join(dirname(doc), path);
      if (!existsSync(join(ROOT, file))) bad.push(`${doc}: ${target}`);
      else if (anchor && !anchors(read(file)).has(anchor)) bad.push(`${doc}: no such heading ${target}`);
      // The copies in the other repos have only the shared files.
      if (doc.startsWith("docs/SPEC-") && !/^(docs\/SPEC-|docs\/report\.schema\.json$|conformance\/)/.test(file)) bad.push(`${doc}: not a shared file ${target}`);
      if (/^docs\/(SPEC-|DESIGN)/.test(doc) && !isPacked(file) && !["AGENTS.md", "CHANGELOG.md"].includes(file)) bad.push(`${doc}: not in the package ${target}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("help, the package and AGENTS.md point at files that exist", async (t) => {
  const { stdout } = await runCli(["--help"], { cwd: await cliFolder(t) });
  const folder = /^Docs: (.+?) and https/m.exec(stdout)[1];
  assert.ok(existsSync(join(folder, "SPEC-report.md")), folder);
  for (const file of [...SPECS, "docs/DESIGN.md", "docs/report.schema.json", "AGENTS.md", "README.md", "CHANGELOG.md"]) {
    assert.ok(isPacked(file), file + " is in the package");
  }
  const agents = read("AGENTS.md");
  assert.ok(agents.split("\n").length <= 121, "AGENTS.md stays short");
  assert.equal(read("CLAUDE.md").trim(), "@AGENTS.md");
  for (const [, path] of agents.matchAll(/`((?:src|bin|docs|tests|scripts|conformance)\/[\w./-]+)`/g)) assert.ok(existsSync(join(ROOT, path)), path);
  // Read by the website, which counts the rows.
  const table = read("README.md").split("| runs | node types |\n")[1].split("\n\n")[0].split("\n");
  assert.equal(table.length, 1 + 5);
});

test("flags in SPEC-report.md and in --help are the same", async (t) => {
  const { stdout } = await runCli(["--help"], { cwd: await cliFolder(t) });
  const flags = (text) => new Set(text.match(/--[a-z][a-z-]+/g));
  const spec = read("docs/SPEC-report.md").split("## Commands")[1].split("## Exit codes")[0];
  const documented = flags(spec), only = new Set(["--pay", "--timeout"]); // under "Known differences"
  documented.delete("--flag");
  const shown = flags(stdout.replaceAll("--flag=value", ""));
  for (const flag of documented) assert.ok(shown.has(flag), `${flag} is in --help`);
  for (const flag of shown) assert.ok(documented.has(flag) || only.has(flag), `${flag} is in SPEC-report.md`);
});

/* ---------- commands that cost nothing ---------- */

test("the free commands of AGENTS.md run", async (t) => {
  const cwd = await cliFolder(t);
  const block = read("AGENTS.md").split("Free commands")[1].split("```sh\n")[1].split("\n```")[0];
  for (const line of block.split("\n")) {
    const args = line.replace(/^node bin\/nanoodle\.mjs /, "").replaceAll("/tmp/", cwd + "/").split(" ");
    assert.notEqual(args.join(" "), line);
    assert.equal((await runCli(args, { cwd })).status, 0, line);
  }
});

test("the shared files are the ones in the manifest, and nodes.json is up to date", async () => {
  const node = (...args) => promisify(execFile)(process.execPath, args, { cwd: ROOT });
  await node("conformance/gen-nodes.mjs", "--check");
  await node("conformance/sync.mjs", "--check");
});
