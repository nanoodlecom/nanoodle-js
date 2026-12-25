/** nanoodle inspect: what a workflow takes and gives, as text for people or --json for programs. */
import process from "node:process";
import { MEDIA_INPUT_KINDS } from "../src/values.mjs";
import { loadWorkflow } from "./load.mjs";
import { CONTRACT, cliMessage, print, runErrorOf } from "./report.mjs";

export async function inspectCommand(options) {
  let wf;
  try {
    wf = await loadWorkflow(options);
  } catch (e) {
    console.error("error: " + cliMessage(e));
    if (options.json) print({ contract: CONTRACT, inputs: [], outputs: [], settings: [], nodes: [], warnings: [], runError: runErrorOf(e) });
    process.exitCode = 1;
    return;
  }
  if (options.json) {
    print({
      contract: CONTRACT, inputs: wf.inputs, outputs: wf.outputs, settings: wf.settings,
      nodes: wf.graph.nodes.map(({ id, type, name = null }) => ({ id, type, name })),
      warnings: wf.loadWarnings,
    });
  } else {
    printText(wf);
  }
}

const pad = (s, n) => String(s).padEnd(n);
const fmtSize = (chars) => chars >= 1024 * 1024
  ? (chars / 1024 / 1024).toFixed(1) + " MB" : Math.max(1, Math.round(chars / 1024)) + " KB";

// Media defaults are data: URLs (megabytes of base64) — summarize instead of dumping,
// and tell the caller HOW to supply an unfilled media input, right in the listing.
function describeDefault(i) {
  if (i.def == null) return null;
  const s = String(i.def);
  if (typeof i.def === "object") return "prefilled: a Texture maker picture, drawn when the step runs";
  if (!MEDIA_INPUT_KINDS.has(i.kind)) return `default: ${JSON.stringify(i.def)}`;
  if (/^data:/i.test(s)) {
    const mime = (s.match(/^data:([^;,]+)/) || [])[1] || i.kind;
    return `prefilled: inline ${mime} (${fmtSize(s.length)})`;
  }
  return `prefilled: ${s.length > 60 ? s.slice(0, 57) + "…" : s}`;
}

function section(title, lines) {
  console.log(title + ":");
  for (const line of lines.length ? lines : ["(none)"]) console.log("  " + line.trimEnd());
}

function printText(wf) {
  section("Inputs", wf.inputs.map((i) => {
    const extras = [i.optional ? "optional" : "required", describeDefault(i),
      i.options?.length ? `options: ${i.options.join(" | ")}` : null,
      MEDIA_INPUT_KINDS.has(i.kind) && i.def == null ? `supply: --input "${i.key}=@file"` : null,
    ].filter(Boolean).join(", ");
    return `${pad('"' + i.key + '"', 26)} ${pad(i.nodeId + "." + i.field, 16)} ${pad(i.kind, 9)} ${extras}`;
  }));
  section("Outputs", wf.outputs.map((o) =>
    `${pad('"' + o.key + '"', 26)} ${pad(o.nodeId, 16)} ${o.type} → ${o.ports.map((p) => p.name + ":" + p.type).join(", ")}`));
  section("Settings", wf.settings.map((s) => {
    const extras = [s.def != null && s.def !== "" ? `current: ${JSON.stringify(s.def)}` : null,
      s.options ? `${s.open ? "suggested" : "options"}: ${s.options.join(" | ")}` : null,
      s.locked ? "locked" : null].filter(Boolean).join(", ");
    return `${pad(s.key, 26)} ${pad(s.kind, 9)} ${extras}`;
  }));
  section("Nodes", wf.graph.nodes.map((n) => `${pad(n.id, 5)} ${pad(n.type, 13)} ${n.name ? '"' + n.name + '"' : ""}`));
  for (const { message } of wf.loadWarnings) console.log("warning: " + message);
}
