# nanoodle (JavaScript)

**Run visual AI workflows from Node.js.** Design them in the
[nanoodle](https://nanoodle.com) editor, save as `noodle-graph.json`, then load
and re-run them here — same graph, same [NanoGPT](https://nano-gpt.com) API,
your own key.

The library and CLI come in one npm install.

Looking for Python? → **[nanoodle-py](https://github.com/nanoodlecom/nanoodle-py)**

## Which repo do I want?

| I want to… | Go to |
|---|---|
| Design workflows in the browser | [nanoodle.com](https://nanoodle.com) |
| Run graphs from Node code or the CLI | **this package** |
| Run graphs from Python | [nanoodle-py](https://github.com/nanoodlecom/nanoodle-py) |
| Serve saved graphs as MCP tools | [nanoodle-mcp](https://github.com/nanoodlecom/nanoodle-mcp) |
| Run graphs in GitHub Actions CI | [run-noodle-action](https://github.com/nanoodlecom/run-noodle-action) |
| Teach an agent to *build* graphs | [nanoodle-skill](https://github.com/nanoodlecom/nanoodle-skill) |
| Prebuilt one-task agent skills | [noodle-skills](https://github.com/nanoodlecom/noodle-skills) |
| Browse ready-to-open graphs | [awesome-noodles](https://github.com/nanoodlecom/awesome-noodles) |

## At a glance

![Pipeline: nanoodle editor → noodle-graph.json → JS executor → NanoGPT API](docs/diagram-pipeline.jpg)

**Build once, run anywhere.** The browser app is for designing and testing.
This package is for automating the same workflows in scripts, servers, and
agents.

![Execution: Workflow.load → wf.run → topological order / concurrent lanes → result](docs/diagram-execution.jpg)

| | |
|---|---|
| **Package** | `nanoodle` on npm |
| **Runtime** | Node 22.23.5+, 24.22.3+, or 26.13.1+ · built-in `fetch` · sharp and libavif for local image decoding |
| **Sibling** | [Python package](https://github.com/nanoodlecom/nanoodle-py) (same graphs, same semantics) |
| **Editor** | [nanoodle.com](https://nanoodle.com) — wire nodes, hit 💾, download the graph |

## Install

```bash
npm install nanoodle
npx nanoodle --help
```

Look for `--save-step` to keep an intermediate result, or `--video-models`
for video edits and Render 3D. If the flag you need is missing, install the
current source with Git from your project folder.

```bash
npm install github:nanoodlecom/nanoodle-js
npx nanoodle --help
```

Check the flag again even if the version number stayed the same. Older builds can
miss the Render 3D step, cut a soundtrack short or save just the first still.

## Quickstart (library)

[Download greeting.json](https://nanoodle.com/guide/greeting.json) into your project.
Two text inputs feed a Join step. The saved graph says `Hello, world!`.
This version changes the second input and prints `Hello, reader!`.
It uses no key and makes no model calls.

```js
import { Workflow } from "nanoodle";

const wf = await Workflow.load("greeting.json");
const result = await wf.run({ "n2.text": "reader!" });
console.log(result.get("Greeting"));
```

For a model workflow, [browse the worked examples](https://nanoodle.com/guide/examples/).
Use **Save** in the editor to download the current JSON. Replace `greeting.json`
and inspect its inputs and outputs before running it. Models use your NanoGPT
balance. Review any text and media you send.

## Quickstart (CLI)

Try the local example first.

```bash
npx nanoodle inspect greeting.json
npx nanoodle run greeting.json --input "n2.text=reader!"
```

To make an image, use an empty directory and create the CLI starter. It turns
a text idea into an image prompt and then a picture. These commands stay offline
once the package is installed.

```bash
npx nanoodle init
npx nanoodle inspect noodle-graph.json
```

Set `NANOGPT_API_KEY` in your environment before the next command. **This run
pays for one language-model call and one 2K image.** Look for a warm shop
interior against the cool, wet street in the saved picture.
To compare the written prompt with the picture, add `--save-step n2` to
the run command before you start. Running again costs money.

```bash
npx nanoodle run noodle-graph.json --input "Text=A ramen shop on a rainy night, warm inside and blue outside" --out ./renders
```

Media outputs are saved under `--out` (default `./noodle-out`, created when
there is media to save or you use `--save-step`). The JSON run summary goes to stdout, and
progress lines go to stderr. A failed download or write reports an
`output-save-failed` error and a null value for that output. The summary
retains the run cost and other outputs. The CLI exits `0` on success or `1`
on failure.

- `--input k=@path` — read a file (media as media; `.txt` / `.md` / `.json` as text)
- `--set k=v` — override a setting (`n3.model=flux-pro`)
- `--out dir` — where media outputs land (default `./noodle-out`). When a Video to frames node is a final output, the CLI saves every extracted frame in order. `outputs` keeps the first image. For multiple frames, `frameFiles` lists their paths by output name.
- `--timeout ms` — deadline for the run and its media downloads, in decimal milliseconds from `0` to `2147483647`. Omit it or pass `0` to run without this deadline.
- `--json` — quiet mode: skip the stderr progress lines (the JSON summary is printed either way)
- `--env-file path` — load `NANOGPT_API_KEY` from a `.env`-style file (`--key` wins if both are set)

### Keep a step that another step uses

Try this free example with the same `greeting.json`. In `inspect`, find the
step ID in the first column under **Nodes**. Here `n2` supplies the second
word and `n3` joins the words.

```bash
npx nanoodle run greeting.json --input "n2.text=reader!" --save-step n2 --out ./review
```

The greeting is `Hello, reader!`. Open the path in `stepFiles.n2.text` to see
just `reader!`. In a new folder that file is `review/step-n2.txt`.

Repeat `--save-step ID` to keep several results in one run. You get each
step’s main output, all extracted frames and any animated sprite movie.
The runner reuses final media files and skips steps that didn’t run.

Without `--out`, this option uses `./noodle-out`. If a step file already
exists, the new one gets a number like `step-n2_2.txt`. Check `stepFiles`
for the paths. Use a new folder to keep previous final outputs as well.

### Check the spacing between pictures

[Open the lighthouse example](https://nanoodle.com/#library=inspect-four-frames)
and choose **Use sample**, then **Run**. You should see the dark tower, a wave,
a paw at the switch and a beam of light. To try it in a terminal, save
[inspect-four-frames.json](https://nanoodle.com/examples/library/inspect-four-frames.json)
and [1-pixverse-multi-clip.mp4](https://nanoodle.com/examples/practice/1-pixverse-multi-clip.mp4)
in one folder. Use the [current runner](#install) with FFmpeg and ffprobe.

```bash
npx nanoodle inspect inspect-four-frames.json
npx nanoodle run inspect-four-frames.json --input take.video=@1-pixverse-multi-clip.mp4 --out ./stills
```

Look for four JPEGs in `stills`. In the inspection report, `frames.gap` is 2.5 seconds
and `frames.stride` has no value. A stride counts frames and takes priority over
the gap. To take four consecutive pictures, add `--set frames.stride=1` and change
the output folder to `./close`. Now all four should show the dark tower.
If the stride line is missing, follow the [source installation instructions](#install).

### Use the selected video settings

For a graph that generates video, save [NanoGPT’s public video models](https://nano-gpt.com/api/v1/video-models) as `video-models.json`.
Use a recent copy so that the runner knows which settings the model accepts.
For example, one model calls the clip length `duration` and another calls it `seconds`.
Without this file, the JavaScript runner omits the resolution and the provider may use a more expensive default.

```sh
npx nanoodle inspect film.json --video-models video-models.json
# Review the models, inputs and price before running. This step can spend balance.
npx nanoodle run film.json --video-models video-models.json --out ./film
```

Both commands read the file locally. The settings file is optional. Local edits
like trimming a saved clip work without it. In code, pass the same list to the workflow.

```js
import { readFile } from "node:fs/promises";
import { Workflow } from "nanoodle";

const { data: video } = JSON.parse(await readFile("video-models.json", "utf8"));
const wf = await Workflow.load("film.json", { catalog: { video } });
```

### Load an editor link

Choose **Share workflow** in the editor to copy the full link. In Bash,
type `read -r link` and press Enter. Paste the link on the next line and
press Enter again. Inspect it without running any models.

```bash
npx nanoodle inspect "$link"
```

Full `#g=` and `#j=` workflow links and the graph inside an `#a=` app link
decode locally. Shortened links need a network request. The names `#example=`,
`#library=` and `#field=` point to the latest examples in the browser.
Open those first, then save the file or copy a full share link.
[What’s included when you share](https://nanoodle.com/guide/share-links).

Links mangled in transit (a character flipped or dropped by a chat app or a
copy/paste) are recovered best-effort: the graph's nodes and wires are salvaged
and a warning is printed. Only damage inside the graph itself makes a link
unrecoverable.

## Inputs, outputs, settings

For the workflow created by `nanoodle init`, inspect `wf.inputs`,
`wf.outputs` and `wf.settings` before supplying overrides.

```js
wf.inputs    // [{ key: "Text", nodeId: "n1", field: "text", kind: "textarea", optional: false, def: "..." }]
wf.outputs   // [{ key: "Image", nodeId: "n3", type: "image", ports: [{ name: "image", type: "image" }] }]
wf.settings  // [{ key: "n3.model", kind: "model", def: "nano-banana-2-fast" }, ...]
```

Input keys are flexible (case-insensitive): the node’s custom name (`"Text"`),
`nodeId.field` (`"n2.system"`), a bare node id, or the input’s label. Output
keys are the sink node’s custom name (or its type name). A workflow with
exactly one required input also accepts a bare value: `wf.run("hello")`.
Settings use `nodeId.field` keys (`"n3.model"`).

An input is `optional` when its node-type spec says so (LLM system prompts),
or when the author checked **optional** on the node in the editor (saved as
`fields.optional`). Optional inputs can be omitted: the run proceeds and the
node yields an empty value (an omitted optional image/audio/video input is
simply dropped by downstream reference-style consumers).

### Media inputs

```js
import { mediaFromFile } from "nanoodle";

await wf.run({ Image: await mediaFromFile("photo.jpg") });     // local file
await wf.run({ Image: "https://example.com/photo.jpg" });      // hosted URL
await wf.run({ Image: bytesUint8Array });                      // raw bytes (MIME sniffed)
```

Media is sent inline as base64 (NanoGPT has no upload endpoint). Files over
~4.4 MB (~3.5 MB for transcription) are refused locally with a clear error
before any paid call.

When authoring a graph by hand, leave media fields **empty** (`"image": ""` or
omit them) — the input then shows up as *required* in `inspect`/`wf.inputs` and
you supply the file at run time. Don’t write prose placeholders like
`"[image provided separately]"` into `fields.image`: anything that isn’t a
`data:` or `http(s)` URL is treated as empty at load (with a warning), never
sent to the API.

### Progress and errors

```js
const result = await wf.run(
  { Text: "sunset harbor" },
  {
    settings: { "n3.model": "flux-dev", "n3.size": "1024x1024" },
    timeoutMs: 300000,
    onProgress: (e) => console.error(e.type, e.name ?? "", e.status ?? ""),
  },
);
```

`run()` rejects with `RunError` when an output (sink) node fails —
`err.result` still has partial results, per-node statuses, and cost so far.
Failures in lanes no output depends on only appear in `result.errors`.
Unknown node types, missing required inputs, bad keys, and a missing API key
all fail **before** anything is spent.
The run and per-node `timeoutMs` settings accept milliseconds from `0` to
`2147483647`. Omit the value or use `0` to leave that deadline unset.

### Gates (Decide said no)

A ⚖️ `decide` node in yes/no mode with **gate** on stops its branch when the
answer is no. That is a result, not an error, so `run()` resolves:

```js
result.gated
// [{ nodeId: "n4", name: "Decide", yes: 0.12, skipped: ["n5", "n6"],
//    message: "gate closed — the answer was no (yes 12%), so nothing downstream ran" }]
result.nodes.n4   // { status: "gated", out: { text: "no", decision }, gate: { yes, message }, costUsd, ... }
result.nodes.n5   // { status: "skipped", gatedBy: "n4", costUsd: null, ... } — never ran, never billed
result.get("Image")   // throws NanoodleError code "gated": the gate "Decide" answered no
```

`result.errors` stays empty, progress emits `node-gated` / `node-skipped`, and
the CLI exits 0 with `gated` in its JSON summary. A node fed by both a closed
gate and a real failure is still an error.

### Per-node timeout, skip on failure, locked nodes

Three optional keys inside a node's `fields` (saved with the graph, no format change):

- **`timeoutMs`**: a deadline for this node alone. The node gets its own abort
  signal, linked to the run's, and fails with a `NanoodleError` of code
  `"timeout"` (`result.errors[i].code === "timeout"`). The run-level
  `run(inputs, { timeoutMs })` still applies on top.
- **`onError: "skip"`**: if the node fails or times out, it gets
  `status: "skipped"` (with `error`), the failure is still recorded in
  `result.errors`, and progress emits `node-skipped` with `reason: "error"`.
  Its ports come out `undefined`, so dependents just ignore it: a `join` keeps
  the surviving inputs, and a decider reads only the writers that finished. A
  node whose **every** input was skipped fails with "all inputs were skipped
  after failing", and the run still fails if a non-skipped output fails or if
  every output was skipped. A run-level abort is never skipped.
  A network node that started but was skipped, timed out or aborted without
  reporting a price makes `result.costExact` false. Once a node is finalized
  (and once the run settles), late cost, progress or output callbacks from a
  runner that ignored its abort signal are ignored, so `result.nodes` and the
  cost totals don't change afterwards.
- **`locked: true`**: none of the node's fields become inputs (`wf.inputs`,
  CLI `--input`, MCP tool args). An input key aimed at a locked field is
  rejected, and so is any `run(…, { settings })` override that targets the
  locked node (`NanoodleError` code `"locked"`). Inputs and settings can't
  change a locked node's stored fields. Wires into its ports still deliver
  data as usual, and editing the graph file itself still changes it.

```js
{ id: "w1", type: "llm", fields: { model: "…", system: "…", timeoutMs: 60000, onError: "skip", locked: true } }
```

### Prompt length caps

Many image and video models reject an over-long prompt at NanoGPT's route
(`400 prompt_too_long`) — `qwen-image-3` stops at 800 characters,
`step-image-edit-2` at 512, 45 of 183 probed image models cap somewhere. The
catalogs don't advertise any of it, and in a graph the prompt is written by an
upstream LLM, so there's nothing for a caller to shorten. So `run()`:

1. **trims** a prompt over the cap, at a sentence boundary (never mid-word,
   never below 70% of the cap), rather than sending a request certain to fail;
2. **reports** every trim — a `prompt-trimmed` progress event
   (`{ nodeId, name, from, to, cap }`) and a process warning. Never silent;
3. **learns** a cap from a live 400 and keeps it on the `Workflow` instance, so
   a retry of an unknown or newly-added model trims up front instead of failing
   again.

It does **not** rewrite the graph's own prompts to avoid a trim: an `llm` node's
system prompt goes to the model exactly as its author wrote it. Expect the trim
to fire routinely on tight models — measured against five chat models writing an
image prompt, all five overshot an 800-char cap and the trim kept 29–62%. Handle
`prompt-trimmed` if that matters to you.

Audio caps come from `supported_parameters.max_chars` when you pass a
[catalog](#supported-nodes); image/video caps come from a probed table. A model
with no known cap is left completely alone.

The pieces are exported if you orchestrate graphs yourself:
`promptCap`, `fitPromptText`, `isPromptTooLong`, `promptCapFromError`,
`PROMPT_CAPS`.

### Conditional Decide branches

A saved node with `type: "decide-branch"` uses the Decide model and question with a typed
yes/no answer. Wire its `yes` and `no` ports to the corresponding branch entries. The
selected port forwards the input text, or the answer if no text was supplied. Ordinary
`text` and `image` outputs remain data outputs.

Branch nodes and their downstream work start only after their controls resolve. A shared
prerequisite can run once and feed both branches. A join runs when any of its routed
inputs is active and receives only active inputs. An invalid or missing answer fails the
decision and opens neither port. Skipped branch nodes have `status: "skipped"` and
`skipReason: "branch"`. They contribute no provider cost. A legacy `decide` node and its
optional yes/no gate retain their existing behavior.

Use an executor that supports `decide-branch` for new branch graphs.

In the [three-writer example](tests/fixtures/decider-branches.json), follow **Request**
to the first decision. Only a No from **Technical topic?** reaches the
**Creative topic?** step.

| Try this request | Expected decisions | Writer |
| --- | --- | --- |
| How does a phone know which way is up? | Yes | Technical answer |
| Tell a tiny story about a lost mitten. | No → Yes | Playful answer |
| Make a grocery list for a picnic. | No → No | Direct answer |

Each writer keeps its own instructions. The chosen writer gets the original request
and one point from **Shared context**. **Answer** receives just that writer’s reply.

Live decisions can vary and use balance. From this checkout, test all three routes
with simulated responses for free.

```sh
node --test tests/decider-branches.test.mjs
```

## Supported nodes

| runs | node types |
|---|---|
| local | text, upload (image/audio/video), mupload (3D asset), choice, join, comment |
| local 3D rendering | slice-3d, sprite-stack-render, render3d |
| local media† | resize, vframes, combine, soundtrack, trim, extractaudio |
| NanoGPT | llm (incl. vision + audio input), image, edit, inpaint*, vision, decide†, tvideo, ivideo, model3d‡, vedit, lipsync, music, remix, tts, transcribe, cleanvoice§ |
| custom URL | endpoint (POST to a URL in the graph; no NanoGPT key) |

### Render a 3D model locally

The `render3d` step turns a GLB or a self-contained glTF into a PNG or a
turntable video. [The kettle example](https://nanoodle.com/#field=seed3d-kettle)
uses two paid model steps to make the asset. To practice for free, replace
those steps with a **3D input** and connect its `model` output to **Render 3D**.
Load a model you already have, such as the
[example fox](https://nanoodle.com/examples/gallery/slice-3d/Fox.glb).
[Try the two-step fox workflow](https://nanoodle.com/guide/run-headless#render-3d)
to compare two camera angles with the same file.

The editor renders in your browser. In Node.js, install Chromium or set
`NANOODLE_CHROME` to the path of your Chrome or Chromium executable.
For a turntable, install FFmpeg too. Inspecting the saved workflow needs
neither. Start with a still to check the camera before recording a rotation.

### Make a sprite animation

**Try the walking fox.** Save the [workflow](https://nanoodle.com/examples/gallery/slice-3d/graph.json)
as `fox-walk.json` alongside [Fox.glb](https://nanoodle.com/examples/gallery/slice-3d/Fox.glb).
The model already contains the walk. This runs locally without an API key.

Look for `sprite videos` in `npx nanoodle --help`. If it’s missing,
[install the current source](#install) first. Run this from the folder with both files.

```sh
npx nanoodle run fox-walk.json --input fox.model=@Fox.glb --out ./walk --json
```

Open `walk/Sprite_stack_render_video.mp4` and watch the paws change places.
The camera stays fixed for all 12 poses. `Sprite_stack_render.png` shows
the first pose. For a different gait, add `--set slice.clip=Run` and compare
both loops. Walk lasts about 0.71 seconds and Run about 1.16.

The report keeps the poster under `outputs` and gives the video
path in `extraOutputs.render.video`. Here `render` is the last step’s ID.
A still pose without a turntable has no video.

`slice-3d` takes a `model` wire and an optional `paletteImage`. Connect a GLB from Idol Max Turbo’s default `model` output directly, including a rigged character. The slicer reads triangle meshes from GLB or self-contained glTF 2, and uncompressed Gaussian PLY splats (ASCII or binary little-endian). Auto up is Y for meshes and Z for splats.

| Slice setting | Effect |
| --- | --- |
| `frames: 1` (default) | Slice the model in its rest pose. Set `clip` to an exact name to slice the first pose of that clip. |
| `frames: 2` through `64` | Sample one complete animation cycle. Set `clip` to an exact name such as `"Walk"`, or leave it blank to use the first clip. The final sample falls just before the clip ends so the loop has no duplicate endpoint. |
| `preset: "character"` | Use 80 layers of 128 × 128 pixels with source colors and an outline. Explicit `resolution`, `slices`, `palette` and `outline` fields override the preset. The general defaults are 48 layers at 48 × 48 pixels, 16 colors and an outline. |

Wire `slice-3d.sheet` directly to `sprite-stack-render.sheet`. A single pose produces a transparent PNG atlas with square tiles ordered from ground at left to top at right. Multiple poses produce one animated PNG with a full atlas per pose. All poses use the same world-space bounds and ground height. The `layout` text includes the bounds, up axis, tile dimensions and, for animated sheets, the clip name, frame count, duration and sample times in seconds. The `image` output previews the first pose at 35° yaw.

Sprite stack render controls yaw, pitch, layer spacing and scale. An animated sheet produces a fixed-yaw H.264 MP4 of the clip automatically. With `turntable` enabled, `duration`, `fps`, `yawStart` and `yawEnd` control the rotation while the poses loop at their recorded rate. A single-pose sheet also supports the turntable. Raising the pitch shows more of a flat object’s top surface. A higher resolution preserves more narrow details at oblique angles.

Texture, palette and sheet inputs accept PNG, APNG, JPEG, GIF, WebP, AVIF, BMP, ICO and CUR. General animated images supply their first displayed frame. A normal npm install supplies the image decoders, and the browser and Node.js encode sprite videos in-process. [Open the prewired Slice 3D example](https://nanoodle.com/guide/examples/slice-3d).

† `decide` asks a NanoGPT decision model one typed question (`POST /api/v1/decisions`): pick the best of the wired `img1…` images, choose a label, score on a scale, or yes/no. Text-only decisions need nothing extra; wired images are shrunk to the model's limits with ffmpeg. A yes/no gate that answers no is not a failure: that node settles as `gated`, everything downstream is `skipped` unbilled, and the run succeeds (see [Gates](#gates-decide-said-no)).

‡ `model3d` turns an image and/or a prompt into a GLB (`POST /api/generate-video`, then `GET /api/video/status`). The output port is `model`. A blank model id uses `tripo3d/v2.5` (image only). Polling stops at 25 minutes.

§ `cleanvoice` strips noise and music from hosted audio or video (`POST /api/v1/audio/speech` with `elevenlabs/audio-isolation` or `veed/clean-audio`, then `GET /api/tts/status`). The source must be a public `http(s)` URL — `data:` and `blob:` are refused before any request. Priced from the source length (default model is $0.121/min).

† **Local media** can trim PCM WAV audio, resize PNG images and join matching MP4 files with `dedup: false` in JavaScript. Install `ffmpeg` and `ffprobe` on your `PATH` for other formats, mixed clips or seam trimming.

Try [joining two shots](https://github.com/nanoodlecom/awesome-noodles/blob/main/recipes/join-two-shots.md) without a key. Each numbered input adds a shot, even if you use the same file twice. The first shot sets the frame shape. Silent clips leave a gap in the audio. By default, Combine skips one frame at the start of each later clip. It assumes the two frames at the cut match. Set `dedup: false` for independent takes.

\* **inpaint:** the mask is composited onto black at the source image’s pixel
size before send (same as the browser app) — white = repaint, black = keep.
Brush-style white-on-transparent masks and plain B/W masks both work.

## Use it as an agent skill

An agent skill combines the saved graph with instructions for a coding
agent. [Build one with a free greeting](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/agent-skills.md)
or [read the poster skill](https://github.com/nanoodlecom/nanoodle-js/blob/main/examples/agent-skill/poster-generator/SKILL.md).
The poster workflow calls a text model and an image model. Running it can
spend credit. Listing the files and installing the skill do not run the models.

```bash
npx skills add nanoodlecom/nanoodle-js --list
npx skills add nanoodlecom/nanoodle-js --skill poster-generator
```

Choose one runtime per skills folder. Both packages use the same
`poster-generator` name. The JavaScript example uses `--out` and `--json`.
Open the path returned in `outputs.Poster`.

## API key and cost

Bring your own [nano-gpt.com](https://nano-gpt.com) API key (or OAuth access
token) with balance. **Every `run()` spends real money** — NanoGPT bills per
generation.

- `result.costUsd` — total of prices NanoGPT returned
- `result.costExact` — `false` if any call omitted a price (total is then a floor)
- `result.remainingBalance` — freshest balance the API reported
- `result.nodes[nodeId].runId` — provider job ID for async video, 3D, and audio
  jobs, or `null`. Available on failures too through `RunError.result`; an
  `onProgress` event `{ type: "node-run-id", nodeId, name, runId }` reports it
  immediately after submit, before polling.

`estimateGraphCost()` follows recognized per-model billing contracts in the
NanoGPT catalog. Explicit whole-second contracts round up and apply their
billable-duration bounds; P-Video Upscale also applies its documented frame cap
and output-FPS rate. Fractional and unspecified per-second contracts preserve
fractions. Flat, frame, and explicit billing-interval prices retain their own
units. Audio/video estimates remain forecasts: the provider verifies source
media duration, and actual generated duration and pricing can differ.
Input-video-second pricing (such as LTX 2.5 Reframe) uses the wired source
node's `fields.duration` as a seconds hint. With no positive source-duration hint,
it counts that node as `unpriced`; the returned USD is only a subtotal. The
estimator never downloads media to measure it.

Hosted media downloads (`MediaRef.bytes()` / `.save()` and media inputs) retry
connection or response-body interruptions up to three total GET attempts. Final
failures are `NanoodleError`s with signed URL queries omitted. HTTP rejections
and cancellation stop immediately. Generation requests are never retried by
this download policy.

`MediaRef.save("splat")` adds the detected media extension and returns the actual
saved path (for example, `splat.ply`). An explicit filename extension is preserved.
Generic binary downloads are sniffed before naming; unknown formats use `.bin`.

**0.x migration note:** previously, an extensionless string path passed to
`save()` was the literal output path. It now gets a detected extension; use the returned path
instead of assuming the argument names the saved file. Explicit extensions stay
unchanged. If you require an exact extensionless path in Node.js, write the bytes
yourself: `await writeFile(exactPath, await media.bytes())`, with `writeFile` from
`node:fs/promises`.

The Idol 3D node returns its Gaussian splat PLY, while mesh models retain their
GLB output. TRELLIS.2 estimates use the selected geometry resolution and texture
size, including the catalog's 4K-texture variant prices.

A price of `0` means known-included (subscription), not unknown. `inspect`
and loading/validating workflows never call the API. No telemetry, no
analytics; the API key is never logged.

## No account at all: pay per run in Nano (x402)

[NanoGPT's x402 option](https://nano-gpt.com/x402) lets you pay for a
supported request with Nano (XNO). The CLI's `--pay` option ignores the
configured NanoGPT key. The CLI displays the invoice and waits. You decide
whether to pay it from your wallet. Review the destination, amount and
expiry first. A workflow can ask for more than one payment.

**Try the command without spending.** Use the
[greeting file](https://nanoodle.com/guide/greeting.json) from the quickstart.
It has no model calls, so it prints `Hello, reader!` without an invoice.

```bash
npx nanoodle run greeting.json --input "n2.text=reader!" --pay
```

**Set up the library.** Run `npx nanoodle init` in an empty folder.
In Node.js, set `apiKey: null`. An omitted or `undefined` value
can pick up `NANOGPT_API_KEY` from the environment and charge that account.
The following snippet only reads the file and lists its output, `Image`.
If you later call `wf.run` on this graph, the callback displays the invoice
URI for manual payment. Keep wallet secrets out of the code and workflow.

```js
import { Workflow } from "nanoodle";

const wf = await Workflow.load("noodle-graph.json", {
  apiKey: null,
  payment: invoice => console.error(invoice.uri)
});
console.log(wf.outputs.map(output => output.key));
```

When a run stops, it waits for wallet callbacks it already entered while
cancelling the rest of the work. Give wallet operations their own timeout.
`result.payments` (including on `RunError.result`) records each attempted
payment's ID, status and completion URLs, callback outcome, last stage, and
whether a successful provider response redeemed it. A callback can return
after showing a QR code, or throw after submitting a transfer, so its outcome
alone cannot confirm payment. Check the original payment status before paying
again. The CLI includes these records in its JSON summary for paid runs.

See [the complete payment examples](https://github.com/nanoodlecom/nanoodle-js/tree/main/examples/x402) for the CLI,
an invoice display and a wallet callback that sends no funds.

### Accountless image, start to finish

**Paid run.** The starter calls a text model to write a prompt and an image
model to illustrate it. Inspect the inputs and current model choices first.
If you want to pay for those requests, run the second command and review
each invoice.

```bash
npx nanoodle inspect noodle-graph.json
npx nanoodle run noodle-graph.json --input Text="a cozy ramen shop on a rainy night" --pay --out ./noodle-out
```

Open the path printed for `Image`. The file extension depends on the
returned media. This saved example shows one result from an earlier run.

![An earlier accountless run of the starter graph produced a bowl of ramen](https://raw.githubusercontent.com/nanoodlecom/nanoodle-js/main/noodle-out/Image.jpg)

## Specs and testing

Run these commands in a source checkout.
The first runs the examples in the documentation. The second runs the full
suite. Tests for model requests use local responses and need no API key.

```bash
node --test tests/workflow-reference.test.mjs
npm test
```

**Optional paid check.** `node scripts/live-spot-check.mjs`
calls a live text model. Adding `--image` also pays for image generation.
Check the selected models and rates before using either option.

## Docs

- [Read a saved graph and look up its ports](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-format.md).
- [Change inputs and settings, then read the result](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-io.md).
- [Check local requirements, model requests and timeouts](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-engine.md).
- [Trace a sticker into SVG or extend a video twice](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/vector-and-video-workflows.md).
- [Trace a run through the JavaScript code](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/DESIGN.md).
- [Use the same greeting in Python](https://github.com/nanoodlecom/nanoodle-py#quickstart-library).

## GitHub source releases

Update the version in `package.json` in the release PR. When that version
change reaches `main`, the Node tests and npm packaging check qualify the
exact commit for a GitHub release tagged `v<version>`. npm publishes the
tested tarball through its own job. If that job fails, rerun it from the
version-changing workflow run to publish the same artifact.

## License

MIT — see [LICENSE](LICENSE). Not affiliated with NanoGPT. Build workflows at
[nanoodle.com](https://nanoodle.com).
