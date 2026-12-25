# How a run works

The JavaScript, Python and Rust executors run a workflow in the same way: the same requests, step statuses, outputs, cost and error codes. This page says what that way is. The [conformance kit](../conformance/README.md) checks it with about 1,600 cases. The [known differences](SPEC-report.md#known-differences) are listed in one place.

Three rules come before all others:

1. **Money.** A run that is sure to fail sends nothing. A request that can bill is sent once. A result, a price or a job id that was paid for is never dropped.
2. **Keys.** Your provider key goes to the provider address you set, and nowhere else.
3. **Honest totals.** When a price is unknown, the report says so.

## Order

1. **Load.** Read the file or link, apply [older spellings](SPEC-format.md#older-files), collect warnings.
2. **Check.** Look for everything that is sure to fail. See [checks](#checks-before-a-run).
3. **Run.** A step starts when all its wires have settled. It does not wait for unrelated steps.
4. **Collect.** Steps without an outgoing wire are the outputs.
5. **Save.** The command line writes files and prints the report.

At most 32 steps work at the same time (`--max-concurrency`). A step that waits for another one does not count. A step that waits for a job at the provider does.

Lists in the report follow the graph, not the clock. The order is topological: a step comes after the steps it depends on. Ties go breadth first, then by position in the file.

## Checks before a run

These stop the run with exit code 1, no request and a cost of 0. When one step is to blame, the error has its id.

| Problem | Code |
| --- | --- |
| A load problem such as an unknown type, a loop or a bad wire | [the load codes](SPEC-format.md#what-the-loader-refuses) |
| A name that fits no input or setting, or several | `unknown-input`, `unknown-setting`, `ambiguous-name` |
| An input or setting that a wire supplies, or that belongs to a locked step | `wired`, `locked` |
| A list or object where text belongs, or something that is not a file | `invalid-input` |
| A setting that cannot be read or is out of range, `extraJson` that is not a JSON object, a LoRA link or CivitAI id that cannot work | `invalid-setting` |
| A time limit that is not a number of milliseconds from 0 to 2147483647 | `invalid-timeout` |
| A model step without a model | `no-model` |
| Required text or media that is neither wired, saved nor supplied | `missing-input` |
| A Choice without options, a pick with fewer than two pictures, fewer than two labels or levels | `missing-input` |
| A picture or sound wired to a model that the [catalog](#catalogs) says cannot take it | `unsupported-model-input` |
| No API key, and a step calls the provider | `no-key` |
| A program that a step always needs is not installed | `missing-tool` |
| `--out` cannot be written | `output-save-failed` |

Not checked in advance, because the step may never run or the value is not known yet:

- a step with `onError: "skip"`
- a step behind a gate or on a route
- a field that a wire supplies

Such a step is checked when its turn comes. A missing key is an exception: it always stops the run.

## Step statuses

| Status | Meaning |
| --- | --- |
| `done` | It worked. |
| `error` | It failed, or a step it depends on failed. |
| `gated` | A Decide gate that answered no. It ran and may have cost money. |
| `skipped` | It did not run, or it failed with `onError: "skip"`. `skipReason` says why: `gated`, `branch` or `error`. A comment is always `skipped`, without a reason. |

### Failures

- A failed step also fails the steps that depend on it, with the code `upstream-failed`. They send nothing.
- Other lanes go on. A step that is already running is not stopped, so its result and price are kept.
- The run fails when an output failed. A failure that no output depends on is only listed in `errors`.
- The code of the run is the code of the first step that broke, not `upstream-failed`.

With `onError: "skip"` on a step:

- Its failure is listed in `errors`, but its status is `skipped`. Its price and job id are kept.
- Its wires deliver nothing. Steps after it use their other inputs or their saved values.
- A step whose every wire comes from such failures fails with `inputs-skipped`.
- A run in which every output was lost this way fails. The run then has the code of the original failure.
- It does not hide a time limit of the whole run, or Ctrl-C.
- It does nothing on a Decide with `branch`, because both routes would be lost.

Any other value of `onError` means nothing.

### Gates and routes

A `decide` step in yes/no mode can control what follows.

| Switch | Answer yes (0.5 or more) | Answer no |
| --- | --- | --- |
| `gate: true` | Steps after it run. | The step is `gated`. Everything after it is `skipped` and costs nothing. |
| `branch: true` | Steps wired to `yes` run. | Steps wired to `no` run. |

- A closed gate is a result, not a failure. The run succeeds. The output it held back is `null`.
- On a route, the chosen port passes on the text that was judged, or the answer when there was none. Steps on the other route are `skipped` with the reason `branch`.
- A step after both routes runs with the one that was taken.
- With `branch`, an answer that is not a probability between 0 and 1 fails the step with `decide-branch`. Neither route opens.
- Only `true` and `"true"` switch `gate` on. `yes` and `no` ports need `branch: true`.
- When both a real failure and a closed gate reach a step, it is an `error`.

## Time limits

| Limit | Default | Set with | Code |
| --- | --- | --- | --- |
| Whole run, with the download of results | none | `--timeout-ms` | `timeout` |
| One step | none | the field `timeoutMs` | `timeout` |
| Answer to one request that can bill, and to a custom endpoint | 30 minutes | `--submit-timeout-ms` | `timeout` |
| Waiting for an audio job | 5 minutes | library option | `timeout` |
| Waiting for a 3D job | 25 minutes | library option | `timeout` |
| Waiting for a transcription job | 30 minutes | library option | `timeout` |
| Waiting for a video job | see [known differences](SPEC-report.md#known-differences) | library option | `timeout` |

`0` means no limit. The nearest limit counts. A step's own clock starts when the step gets its turn.

A limit ends the waiting, not the work at the provider. What was sent may still be billed. Its job id stays in the report as `runId`.

The limit for one request covers the whole answer, from connecting to its last byte. A step that has ended, for whatever reason, sends nothing more. It does not follow a redirect that arrives later either.

A finished result or a hosted file that sends no data for five minutes is given up with `download`. As long as data arrives, a download may take any time.

### Stopping a run

Ctrl-C, SIGTERM, SIGHUP and SIGQUIT stop the run in the same way, where the system has them. A SIGHUP that was ignored when the program started, as with `nohup`, stays ignored.

- Finished outputs are saved, the report is printed and the exit code is 130.
- Hosted results that are not here yet get five more seconds. What is still missing then is an `output-save-failed` error with its `url`.
- A second signal quits at once. It prints no report, or a complete one: never one that leaves out a finished output, a price or a job id that was known.

A closed or full stdout or stderr does not stop a run. It goes on and saves its files.

## Cost

`costUsd` is the sum of the prices that the provider reported, in US dollars. `costExact` is `false` when a request that can bill was sent and no price came back for it. The total is then a minimum.

| What happened | `costExact` |
| --- | --- |
| No request was sent | stays `true` |
| Every request came back with a price. Zero is a price. | stays `true` |
| An answer without a price | `false` |
| The connection broke after sending, or the time ran out | `false` |
| No byte of the request left: the host name does not exist, the connection, TLS or a proxy failed, the port is not allowed, or the run was stopped while it was connecting | stays `true` |
| Status 401, 402, 403 or 404 without a price | stays `true`. The provider refuses these before any work. |
| The same status, or a failed connection, after a redirect | `false`. The first address may have taken the request. |
| Any other error status without a price | `false` |
| An error status with a price | the price is counted |
| A price in the headers of an answer whose body never ends | the price is counted |
| A price on a redirect, and none on the final answer | the price of the redirect is counted |
| A deposit was sent (x402) and no price came back | `false` |
| Status 402, and no wallet was asked to pay | stays `true` |
| A custom endpoint, whatever happened | stays `true`. The numbers are about NanoGPT only. |

The price of an answer is the first of these that is a finite number of zero or more:

1. `usage.cost`, for `decide` only
2. `cost` in the body, when it is above zero
3. `costUsd`, `cost` or `amount` in the object `x_nanogpt_pricing`
4. `metadata.cost`
5. `cost` in the body, when it is zero
6. the headers `x-cost`, `x-nano-cost`, and `x-nanogpt-pricing` (an object as JSON text)

`remainingBalance` is the last balance that the provider reported. A price or balance that is not a finite number counts as missing.

## Requests

All paths are relative to the base URL, `https://nano-gpt.com` by default.

| Steps | Request |
| --- | --- |
| `llm`, `vision` | `POST /api/v1/chat/completions` |
| `decide` | `POST /api/v1/decisions` |
| `image`, `edit`, `inpaint` | `POST /v1/images/generations` |
| `tvideo`, `ivideo`, `vedit`, `lipsync`, `model3d` | `POST /api/generate-video`, then `GET /api/video/status` |
| `music`, `remix`, `tts`, `cleanvoice` | `POST /api/v1/audio/speech`, then `GET /api/tts/status` when the answer is a job |
| `transcribe` | `POST /api/v1/audio/transcriptions`, then `POST /api/transcribe/status` when the answer is a job |

Each carries `Authorization: Bearer KEY`, `x-api-key: KEY` and a `User-Agent` such as `nanoodle-js/0.17.2`, `nanoodle-py/0.10.1` or `nanoodle-rs/0.4.1`. The download of a finished result carries `Authorization` without `x-api-key`.

Spaces and line breaks around the key and the base URL are removed. A key with a control character or a character outside ASCII is refused with `auth`, and a base URL that is not `http` or `https` with `invalid-setting`. Both happen before the run, and the value is not printed. Half of a surrogate pair in a text goes out as an escape such as `\ud83d`.

### Sent once

A request that can bill is never sent again, whatever goes wrong. There are two exceptions. A [link to a sound](#a-sound-to-transcribe) that the provider cannot open is uploaded once. And when a `lipsync` request is rejected because its audio is too long, and the answer names the longest length, the audio is cut and the request is sent once more. The warning `audio-trimmed` says how much was used. That needs all of these:

- The answer was 400, 413, 415 or 422 without a redirect before it.
- The answer names no job, and no price above zero in its headers or its body. A refusal with a price was billed.
- Nothing was paid for it with x402.
- The answer speaks of the duration of the audio and gives a number, as in "audio duration may be up to 30 seconds". An answer that only calls something too large is final, because it does not say what would fit.

The audio is cut to its first part, 0.1 seconds shorter than the length in the answer, but at least 1 second and at most 60. It goes out as a mono WAV at 24 kHz. So after "up to 30 seconds" 29.9 are sent, and after "up to 120 seconds" 60, because 60 seconds in that form already fill most of a request. The picture goes out as before. Only when it does not fit beside the cut audio is the original made smaller for it, [as below](#size). If that is not enough, nothing is sent again and the answer of the provider is the error. A second rejection is final.

These cost nothing and are repeated after status 408, 409, 425, 429 or 5xx or a lost connection:

- a finished result and a hosted file to send: up to three tries
- a status check: until 60 in a row have failed, and for a transcription until its time limit

### Jobs

Video, 3D and some audio answers name a job. The executor reports its id at once and asks for its status every 5 seconds, or every 3 for audio (`--poll-interval-ms`).

- A check that fails, breaks off, is not JSON or is redirected to another origin counts as failed. A good one sets the count back to zero.
- After 60 failed checks in a row, or 60 in a row with a status word that nobody knows, the step fails with `poll-timeout`. The message names the job. The job may still finish.
- A check answered with another 4xx status, such as 401 or 404, ends the step at once.
- A failed job has the code `job-failed` and the provider's reason. A finished job without a usable link has `empty-result`; a 3D job only when it returned [no file and no report](#what-a-3d-job-returns). Price and job id are kept in both cases.

A transcription differs from the others:

- An answer with a `run_id` or `runId`, and without a `transcription` or `text`, is a job.
- A check is a `POST` with `runId` and, when the first answer has them, `cost`, `paymentSource`, `isApiRequest`, `fileName`, `fileSize`, `chargedDuration` and `diarize`. When it has no `diarize`, the one of the request is used.
- When an answer to a check has a number of seconds in `Retry-After`, or else in `X-Poll-After`, the next check waits that long, but at least 3 seconds (or `--poll-interval-ms`) and at most 60.
- Only the time limit of 30 minutes gives up. Checks that fail or name an unknown status are repeated until then. Another 4xx status still ends the step at once.
- The status is read at the top level and under `data`. It is finished when either says so.
- The price is the one in the first answer. When that has none, it is the one in the last. It is never both.

### What a 3D job returns

The reply is `data.output` of the last status answer, else `output`. A 3D job succeeds when the reply has a mesh, a picture, another file that is no video or sound, or a report. A print check, for example, returns only a report.

- **The mesh.** When `kind` is `3d` or `format` is `glb`: the first of `model_url`, `model.url`, `video.url` and `videoUrls[0]`. For `speridlabs/idol` it is `model_mesh.url`. A link to a picture, `.json` or `.txt` file there is not a mesh, and neither is any link of a model whose catalog entry lists `output_modalities` without `3d`. It counts as a file with the label `result`.
- **The files.** `model3d_assets` and `processing_assets`, each with `label` (else `filename`), `url` and `contentType`. When there is no mesh and neither list has a link, every link in the reply is a file, with the name of its field as label and spaces for `_`. A link starts with `https://`, `http://`, `/api/` or `/v1/`.
- **The kind of a file.** `image`, `video`, `audio`, `model3d`, `text` (JSON, `text/…`, `.json` and `.txt`) or `file`, by `contentType`, else by the ending of the link.
- **A file whose link does not tell.** Many links have no ending, the provider's own among them. A file of the kind `file` is opened before the outputs are filled, whatever kind of link it has, and [tells its kind itself](#a-file-that-has-to-be-opened).

The files go to the outputs in this order, each file to one output:

| Output | File |
| --- | --- |
| `model` | the mesh |
| `depth`, `normals`, `mask` | the first picture with `depth`, `normal` or `mask` in its label |
| one of those | the first other picture without `thumb` or `preview` in its label, when `output_modalities` has `image` and the entry's `description` names exactly one of depth, normals and mask (or validity) |
| `points` | the first 3D file with `point` in its label, or a `.ply` |
| `model2`, `model3` … | the other 3D files. Without a mesh the first of them is `model`. |
| `text` | the report, or else a `text` file: its content, not its link. A model that returns a mesh gives a file as `text` only when `output_modalities` has `json`. |
| `assets` | the list of all files as JSON |

The report is what else the reply says. It is read when `output_modalities` has `json`, or without a catalog entry when there is no file at all. The fields `kind`, `format`, `model`, `model_url`, `model_mesh`, `video`, `videoUrls` and the two lists are left out, and so are empty ones and those with a link. A single field is given by itself: a text as it is, anything else as JSON. Several fields are one JSON object. JSON is indented by two spaces.

The first of these outputs that is there is the result of the step. When there is none but `assets`, the step is done with the warning `output-missing`.

A step that is wired to an output that the job did not fill is not run, because it would be paid for without that input. It fails with `missing-input`, or with `download` and the link when the file was there but could not be downloaded. Another wire to the same port that brings something will do.

### A file that has to be opened

A content link is fetched with the key, and only once: the file that came is also the one that goes to the output. Any other link is opened without the key, and is itself what goes to the output. Its first 1024 bytes are enough. The first of these that says something decides:

1. The media type of the answer, when it is a picture, a video, a sound or a 3D file (`model/…`, or `gltf` in it).
2. The first bytes: PNG, JPEG, GIF, WebP, WAV, MP3, Ogg, FLAC, MP4, WebM, GLB, PLY, and the [other 3D files](#files-in-3d). JSON is a glTF when one of its keys is `asset`, `accessors`, `buffers`, `bufferViews`, `meshes`, `nodes`, `scene`, `scenes` or `extensionsUsed`.
3. Text, when the type is JSON or `text/…`, or when the file has no zero byte.
4. The label, with `_` read as a space. The first line with one of its words decides. Upper and lower case are the same.
   - picture: `png`, `jpg`, `jpeg`, `webp`
   - 3D file: `glb`, `gltf`, `fbx`, `obj`, `stl`, `ply`, `usdz`, `3mf`
   - text: `json`, `txt`
   - picture: `depth`, `normal`, `normals`, `mask`, `map`, `image`, `picture`, `preview`, `thumbnail`
   - 3D file: `mesh`, `model`, `point`, `points`, `splat`
   - text: `report`
5. Without a mesh, the first file that is left is the 3D file.

- A web page is no file. JSON is one only when `output_modalities` has `json` or there is no catalog entry: otherwise it is what a server says when it has no file.
- A file that cannot be read goes by steps 4 and 5, so that the output it was for is known to be [lost](#results-that-are-lost).
- The mesh itself is not opened. When its content link answers with the file, and that is a picture, it counts as a file with the label `result`. A file in the lists with the link of the mesh is that mesh.
- When only videos and sounds are left, the step fails with `empty-result`.

### Results that are lost

A result can be paid for and finished, and its link can still lead nowhere. What could be fetched is kept.

- The main result decides. Without it the step fails with `download`. The message names the job, or the id of the file. A 3D job without a mesh has no main result: it fails when there is no report and none of its files could be fetched.
- A file beside it, or one of several pictures, is left out with a `download` warning for each. The step is done. That goes for a 3D file with no output of its own too. A next step that waits for an output that was not filled then fails with `download` and that link.
- When the chosen picture is lost, the first that arrived takes its place. `layers` keeps only the notes of the pictures in `images`, in the same order.
- The whole link is in `url` of the error or warning. It may be signed, so no message has its query, and nothing of it goes to stderr.

### Payments without an account (x402)

- The provider answers 402 with an invoice, the wallet is asked once, and the executor asks the invoice's `completeUrl` for the result. An invoice whose `completeUrl` is not a usable http(s) address is refused before the wallet is asked.
- That question is repeated after 402, 408, 409, 425, 429, 5xx and a lost connection, until the invoice ends.
- Its answer can be the result, and then the request is not sent again. A job is a result too, whether its id is `runId` or `run_id`: it was paid for, and only its status is asked for. An answer that only confirms the payment has neither, and then the request is sent once more with `x-x402-payment-id`.
- Any other error status after the deposit is final, and so is one that is still there at the end. The code is `x402`, the message names the payment, and the request is never sent again.
- When the invoice ends and the deposit was never seen, the code is `x402-expired`.

### Redirects and keys

- A redirect within the provider's origin (scheme, host and port) is followed with the key. After a 307 or 308 the request keeps its method and body. After a 301, 302 or 303 it becomes a GET. Browsers do not say where a redirect leads, so there it is an error.
- A redirect to another origin, also from http to https, is an error with the code `redirect`. Neither the key nor the request goes there.
- A finished result at one of the provider's content paths is fetched with the key: `/api/generate-video/content`, `/api/images/content`, `/v1/audio/content` and `/v1/media/content`. If it leads to a file host, that link is the result, and the key does not go there.
- A link of the provider whose path ends in `/content`, with a `sig` and a time in `expires` (seconds since 1970) that is still ahead, is a finished file that opens by itself. It is the result as it stands, also when a redirect leads to it: it is not fetched to find out, and never with the key. Paths with `/images/` in them are excepted.
- Other API addresses in an answer are never fetched. The step fails with `download`.
- Hosted files in your graph are fetched without the key.

### Size

A request body holds about 4.4 MiB, and an audio file to transcribe 3.5 MiB. A picture that is too large is made smaller. Anything else over the limit is refused with `body-too-large` before it is sent. A hosted sound that has to be uploaded is not downloaded further than its limit. Results have no size limit.

The pictures of a request go out as they are when each of their data URLs has at most 4,482,662 characters (the limit less 128 KiB for the rest of the request) and the whole request is within the limit. Otherwise they are made smaller. Links are never touched.

**The room.** It is 4,482,662 characters, less what goes out inline beside the pictures: the clip and the references of `vedit`, the sound of `lipsync` and `llm`, a model for `model3d`. The texts of `llm` and `vision` count too, in bytes as they stand in the JSON. Those can be whole documents.

**The share of each picture.** Several pictures get equal shares of the room: the pictures of `edit` and `llm`, the first and last one of `ivideo`, the character and the keyframe of `vedit`, the views of `model3d`. A picture that needs less than an equal share stays as it is, and leaves the rest to the others. For example, with room for 4,400,000 characters and pictures of 400,000, 5,000,000 and 6,000,000, the first stays and each of the others gets 2,000,000. Every picture is made from its original, never from a version that was already made smaller.

**How one is made smaller.** The first result that is within its share is used.

1. A picture in which no pixel is see-through becomes a JPEG at its own size, first with a quality of about 92 of 100, then about 80. Whether it is a PNG, a JPEG or something else, and whether the file has an unused alpha channel, makes no difference.
2. When that is still too large, both qualities are tried with the longer side at 4096, 2896, 2048, 1448, 1024, 724 and 512 pixels. Sides that are not shorter than the picture's own are skipped. The shape stays.
3. A picture with see-through pixels stays a PNG with them. It goes through the same sizes, starting with its own.
4. When one does not even fit at 512 pixels, or when a share is under 16,384 characters, the step fails with `body-too-large` before anything is sent. The same goes for a request whose pictures all have room as they are, but whose other parts are too large.

Encoders differ a little, so near a limit two executors may end up with different sizes.

When the size in pixels changed, the warning `image-resized` gives both sizes. When only the file changed, a progress remark says so. Some pictures are refused instead of made smaller: the one for `inpaint`, because it must match its mask, and references (`ref1…`). `decide` has limits of its own.

### A sound that is too long for an avatar

The sound of `lipsync` is never cut to make it fit. When it does not fit beside the smallest version of the picture, or not even without a picture, the step fails with `body-too-large` before anything is sent. The message says how many seconds would fit, and that many do. The picture is to blame only when it leaves no room for one second.

The number is (4,482,562 − P) ÷ 42,666.67, rounded down. A second of sound from a `trim` step has 42,666.67 characters. P is what the picture needs:

| Picture | P |
| --- | --- |
| None, or a link | 0 |
| Inline, up to 524,288 characters | its characters |
| Inline and longer | the characters of its smallest version, but at least 524,288. The smallest version is the JPEG with quality 80, or the PNG when it is see-through, with the longer side at 512 pixels or its own if that is shorter. A picture that cannot be read counts with all of its characters. |
| Not known yet, because an earlier step makes it | 524,288 |

That is 105 without an inline picture, 92 with most large ones, and fewer with a see-through one.

A sound that is over the limit of a request by itself is refused like this before the run starts, so no earlier step is paid for. That holds for a sound in the graph when the step is sure to run and its failure would stop the run, and always for a sound that is given for the run, also behind a gate or with `onError` "skip".

### Empty lengths and sizes

A length, size or token limit is empty when it is missing, blank, `false`, `0`, `"0"`, or not text or a number.

| Setting | When empty |
| --- | --- |
| `size` of a picture | `1024x1024` is sent |
| `duration`, `aspect` of a video | the default in the catalog, or nothing |
| `resolution` of a video | nothing. The provider then picks one, which may cost more. |
| `fps` of a video | nothing. The provider then picks one. |
| `aspect` of a picture | nothing, but `1:1` for `bria/fibo-generate-1.5/text-to-image` |
| `duration` of music or a remix, `maxTokens` | nothing |

Without a catalog, `resolution` and `fps` are never sent, and neither is the `aspect` of a picture, with the exception in the table. The same holds for a model that is not in the catalog.

### Media on a wire

- A picture step can pass on all its pictures as a list, on the port `images`. `edit` sends all of them in order, a custom endpoint gets the list, and every other step uses the first.
- A value on a media port that is no link and no file is refused with `invalid-input` before the request.

## What each kind of step sends

### Text

- `llm` sends the system message, then the prompt with pictures in the order of their port numbers and one sound. Temperature is 0.8 unless set.
- `maxTokens` goes out as `max_tokens`, cut to a whole number. `format: JSON` asks for a JSON object. `reasoningEffort` goes out unless it is `default`.
- The answer is passed on exactly as it came. An empty answer is a result. A missing one is `empty-result`.
- With `showThinking`, the model's thoughts stand before the answer in a fenced block.
- `vision` sends one picture and a question, by default `Describe this image.`

### Decide

| `mode` | Needs | Result on `text` |
| --- | --- | --- |
| `pick` (default) | two or more pictures | `image 2`, for example. That picture is on the port `image`. |
| `choose` | two or more lines in `options`, 255 at most | the chosen label |
| `score` | two to ten lines in `levels`, worst first | a number from 1, with up to two decimals |
| `yesno` | text, a picture or a question | `yes` or `no` |

- An answer that is not an object, or lacks what the mode reads, is `empty-result`. It was paid for.
- `pick` asks twice, the second time in reverse order, and averages the answers. That is two prices.
- Pictures are made smaller to fit the model's limits.
- The port `decision` has the details as compact JSON: `mode`, `model`, `cost`, `rows`, and, depending on the mode, `yes`, `pick`, `score`, `levels` and `confidence`. `branch` is there only when the step branches.

### Pictures

- `image` sends model, prompt, size and the number of pictures (`variations`). `sel` picks the one on the port `image`, counted from 0. All of them are on `images`.
- `edit` sends its pictures in port order. The order can carry meaning: for a try-on model, `image` is the person and `image2` the garment.
- `inpaint` puts the mask on black at the size of the picture. White is repainted.
- `aspect` goes out as `aspect_ratio`, as given, from all three. It goes to a model whose catalog entry has a list `aspect_ratio` with two or more ratios that are not all in its list `resolutions` too. In that case `size` already carries the shape. A blank ratio does not count. `bria/fibo-generate-1.5/text-to-image` gets it without a catalog as well. An `aspect_ratio` in `modelOpts` wins, unless it is blank.
- `modelOpts` adds the model's own keys. It cannot replace the model, prompt, size, count, picture or mask.

### Video and 3D

- `fps` of `tvideo`, `ivideo`, `vedit` and `lipsync` goes out as given, under the name that the catalog entry lists: `fps`, else `frames_per_second`. To a model that lists neither, it is not sent. A value under that name in `modelOpts` wins. For `duration`, `aspect` and `resolution` it is the other way round: the step's own value wins.
- `num_frames` is only sent from `modelOpts`.
- `tvideo` and `vedit` send `ref1…` as references in port order.
- `ivideo` sends `image` as the first picture. `endframe`, when wired, is always sent as the last one.
- `vedit` sends the clip, and `keyframe` with `keyframeTime` in seconds. `background` must be a public `https` link, with MP4 output.
- `lipsync` sends the sound and a portrait. Some models need no portrait. The catalog says which.
- `model3d` sends pictures, a prompt or a mesh, depending on the model. [More below](#what-a-3d-model-is-given). Without a model it uses `tripo3d/v2.5`, which takes a picture only.

### Sound

- `music`, `remix` and `tts` send the settings that are filled in. `extraJson` is added last and can replace any of them, `model` too. Keys that order several songs are removed, because the step keeps one.
- `remix` sends its source track as `audio`, a link or the file itself. When the catalog entry lists `audio_url`, only a link will do, and it goes out under that name. A file is refused with `unsupported-model-input` before it is sent, and before the run when that is known by then. The result of a `trim` or `extractaudio` is always a file. `minimax/music-cover` takes a link as `audio_url` and a file as `audio`. An `audio_url` in `extraJson` wins over the wire for both.
- `music_mode` of a `remix` goes to a model whose entry has a list `music_mode` with it. Without one, or with one that is not listed (`setting-dropped`), the first listed mode except `text` is sent, usually `cover`. `strength`, `repainting_start` and `repainting_end` go to a model that lists them, moved into the listed `min` and `max`. A `cover` gets no repainting range.
- `language` of `tts` goes out as given to a model whose catalog entry lists languages (`supported_parameters.language.values`). [More below](#the-language-of-speech).
- `cleanvoice` needs a public `http(s)` link. The provider cannot read an inline file.
- `transcribe` sends a sound and gives its text. [More below](#a-sound-to-transcribe).

### A sound to transcribe

`transcribe` takes the wired sound. When there is none, it takes the link in `url`, which must start with `https://`. Another one is refused with `invalid-input` before the run. `language` is `auto` unless set.

- An `https` link goes out as JSON, with `file_url`. NanoGPT opens it, so a long recording works. It is not downloaded here.
- Everything else goes out as a form with the field `file`: a sound in the graph, an `http` link, which is downloaded for it, and an `https` link when the catalog entry says `supports_remote_url: false`. The file has the media type of the sound without parameters: `audio/webm`, not `audio/webm;codecs=opus`.
- When the provider answers 400 to a link, it could not open it. If the file can be downloaded here, and is not a web page or JSON, it is uploaded once instead. Otherwise nothing more is sent, and the provider's answer is the error. An answer that names a job or a price above zero is final, and so is any other status.

`output` says what the text looks like:

| `output` | Needs, in the catalog entry | Adds to the request | Text |
| --- | --- | --- | --- |
| `text` | — | nothing | as it came |
| `times` | `verbose_json` in `response_formats` | `response_format`, `timestamp_granularities` | `[m:ss] words` for each line, `[h:mm:ss]` from one hour on |
| `srt` | the same | the same | subtitles: a number, `HH:MM:SS,mmm --> HH:MM:SS,mmm`, the words, an empty line. One line break at the end. |
| `speakers` | `capabilities.diarization` | the same, and `diarize: true` | `Speaker 1: words` for each turn |

An output that the entry does not list is refused with `invalid-setting` before the run. Without a catalog it is sent as if listed.

- `response_format` is `verbose_json` when the entry lists that. `timestamp_granularities` is `["segment"]` for `times` and `srt` when that is listed, otherwise the whole list. Without a list it is not sent. A form carries each item in a field `timestamp_granularities[]`, and `diarize` as `true`.
- The lines are the segments in `diarization.segments`, else those in `segments`. For `speakers`, only a list in which someone is named counts. They can stand at the top level, in `data` or in `metadata`.
- Without segments, the lines are made of `words`. Items of the type `spacing` are left out. A new line starts when the speaker changes, after a pause of more than 1 second, when the line would last more than 6 seconds, and after `.`, `!`, `?`, `。`, `！` or `？`. There is a space between two words, but not before a punctuation mark, and not after a Japanese or Chinese character or comma.
- Speakers are numbered as they first speak, always in English. What one says in a row is one line, joined with spaces.
- Times are rounded to the millisecond for subtitles and then cut to the second for `times`. A subtitle without an end lasts until the next one begins, the last one for 3 seconds.
- When the answer has no times or no speakers, the plain text is handed on with the warning `output-missing`. It was paid for.

### A request that is too large

The message of `body-too-large` names what fills the request, with advice that works for it: a 3D file with its size, whatever pictures go with it, or else the video, the sound, the pictures or the text, whichever takes the most room. Only sound can be cut with a `trim` step, so only a message about sound says that.

### What a 3D model is given

A single picture goes out as `imageDataUrl`: the one wired to `image`, else the one stored in the step. A 3D file on the `model` port goes out as `model_url` to a model that takes one. `hyper3d/lowpoly` also gets `input_mode: "mesh"` then. It is the only such model that runs without a 3D file, unless `input_mode` is `mesh` in its settings.

**Several pictures.** `image`, `image2`, `image3` … are views of one object. The model takes them under the first of these keys that its catalog entry lists as an array: `images`, `image_urls`, `view_images`, `multiview_image_urls`. The entry also tells whether the ports stand for sides:

| The entry | The ports | The request |
| --- | --- | --- |
| lists sides in `items.properties.view.enum` | `image` is the front, `image2` the first side in the list, and so on | `imageDataUrl` with the front, and a list of `{ "view", "image_url" }` with the others. A side can be left out. A stored setting `view_<side>` gives way to the wire. |
| has a text like `front, left, back, right` in the description of the key | in that order | the list, in that order. No side before the last one can be left out. |
| names no sides | in port order | the list. The first wired picture takes the first place. |

A list takes the place of `images`, `image_urls`, `imageDataUrl` and `image_url` in the settings. A single picture is never sent as a list.

These are refused before anything is paid, because the result would lack a picture:

| Problem | Code |
| --- | --- |
| The model names sides, and `image` is not there. A prompt does not change that. | `missing-input` |
| A side is missing in a fixed order | `missing-input` |
| Fewer pictures than `minItems` | `missing-input` |
| More pictures than the model takes: `maxItems`, or 4 without it, or the number of named sides, or one | `unsupported-model-input` |
| Any picture at `image2` or later, for a model that takes only a 3D file. One at `image` alone is left out with the warning `input-dropped`, because it is often left from another model. | `unsupported-model-input` |
| A 3D file and several pictures, unless the key is `multiview_image_urls`. This also holds for a model that takes no 3D file, which would run without it beside a single picture. | `unsupported-model-input` |

Without a catalog entry the key is not known, and it is not guessed: only the first picture is sent, and `input-dropped` tells about the others. `image` must be there.

**A model from a wire.** The ports still show the sides of the model that is chosen in the step. When both that model and the one that runs name their sides, each picture goes to the port with its side on the one that runs. A side that this one lacks stops the step with `unsupported-model-input`.

**A reference picture.** `reference` guides the look, or marks the parts. It goes out under the first of these keys that the entry lists: `texture_image`, `texture_image_url`, `style_image`, `ref_image`. When that is `texture_image_url`, several views go out, and the entry lists `texture_image_urls`, it goes out as a list with one item under that key. A model that lists none of them, or no entry, is refused with `unsupported-model-input`.

**Settings.** A setting in `modelOpts` that the entry lists as `array` or `object` and that is still text has a mistake in its JSON. It is refused with `invalid-setting`.

**The format.** When the `model` output is wired to the `model` port of a `render3d` or `slice-3d`, the model is asked for as GLB, which those open. The setting is one whose key is `format`, ends in `_format` or is `target_formats`, and whose `options` have `glb` in any letter case. Its value now is the one in `modelOpts`, else the one in `supported_parameters.defaults`, else its own `default`. When there is one and it is not GLB, a single choice becomes GLB, and GLB is added to a list. When a single choice was made in `modelOpts`, the warning `setting-dropped` tells so.

### The language of speech

`language` of a `tts` step is left out in these cases. Spaces around it do not count.

| Case | Warning |
| --- | --- |
| It is empty, `auto` in any letter case, or the default that the catalog entry names | none |
| There is no catalog, the model is not in it, or its entry has no list of languages | none |
| The list does not have it. Letter case counts. | `setting-dropped` |
| It is the first one in the list, the entry names no default or says `autodetect_when_omitted: true`, and nobody picked it | `setting-dropped` |

The last case is for saved graphs. For such models the editor used to fill in the first language by itself, which is `ar` for HeyGen. An English text must not be asked for in Arabic, so the model then detects the language. A language counts as picked when the field `languagePicked` has the same value, which is what the editor now saves beside a language that somebody chose, or when it comes from a wire or from `--set`. In an older graph, put `{"language": "ar"}` into `extraJson` to ask for that language all the same. A `language` there always goes out, and no warning is given.

### Long prompts

Some picture, video and sound models limit the length of a prompt. The executors know the limits that were measured, read those of sound models from the catalog, and learn one from a rejection for later runs of the same loaded workflow. A longer prompt is cut at the end of a sentence or word. `promptTrims` in the report lists each cut. A rejected request is not sent again.

### Media that a model does not take

| Wired media | What happens |
| --- | --- |
| The catalog says that the model cannot take this kind: a picture or sound for `llm`, `vision` or `decide`, a portrait for `lipsync`, a character image for `vedit`, a picture for a `model3d` model that takes only text, a file for a `remix` model that takes only links | Refused with `unsupported-model-input` before anything is paid |
| Extras: references or a keyframe that the model does not list, pictures over its limit, a mesh for a model that builds from scratch, the picture at `image` for a `model3d` model that takes only a 3D file | Left out, with the warning `input-dropped` |
| Pictures for `model3d` that the model cannot take [as they are wired](#what-a-3d-model-is-given) | Refused before anything is paid |
| The model is not in the catalog, or there is no catalog | Sent. References go out in the way that is known for the model family. |

## Catalogs

A catalog is a saved list of what the models support. You supply it with `--catalog FILE`. The executors never fetch one. Without it nothing that depends on a model is checked, and a model that is not in it is treated as unknown. These settings go out only to a model that is in the catalog and lists them: `resolution` and `fps` of a video, `aspect` of a picture, `language` of speech, and the mode, strength and repainting range of a remix.

The file is one of these:

- one object with the lists you have: `{"chat": [...], "image": [...], "video": [...], "audio": [...], "model3d": [...]}`. Each list may also be a whole answer, `{"data": [...]}`.
- a saved answer of `/api/v1/video-models`, or its `data` list.

A file that is not JSON has the code `invalid-json`, one with another shape `invalid-input`.

## Custom endpoints

The `endpoint` step posts JSON to the `url` in the graph.

- `https` works for any host. `http` works only for this computer, private network addresses and `.local` names. A user name or password in the URL is refused.
- `auth` goes out as the `Authorization` header. `Bearer ` is added when it is a single word. The provider key is never sent.
- Only a 307 or 308 within the same address is followed. Any other redirect is an error that names the target.
- Relative links in the answer belong to the endpoint's address.
- The step waits 30 minutes for an answer, like other requests. It is never sent twice.

| `mode` | Sends | Reads |
| --- | --- | --- |
| `chat` | a chat request | `choices[0].message.content` |
| `image` | `model`, `size`, `n`, `prompt`, `imageDataUrl` | `data[].b64_json` or `data[].url` |
| `video` | `model`, `prompt`, `imageDataUrl`, `videoUrl` or `videoDataUrl` | `url`, `videoUrl` or `output.video.url` |
| `audio` | `model`, `input`, `audioUrl` or `audioDataUrl` | `url`, `audioUrl` or the sound itself |
| `json` | `text`, `image`, `video`, `audio` | text, or the whole answer as text |

`mode` can also carry an address, as in `image · /v1/images`. A path is joined to the host in `url`.

## Local media

### Programs that local steps need

PNG pictures, PCM WAV sound and matching MP4 clips (`combine` with `dedup` off) need no other program. The sprite steps never do.

| Step | Always needs |
| --- | --- |
| `extractaudio`, `soundtrack` | `ffmpeg` |
| `vframes` | `ffmpeg`, `ffprobe` |
| `combine` with `dedup` on, which is the default | `ffmpeg`, `ffprobe`, an H.264 encoder |
| `depthshift` | `ffmpeg`, an H.264 encoder |
| `render3d` | Chromium or Chrome. For a video also `ffmpeg` and an H.264 encoder. |

- Other formats need `ffmpeg` and `ffprobe` on `PATH`. A step that finds them missing fails with `missing-tool`.
- Chromium is found on `PATH`, in Playwright's folder, or at the path in `NANOODLE_CHROME` or `CHROME_PATH`.
- The H.264 encoder is `libx264` when ffmpeg has it, then OpenH264, then an encoder of the graphics card or system. Each is tried on a test picture first.

### Files in 3D

- `mupload` gives its `model`, else its `url`, which must start with `https://`. Another address is refused with `invalid-input` before the run. The link is handed on as it is and never fetched by this step.
- `render3d` opens GLB and self-contained glTF, `slice-3d` also a Gaussian PLY. For any other file they fail with `media-failed`, and the message names the kind of file and what the step opens. The kind is read from the first bytes: GLB, FBX, PLY, BLEND, USDZ, 3MF, ZIP, glTF, STL (also a binary one, by its size) or OBJ. When those do not tell and the file cannot be opened, the ending of the link does.
- A linked 3D file that cannot be downloaded has the code `download`. The message says that the file behind the link cannot be read and should be uploaded.

### What the steps do

| Step | Behaviour |
| --- | --- |
| `resize` | `fit` keeps the shape and never enlarges. `fill` covers the box and cuts both sides equally. `exact` ignores the shape. A PNG stays a PNG. Other pictures become JPEG. At most 8192 pixels a side. |
| `vframes` | 1 to 48 pictures. From the end, `frame1` is the last picture and each next one is earlier. `gap` is seconds between pictures. `stride` counts pictures instead and wins over `gap`. `startSec` and `endSec` are inclusive. A wire from `frame5` raises the count to 5. |
| `combine` | Clips play in port order. The first clip sets the size. Others are fitted with black bars. `dedup` leaves out the first picture of each later clip. One clip with sound gives the whole video sound. |
| `soundtrack` | Replaces the sound. The picture keeps its length. `loop` repeats a short sound. |
| `trim`, `extractaudio` | WAV from `start`, [as good as the next step needs](#the-quality-of-a-cut-sound). A `trim` without a length takes 30 seconds, an `extractaudio` everything. |
| `composite` | Two or more pictures, stacked (`over`), side by side (`row`) or in a grid (`grid`). |
| `depthshift` | A seamless loop from a picture and its depth map. |
| `slice-3d` | Layers of a GLB, a self-contained glTF or a Gaussian PLY as one strip, with a layout and a preview. With `frames` above 1, one strip per pose of the animation `clip`. |
| `sprite-stack-render` | Draws the strip as a turned stack. An animated strip or `turntable` also gives a video. |
| `render3d` | A picture or a turntable video of a GLB or a self-contained glTF. A step that is wired to the video of a render set to a picture fails with `missing-input`, before the run when that is known by then. It does run when the picture of the same render, or another wire to the same port, goes to it too. |

#### The quality of a cut sound

`trim` and `extractaudio` write 16-bit WAV. The steps that their result is wired to decide the rest, whether those run or not:

| Wired to | Sound |
| --- | --- |
| any `transcribe`, `llm` or `lipsync` | 16 kHz mono |
| else, any step that is not `trim` or `soundtrack` | its own rate with one or two channels. When its samples in base64 would pass 4,482,662 characters, 16 kHz mono. |
| only `trim` and `soundtrack`, or nothing | its own rate with one or two channels. Above 256 MiB (23 minutes at 48 kHz in stereo), 16 kHz mono, because the result must fit in one text. |

More than two channels become two. Without ffmpeg, a WAV file that has more becomes 16 kHz mono.

The rotation that a camera stored in a picture or clip is applied, as in a browser. A file that cannot be read, a video without sound and a start past the end have the code `media-failed`.

A step's time limit, the run's limit and Ctrl-C stop the programs that a step started.
