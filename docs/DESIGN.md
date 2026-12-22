# How the JavaScript runner works

Use this page to follow one example from the saved file to a result,
or to find the code behind a step. For installation, start with the
[README](../README.md).

## Follow the greeting

Save [greeting.json](https://nanoodle.com/guide/greeting.json) in the
directory where you will run these commands. You can also
[copy the entire file](SPEC-format.md#a-complete-local-example). The
example needs no key, model, browser or media tools.

```bash
npx nanoodle inspect greeting.json
npx nanoodle run greeting.json --input "n2.text=reader!"
```

The first command shows two inputs, one output and the separator setting.
The second produces `Hello, reader!`. Run it again without `--input` to
get the saved greeting.

| Stage | What happens in this example | Implementation |
| --- | --- | --- |
| Load | Read two Text nodes, one Join and two links. Normalize IDs and check the ports. | [`graph.mjs`](../src/graph.mjs) |
| Inspect | Expose `n1.text`, `n2.text` and `n3.sep`. Both Text nodes feed Join, so only Join is a final output. | [`io.mjs`](../src/io.mjs) |
| Run | Apply the override to a copy. The two Text steps can run independently. Join waits for both. | [`workflow.mjs`](../src/workflow.mjs) |
| Join | Read `a` and `b` in port order. Insert the saved comma and space. | [`nodes.mjs`](../src/nodes.mjs) |
| Read | Use the output name `Greeting` or the node ID `n3`. | [Working example](SPEC-io.md) |

## Integrate the runner

Use the [Node.js entry](../src/index.mjs) for files, or the browser
entry below for a page. The package uses ES modules. Check the
[Node.js version range](../package.json) before installing. There are no
required npm runtime dependencies. Some operations need an external decoder
or renderer. See [local media](SPEC-engine.md#local-media).

- **Load.** Use `await Workflow.load("greeting.json")` for a local file.
  Use `Workflow.fromJSON(data)` for an object or JSON string.
- **Inspect.** Read `wf.warnings` before running, or
  `wf.loadWarnings` for the same with codes. Each public input has
  a `key`, `nodeId`, `field`, `label`, `kind`, `optional` and a default
  (`def`). Choices also have `options`. Use `wf.settings` for configuration
  and `wf.outputs` to find the final steps and their ports.
- **Run.** `await wf.run(inputs, options)` accepts `settings`, `timeoutMs`,
  `signal` and `onProgress` in its second argument. Keep the node ID with
  each progress event because independent steps can finish in any order.
- **Read.** `result.get("Greeting")` returns a string. A media value is a
  [MediaRef](../src/media.mjs). Read `url` and `mime`, use `await ref.bytes()`
  for the content or `await ref.save(path)` in Node.js. Use
  `await mediaFromFile(path)` to supply your own input.
- **Check cost.** Read `result.costUsd` with `result.costExact`. If the
  latter is false, the sum covers only the charges the service reported.
  `remainingBalance` is the last reported balance. A node's `runId` can
  identify an accepted job if the wait ends early.

## What happened to a missing result?

Read `result.nodes` by node ID. Each record has a status and, when
available, the step's output ports in `out`.

| Status | What to check |
| --- | --- |
| `done` | Read the actual port values. A step may have returned several files. |
| `gated` | A Decide gate answered no. It ran and may have incurred a charge. Read `result.gated` for the reason. |
| `skipped` | A comment, closed gate or inactive branch can leave a step unexecuted. A closed gate records its ID in `gatedBy`. |
| `error` | Read `result.errors` and start with the first failing dependency. A later step may only be reporting an upstream failure. |

A closed gate alone lets the run finish normally. Looking up an output the
gate suppressed raises a `NanoodleError` with code `gated`.
If a final step fails, catch `RunError` and inspect its `result` for partial
outputs and charges. Invalid inputs or wiring can fail before a run even
starts. See [execution order](SPEC-engine.md#execution-order).

## Services and tests

The greeting stays local. NanoGPT model calls need authorization, usually
via `NANOGPT_API_KEY` in the runner environment. The optional payment
callback can authorize a real payment. Custom endpoints use their own
URL and credentials. Review the destination before sending private inputs.

The [request tests](../tests/smoke.test.mjs) use a local server
to inspect the actual request bodies without spending credit. To supply
a test client, pass `baseUrl` and `fetch` as load options.
Inspect [`client.mjs`](../src/client.mjs) for the transport and
[the execution guide](SPEC-engine.md#model-requests) for the request paths.

Run the documentation tests from a source checkout.

```bash
node --test tests/workflow-reference.test.mjs
```

## Run the greeting in a browser

Serve `greeting.json` next to your page. In a project with a bundler that
resolves npm imports, use this as a JavaScript module. The only fetch is
for the example file on your own site. Open the console to see the output.

```js
import { Workflow } from "nanoodle/browser";

const response = await fetch("./greeting.json");
if (!response.ok) throw new Error("Cannot load greeting.json");
const wf = Workflow.fromJSON(await response.json());
const result = await wf.run({ "n2.text": "reader!" });
console.log(result.get("Greeting"));
```

The console should show `Hello, reader!`. The
[browser entry](../src/browser.mjs) avoids Node.js imports when the
module loads. In a browser, read user-selected files through the file
picker, and offer a download for the output bytes. Filesystem helpers
and the FFmpeg command-line fallback require Node.js.

## Replacing the browser executor

The editor and exported apps still own their interface and orchestration.
They delegate eligible model requests to a build of this library. Check
the [bundle generator](https://github.com/nanoodlecom/nanoodle/blob/main/scripts/gen-js-engine.mjs),
[editor tests](https://github.com/nanoodlecom/nanoodle/blob/main/scripts/check-njs-editor-delegation.mjs)
and [player tests](https://github.com/nanoodlecom/nanoodle/blob/main/scripts/check-njs-delegation.mjs)
when changing a request. Updating this package alone does not update a
bundle already distributed in an app.

<details>
<summary>How browser support developed through July 2026</summary>

These historical notes describe the rollout and options at the time.
Use the current implementation and tests above for present behavior.

| Phase | Goal | Status |
|---|---|---|
| **0** | Local media pure-JS path matching the browser (MP4CAT / PCM-WAV / PNG); ffmpeg soft fallback | Done (v0.3) |
| **A** | Browser-ready **core surface**: no top-level `node:fs` in media; env-safe Workflow; `nanoodle/browser` export | Done (v0.3) |
| **B** | **Payload parity harness**: same fixtures through play `RUNTIME_JS` and `Workflow.run` → identical NanoGPT bodies | Done (13 scenarios, literal compare — nanoodle `scripts/check-js-parity.mjs`) |
| **C** | Close remaining fidelity gaps (inpaint mask composite onto black @ source size; `run({}, { defaults: false })` = play's fields-authoritative contract) | Done (v0.3–0.4) |
| **D** | Split local-media so pure paths need no `node:child_process` / hard zlib at import time (env-adaptive zlib.mjs; PNG codec + share decode async & Buffer-free) | Done (v0.4) |
| **E** | play export / `NoodleApp.runGraph` delegates network runs to the package (UI + orchestration stay in play; **default ON** — opt out with `?engine=play` / `njs_engine="0"`, force with `?engine=js`; bundle via nanoodle `scripts/gen-js-engine.mjs`). Per-run vetoes mirror the editor's (see Phase G) | Landed (default ON as of 2026-07-16) |
| **F** | Editor `runGroup` delegates network runs to the package, same seam as play (UI + orchestration — groups, seed cache, retry reuse, poison-propagate, pending-job resume, demo — stay in index.html; **default ON** — opt out with `?engine=play` / `njs_engine="0"`, force with `?engine=js`). The editor lazy-loads `vendor/njs-engine.js` (emitted by nanoodle `scripts/gen-js-engine.mjs` alongside the play block) only when the flag is on, so the landing page carries none of its weight. Parity proof: nanoodle `scripts/check-njs-editor-delegation.mjs` | Landed (default ON as of 2026-07-16) |
| **G** | Close the library fidelity gaps so every network type delegates on every surface, then retire the dual network runners (or keep the built-ins as the `?engine=play` escape hatch only). Landed: video ref key + cap resolution (`modelRefSpec`, tvideo + vedit), lipsync charged-aware trim-retry ladder (`ctx.trimAudio` browser hook), shim-side `blob:` → `data:` materialization. Remaining per-run vetoes, by design: image `variations>1` (this package stays permissive on a catalog miss — its documented contract and play's behavior — while the editor clamps to 1, so multi-variation runs stay built-in on both surfaces); wired tvideo/vedit refs in the **editor only** (editor is permissive-OFF on a catalog miss where this package and play are permissive-ON); pending jobs owned by the other engine. Dropping the built-in runners needs those asymmetries unified first | In progress (2026-07-16: all types delegate; dual runners still shipped) |

</details>
