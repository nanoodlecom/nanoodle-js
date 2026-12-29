# Working on nanoodle-js

This package runs workflows that people draw at [nanoodle.com](https://nanoodle.com) and save as JSON. It is a library and a command line, published on npm as `nanoodle`. Using it is explained in [README.md](README.md). This file is for people and agents who change it.

Three executors run the same files and must behave the same:

| Repo | Command | Role |
| --- | --- | --- |
| [nanoodle-js](https://github.com/nanoodlecom/nanoodle-js) (this one) | `nanoodle` | Holds the originals of the specs and the conformance kit |
| [nanoodle-py](https://github.com/nanoodlecom/nanoodle-py) | `nanoodle-py` | Python port |
| [nanoodle-rs](https://github.com/nanoodlecom/nanoodle-rs) | `nanoodle-rs` | Rust port |

What may differ is only what [this table](docs/SPEC-report.md#known-differences) lists.

## Hard rules

- **Running a workflow can spend real money.** Never run a model step against the real provider, and never use a real key, unless the person you work for asked for that run. `scripts/live-spot-check.mjs` spends money.
- Tests use a mock on `127.0.0.1` (`tests/harness/mock-server.mjs`) and the key `test-key`.
- Never send a request that can bill twice. Only status checks and downloads may be repeated.
- Never lose something that was paid for: job ids, finished outputs, prices and payments stay in the report, also after a failure.
- When a price is unknown, `costExact` is `false`. Never guess a bill.
- Refuse what is certain to fail before the first paid request.
- A key goes to the provider's address only: not to a redirect, a custom endpoint, a log or an error message.
- `inspect` and loading a graph never contact the provider. Only a short link needs a lookup. No telemetry.
- Add no runtime dependency without asking.

## Set up and test

Node.js 22.23.5+, 24.22.3+ or 26.13.1+. For all tests also `ffmpeg` and `ffprobe` with an H.264 encoder, and Chromium on `PATH` or in `NANOODLE_CHROME`. Tests that need a missing program are skipped or fail and name it.

```sh
npm ci
npm test
node --test tests/engine-scale.test.mjs     # one file
node conformance/run.mjs --cmd "node -- bin/nanoodle.mjs"
node conformance/run.mjs --cmd "node -- bin/nanoodle.mjs" --filter smoke/
```

Write `node --` there: without it, Node.js reads `--env-file` itself.

Free commands to try a change by hand:

```sh
node bin/nanoodle.mjs --help
node bin/nanoodle.mjs init /tmp/starter.json
node bin/nanoodle.mjs inspect /tmp/starter.json --json
```

## Where things are

| Path | What |
| --- | --- |
| `src/workflow.mjs`, `src/engine.mjs` | Prepare a run, schedule steps |
| `src/graph.mjs`, `src/io-specs.mjs`, `src/nodes.mjs` | Step types: ports, fields, and what each one does |
| `src/requirements.mjs` | What is checked before anything is paid for |
| `src/client.mjs`, `src/http.mjs`, `src/cost.mjs` | Provider requests, redirects, prices |
| `src/makers.mjs`, `src/makers-page.mjs` | Game, Draw 2D and Build 3D, and the page in which Python and Rust run them |
| `src/index.d.mts` | Types, written by hand |
| `bin/` | The command line |
| `docs/SPEC-*.md`, `docs/report.schema.json` | Behaviour of all three executors |
| `docs/DESIGN.md` | How this package works, all modules, library options |
| `docs/ESTIMATE.md` | Price forecast |
| `conformance/` | Cases that all three must pass. [How to use it](conformance/README.md) |
| `docs/history/` | Old notes. Not current. |

## Add a step type

- [ ] Specs: node table in `docs/SPEC-format.md`, settings in `docs/SPEC-io.md`, behaviour in `docs/SPEC-engine.md`
- [ ] `src/graph.mjs`, `src/io-specs.mjs`, `src/requirements.mjs`, `src/nodes.mjs`
- [ ] `src/estimate.mjs` when it costs money
- [ ] `node conformance/gen-nodes.mjs`, then cases in `conformance/cases/`
- [ ] A test, a changelog line, `src/index.d.mts` when the library changes
- [ ] The Python and Rust ports

[Each step in detail](docs/DESIGN.md#add-a-step-type).

## Change shared behaviour

1. Change the spec here. Say what happens, not how JavaScript does it.
2. Add or change a conformance case. It should fail before the fix.
3. Fix this package. Run the kit and `npm test`.
4. Run `node conformance/sync.mjs`. It updates the manifest, which `npm test` checks.
5. Copy to the others: `node conformance/sync.mjs --to ../nanoodle-py --to ../nanoodle-rs`. Never edit the copies there.
6. Fix the other two until the kit passes. If one cannot do it, add a row to [known differences](docs/SPEC-report.md#known-differences).

## What depends on this repo

- **Website.** `llms-full.txt` in [nanoodle](https://github.com/nanoodlecom/nanoodle) copies the README intro and the sections "At a glance", "Install", "Quickstart (library)", "Quickstart (CLI)" and "Supported nodes". Keep those headings. After changing them, run `NANOODLE_JS=<this checkout> node scripts/gen-llms-full.mjs` there. The table under "Supported nodes" must keep its header `| runs | node types |` and five rows.
- **Links from outside** go to `#install`, `#supported-nodes`, `#render-a-3d-model-locally` and `#make-a-sprite-animation` in the README, and to `docs/`.
- **The editor and exported apps** contain a build of `src/`. Request changes need [their tests](docs/DESIGN.md#replacing-the-browser-executor).
- **`src/render3d-assets/`** and **`src/page-assets/`** are the same in the other two repos. `conformance/sync.mjs` copies and checks them. All of `src/page-assets/` but `makers/` comes from the website: `node scripts/page-assets.mjs ../nanoodle`.
- **`src/page-assets/makers/page.html`** is made from `src/` and runs in the Python and Rust executors. After a change to Game, Draw 2D or Build 3D: `node scripts/makers-page.mjs`, then `node conformance/sync.mjs`. [More](docs/DESIGN.md#game-draw-2d-and-build-3d).
- **`src/browser-assets/`** contains the website’s media tools for the browser entry only. Use `node scripts/browser-assets.mjs ../nanoodle` to refresh them or add `--check` before the path to compare them.
- **[nanoodle-mcp](https://github.com/nanoodlecom/nanoodle-mcp)** pins an exact version of this package. **run-noodle-action** reads `costUsd` and `costExact`.
- Existing keys of the report and names in `src/index.mjs` are public. Add, do not rename.

## Release

1. Put a new version into both npm manifests with `npm version minor --no-git-tag-version --ignore-scripts` (or `patch`), and describe the change in `CHANGELOG.md`. Every change that users install needs one; CI checks.
2. `npm ci`, `npm test`, the conformance kit.
3. Merge to `main`. CI publishes to npm. Never publish by hand.
4. Update the pin in nanoodle-mcp and `llms-full.txt` on the website.

Details are in [PUBLISHING.md](PUBLISHING.md).
