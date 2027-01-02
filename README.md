# nanoodle (JavaScript)

**Run visual AI workflows from Node.js.** Draw a workflow in the
[nanoodle](https://nanoodle.com) editor, save it as `noodle-graph.json`, and run
the same file here, from code or from the command line. Models run at
[NanoGPT](https://nano-gpt.com) with your own key. Many steps are local and free.

The same file runs unchanged with
**[Python](https://github.com/nanoodlecom/nanoodle-py)** and
**[Rust](https://github.com/nanoodlecom/nanoodle-rs)**.

## Which repo do I want?

| I want to… | Go to |
|---|---|
| Design workflows in the browser | [nanoodle.com](https://nanoodle.com) |
| Run them from Node.js or the command line | **this package** |
| Run them from Python | [nanoodle-py](https://github.com/nanoodlecom/nanoodle-py) |
| Run them from Rust, or as one binary | [nanoodle-rs](https://github.com/nanoodlecom/nanoodle-rs) |
| Serve them as MCP tools | [nanoodle-mcp](https://github.com/nanoodlecom/nanoodle-mcp) |
| Run them in GitHub Actions | [run-noodle-action](https://github.com/nanoodlecom/run-noodle-action) |
| Teach an agent to *build* workflows | [nanoodle-skill](https://github.com/nanoodlecom/nanoodle-skill) |
| Use ready-made agent skills | [noodle-skills](https://github.com/nanoodlecom/noodle-skills) |
| Browse ready-made workflows | [awesome-noodles](https://github.com/nanoodlecom/awesome-noodles) |

## At a glance

![Pipeline: nanoodle editor → noodle-graph.json → JS executor → NanoGPT API](docs/diagram-pipeline.jpg)

![Execution: Workflow.load → wf.run → topological order / concurrent lanes → result](docs/diagram-execution.jpg)

| | |
|---|---|
| **Package** | `nanoodle` on npm, with library, command line and TypeScript types |
| **Runtime** | Node.js 22.23.5+, 24.22.3+ or 26.13.1+ |
| **Dependencies** | `sharp` and `@jsquash/avif`, for pictures. Some local steps need FFmpeg or Chromium. |
| **Siblings** | [Python](https://github.com/nanoodlecom/nanoodle-py) and [Rust](https://github.com/nanoodlecom/nanoodle-rs): same files, same behaviour, [few differences](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-report.md#known-differences) |
| **Editor** | [nanoodle.com](https://nanoodle.com) |

To change language, change the command. The rest stays the same:

```sh
npx nanoodle run greeting.json --input "n2.text=reader!" --json
nanoodle-py  run greeting.json --input "n2.text=reader!" --json
nanoodle-rs  run greeting.json --input "n2.text=reader!" --json
```

## Install

```bash
npm install nanoodle
npx nanoodle --help
```

`npx nanoodle --version` shows which version you have, and the
[changelog](CHANGELOG.md) says what each one added. For work that is not on npm
yet, install the current source:

```bash
npm install github:nanoodlecom/nanoodle-js
```

## Quickstart (library)

[Download greeting.json](https://nanoodle.com/guide/greeting.json) into your project.
It joins two texts to `Hello, world!`. This program changes the second text and
prints `Hello, reader!`. It uses no key and no model.

```js
import { Workflow } from "nanoodle";

const wf = await Workflow.load("greeting.json");
const result = await wf.run({ "n2.text": "reader!" });
console.log(result.get("Greeting"));
```

For a workflow with models, use **Save** in the editor or
[pick an example](https://nanoodle.com/guide/examples/). Look at its inputs and
models before you run it: models are paid from your NanoGPT balance.

## Quickstart (CLI)

Try the local example first. It is free.

```bash
npx nanoodle inspect greeting.json
npx nanoodle run greeting.json --input "n2.text=reader!"
```

`inspect` lists the inputs, outputs, settings and steps, and never costs anything.
`run` prints a JSON report on stdout.

To make a picture, write the starter workflow into an empty folder. It turns an idea
into a prompt, and the prompt into a picture. These two commands are free.

```bash
npx nanoodle init
npx nanoodle inspect noodle-graph.json
```

Set `NANOGPT_API_KEY` in your environment before the next command. **It pays for one
language-model call and one 2K image.** Running it again costs money again.

```bash
npx nanoodle run noodle-graph.json --input "Text=A ramen shop on a rainy night, warm inside and blue outside" --out ./renders
```

| Flag | Meaning |
|---|---|
| `--input KEY=VALUE` | Set an input. `KEY=@FILE` reads a file. |
| `--set KEY=VALUE` | Change a setting, such as `n3.model=flux-pro`. |
| `--out DIR` | Where files go. Default `./noodle-out`. Nothing is ever overwritten. |
| `--save-step ID` | Also keep the results of a step in the middle. |
| `--json` | No progress lines, just the report. |
| `--env-file FILE` | Read `NANOGPT_API_KEY` from a `.env` file. Use `npx nanoodle -- run graph.json --env-file .env` so only Nanoodle reads the file. |
| `--timeout-ms N` | Stop after this time. |
| `--catalog FILE` | A saved list of models, for better checks and for settings that only some models take. |

Exit codes: `0` success, `1` failed, `2` typed wrong, `130` stopped with Ctrl-C. After
Ctrl-C the report still has every finished output and the ids of accepted jobs, which
go on at NanoGPT and are billed.
[All flags, the report and every error code](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-report.md).

### Keep a step that another step uses

`inspect` shows the id of each step. Here `n2` supplies the second word.

```bash
npx nanoodle run greeting.json --input "n2.text=reader!" --save-step n2 --out ./review
```

`stepFiles.n2.text` in the report is the path of a file with just `reader!`. Repeat
the flag to keep more steps.

### Check the spacing between pictures

This free example takes four stills from a video. It needs FFmpeg. Save
[inspect-four-frames.json](https://nanoodle.com/examples/library/inspect-four-frames.json)
and [1-pixverse-multi-clip.mp4](https://nanoodle.com/examples/practice/1-pixverse-multi-clip.mp4)
in one folder.

```bash
npx nanoodle run inspect-four-frames.json --input take.video=@1-pixverse-multi-clip.mp4 --out ./stills
```

You get four JPEGs, 2.5 seconds apart, because `frames.gap` is 2.5. For four pictures
in a row, add `--set frames.stride=1`.

### Use the selected video settings

Each video model has its own names for length, resolution and frame rate. A run that has
to know them asks NanoGPT for its public list first, which is free. To see before the run
what is sent, or to ask for nothing, save [the list](https://nano-gpt.com/api/v1/video-models)
as `video-models.json` and pass it along. Inspecting is free, running is not.

```sh
npx nanoodle inspect film.json --catalog video-models.json
npx nanoodle run film.json --catalog video-models.json --out ./film
```

In code, pass `catalog: { video: list.data }` to `Workflow.load`. Lists for chat, image,
audio, 3D and decision models [work too](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-engine.md#catalogs).
Most settings of pictures and sound, such as `aspect` and the language of speech, need the
image and the audio list in the same way.

For a Speech step named `Narrator`, use `--set Narrator.response_format=mp3` to request MP3
when the model supports it. The audio list also gives the model's speed range and any limit
on voice instructions.

With the list, a model that cannot work with what you wired is also refused before anything
is paid: one that takes no reference, fewer pictures, or only a public link, or one that
[needs a sound or a picture](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-engine.md#what-a-model-needs)
which the step has no input for.

A wire that brings a text, from a `text`, `split` or `llm` step for example, can set a
length, a shape, a voice or an option of the model, such as `duration`, `size` or
`modelOpts.quality`, and turn a switch such as `instrumental`. The text is
[read as a person would](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-engine.md#text-wires-into-settings):
`about 8 seconds` is 8. A run without the list gets it from NanoGPT first, which is free.

### Load an editor link

Choose **Share workflow** in the editor and copy the link. Quote it, because of the `#`.

```bash
npx nanoodle inspect "https://nanoodle.com/#g=..."
```

Full `#g=`, `#j=` and `#a=` links are read on your computer. Short links need a request.
For `#example=`, `#library=` and `#field=`, open the link in the editor and save the file.

A server that reads links from strangers should refuse short links, because looking one
up sends a request to the address in the link, and should refuse damaged ones:

```js
import { decodeShareUrl } from "nanoodle";

await decodeShareUrl(link, { followShortLinks: false, salvage: false });
```

## Inputs, outputs, settings

After loading, `wf.inputs`, `wf.outputs` and `wf.settings` list what you can set and get.

```js
wf.inputs    // [{ key: "Text", nodeId: "n1", field: "text", kind: "textarea", optional: false, def: "..." }]
wf.outputs   // [{ key: "Image", nodeId: "n3", type: "image", ports: [{ name: "image", type: "image" }] }]
wf.settings  // [{ key: "n3.model", kind: "model", def: "nano-banana-2-fast" }, ...]
```

An input is named by the step's own name (`Text`) or by `nodeId.field` (`n2.system`). A
workflow with exactly one required input also takes a bare value: `wf.run("hello")`.
[All rules](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-io.md).

### Media inputs

```js
import { mediaFromFile } from "nanoodle";

await wf.run({ Image: await mediaFromFile("photo.jpg") });     // local file
await wf.run({ Document: await mediaFromFile("report.pdf") }); // also .txt, .md and .csv
await wf.run({ Image: "https://example.com/photo.jpg" });      // link
await wf.run({ Image: bytesUint8Array });                      // bytes
```

A saved graph can hold such a link in the `url` of an image, audio or video input. There it has
to start with `https://`, and it must not lead to your own computer or network.

Files travel inside the request, so they are limited to about 4.4 MB (3.5 MB for
Transcribe). Larger pictures are compressed, and made smaller only when that is not enough.
`result.warnings` then has both sizes. Other files are refused before paying. A Trim video step
makes a video small enough.
A public `https` link to a recording goes to Transcribe as a link, so it can be longer.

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

- What is certain to fail is refused with a `NanoodleError` before anything is sent.
- When an output fails, `run()` rejects with a `RunError`. `error.result` has what did
  finish and what it cost.
- `error.code` is [a stable word](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-report.md#error-codes),
  such as `missing-input`, `no-model` or `timeout`.
- Steps that do not depend on each other run at the same time, at most 32.

[All options and the result](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/DESIGN.md#use-it-in-a-program).

### Gates and routes (Decide)

A `decide` step asks a model a question. With **gate** on, a no stops everything after
it. That is a result and not an error: `run()` resolves, the skipped steps cost nothing,
and `result.gated` says why. With **branch** on, its `yes` and `no` ports lead to
different steps, and only one side runs.
[Details](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-engine.md#gates-and-routes).

In [this example](https://github.com/nanoodlecom/nanoodle-js/blob/main/tests/fixtures/decider-branches.json)
two decisions choose one of three writers.

### Per-node timeout, skip on failure, locked nodes

Three keys in the `fields` of any step, saved with the file:

- `timeoutMs`: a time limit for this step alone.
- `onError: "skip"`: when it fails, the run goes on without it. The failure stays in `errors`.
- `locked: true`: its inputs and settings cannot be changed from outside.

### Prompt length caps

Some models refuse long prompts. A prompt over the limit is cut at the end of a sentence
or word, and `result.promptTrims` lists each cut. The library also exports the parts:
`promptCap`, `fitPromptText`, `isPromptTooLong`, `promptCapFromError` and `PROMPT_CAPS`.

## Supported nodes

| runs | node types |
|---|---|
| local | text, upload (image/audio/video), mupload (3D asset), dupload (PDF or text file), choice, join, split, compare, comment |
| local 3D rendering and game assets | slice-3d, sprite-stack-render, render3d, lipsync3d, spellforge, livingworlds, collisionnet, effectsnet, steeringnet, voicenet |
| local media† | localskeleton, moveset, resize, vframes, combine, soundtrack, trim, trimvideo, overlayvideo, extractaudio, mixaudio |
| NanoGPT | llm (incl. picture, sound, video and document input), image, edit, inpaint* (all three also make several pictures at once), vision, decide‖, tvideo and ivideo (also from a list of shots), model3d‡, vedit (also new lips for a clip and films from a 3D layout), lipsync, music (also from a picture or a video by public link), remix, tts (also in the voice of a recording), transcribe, cleanvoice§, splitsong§, videosound§, game¶, draw2d¶, build3d¶, trainnet¶, circuit¤, case¤, program¤, animated¶, skeleton, facerig¶, artdirector (one design edit), motiondirector (edits the plan for an animation or transition) |
| custom URL | endpoint (POST to a URL in the graph; no NanoGPT key) |

**composite** (several pictures into one), **mask** (black and white, for inpaint), **qr** (a QR
code, also on a picture), **depthshift** (a picture with a depth map into a moving video),
**lettering** (words cut from cloth or any picture), **vlettering** (words that move, alone
or over a clip), **particles** (a loop of moving lights), **animate2d** (a picture or a sprite
sheet that moves along a path), **transitionimage** (sparks or ink between images) and
**transitionvideo** (a crossfade or wipe between clips) are local too. They need no key.

**compare** answers yes or no without a model: is the number in a text high enough, or is a
word in it. Wire its `yes` or `no` into `runIf`, a port of almost every step, and that step
[only runs](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-engine.md#run-only-if)
for that answer.

[Every step with its ports, fields and needs](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-format.md#node-types-and-ports).

- † **Local media:** PNG resizing, trimming of PCM WAV and joining of matching MP4 files
  with `dedup: false` work without FFmpeg. Everything else needs `ffmpeg` and `ffprobe` on your `PATH`.
  An SVG needs Chromium.
- \* **inpaint:** white in the mask is painted, black is kept, whatever the model expects. A cutout, a picture without its background, is painted over in its shape.
- ‖ **decide:** picks a picture, chooses a label, scores, or answers yes or no.
- ‡ **model3d:** turns pictures or a prompt into a 3D file, or works on a file you have.
  The output port is `model`, and models that also give depth, masks, points or a report
  have [ports for those](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-engine.md#what-a-3d-job-returns).
- § **cleanvoice**, **splitsong** (a song into voice, drums, bass and more) and **videosound** (a clip
  gets the sounds you describe) need a public `http(s)` link to the sound or video.
- **localskeleton** fits a static standing humanoid GLB in the browser. A bundled model writes
  a Patchling edit from the measurements and short notes such as `lower wrists 2 points` or
  `wrists=41`. Check the joint sheet before animating. For a chat or vision model, choose
  **skeleton** instead. Each run of **skeleton** uses one model request. **moveset** runs
  locally on its saved rig. Pick a pack or list clips such as `Idle, Walk, Jump, Punch, Flinch`.
  Connect the resulting GLB to Game. All three steps use Chromium. See the [catalog](docs/SPEC-engine.md#skeleton-and-moveset).
- ¶ **game, draw2d, build3d, trainnet:** a chat model writes a browser game, a drawing, a 3D model or the examples for a network as code.
  The step runs it in Chromium and lets the model improve it. See below.
- ¤ **circuit** and **case** design a small circuit board and the printed case around it. They need
  the circuit kit, a program of its own. **program** writes the program for the board and needs no kit.
  See [below](#design-a-circuit-board-and-its-case).
- ¶ **animated** adds a motion clip to a GLB. A chat model edits keyframes with Patchling.
  Chromium previews and checks the result locally.

Try [joining two shots](https://github.com/nanoodlecom/awesome-noodles/blob/main/recipes/join-two-shots.md) without a key.

### Long recordings and texts

`transcribe` and `tts` can split long recordings and texts into up to 40 paid requests and
return one result. For recordings in formats other than WAV, splitting requires `ffmpeg`.
The number of Speech requests depends on the [model's limit and the split points](docs/SPEC-engine.md#a-long-text-to-speak).
Qwen Audio 4 TTS counts Han characters twice. Kotoba TTS measures the text in UTF-8 bytes.

When a part fails or you stop the run, nothing that you paid for is lost: run the same command again,
with the same `--out`. It sends only what is missing. The parts wait in `unfinished-parts` in that folder.
In code, the next `wf.run` of the same workflow does that. To keep parts for another process, pass
`parts: new PartsFolder("./parts")` to `Workflow.load`.

### Build a game

The `game` step asks a chat model for a whole browser game. Then it plays the game in
Chromium, shows the model what went wrong, and applies the repairs. It stops when every
check holds. One check is a win that the step repeats from its keys on a fresh page.

```sh
nanoodle run game.json --input "Game idea=A frog crosses a pond at night" --out ./frog
```

`frog/Game.html` is the finished game. It is one file that plays in any browser. Beside it
are pictures of the start, the whole map and every character with its animations. The
report is in `extraOutputs`, and says on its first line whether the game is finished.

To change a game, wire it into another `game` step, or give a saved one to the same step. The
prompt then says what to change:

```sh
nanoodle run game.json --input "Game to change=@./frog/Game.html" \
  --input "Game idea=Add a second pond with ice" --out ./frog2
```

Few models can do this. Those that did it in our test are in `GAME_BUILDERS` in
[`src/model-rules.mjs`](src/model-rules.mjs). A game costs about 0.10 to 2 USD.

Wire the `sheet` output of Draw 2D into a Game picture input to use its animations.
The game can draw any clip by name. It keeps the sheet inside the playable file.
The model gets the clip names, frame counts and timing, plus a preview when it can
see pictures. If a smaller preview is unavailable, it gets the whole prepared picture.
Later repairs use the playtest and the file descriptions.

Inside the game, `window.art` holds the files and `window.artInfo` describes them.
For example, `artInfo.model.min` and `artInfo.model.max` give the resting 3D bounds.
Time a move with `artInfo.model.clips` or follow an audio player's `currentTime`
through the markers in `artInfo.audio.cues`. When available, `onsets` and `activity`
estimate when sounds start and stop. These measurements are local and optional.
See [asset references](docs/DESIGN.md#asset-references) for the fields and fallbacks.

Wire 3D models (GLB files) into `mesh`, `mesh2` and so on for a 3D game. It uses their
animations. Wire videos into `vid1`, `vid2` and so on: behind the title, as a cutscene, or on a
screen in the game's world. That needs `ffmpeg`.

### Connect a Game network

Each Network step makes a small JSON recipe on your device. The editor shows
one violet **Network** input on Game and adds a slot as you connect each kind.
Connect any combination, up to one of each. Each `network` output maps to the
Game input shown below in saved workflows.

| Step | Game input | Options | Use it for |
| --- | --- | --- | --- |
| Collision Network (`collisionnet`) | `collision` | rubber, stone, gel | Circle and box contacts, bounce, friction and squash |
| Effects Network (`effectsnet`) | `effects` | sparks, dust, bloom | A directional impact or a radial pickup burst |
| Steering Network (`steeringnet`) | `steering` | seek, orbit, evade | An opponent, a companion or a fleeing animal |
| Voice Network (`voicenet`) | `voice` | speaker, delivery, pace, pronunciations and optional cast | Local English dialogue and narration |

For the first three networks, the first style is the default. Choose a strength from 0 to 100
and a seed from 0 to 9999. The Network steps are free. Game still calls the
selected chat model to build or edit a game. It tries the resulting page in
Chromium and reports any wired method the plays missed. The downloaded HTML
contains the selected ParticleGAN generators and runs offline.

To try the runtime in a browser project without building a game, use the same
recipes with `gameKit`. The resulting methods also live on `window.kitNetwork`
inside Game. Positions are in game units and time is in seconds.

```js
import { gameNetwork, gameKit } from "nanoodle/browser";

const kit = gameKit({
  collision: gameNetwork("collisionnet", { style: "rubber", seed: 18 }).network,
  effects: gameNetwork("effectsnet", { style: "sparks" }).network,
  voice: gameNetwork("voicenet", { speaker: "warm" }).network,
});
const narrator = kit.voice();
document.addEventListener("pointerdown", () => narrator.say("Ready to play?"), { once: true });
const ball = { x: 30, y: 50, r: 10, vx: 150, vy: 0 };
const bumper = { x: 59, y: 50, r: 20, mass: 0 };
const hit = kit.collision(ball, bumper);
if (hit) Object.assign(ball, hit.a);
const burst = hit?.impulse > 0 ? kit.effects(hit) : [];
```

To save a game you wrote, import `gamePage` from `nanoodle/browser` and call
`gamePage(html, { networks: recipes })`. Pass trusted, self-contained HTML and the
same recipe strings you would pass to `gameKit`. Save the returned string as an
HTML file. Your scripts can call the selected methods on `window.kitNetwork` offline.

See [Game networks](docs/SPEC-engine.md#game-networks) for the inputs, effects
and movement controls.

### Train a network for a game

`trainnet` trains a small neural network for one thing that your game needs: waves, flames,
dungeon floors, creatures, a height map. In the game it makes new ones while you play.

```sh
nanoodle run ocean.json --input "What should it learn?=The sea from above, from calm to a storm" --out ./ocean
```

A chat model writes a program that makes examples, and the step checks and improves it. Then the
network learns from 512 of them on your computer, which takes one to three minutes and costs
nothing. The `network` output goes into `trained` on a Game step, which tells its model how to use
it. `preview` is a small page that runs the network, `guide` explains it, and `report` says how
close it came to real examples. To change it, wire `network` into another Train Network step.

It draws 32 × 32 pixels, as a still or as a clip of 8 frames, which the game scales up smoothly.
Large, soft shapes come out best. See
[A network trained for a game](docs/SPEC-engine.md#a-network-trained-for-a-game).

### Draw a sprite sheet or build a 3D model

`draw2d` and `build3d` ask a chat model for code instead of pixels. The step runs the code
in Chromium, shows the model its own work, and applies its improvements:

```sh
nanoodle run knight.json --input "3D model=A stout knight. Clips: idle, walk, attack" --out ./knight
```

- `draw2d` gives a picture with a see-through background, a sprite sheet with every clip,
  and `layout`, which says where each frame is.
- `build3d` gives a GLB file with named parts and animations, and pictures of its poses.
- To change a result, wire it into another step of the same kind. `build3d` also takes any
  other GLB file, also one with a skeleton, and adds parts and animations to it.

With `google/gemini-4-helium`, one drawing or model cost 0.05 to 0.12 USD in our tests.

### Design a circuit board and its case

`circuit` turns a description, with sketches if you have any, into a board: schematic, layout,
parts with prices, and the files a factory asks for. `case` designs printed parts around it.
A chat model writes both as code, and the circuit kit checks them: parts exist and are in stock,
every wire is routed, voltages fit, nothing in the case collides. `program` writes the program for
the module on the board and reads it against the wires: the right pins for the right things, every
wired pin read or set, every button held by its pull-up.

Take [candle-light.json](https://github.com/nanoodlecom/nanoodle-js/blob/main/examples/candle-light.json)
and your own sketch and words:

```sh
git clone --depth 1 --filter=blob:none --sparse https://github.com/nanoodlecom/nanoodle
git -C nanoodle sparse-checkout set vendor/circuit-kit   # the kit, and nothing else of the website
npm install --prefix nanoodle/vendor/circuit-kit   # the two packages that it needs
export NANOODLE_CIRCUIT_KIT=$PWD/nanoodle/vendor/circuit-kit
nanoodle run candle-light.json --input "Sketch=@sketch.jpg" --out ./candle --save-step circuit --save-step program
```

- Read the first line of each report. Only `finished` means that every check passed and that the
  model found everything you asked for. `NOT AS ASKED` names what is missing.
  `NOT COMPARED` and `NOT FULLY CHECKED` ask you to look yourself, for example because a repair
  took lights away, or because no picture shows a point that you asked for.
- Below it stands the list of what you asked for. Go through it yourself before you order.
- With a failed check you still see the result, marked, but get no files to order or print from.
- The checks are computed. Nobody has built the thing yet, so look it over before you order.
- Nobody has run the program either, and its report says so. Try it on the board before you close
  the case. The numbers to change, such as how hard you have to blow, stand at its top.
- Nothing is ordered for you. The files are `gerbers.zip`, `bom.csv` and `cpl.csv`, and an STL
  file for each printed part.

### Make a game asset locally

Save this as `gate.json` and run `nanoodle run gate.json --out art --save-step gate`. Spell Forge makes a transparent sprite sheet with a 2-second loop. Chromium does the rendering. Spell Forge and Living Worlds run without a key.

```json
{"v":1,"nodes":[{"id":"gate","type":"spellforge","fields":{
  "spell":"portal","blendWith":"lightning","blend":20,"seed":17,
  "intensity":82,"color":"#2ee6d6","duration":2,"frames":24
}}],"links":[]}
```

- Feed `sheet` and `layout` into Animate 2D. A Game step reads the animation from the sheet itself.
- For an animated character, use Build 3D with a description and an optional reference picture. Each build uses a paid model call.
- Living Worlds makes an island with a GLB and a height and collision map. Wire the portal's `image` to the island's `image` input to match its colors.
- To change settings in words, connect Art Director's `plan` to the matching asset's `plan`. One edit uses a paid chat. Patchling applies the change to a JSON plan locally. The model receives the brief and controls. The palette stays on the local maker.

See [the controls and outputs](docs/SPEC-engine.md#game-assets) and the [recorded Google Helium examples](https://github.com/nanoodlecom/nanoodle/tree/main/examples/atelier). Files ending in `-local.json` reproduce the settings with zero model requests.

### Give a character a voice

1. **Voice.** Connect `voicenet.network` to `game.voice`. This is enough for a narrator, even in a 2D game. Select `speaker` (`bright`, `warm`, `clear` or `deep`), `delivery` (`natural`, `upbeat` or `gentle`) and an integer `pace` from 75 to 125 percent. The defaults are Bright, Natural and 100%.
2. **Optional face.** Connect a fitted GLB to `lipsync3d.mesh`. Set `fields.mode` to `"game"` and connect `lipsync3d.model` to `game.mesh`. For an unfitted face with named parts or shape keys, run `facerig` first, inspect the pose sheet and save the GLB. Fitting uses one chat edit. A vision model sees four small views.
3. **When to speak.** In the Game prompt, try “Each time I catch a star, say how many stars are left. Show captions and offer a mute button.” Use `game.audio` for other sounds.

Voice Network runs locally and gives the player settings for a built-in ParticleGAN voice. The finished game synthesizes short English lines on the device. No recording, network call or system speech service is needed during play. Lip Sync 3D runs locally in Chromium. Generating the game can cost money.

With Voice Network connected, game code creates `const host = kitNetwork.voice()` once and calls `host.say("Score " + score)` after player input. For a speaking face, create `const pip = kitNetwork.voice(hero)`, draw the actor with `{ model: hero, speech: pip }` each frame and use `pip.text` for captions. Each Game needs its own Voice Network connection, including edits. Disconnect it to leave speech out of the next build.

For **several characters**, set `cast` in the same Voice Network. Use one assignment per line.

```text
Pip = bright
Sol = warm
Lux = clear
Moss = deep
```

Ask Game to use the names, for example “Pip asks which door to open. Sol replies with the number on the key.” The saved graph keeps these assignments. Each name has its own captions, timing and mouth shapes. Repeating `kitNetwork.voice("Pip")` in the same game returns the same speaker. Bind a fitted model on the first call with `kitNetwork.voice("Pip", hero)`. Names ignore case. `kitNetwork.voice.names` lists the available IDs.

```js
const pip = kitNetwork.voice("Pip")
const sol = kitNetwork.voice("Sol")
pip.say("Which door?", { delivery: "upbeat" })
sol.prepare("The third door.")
// On a later game event
sol.say("The third door.")
pip.stop() // Sol keeps speaking
```

For a **recording**, keep the default mode and wire a recording or `tts.audio` to `lipsync3d.audio`. Use 0.05 to 60 seconds of speech up to 12 MiB. Optionally supply the exact English words in `dialogue` or edit `cues`. Connect both `model` and `audio` to Game. Set `speech: voice.currentTime` to follow pauses and seeks. See [Face Rig and Lip Sync 3D](docs/SPEC-engine.md#face-rig-and-lip-sync-3d).

### Animate a 3D model

Wire the `model` output of a 3D input, `build3d` or another `animated` step to `mesh`.
Describe a movement in `prompt`, for example “Lean forward, lift one foot, and settle back
on both feet.” Optional pose references go to `image`, `image2` and so on with a vision model.

```json
{"id":"bow","type":"animated","fields":{"model":"google/gemini-4-helium","prompt":"Bow slowly and hold the bow","clip":"Bow","duration":1.5,"loop":false}}
```

- `loop` defaults to `true`. A cycle returns to its starting pose. With `false` the preview
  plays once and holds the last pose. Other GLB viewers may set their own playback mode.
- `duration` is 0.25–30 seconds (default 2). `clip` defaults to `Motion`. A number is added
  if the name is already taken.
- The step moves existing joints and parts. It can move a solid mesh as a whole.
  It needs a self-contained GLB. It does not add a skeleton.
- One chat request makes the edit. `rounds` sets a limit of 0–6 additional paid attempts
  if a check fails (default 2). Set it to 0 for a single request.

The `model` output is the original GLB with the new clip first. The step also gives a
preview `image`, a `sheet` of poses and a text `report`. Wire `model` to `render3d` in video
mode, set `turntable` to 0 and match the clip length to film it from a fixed camera.

### Render a 3D model locally

`render3d` turns a GLB, or a glTF in one file, into a picture or a turning video.
[Try it with the fox](https://nanoodle.com/guide/run-headless#render-3d), which is free.
Install Chromium, or set `NANOODLE_CHROME` to the path of Chrome or Chromium. For a
video, install FFmpeg too.

### Draw words and textures locally

`qr` makes a code out of a link or a text. With `"look": "plain"` it is black and white and
needs no other program, except FFmpeg to lay it on a picture that is not a PNG. The other looks,
such as `snow` and `marble`, need Chromium and about half a minute. So does a code that has a color
or texture of its own, or one behind it (`codeColor`, `backTexture`), or a picture wired to
`material` or `background`.

`lettering` sews words onto cloth. Wire a picture to `material` or `background` to make the
letters or the ground from it. `"backing": "transparent"` gives the words alone, as a PNG, and
`"shape": "background"` a picture in the shape of the wired background. `x` and `y` put the middle of
the words somewhere else, in percent of the picture: `"x": 30, "y": 80` is left of the middle and low.
An image input can hold a recipe of the editor's Texture maker in place of a file, and draws it when
it runs. Both are free and need Chromium, like `render3d`.
Save this as `sign.json`:

```json
{
  "nodes": [{ "id": "sign", "type": "lettering", "fields": { "text": "Corner Café" } }],
  "links": []
}
```

```sh
npx nanoodle run sign.json --input Words="Open late" --set sign.finish=thread --out ./sign
```

`vlettering` makes a film in which the words arrive, move and leave: titles over a clip that you wire
to `video`, a lyric video for a song wired to `audio`, or a film of the words alone. It needs FFmpeg too.
Change `lettering` to `vlettering` in `sign.json` and try

```sh
npx nanoodle run sign.json --set sign.finish=neon --set sign.duration=3 --out ./sign
```

Glowing letters take their time to draw: this film about a minute. An empty line starts a new page,
and `[0:12]` before a line shows it at that moment. `x` and `y` work here too. [All settings](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-engine.md#video-lettering).

### Move a picture

`animate2d` moves a cutout along a path and gives a silent film without a model. Save this as `swim.json`:

```json
{
  "nodes": [
    { "id": "pic", "type": "upload", "name": "Cutout", "fields": {} },
    { "id": "film", "type": "animate2d", "fields": { "path": "figure8", "backdrop": "sea" } }
  ],
  "links": [{ "id": "1", "from": { "node": "pic", "port": "image" }, "to": { "node": "film", "port": "image" } }]
}
```

```sh
npx nanoodle run swim.json --input Cutout=@fish.png --set film.duration=3 --out ./swim
```

It needs Chromium and FFmpeg. Try `--set film.size=65 --set film.travel=12.5` to enlarge
the cutout and shorten its path. A partial plan such as `{"size":65}` replaces only the settings
it names. The step still uses its own `path` and `travel`. An `llm` can write the path. Wire its text to `plan`. `draw2d` can draw the
character: wire its `sheet` to `image` and its `layout` to `layout`. `particles` makes the lights alone,
such as `"effect": "aurora"`, and `animate2d` puts them behind the picture.
[All settings and the plan](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-engine.md#particle-backdrops-and-animate-2d).

### Make a transition

Save this as `bloom.json`. A butterfly breaks into sparks that spell **BLOOM**.

```json
{
  "nodes": [
    { "id": "film", "type": "transitionimage", "fields": { "effect": "particlemorph", "playback": "once", "duration": 3 } }
  ],
  "links": []
}
```

```sh
npx nanoodle run bloom.json --out ./bloom
```

**Transition image** (`transitionimage`) makes a silent MP4 locally with Chromium and FFmpeg.
Set `effect` to `particlemorph` (default) or `inktransition`. Try the same graph with
`--set film.effect=inktransition`.
Wire pictures to `image` and `image2` for the start and end, or leave either open to try the
built-in artwork. In Particle morph an end picture replaces the `word`. With an end picture,
set `morphFit` to `auto` to center the visible subject in each picture. Older workflows keep their
transparent margins with the default `original` setting. In Ink transition try
`"direction": "center"` to spread the ink from the middle. Set `playback` to `loop` for a return trip.

You can also give either effect a partial JSON `plan`, such as `{"hold":15}` to pause at each end
for 15 percent of each pass. To ask a model for a plan, set `motiondirector.target` to the selected
effect (`particlemorph` or `inktransition`) and wire its `text` to `plan`.
Omitting `target` selects Animate 2D. A blank or invalid target stops the estimate and run before any paid request.
The director makes one paid chat request. It edits the motion settings with Patchling and
leaves the artwork on the local step.
[Transition settings](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-engine.md#particle-morph-and-ink-transition)

Old `particlemorph` and `inktransition` steps still run. They load as `transitionimage` with
the matching `effect` and keep their original output names.

**Transition video** (`transitionvideo`) joins clips on `video` and `video2`. Set `effect` to
`crossfade` (default), `wipeleft`, `wiperight`, `wipeup` or `wipedown`. The sound fades over the
same overlap. Set `duration` to 0.1 through 10 seconds (default 1). Short clips reduce the
overlap automatically. Two 3-second clips with a 1-second overlap make a 5-second MP4.
This step runs locally with FFmpeg. Use `combine` for straight cuts.
and [plan formats](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-motion-diff.md#transition-plans).

### Make a sprite animation

Save this [workflow](https://nanoodle.com/examples/gallery/slice-3d/graph.json)
as `fox-walk.json` next to [Fox.glb](https://nanoodle.com/examples/gallery/slice-3d/Fox.glb).
It runs without a key.

```sh
npx nanoodle run fox-walk.json --input fox.model=@Fox.glb --out ./walk --json
```

Open `walk/Sprite_stack_render_video.mp4` to see the fox walk. `Sprite_stack_render.png`
is the first pose. In the report, the video is `extraOutputs.render.video`. For another
movement, add `--set slice.clip=Run`.

| Slice setting | Effect |
| --- | --- |
| `frames: 1` (default) | One pose. Set `clip` to a name to use the first pose of that clip. |
| `frames: 2` to `64` | One full cycle of the clip named in `clip`, or of the first clip. |
| `preset: "character"` | 80 layers of 128 × 128 pixels with the original colors and an outline. Other fields override it. |

Wire `slice-3d.sheet` to `sprite-stack-render.sheet`. The slicer reads GLB, glTF in one
file, and uncompressed Gaussian PLY.
[All settings](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-engine.md#local-media).

## Run a workflow in a browser

Import `Workflow` from `nanoodle/browser` in a web page and pass the saved graph to
`Workflow.fromJSON(graph)`. Call `await workflow.run()` as in the library quickstart.
Keep the package’s renderer assets next to their modules when bundling.

The page can draw pictures with canvas, decode sound with Web Audio and run
Game, Draw 2D, Build 3D, Animated, Skeleton, Local Skeleton and Moveset in sandboxed frames.
Rendering 3D scenes needs WebGL 2. Skeleton asks a chat model for a fit. Local Skeleton and
Moveset run without an API key, including in the browser package.
For a Build 3D input, ask for a standing humanoid with feet apart, hands clear
of the waist, no base and `clips: {}`. Connect its model to Local Skeleton and
send the rig to Moveset. Connect the animated GLB to Game.
For a mixed set, use `All, Walk@3, Kick@7` in Moveset's Clips field. Walk uses
take 3, Kick uses take 7 and the rest use the card's take (1 to 8). Game can still
ask for `Walk` and `Kick`. Use `All` with take 0 to export all 192 performances.
Use a secure context and a browser with WebCodecs support for your video.
For browser editing, prefer H.264 video with AAC audio in an MP4 file.
Combine and Soundtrack can fall back to MediaRecorder for other playable clips.
In browsers without a recorder, use short H.264 MP4 clips.
Files returned by local rendering are data URLs. Remote files need to allow the
page to read them. A key embedded in a public page is visible to visitors.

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

Models need a key from [nano-gpt.com](https://nano-gpt.com) with balance. **Every run
with model steps spends money.** Loading, inspecting and local steps are free. Nothing
is collected about you, and the key goes only to the provider.

- `result.costUsd` is what NanoGPT said the run cost.
- `result.costExact` is `false` when a price is missing, so that the total is a minimum.
- `result.remainingBalance` is the last balance it reported.
- `result.nodes[id].runId` is the job id of a video, 3D or audio step, also after a failure.

`estimateGraphCost(graph, catalogs)` forecasts the cost from saved model lists, without
sending anything. [How it works and what it leaves open](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/ESTIMATE.md).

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

`result.payments` lists every payment that was asked for, also when the run failed. A
callback can fail after the money was sent, so check the payment's status there before
you pay again. Give wallet calls their own time limit: a stopped run waits for them.

See [the complete payment examples](https://github.com/nanoodlecom/nanoodle-js/tree/main/examples/x402).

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

What all three executors must do is written down, and a shared set of cases checks it.

| Document | What is in it |
|---|---|
| [SPEC-format](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-format.md) | The file, all steps and their ports, share links |
| [SPEC-io](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-io.md) | Names and values of inputs, settings and outputs |
| [SPEC-engine](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-engine.md) | Order, failures, cost, requests, local media |
| [SPEC-report](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/SPEC-report.md) | Command line, report, error codes, differences between the languages |
| [report.schema.json](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/report.schema.json) | The report as a JSON Schema |
| [Conformance kit](https://github.com/nanoodlecom/nanoodle-js/blob/main/conformance/README.md) | The shared cases |

In a checkout, `npm ci` and `npm test` run everything against a local mock. No key is
needed. `scripts/live-spot-check.mjs` is the one script that spends money.

## Docs

- [AGENTS.md](https://github.com/nanoodlecom/nanoodle-js/blob/main/AGENTS.md): change this package, for people and coding agents
- [DESIGN.md](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/DESIGN.md): library options, how a run works inside, how to add a step type
- [ESTIMATE.md](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/ESTIMATE.md): price forecasts
- [Agent skills](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/agent-skills.md)
- [Trace a sticker into SVG or extend a video twice](https://github.com/nanoodlecom/nanoodle-js/blob/main/docs/vector-and-video-workflows.md)

These files are also in the npm package, under `node_modules/nanoodle/`.

## GitHub source releases

A new version in `package.json` on `main` is tested, published to npm and tagged
`v<version>` by CI. [How to release](https://github.com/nanoodlecom/nanoodle-js/blob/main/PUBLISHING.md).

## License

MIT, see [LICENSE](LICENSE). Not affiliated with NanoGPT.
