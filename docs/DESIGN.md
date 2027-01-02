# How the JavaScript executor works

For people who change this package or build it into a program. How to use it is in the [README](../README.md). What all three executors must do is in the specs: [file format](SPEC-format.md), [inputs and settings](SPEC-io.md), [running](SPEC-engine.md), [command line and report](SPEC-report.md).

## Follow one run

Save [greeting.json](https://nanoodle.com/guide/greeting.json), or copy it from [the format](SPEC-format.md#a-complete-local-example). It needs no key and costs nothing.

```bash
npx nanoodle inspect greeting.json
npx nanoodle run greeting.json --input "n2.text=reader!"
```

| Stage | What happens | Code |
| --- | --- | --- |
| Load | Read the file or link, turn old forms into new ones, check the wires, collect warnings. | [`share.mjs`](../src/share.mjs), [`graph.mjs`](../src/graph.mjs) |
| List | Work out inputs, outputs and settings: `n1.text`, `n2.text`, `n3.sep` and the output `Greeting`. | [`io.mjs`](../src/io.mjs), [`io-specs.mjs`](../src/io-specs.mjs) |
| Prepare | Copy the graph, put the values in, and refuse what is certain to fail. | [`workflow.mjs`](../src/workflow.mjs), [`values.mjs`](../src/values.mjs), [`requirements.mjs`](../src/requirements.mjs) |
| Run | Start each step when everything it depends on has settled, at most 32 at a time. | [`engine.mjs`](../src/engine.mjs), [`branches.mjs`](../src/branches.mjs) |
| Work | One function per step type. Join puts the two words together here. | [`nodes.mjs`](../src/nodes.mjs) |
| Result | Collect outputs, errors, cost and payments. | [`run-result.mjs`](../src/run-result.mjs) |
| Report | Save files and print JSON (command line only). | [`bin/save.mjs`](../bin/save.mjs), [`bin/report.mjs`](../bin/report.mjs) |

## Use it in a program

Node.js reads files, keys and graphs:

```js
import { Workflow } from "nanoodle";

const wf = await Workflow.load("greeting.json");
console.log(wf.inputs.map(input => input.key));
const result = await wf.run({ "n2.text": "reader!" }, { settings: { "n3.sep": " — " } });
console.log(result.get("Greeting"));
```

It prints:

```text
[ 'Text', 'Text 2' ]
Hello — reader!
```

`Workflow.load(source, options)` takes a path, a share link or JSON text. `Workflow.fromJSON(graph, options)` takes an object or JSON text and works in a browser too.

### Load options

| Option | Default | Meaning |
| --- | --- | --- |
| `apiKey` | the variable `NANOGPT_API_KEY` | Provider key. `null` means no key, and the variable is not read. |
| `baseUrl` | `https://nano-gpt.com` | Provider address. The library does not read `NANOGPT_BASE_URL`; the command line does. |
| `catalog` | none | `{ chat, image, video, audio, model3d, decision }`, lists of [models](SPEC-engine.md#catalogs). A run downloads a list only when a step [needs the entry](SPEC-engine.md#when-a-run-asks-for-a-list) of a model that is not in it. |
| `hostMedia` | none | Function that supplies a public HTTPS link when a model can only open a wired file by link. |
| `circuitKit` | the program in the folder that `NANOODLE_CIRCUIT_KIT` names | The circuit kit for `circuit` and `case` as a function, for a page or another host that cannot start a program: `async (job, { signal, step, pause }) => answer`. [More](#the-circuit-kit). |
| `payment` | none | Function that gets an invoice, for [paying per run](../README.md#no-account-at-all-pay-per-run-in-nano-x402). |
| `fetch` | the built-in one | Your own `fetch`, for tests or proxies. |
| `timeouts` | `submit` 1800000, `video` none, `audio` 300000, `model3d` 1500000, `transcribe` 1800000 | Milliseconds. `submit` is for one request that can bill, the others for a whole job. |
| `pollIntervals` | `video` and `model3d` 5000, `audio`, `transcribe` and `x402` 3000 | Milliseconds between status checks. |
| `maxPollFailures` | 60 | Status checks in a row that may fail before a job is given up. |
| `quiet` | `false` | Do not print warnings. They are in `loadWarnings` and in the result. |

#### Hosting a wired file

Only a library caller can set `hostMedia`. The command line and the saved graph cannot enable it. Without it, an input that requires a public link rejects a known file before a run can spend anything.

The function receives `{ nodeId, type, port, value, signal }` on the consuming step. Return a public HTTPS URL, or a promise of one. The function can check and reuse an existing link or publish the bytes under a temporary link. The caller must check the origin and contents, keep the link readable while the job runs, and revoke it afterwards. The provider may read the file more than once. Split song and Sound for video also read the link through the workflow’s `fetch` to measure the file. Respect the step’s abort signal and keep private URLs out of errors.

The preflight and the runner use the same model and port checks. Only the runner calls the function, once for each selected input that requires a link. For example, Clean voice uses the audio when both audio and video are connected. A model that takes audio inline keeps receiving the file. Settings, other wires and the source step’s output keep their original values.

### Run options

| Option | Default | Meaning |
| --- | --- | --- |
| `settings` | none | Overrides by `nodeId.field`. |
| `timeoutMs` | 0, no limit | For the whole run. |
| `signal` | none | An `AbortSignal` that stops the run. |
| `maxConcurrency` | 32 | Steps that work at the same time. |
| `onProgress` | none | Function that gets [events](SPEC-report.md#progress-events). |
| `defaults` | `true` | `false` uses the graph's fields as they are, without filling in defaults. |

### The result

| Key | Meaning |
| --- | --- |
| `get(name)` | One output, by name or step id. Throws when there is none. |
| `outputs` | All outputs, by name and by step id. Text is a string, a file is a `MediaRef`. |
| `nodes` | Every step: `status`, `out` (values by port), `error`, `costUsd`, `ms`, `runId`, `skipReason`, `gatedBy`, `gate`. |
| `errors`, `gated`, `promptTrims`, `payments`, `warnings`, `costUsd`, `costExact`, `remainingBalance` | As in [the report](SPEC-report.md#the-run-report). |

A `MediaRef` has `url`, `mime`, `await ref.bytes()` and `await ref.save(path)`. `save` adds an extension when the path has none and returns the path it used.

### When it fails

`run()` rejects in two ways:

- `NanoodleError`: refused before anything was sent. Nothing was billed.
- `RunError`: an output failed or the run was stopped. `error.result` has what finished, what it cost and the ids of jobs that are still going.

Both have a `code` from [this list](SPEC-report.md#error-codes). `nodeId` names the step, when one is to blame.

```js
import { RunError } from "nanoodle";

try {
  await wf.run();
} catch (error) {
  if (error instanceof RunError) console.error(error.code, error.result.costUsd, error.result.nodes);
  else console.error(error.code, error.message);
}
```

All types are in [`index.d.mts`](../src/index.d.mts).

## Run the greeting in a browser

Import `nanoodle/browser` with a bundler and put `greeting.json` next to the page. The only request is for that file.

```js
import { Workflow } from "nanoodle/browser";

const response = await fetch("./greeting.json");
if (!response.ok) throw new Error("Cannot load greeting.json");
const wf = Workflow.fromJSON(await response.json());
const result = await wf.run({ "n2.text": "reader!" });
console.log(result.get("Greeting"));
```

The console shows `Hello, reader!`. This entry loads no Node.js modules. Use a file input or a data URL for a local file. A key in a public page can be read by every visitor.

In a page, `tools.mjs` checks the browser’s capabilities before a run. `nodes.mjs` makes the same choice of renderer. Game, Draw 2D, Build 3D, Animated, Skeleton and Moveset use sandboxed frames. Local renders use the page’s canvas, Web Audio, WebCodecs and WebGL as needed. The modules and their relative assets must be served together. The CLI keeps its own checks for Chromium, its sandbox, ffmpeg and ffprobe.

## Files

Source, by task:

| Files in `src/` | Task |
| --- | --- |
| `index`, `browser`, `index.d.mts`, `browser.d.mts` | What the package exports, and its types |
| `workflow`, `engine`, `branches`, `run-only-if`, `run-result`, `deadline` | Prepare a run, schedule steps, routes, gates and "run only if", results, time limits |
| `graph`, `input-wires`, `shared-inputs`, `picture-lists`, `quiet-wires`, `share`, `content-url` | Load graphs and links, check wires, find two that always bring a value into one input, say which inputs take a whole list of pictures, decide which wires leave a field alone and which links may be fetched with the key |
| `io`, `io-specs`, `values`, `unset`, `json-depth` | Inputs, outputs, settings, how values are read, and how deep a JSON text may go |
| `nodes`, `requirements`, `known-picture`, `model-settings`, `source-shape`, `wired-model`, `picture-size`, `model-rules`, `catalog`, `prompt-caps` | One runner per step type, what it needs, and what single models need |
| `magixx`, `pixverse` | Select the MAGIXX job or PixVerse provider. Check its media, options and prompt before a request |
| `fabric` | Choose Fabric’s version-specific resolution, audio limit and price table. Check the requested tier before submission |
| `video-reference`, `video-jobs`, `shot-list` | What a video model takes besides its picture or clip, and which job it does: how a portrait that talks, new lips and a film from a layout are asked for and priced, and a list of shots in place of the prompt. The website has the same functions in `scripts/lib/video-reference.js` |
| `model-needs`, `link-only`, `own-links`, `open-options` | What stops a step before anything is paid: an input that the model needs and the step has no port for, more files than it takes, a file where only a public link will do, a text with a link to the user's own network, and all of this while an earlier step still writes an option of the model |
| `setting-ports`, `setting-kit`, `wired-settings`, `planned-settings`, `saved-settings`, `model-lists` | Text wires into settings: which ports take one, what the model offers there, how a text is read, what is known before the run, which saved settings only the entry of a model can place, and the lists of models that a run asks for. The website has the reading in `scripts/lib/wired-settings.js` |
| `decide`, `endpoint`, `cleanvoice`, `audio-params`, `voice-sample`, `music-files`, `own-mask`, `model3d-request`, `air`, `lora`, `image-options`, `more-image-settings` | Request details of single steps |
| `reply`, `transcript`, `model3d-result`, `result-files`, `missing-outputs`, `picture-sets` | What comes back: which value in an answer is a link and what a chat model said, lines, subtitles and speakers of a transcription, the outputs of a 3D job, files that have to be opened to know what they are, and outputs that a next step waits for in vain |
| `paid-parts`, `parts-folder` | [Paid parts](SPEC-engine.md#paid-parts): sends them one after another, and keeps them in memory or in a folder until the step has its result |
| `speech-parts`, `long-recording`, `fitted-sound`, `sound-files`, `sound-length`, `linked-sound`, `sound-limit` | Where a long text and a long recording are cut and how the answers become one, smaller copies of sounds that share a request, what the bytes of a sound file tell, the steps `splitsong` and `videosound`, and the longest sound that a video model takes |
| `client`, `http`, `job-status`, `resumable-media`, `cost`, `x402`, `qr`, `errors` | Talk to the provider: requests, polling, prices, payments |
| `estimate`, `parts-forecast`, `video-price`, `avatar-price`, `area-pricing`, `price-tables` | [Price forecast](ESTIMATE.md). `parts-forecast` says how many requests a long text or recording takes. `video-price` has the rates of edits, longer clips and references, as the website's `scripts/lib/video-reference.js` does. `area-pricing` has prices by the pixels of the source |
| `media`, `local-media`, `image-ops`, `mask`, `image-fit`, `audio-ops`, `audio-mix`, `video-ops`, `video-trim`, `video-transition`, `video-transition-options`, `video-overlay`, `mp4cat`, `ffmpeg`, `tools`, `png-decoder`, `zlib` | Files and local media steps |
| `render3d*`, `gltf-*`, `sprite-*`, `mesh-file` | Local 3D. `mesh-file` tells the kinds of 3D files apart |
| `chromium` | Opens one of our pages in a local Chromium, for `render3d`, `page-drawing` and `page-film` |
| `drawing-turns` | Lets the pictures of `page-drawing` be drawn [one at a time](SPEC-engine.md#local-media) |
| `public-link`, `local-link` | The `url` of an Image, Audio or Video input, and which links lead to this computer or its network |
| `page-drawing`, `lettering`, `texture-recipe`, `page-assets/` | Lettering, QR codes in a material and Texture maker recipes, drawn by the website's own modules, and SVG as pixels |
| `page-film`, `vlettering`, `motion-film` | The films that a page draws: passes the pictures between it and ffmpeg |
| `motion` | Checks Particle backdrop, Animate 2D and both effects of Transition image with the editor's modules in `page-assets/motion/`. These also read the plan and the answer of Motion director |
| `qr-code` | What the code of a `qr` step holds, and its black and white look |
| `documents`, `split-text`, `compare` | Reading and checking the file of a Document input, what a Split text step takes out of a text, and what a Compare answers |
| `game-network-settings`, `game-networks`, `game-behaviors` | [Game networks](SPEC-engine.md#game-networks). Validate and pack a recipe, embed selected local generators and resolve contacts, bursts and steering. The on-device preview calls the same functions as the downloaded page. |
| `atelier/` | [Game assets](SPEC-engine.md#game-assets). Shared input checks in `settings`, a single Patchling edit in `director`, and two small local generators. `maker` returns GLB or PNG data URLs and text ports. `render` supplies the isolated preview pages. |
| `motion-director` | [Motion director](SPEC-motion-diff.md): what it refuses before the run, and its one request |
| `motion-wires` | Checks picture and text wires, matches a director's target to the receiving step and converts saved plan objects to text for editable fields |
| `browser-host`, `browser-local`, `browser-media`, `browser-mp4`, `browser-webm` | Pick the browser renderer, check the tools it needs, run media steps and return data URLs |
| `hardware`, `circuit-host`, `circuit-kit`, `circuit-text` | [A circuit board and its case](SPEC-engine.md#a-circuit-board-and-its-case). `circuit-host` asks [the kit](#the-circuit-kit), `circuit-kit` starts it as a program |
| `program`, `program-check`, `python-code` | [The program of a board](SPEC-engine.md#the-program-of-a-board), what can be read from it, and the reader for Python |
| `makers`, `game*`, `craft*`, `stage-kit`, `video-kit`, `live`, `png-note`, `patchling/` | [Game, Draw 2D and Build 3D](#game-draw-2d-and-build-3d) |
| `data-url` | Files as text, for Node and for pages |

`bin/nanoodle.mjs` is the command. `args` reads flags, `load` the key and the graph, `run` and `inspect` do the work, `save` writes files, `report` builds the JSON.

[`model-rules.mjs`](../src/model-rules.mjs) holds data only. Python and Rust carry the same tables.

[`src/page-assets`](../src/page-assets/README.md) holds copies from the website, and `makers`, see below. `node scripts/page-assets.mjs ../nanoodle` takes them again, and `--check` compares them. The same script makes `image-settings.json` there and `src/more-image-settings.mjs`, which holds the same for a browser. The modules that start Chromium are loaded with `headless()` from [`ffmpeg.mjs`](../src/ffmpeg.mjs), so that a browser build leaves them out.

## Game, Draw 2D and Build 3D

The same runner hosts `animated`. Its chat edits a single JSON file with Patchling.
`animation-settings.mjs` checks values before any upstream spend and again at execution.
`animated.mjs` checks the edit, caps repairs and reports what changed. `animation-kit.mjs`
runs in the isolated page with `stage-kit.mjs` to identify joints, sample rest-relative
motion, write standard glTF channels and measure surface motion after reading the GLB back.
The original binary buffer is kept. No model-generated code runs for this step.

[`makers.mjs`](../src/makers.mjs) holds these steps from their wired files to their outputs. It imports neither Node nor the network, and gets what it needs from a small host: `makerJob` in [`nodes.mjs`](../src/nodes.mjs).

### Asset references

Game, Draw 2D, Build 3D and Animated share [`asset-references.mjs`](../src/asset-references.mjs).
A local [survey](../src/asset-survey.mjs) measures files in an empty page with no generated code.
It draws pictures on a small canvas and samples sound and video over time. It needs no provider
request. Game saves the measurements in `window.artInfo` under the names used in `window.art`.
Playtests and the exported game read the same data. An edit measures the files again so an old
description cannot override a new file.

| Input or step | What the model can use | What stays with the executor or page |
| --- | --- | --- |
| Pictures | Source dimensions, up to four colors, approximate visible bounds and coverage, optional compact preview | Full file when it fits, drawing program and source images |
| Sprite sheets and animated pictures | Validated cell size, clip names, rows, frame counts, duration and play mode, uneven frame delays | Original pixels, `kitSprite` for sheets, per-frame `animation.durations` for up to 256 frames |
| 3D models | Rest bounds, floor, size, triangle and joint counts, named parts, clip durations, loops, pose times or sparse key times, preview when useful | Mesh, skins, textures, channels and per-take details. `kit3d.bounds(model, {clip, time})` measures a particular pose |
| Audio | Length, channel count, authored WAV cues, short energy profile, sampled onsets and active intervals | Sound and decoded samples. The game can read up to 256 markers, 256 onsets and 128 intervals |
| Video | Duration, dimensions, sound flag, labelled stills and times of large visual changes | Original movie and playtest frames. `changes` pairs estimated seconds with relative RGB differences |
| Draw 2D and Build 3D | Editable `art.js`, current result, clip checks and named references. An imported base model also has a part and clip summary | Embedded media and the complete base GLB |
| Animated | Target IDs, hierarchy, pivots and axes, existing clip timings, pose references while forming a plan | Rest transforms, vertex data and animation export. A valid plan with a failed check can be corrected from its keys |
| Face Rig and Lip Sync 3D | One fitting request with a measured proposal, labels and up to four views. Lip Sync 3D runs locally. Game receives the public face interface and check results | Face geometry, private labels and poses, voice, speech curves, playtest images and state from a game with a face rig |
| Art Director | Asset schema, text brief and starting controls | Local swatch, learned samples, GLBs and PNGs |
| Motion director | The selected motion plan and instructions | Rendering and the wired media |
| A model asked to see, hear, edit or generate from a file directly | The actual model input required by that step, subject to its existing format and size rules | Any local copies used to prepare the request |

All times are in seconds. Energy uses up to 16 equal bins from 0 to 9. Estimated cues come from
short windows of signal power across channels and can miss soft events. Prefer authored cues when
the file supplies them. Recordings over ten minutes use metadata alone. Unsupported formats can
leave some fields absent. Read the original file locally when exact placement, timing or pixels matter.
In a browser, a paused video can keep drawing the same frame after a seek. Game reads short,
supported H.264 MP4 and opaque VP8 or VP9 WebM clips in one pass with WebCodecs. It keeps
16 small stills, spaced by time even when the input frame rate varies. A missing decoder,
unsupported track or failed decode falls back to the browser player. The pictures and estimated
cue times come from the same samples. Playback uses the original file.
The [shared specification](SPEC-engine.md#the-chat-requests-of-game-draw-2d-build-3d-animated-skeleton-and-moveset)
covers the request rules.

In Game, [`game-references.mjs`](../src/game-references.mjs) describes the files in `window.art`.
Give a new kind of animation a stable name in `art`, a playback method in a kit and a short description
derived from the file. Select the fields that the game can use. Keep the program, mesh and motion
data in the file. For example, [`sprite-kit.mjs`](../src/sprite-kit.mjs) checks the rows and timing
from a Draw 2D sheet and exposes `kitSprite` in both playtests and saved games. Read timing from
the original [PNG](../src/png-note.mjs), [GIF or WebP](../src/picture-animation.mjs) before
using a still preview. A GIF repeat count excludes the first play. WebP and PNG count all plays.

`forCall` numbers the pictures afresh for each chat. New references can have previews on the build
or requested change. Repairs use the playtest. If the host cannot make a smaller view, keep the
prepared picture or the selected frames. [`edit-source.mjs`](../src/edit-source.mjs) also gives
Patchling and its hunk helper the same editable view of inline media in HTML, CSS and `art.js`.
Each media token must occur exactly once before restoration. An edit that loses a file or
duplicates a token is rejected. Opaque formats and editable data such as JSON stay intact.

Python and Rust do not translate it. [`makers-page.mjs`](../src/makers-page.mjs) runs the same modules in a page and passes the host's questions on to the executor. The [protocol](../src/page-assets/makers/README.md) says what is asked, and what the executor refuses.

- After a change to one of these modules, run `node scripts/makers-page.mjs` and `node conformance/sync.mjs`. `npm test` fails until then.
- `tests/harness/loop-page.mjs` is a driver for that page, and the model for the ports. `node --import ./tests/harness/loop-mode.mjs` in front of a program, such as `bin/nanoodle.mjs` or a test file, runs these steps both ways and fails when anything differs. `npm test` does that with all tests of these steps, and CI with the shared cases.
- A module that the page needs may use named imports and exports only, as the script says when it cannot translate a line. The kits go into played pages as text, so they use nothing from outside their function.
- What a model wrote runs only in [`game-host.mjs`](../src/game-host.mjs), or in a frame in the browser. Take nothing from such a page without a check.

## Money and keys in the code

- `onSend` in [`client.mjs`](../src/client.mjs) runs just before a request that can bill leaves. From then on a missing price makes `costExact` false. A new paid request must go through it.
- Nothing sends such a request twice, but for the [two refusals in the spec](SPEC-engine.md#sent-once). Only status checks and downloads are repeated.
- [`http.mjs`](../src/http.mjs) follows redirects by hand, so that the key stays on the provider's address.
- A job id is reported with `onRunId` before the first status check. It must survive every later failure.
- A step that needs several paid requests for one result sends them with `ctx.inParts`. Then a stop or a failure in the middle does not lose what is paid for.

## Add a step type

Do it in this order. An example for each place is the step type closest to yours.

1. Write the behaviour into the specs: a row in [the node tables](SPEC-format.md#node-types-and-ports) (`npm test` checks it), its settings in [SPEC-io](SPEC-io.md#defaults-and-limits), and what it sends or makes in [SPEC-engine](SPEC-engine.md).
2. `NODE_TYPES` in [`graph.mjs`](../src/graph.mjs): title, input and output ports, `local` or `network`. A numbered port family needs an entry in `DYNAMIC_INPUTS`. A field that is no setting but takes a wire goes into `EXTRA_WIRED_FIELDS`, and one whose text is read as a person would read it into [`setting-ports.mjs`](../src/setting-ports.mjs).
3. `INPUT_SPECS` and `SETTING_SPECS` in [`io-specs.mjs`](../src/io-specs.mjs), with defaults and limits.
4. [`requirements.mjs`](../src/requirements.mjs): what must be there. The check runs before anything is paid for.
5. `STEPS` in [`nodes.mjs`](../src/nodes.mjs): `async type(n, inp, ctx)` returns values by port name. `n.fields` already has inputs, settings and wired fields. Call the provider only through `ctx`.
6. When it costs money: `MODEL_KINDS` in [`catalog.mjs`](../src/catalog.mjs), and the price rules in [`estimate.mjs`](../src/estimate.mjs) if they are new.
7. `REQUIRED`, `NEEDS` and `NEVER_WIRED` in `conformance/gen-nodes.mjs` where they apply. Then `node conformance/gen-nodes.mjs`.
8. Conformance cases in `conformance/cases/`: the request it sends, the output, a missing input and a failure. [How to write one](../conformance/README.md#a-case).
9. `node conformance/sync.mjs`, then the same step in the Python and Rust repos. See [AGENTS.md](../AGENTS.md#change-shared-behaviour).
10. A test in `tests/`, a line in the [changelog](../CHANGELOG.md), and the editor's own table in [nanoodle](https://github.com/nanoodlecom/nanoodle) if people should be able to draw it.

## Replacing the browser executor

The editor and exported apps keep their own interface, and hand model requests to a build of this library. When you change a request, run these in the [nanoodle](https://github.com/nanoodlecom/nanoodle) repo: the [bundle generator](https://github.com/nanoodlecom/nanoodle/blob/main/scripts/gen-js-engine.mjs), the [editor test](https://github.com/nanoodlecom/nanoodle/blob/main/scripts/check-njs-editor-delegation.mjs) and the [player test](https://github.com/nanoodlecom/nanoodle/blob/main/scripts/check-njs-delegation.mjs). Apps that were exported earlier keep the build they have.

A page that calls `RUNNERS` itself passes a `ctx` with the requests (`image`, `video`, `audio`, `chat` …), the `catalog` and these optional functions:

| `ctx` | Default | What it does |
| --- | --- | --- |
| `progress(message)` | none | A passing remark. |
| `live(info)` | none | How a step is coming along in which a model writes code: the fields of [`node-live`](SPEC-report.md#progress-events). |
| `note(code, message)` | `progress` | Something else went out than what was wired or set. Keep it with the result. The codes are `setting-dropped`, `file-not-opened`, `output-missing`, `image-resized`, `audio-trimmed`, `sound-reduced`, `text-cut` and `qr-colors`. |
| `inputDropped(message)` | `progress` | A wired file was left out. |
| `fitImage(url, { budget, onShrink, fetch, signal })` | the canvas of the page | Returns the picture as a data URL of at most `budget` characters. Call `onShrink({ from: { w, h }, to: { w, h } })` so that the sizes can be reported. |
| `maskToSource(mask, source, { fetch, signal })` | PNG only | The mask at the size of the picture. |
| `sound` | 16 kHz mono | How good a cut sound must be: a rate in Hz for mono, `"fit"` or `"full"` for the sound of the clip itself. See [the quality of a cut sound](SPEC-engine.md#the-quality-of-a-cut-sound). |
| `video(…)` of a 3D step | the request and the wait | Returns `{ url, assets, text }`, where `url` is empty without a mesh. An output `text` of the step that is `{ url }` is a report in a file, which the page still has to read. |
| `fileKind(link, { json, open })` | by the label of the file | What is behind a link that does not tell: `"image"`, `"model3d"`, `"text"`, `"video"`, `"audio"`, `"file"` when the file does not tell either, or `""` when it cannot be read. `json` says that a JSON file is a report. With `open: false`, a link that anybody can open is not read. A 3D step needs no more than the first three and `""`. |
| `textWired` | `false` | Whether a wire takes the `text` of this step. A Document input with a PDF has none. |
| `meshReaders` | none | The steps that take the 3D model of this one and open it here: `[{ name: "Render 3D", reads: ["GLB", "GLTF"] }]`. The model is asked for [a format that they all open](SPEC-engine.md#what-a-3d-model-is-given). |
| `resume` | none | Of a 3D step: the `runId` of its job, to pick it up. See [below](#picking-up-a-3d-job). |
| `inParts(job)` | in memory, for this step alone | Sends the parts of a long text, see `inParts` in [`paid-parts.mjs`](../src/paid-parts.mjs). A page that gives it a store of its own keeps paid parts for the next run. |
| `findRow()`, `promptCaps`, `openFile(link)` | the `catalog`, the measured limits, `fetchMedia` | The catalog entry of the step's model, the limits that rejections taught, and the bytes of a result. A long text needs the first to know where to cut. |
| `wiredType(port)` | none | The type of the step that is wired into this input. With another type than `circuit`, a Case or a Program says in its report that its board came as a text and was not checked again. |
| `patchling()` | loads [`src/patchling`](../src/patchling/VENDORED.md) | A promise of Patchling 0.4.0 or later, which applies the diffs of `artdirector`, `motiondirector`, `game`, `draw2d`, `build3d`, `trainnet`, `animated`, `circuit`, `case` and `program`. A build in one file has to give it, with `applyPartial`. |
| `train(job, tell, { signal })` | trains in workers ([`src/trainnet/crew.mjs`](../src/trainnet/crew.mjs)) | The network that a `trainnet` step learned. `tell` hears how it goes. |
| `circuitKit(job, { signal, step, pause })` | the program in the folder that `NANOODLE_CIRCUIT_KIT` names, which a page cannot start | [The circuit kit](#the-circuit-kit), for `circuit` and `case`. It is asked `hello` first, so a kit that cannot work in this browser ends the step before anything is paid for. |
| `audioFiles(model, input, extra)` | none, `splitsong` needs it | As `audio`, but returns `{ url, files: [{ stem, url }] }`. |
| `cuts` | none | The inputs that a `trim` or `extractaudio` step made, as a `Set` of ports. A request gets a [smaller copy](SPEC-engine.md#sounds-that-share-a-request) of them. |
| `trimAudio(url, start, seconds, rate)` | PCM WAV only, for a voice sample whatever the page can decode | The piece as a mono WAV data URL. |

### The circuit kit

`circuit` and `case` ask a circuit kit to run and check what the model wrote. It is no part of this package: it is some tens of megabytes, and it runs code that a model wrote. It is kept in [the website's repository](https://github.com/nanoodlecom/nanoodle) under `vendor/circuit-kit`, with the jobs and answers in its README.

- **As a program.** The command line, and a library without `circuitKit`, start `kit.mjs` in the folder that the variable `NANOODLE_CIRCUIT_KIT` names. Nothing else is looked for, and no installed package: whoever published one under that name could run code here.
- **As a function.** A page gives `circuitKit`, as a load option or in the `ctx` of `RUNNERS`. It gets the same jobs, `{ do: "circuit", code }` for example, and returns the same answers. The kit has such a function for pages, see its README. It is asked even when the variable is set.

Either way [`circuit-host.mjs`](../src/circuit-host.mjs) takes an answer as data: it refuses another version or shape, drops outputs that the step does not have and files of another kind, and gives up after 5 minutes, or 10 for a function, which may have to load its engine first. A function that lets one job wait for another stops that clock with `const go = pause()` and lets it go on with `go()`. A function has to end its work when `signal` aborts, and to keep the code away from the key, the storage and the origin of the page, for example in an `iframe` with `sandbox="allow-scripts"`.

### Picking up a 3D job

`RUNNERS.model3d(n, inp, ctx)` sends its request through `ctx.video(model, prompt, opts, image)` and nowhere else. When a page is opened again, a job that was paid for may still be running, and its inputs are gone. Then `ctx.resume` holds its `runId`. The step checks no input, reads nothing but its `model`, and calls `ctx.video(model, "", { …, resume }, null)`. `NanoClient.video` sends no request that can bill when it gets a `resume` there or among its hooks. It asks for the job until that has finished, and the outputs are the same as after a run.

The page keeps the jobs. `runResumableMedia` writes them into any `Map`, or whatever has its `get`, `set` and `delete`: an entry when the request was accepted, gone once the result has arrived or the job has failed for good. An answer that is only late, a check that fails and a stop keep it. A `Workflow` has no list of jobs. Its [report](SPEC-report.md#the-run-report) has the `runId`, also after a stop.

### Local humanoid motion

The host passes one `mesh` into [the character maker](../src/humanoid/maker.mjs). Only
Skeleton invokes Patchling. Moveset can re-use a saved skin in a new workflow. Browser,
Node and both ports share the mesh reader, binding, inference, retargeting and previews.
The move names and ordered packs live in [catalog.mjs](../src/humanoid/catalog.mjs). The
generated network arrives through `scripts/page-assets.mjs`. Changing it also requires
regenerating the makers page and syncing the conformance kit.
