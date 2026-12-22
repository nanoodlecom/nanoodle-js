# How the workflow runner executes a graph

Start with the [local greeting](SPEC-format.md#a-complete-local-example).
It exercises loading, two inputs, one Join and a named output. If you
only want to change its text, use [the small script](SPEC-io.md).
For a model workflow, inspect the selected models and the inputs you
will send before you run it.

## Execution order

1. **Load.** The runner reads the nodes and links, applies legacy aliases
   and reports unknown operations or invalid wiring. Check the warnings.
   A file can open even when it cannot run.
2. **Plan.** The runner follows link dependencies. A cycle prevents a run.
   A ready step can start without waiting for unrelated steps. In the
   greeting, Join waits for both Text steps. At most `maxConcurrency` steps
   work at once, 32 by default. Waiting for another step does not count.
3. **Resolve inputs.** A link supplies a named port or overrides a field
   such as `prompt`. Two unconditional sources for the same input are an
   error. If a route or optional output determines which source is active,
   the runner checks the values that actually arrive.
   Any step that is certain to fail stops the run here, before a request is
   sent. See [checks before a run](#checks-before-a-run).
4. **Run.** An unavailable upstream result can block a dependent step.
   Independent steps may still finish. A model call that completes before
   a later error may already have cost credit. Check the recorded results
   before retrying the entire graph.
5. **Collect.** Final outputs come from steps with no outgoing links.
   Look at `result.nodes` for intermediate values and skipped routes.
   A closed Decide gate is a valid outcome. A failed final step can raise
   `RunError` with partial results.

### Checks before a run

These stop a run while it is still free. The error has a `code` and, when it
concerns one step, a `nodeId`.

| Problem | `code` |
| --- | --- |
| Unknown node type, or a cycle | `unknown-node-type`, `cycle` |
| Input or setting name not found, or it fits several | `unknown-input`, `unknown-setting`, `ambiguous-name` |
| A list or object where text belongs | `invalid-input` |
| A setting that is not a number, choice or yes/no value it accepts | `invalid-setting` |
| A model step with no model | `no-model` |
| Required text or media that is neither wired nor saved, a Choice or Decide without enough options, a Pick with fewer than two images | `missing-input` |
| A wired file the catalog says the model cannot take | `unsupported-model-input` |
| No API key and no payment callback | `no-key` |
| No ffmpeg or Chromium for a step that always needs it | `missing-tool` |

A step is not checked in advance when it has `onError: "skip"`, or when a gate
or branch before it may switch it off. A field supplied by a wire is checked
when its value arrives.

### Values in fields

Text fields hold text. A number or yes/no value becomes its JavaScript
spelling, so `0` is `"0"`. A list or object that arrives by wire becomes compact
JSON. Number fields accept JavaScript number syntax with spaces around it. A
blank or unusable saved number counts as unset. An unusable number from a
caller or a wire is an `invalid-setting` error.

### Local text and file inputs

- Text emits its saved or supplied `text`. Choice takes a selected line
  from `options`, falling back to the first non-empty option. An empty
  option list is an error.
- Join takes `a` before `b`, skips empty inputs and uses `sep` between
  the values. Omitting `sep` adds a space. An empty string joins the
  values directly. A newline in the separator produces multiple lines.
- Image, audio, video and 3D inputs pass a file to another step. A missing
  required file needs a value. Mark a genuinely optional input with
  `fields.optional`. Comments have no runtime output.

## Local media

Try [Join two shots](https://nanoodle.com/#library=join-two-shots) or
[inspect four frames](https://nanoodle.com/#library=inspect-four-frames)
before adding a model step. Install `ffmpeg` and `ffprobe` together on
your `PATH`. Check both commands with `-version`. For a recipe with
downloadable inputs, see the [local editing examples](https://nanoodle.com/examples/library/#topic-local-video-editing).

Node.js can resize supported PNGs and trim PCM WAV files directly.
With `dedup: false` it can copy matching MP4 tracks when no rotation
or format conversion is needed. Other formats and video edits use the
FFmpeg tools. The code is in [image-ops](../src/image-ops.mjs),
[audio-ops](../src/audio-ops.mjs) and [video-ops](../src/video-ops.mjs),
and [ffmpeg.mjs](../src/ffmpeg.mjs) runs the tools.

| Operation | How to check the result |
| --- | --- |
| `resize` | Try `fit` to keep the whole image, `fill` to cover a rectangle or `exact` to stretch it. Fit avoids enlarging a small source. |
| `vframes` | Ask for 1–48 JPEGs. Look for `frame1`, `frame2` and so on. A wire to a higher numbered frame raises the requested count within that limit. A short range can return fewer images. |
| `combine` | Wire at least two clips to `clip1`, `clip2` and so on. The legacy `vid1` family also works. Clips play in numeric order. Reusing a clip repeats it. Listen for audio in the last shot. |
| `soundtrack` | Supply `video` and `audio`. Enable `loop` to repeat a short track over the picture. |
| `trim` | Set `start` and `length` in seconds. A blank length defaults to 30 seconds. Check the first word and the end of the WAV. |
| `extractaudio` | Supply a video. A blank length keeps the remaining audio after `start`. |

Local steps follow a few shared rules:

- Before a run sends anything, it checks the programs that its steps
  always need. `extractaudio` and `soundtrack` need `ffmpeg`. `vframes`
  and a `decide` with wired images also need `ffprobe`. `combine` with
  `dedup` on, `depthshift` and Render 3D videos need an H.264 encoder.
- An encoder counts when it can encode a test picture. The order is
  libx264, OpenH264 without its fixed bit rate (`-rc_mode off`), OpenH264
  with a bit rate that suits the picture, then the platform's encoders.
- A resized or combined picture has at most 8192 pixels a side.
- JPEG and PNG camera orientation is applied, as in a browser.
- A file that cannot be read, a silent video and a start past the end give
  the code `media-failed`. A setting that cannot work gives
  `invalid-setting`.

For **Video → frames**, use `startSec` and `endSec` to restrict the
inclusive time range, measured from the first video frame. Set `dir` to
`start` or `end` to choose the direction. A positive integer `stride`
selects every Nth displayed frame. Leave it blank to use `gap`, the
minimum spacing in seconds. This distinction matters for variable frame
rates.

For **Combine videos**, the default `dedup: true` trims the first frame
of each later multi-frame shot at the join. Set it to `false` to keep
every frame. With mixed inputs, the first shot determines the frame shape.
A silent shot keeps its place on the timeline. Where matching MP4s are
copied, the sound of every clip starts with its own picture: whole sound
packets past the end of a picture are left out, and a gap stays silent.

### Local 3D and sprites

- In the [walking fox](https://nanoodle.com/guide/examples/slice-3d),
  Slice 3D produces a sheet, layout and preview. Pass the sheet to Sprite
  stack render. Use the `Walk` and `Run` clips to compare the twelve
  poses in each loop. The sprite encoder can make the video without a
  separate FFmpeg installation.
- Render 3D takes a 3D file directly. Try a still before a long turntable.
  The headless renderer needs a local Chromium executable. Set
  `NANOODLE_CHROME` if detection fails. A video also needs FFmpeg.
  [Check the setup for your runner](https://nanoodle.com/guide/run-headless#what-runs-where).
  A `model3d` step that generates a new model is a separate billed operation.

### Other local image tools

The JavaScript runner also has two local operations for use in scripts.
`composite` combines at least two images with a layout, gap and background.
`depthshift` uses an image and depth map to make a short loop. Check
[the editor operations](https://nanoodle.com/guide/graph-format#node-types)
when sharing a file with someone using another runner.

## Model requests

The table lists paths relative to the configured NanoGPT base URL
(`https://nano-gpt.com` by default). Keep credentials in the runner's
environment or client configuration. A step can use an upstream selection
instead of its saved model ID. Check the effective request, including any
catalog-dependent input roles, before running a graph from someone else.

| Steps | Method and path |
| --- | --- |
| `llm`, `vision` | POST `/api/v1/chat/completions` |
| `decide` | POST `/api/v1/decisions` |
| `image`, `edit`, `inpaint` | POST `/v1/images/generations` |
| `tvideo`, `ivideo`, `vedit`, `lipsync`, `model3d` | POST `/api/generate-video`, then GET `/api/video/status` using the request ID |
| `music`, `tts`, `remix`, `cleanvoice` | POST `/api/v1/audio/speech`, then GET `/api/tts/status` for queued jobs |
| `transcribe` | POST `/api/v1/audio/transcriptions` with multipart form data |

The client supplies `Authorization: Bearer …` and `x-api-key` for normal
key-authenticated NanoGPT requests. JSON payloads use `application/json`.
Multipart uploads need the boundary generated by the HTTP library.
An inline `data:` URL includes base64 overhead. The 4.4 MiB inline guard
counts the encoded value. It is not a limit on a local-only video edit.

### Text, vision and decisions

Chat sends a model and a list of messages. The default temperature is
`0.8`. For `google/gemini-4-carbon` the runner omits temperature and
reasoning effort. [See the request test](../tests/carbon-temperature.test.mjs).
The system message is optional. The user message contains the prompt.
For multimodal input it can contain text, `image_url` items ordered by
image number and an `input_audio` item. That item's `data` is the base64
payload without the data URL prefix, paired with its format. A wire to
`llm.video` needs the browser player or editor.

| Workflow setting | Chat request |
| --- | --- |
| `maxTokens` | `max_tokens` when set; a cap that is blank, zero, or not text or a number sends none |
| `format` of `JSON` | `response_format.type` is `json_object` |
| `reasoningEffort` | `reasoning_effort` when explicitly selected and supported |

When you supply a catalog, the runner can skip unsupported image, audio
or JSON options. [Check what reaches the model](../tests/catalog-gates.test.mjs).

Read `choices[0].message.content`. Text parts of an array are joined.
Missing or null content fails the step. An empty string can be returned
as an empty answer. Check for text before passing it to the next step.
[See the response tests](../tests/responses.test.mjs).
Vision sends an image and a question.
When `q` is omitted, the default is “Describe this image.”

Decide can choose an image or label, score a candidate or answer Yes/No.
A No on a gate marks the step `gated` and skips its downstream path.
Branching uses `decide-branch` in the file. A valid answer activates
exactly one route. An invalid answer cannot select either route.

### Images, edits and masks

The image request contains `model`, `size`, `n` and `response_format`
(`b64_json`). A `size` that is blank, zero, or not text or a number sends `1024x1024`. The Image step's `variations` controls `n`. The runner
can supply `prompt`, a numeric `seed` and model-specific options.
Some upscalers accept a source image without an instruction. For a
complete conversion that needs only a source image, see
[trace a drawing into an SVG](vector-and-video-workflows.md).

- Edit reads `image`, `image2` and later references in order. A single
  input uses a string for `imageDataUrl`. Multiple inputs use an array.
  Respect the model's role order. For a person and garment pair, the
  person comes first.
- Inpaint needs a source and a mask. White marks the area to repaint.
  The runner prepares the mask against black at the source dimensions
  before sending `maskDataUrl`.
- Inspect the entries in `data`. They may include `b64_json` data or
  URLs. The main image appears on `image`. Use `images` for the set and
  check `layers` when the model returns separate layers. Verify the
  actual file format when a provider rejects an input image.

### Video and 3D models

Supply a current video catalog when the graph relies on model-specific
roles or parameter names. For example, a model can name its aspect
setting `orientation` or its duration setting `seconds`. A catalog can
also distinguish an audio-driven preset avatar from a model that needs
a portrait. [See the catalog example](../README.md).

A duration, aspect or resolution that is blank, `false` or zero (`0`,
`"0"`), or that is not text or a number (a list such as `[0]`, an object,
`true`), is not set. The runner sends the catalog default for a duration or
aspect, or leaves it out.

| Workflow input | Request behavior |
| --- | --- |
| Text→Video references | `ref1` and later images are ordered. The model can specify the array name and limit. |
| Initial and final images | `imageDataUrl` carries the source. An accepted `endframe` supplies `last_image`. |
| A clip to edit | A hosted file uses `videoUrl`. An inline clip uses `videoDataUrl`. |
| A timed still | `keyframe` supplies a keyframe image with `keyframeTime` in seconds. Check that time against the source clip. |
| A replacement background | Use the model's background input. A character reference or a keyframe has a different purpose. |
| Avatar voice | A hosted file uses `audioUrl`. An inline file uses `audioDataUrl`. Check the model's portrait requirement. |
| A mesh to process | A compatible `model3d` step sends the input model as `model_url`. A generator may instead accept a photo, prompt or both. |

Follow a submitted job using the ID from the response. On completion,
check that the desired asset is present. An image preview of a 3D job
cannot replace the mesh. Additional files may appear on `assets` or
individual ports such as `depth`, `normals` and `points`. Video jobs
can also supply a matte or a cutout.

### Songs, speech and transcripts

Start with [Give a song a different arrangement](https://nanoodle.com/#field=remix-song).
Keep the original source while you change the style. For
[Change a song's style](https://nanoodle.com/#library=cover-version),
trace the wire from the generated song to the cover. That workflow
also transcribes both takes and compares the words.

- Music and Speech take the text in `prompt`. The request usually
  carries it as `input`. Some song models, including `minimax/music-3`,
  expect `prompt`. Music can include lyrics, a duration, a seed,
  `instrumental` or a negative prompt. A duration of zero, or one that is not text or a number, is not sent. Speech can include a voice,
  speed and instructions.
- Remix needs an audio input and a direction. For `minimax/music-cover`,
  a hosted source uses `audio_url`. A saved `audio_url` in `extraJson`
  takes precedence. Clear it if you want to follow the wire. A local
  clip uses `audio` when there is no saved override. Check a model's
  source requirements before using a local file.
- Advanced audio settings in `extraJson` must be a JSON object, as text or
  already parsed. Music and
  Remix remove song-count overrides because each step keeps one track.
  Every other key goes out as written and replaces the step's own
  setting of the same name, `model` and `duration` included, with
  three exceptions. Remix sends the wired source as `audio` in place
  of an `extraJson` one, and on `minimax/music-cover` with an
  `audio_url` (see above) no `audio` goes out. A model that expects
  `prompt` gets no `input`, and an `extraJson` `prompt` wins over the
  step's text. The Yue2 style models get neither `input` nor `prompt`,
  and an `extraJson` `style` wins over the step's text.
- Clean voice needs a **hosted** audio or video file that the provider
  can fetch. An inline upload cannot serve as that public link.
- A response can contain audio bytes, a URL or a queued job ID. For
  a queued track, follow the status request until the service supplies
  the audio or reports an error.
- Transcribe sends a multipart `file` and `model`, plus an optional
  `language`. Keep audio below the runner's 3.5 MiB file limit.
  Trim long clips locally or extract the relevant part of a video first.

### Custom endpoints

A Custom endpoint sends a POST to the graph's URL. Review the URL and
any field or wire that can change the target. The NanoGPT key is not used
for this request. The endpoint has its own optional `auth` field.
A relative link in its answer is joined to the endpoint's address. Links it
returns are never opened with the NanoGPT key, also when another step uses
them. Its cost is not part of the run's cost.
The selected mode controls the request and result. See
[the local endpoint guide](https://nanoodle.com/guide/custom-endpoint) before
connecting a workflow to your own service.

## Costs and errors

Check `result.costUsd` with `result.costExact`. An explicit zero is a
known cost. `costExact` is `false` when a request that can bill was sent and no
price came back for it. A failure before anything was sent leaves it `true`.
Even a response with unusable content can carry a charge.

`result.errors` follows graph order, whichever step failed first. Each entry has
`nodeId`, `name`, `message` and a `code` when the cause is known. A step stopped by
an earlier failure has `upstream-failed`. A step whose every input was skipped has
`inputs-skipped`. `result.nodes[id].skipReason` is `gated`, `branch` or `error`.

When reading a model response, the runner checks these sources in order.

1. A positive numeric `cost`. Decide can provide this through `usage.cost`.
2. The first available `costUsd`, `cost` or `amount` in `x_nanogpt_pricing`.
3. `metadata.cost`.
4. A numeric `cost`, including zero.
5. The `x-cost`, `x-nano-cost` or `x-nanogpt-pricing` response header. The last
   holds the same object as `x_nanogpt_pricing`, as JSON text.

Only a finite figure of zero or more counts as a cost. A negative, NaN,
infinite or blank figure, or text that is not a plain decimal number
(`0x10`, `12abc`), is treated as missing, so the next source is read. That
includes the headers: a bad `x-cost` falls through to `x-nano-cost`. If none
is usable, the step's price is unknown and `costExact` is `false`. A
negative figure is never subtracted from the total.

The up-front estimate (`estimateGraphCost`) prices the request the run
sends where it can read it; where it cannot, the item is a guess.
`modelOpts` and `extraJson` keys go out as written, and the estimate
reads only some of them, under the names its price rules read. Without
`strict`, a key it does not read leaves the catalog's price standing.
With `{ strict: true }`, a step of any node type whose `modelOpts` or
`extraJson` is not empty is a guess and is left unpriced, whatever the
keys. A field is empty when it is absent, `null`, `false`, `""`, an
object with no key or a list with no item; `extraJson` text is also
empty when it is blank or `{}`. A Video
Edit or Avatar step that sends no length is priced at the catalog's
default length, although the provider may bill the input's length. The
[README](../README.md) lists what the estimate reads.

An error answer can cost money too. A price in its headers is counted. Without
one, a 401, 402, 403 or 404 costs nothing, because the provider refuses those
before it works, and any other status leaves `costExact` `false`.

For the remaining balance, `x-remaining-balance` takes precedence over
`remainingBalance` in the JSON. A balance and the cost of a single step
answer different questions.

On an authentication or balance error, inspect the response before
retrying. When a job reaches a deadline, it may still be running at the
provider. Check the job ID and any recorded charges before submitting
another request.

`result.warnings` lists what a run left out to go on, as
`{ code, message, nodeId }`. `input-dropped` is a wired picture that the model
does not take, or one over its limit. A picture wired to an LLM or Vision step,
or sound wired to an LLM step, is refused before anything is paid when the
catalog says that the model cannot see or hear.

### Codes of a failed request

| Code | Meaning |
| --- | --- |
| `auth`, `funds`, `blocked`, `http` | The provider answered with an error status. `status` holds it. |
| `network` | No answer, or one that broke off. |
| `redirect` | The request was sent on to another host and not followed. |
| `timeout` | A limit ended the wait. What was sent may have been billed. |
| `poll-timeout` | Too many status checks in a row failed or named no known status. |
| `job-failed` | The provider says that the job failed, and why. |
| `empty-result` | An answer without a usable result. It may have been billed. |
| `download` | A finished result, or a file to send, could not be fetched. The message names the job. |
| `body-too-large` | The request is over about 4 MB and was not sent. |
| `invalid-setting`, `unsupported-model-input` | Refused before anything was sent. |

## Requests

A request that can bill is sent once. It is never repeated, whatever goes
wrong. Status checks, finished results and hosted files to send are asked for
again after a 408, 409, 425, 429 or 5xx answer or a lost connection: files up
to three times, status checks until 60 in a row have failed
(`maxPollFailures`).

The API key stays on the host it was meant for. A redirect within that host is
followed, one to another host is an error. A finished result on the provider's
own host is fetched with the key. If it leads to a file host, that link is the
output, and nothing is sent there.

## Deadlines

`wf.run(inputs, { timeoutMs, signal })` accepts a run timeout in
milliseconds and an abort signal. `0` or no value means no limit. The error's
`code` is `timeout`, or `aborted` unless the signal's reason has its own code. A node can also have `fields.timeoutMs`.
By default, the client polls video every five seconds with no overall
video limit, audio every three seconds for up to five minutes, and
3D jobs for up to 25 minutes. A request that can bill may take 30 minutes to
answer (`timeouts.submit` in milliseconds, 0 for no limit), and so may a custom
endpoint. Node's own limit of five minutes does not apply, unless you pass your
own `fetch`. Configure the applicable client timeouts
for your environment. A run timeout can end the wait sooner.

## Implementation and tests

- [Loading and checks](../src/workflow.mjs), [step requirements](../src/requirements.mjs), [execution](../src/engine.mjs) and [branch tests](../tests/decider-branches.test.mjs)
- [Request assembly](../src/nodes.mjs), [client and polling](../src/client.mjs), [redirects, limits and retries](../src/http.mjs), [what single models need](../src/model-rules.mjs) and [request tests](../tests/payloads.test.mjs), [transport tests](../tests/transport.test.mjs)
- [Video and 3D assets](../tests/assets-surfacing.test.mjs), [sprite playback](../tests/sprite-video.test.mjs) and [local media tests](../tests/local-media.test.mjs)
