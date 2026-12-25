# Changelog

## Unreleased

### Added
- **A page that lets other executors run `game`, `draw2d` and `build3d`.** `src/page-assets/makers` holds the whole loop of these steps, made from this package's own source. nanoodle-py and nanoodle-rs can run it in Chromium and answer its questions, instead of translating it. Its README describes the protocol and what an executor must refuse. `page.html` is not in the npm package, which runs the same code directly.
- The conformance kit can play a chat model that answers differently from turn to turn, whole or streamed, and has cases for these steps.

### Fixed
- **A page that a model wrote could send UDP packets through WebRTC when the browser was full Chrome.** The setting that stops this has another name there than in the headless shell. Both are given now.
- Chromium no longer gets environment variables whose name holds "key", "token", "secret", "password" or "credential" when it runs what a model wrote. Full Chrome no longer leaves a folder `org.chromium.Chromium.*` in the temporary folder, unless the path of that folder is very long.
- `draw2d` and `build3d` take pictures and models from the page of a script only as files. Before, a script could put an address in their place.
- A `game` with more than 55 MB of sound and other files besides its videos is refused before anything is paid for. Chromium cannot take such a page, so every playtest failed after the build was paid.
- **A playlist in place of a video, picture or sound is refused with `media-failed`.** ffmpeg opened every address and file that a DASH or HLS list named, also on the local network. A file from an address that ends in `.avs` no longer runs as a script where ffmpeg supports AviSynth.
- **The rules of a game's page now come before all that a model wrote.** A page that began with certain comments or characters could run a script first, or turn off the rule that keeps a finished game away from the network.
- A finished `game` or `draw2d` picture that is wired in brings only files. Before, it could name an address, which the step then loaded, or a name that kept the step busy without end.
- A model's page or a wired game with many comments or script tags no longer stops nanoodle for minutes, where not even Ctrl-C worked.

## 0.18.1 (2026-12-25)

### Added
- **Videos in games.** Wire one or more videos into `vid1`, `vid2` and so on of a `game` step. The model sees still pictures of them and uses them behind the title, as cutscenes, as a background, or on screens in the game's world. This needs `ffmpeg` and `ffprobe`.
- **`game`, `draw2d` and `build3d` show how they are coming along.** Their answers are streamed, and the new event `node-live` tells the stage, the usual time, how many lines are written, the last few of them, and what a playtest sees. The command line prints a line every 15 seconds. Paying for each request with x402 works without streaming, as before.
- **The playtest of a 3D game sees when the camera loses the hero**, or looks at them through a wall. The model then repairs it.
- `livePanel` in `nanoodle/browser` shows these events in a page: stage, bar, time, growing code and pictures. `liveLine` gives them as one line of text.

### Fixed
- `draw2d` and `build3d` compare three repaints of the same moment instead of one, so a drawing that uses chance no longer slips through.

## 0.18.0 (2026-12-25)

This version is on GitHub only. npm goes from 0.17.2 to 0.18.1.

### Added
- **New step `game`.** A chat model builds a whole browser game. The step plays it in Chromium, and the model repairs it with diffs until every check holds: it runs, keys work, it can show its map and its animated characters, and a recorded win can be repeated. Wire a game in to change it. Outputs: `game` (one HTML file), `image`, `map`, `cast` and `report`.
- **New steps `draw2d` and `build3d`.** A chat model writes a drawing or a 3D model as code. The step runs the code in Chromium, shows the model its own work, and applies its improvements as diffs. `draw2d` gives a see-through PNG, a sprite sheet and its `layout`. `build3d` gives a GLB file with named parts and animations. Wire a result into another step to change it. `build3d` also adds parts and clips to any other GLB file, skinned ones too.
- **3D models in games.** Wire GLB files into `mesh`, `mesh2` and so on of a `game` step. The game shows them with their skins and animations.
- `modelStage` and `sheetStage` in `nanoodle/browser` show a GLB file or a sprite sheet with its clips.
- `GAME_BUILDERS` marks the models that finished our test games, with the reasoning effort that worked, if they need one. `scripts/mark-game-builders.mjs` tests a model and prints its row.
- The command line saves a game's pictures beside it and puts its report into `extraOutputs`.

### Fixed
- `NANOODLE_CHROME` with a folder, or with a file that cannot be started, is no longer taken for a browser. `render3d` used to fail after the steps before it had been paid for.

## 0.17.2 (2026-12-25)

### Fixed
- **Settings that were saved in a workflow but never sent now go out**, to the models that list them in the `--catalog`:
  - the language of Speech. Auto, an empty one and the model's own default are left out as before. So is the first language of a model that names no default (`ar` for HeyGen), because the editor used to fill that in by itself. A warning says so. It does go out when somebody picked it: the editor now marks that, and a wire or `--set` counts too. `extraJson` always sends it.
  - the frame rate of all video steps, as `fps` or `frames_per_second`. The forecast prices the rate that is sent. Some models cost more at 60.
  - the shape of a picture for models that take a size like `2k` and an `aspect_ratio`, in Image, Edit and Inpaint. An `aspect_ratio` in `modelOpts` wins.
- **Avatar no longer cuts the sound to 15 seconds** when it does not fit into the request together with the portrait. The portrait is made smaller instead. If that is not enough, the step fails before anything is sent, and says how many seconds fit. A sound given for the run that no request can carry is still refused before any step is paid for.
- When the provider refuses a sound as too long and names the longest length, the sound is still cut to that and sent once more. The report now has the warning `audio-trimmed`. A refusal that only says "too large" is not answered with another request.
- **A picture that is too large to send keeps its size if it can.** Without see-through pixels it becomes a JPEG at full resolution first, and loses pixels only when that is still too large. A see-through picture stays a PNG. When pixels are lost, the report has the warning `image-resized` with both sizes. This no longer needs ffmpeg, and works for JPEG and WebP in a browser too.
- **Several pictures that do not fit into one request together share the room**, instead of being refused. So does a picture beside a clip, a sound or a long text. This holds for Edit, LLM, Vision, Image to video with an end frame, Video edit and the views of a 3D model.

## 0.17.1 (2026-12-22)

### Changes you may notice
- **Lipsync no longer repeats a refusal that names a price or a job, or that came after a redirect.** Such a request was billed or may have been. A status 415 now counts as a refusal like 400, 413 and 422, and the words of the answer are matched whole.
- **The link of a lost result is kept in `url`**, on the error of a step that failed with `download` and on the `download` warning of a file that was left out. It may be signed, so it is in no message. Each lost picture has its own warning.
- **SIGHUP and SIGQUIT stop a run like Ctrl-C**, with a report and the job ids. Closing the terminal used to end it without a word. A run started with `nohup` goes on.
- **A closed or full stdout or stderr no longer ends a run.** It finishes and saves its files. The exit code is 1 when the report could not be written.
- After Ctrl-C, results that still have to be downloaded get five more seconds. What is missing is reported with its link.
- **A download that brings no data for five minutes is given up** with the code `download`.
- `costExact` stays `true` whenever no byte of the request left: also after a TLS or proxy failure, and when the run was stopped while it was connecting. It is `false` after a 401, 402, 403 or 404 that followed a redirect. A price that came with a redirect counts when the final answer names none.
- An x402 payment is waited for until the invoice ends, whatever passing errors come. `maxPollFailures` no longer cuts that short. An invoice with an unusable `completeUrl` is refused before the wallet is asked.
- A finished result is downloaded with `Authorization` only, without `x-api-key`.
- Text on a media port that is no link and no file is an `invalid-input` error before the request.
- `NanoClient` and `Workflow` trim the key and the base URL. A base URL that is not http(s) or holds a login is refused with `invalid-setting` before the run, and is not quoted.
- A Decide answer without a usable value is an `empty-result`. A missing probability used to count as "no".

### Fixed
- A list of pictures wired into one port: Edit sends all of them, a custom endpoint gets the list, and other steps use the first.
- A wire that brings nothing leaves the saved value, read as if there were no wire.
- Soundtrack no longer drops the last picture of a streamed WebM clip with ffmpeg 6.
- A stopped step never follows a redirect that arrives later.
- Inpaint no longer refuses a small wired picture because the one saved in the step is too large to send.
- A JPEG that is cropped to an odd width or height keeps its last column and row. An Inpaint mask that is not a PNG, or belongs to such a source, has the exact size too, and a source one pixel wide works.
- `modelOpts` that is text sends nothing. It used to send each character as a key of a paid request. A `reasoningEffort` that is a number goes out as text.
- Video edit warns when it leaves out a wired `background` that the model does not take.
- A link to sound that answers with a web page or nothing fails the step with `download`. The page used to be sent in a paid request.
- An answer whose `b64_json` is no base64 is an `empty-result`, not a broken picture.
- `--set` refuses a number outside its limits for every step, also for one that may fail.
- A Windows device name with a leading `_` stays within 100 characters, and `remainingBalance` is `null` instead of an infinite number.

## 0.17.0 (2026-12-22)

### Changes you may notice
- **A run that is certain to fail stops before anything is billed.** A step with no model, missing text or media, a Choice without options, a Pick with fewer than two images, a list or object given as text, a missing ffmpeg or Chromium and an unusable `--out` folder are all reported first. Steps behind a gate or branch, or with `onError: "skip"`, are not checked in advance.
- **At most 32 steps work at once.** Pass `maxConcurrency` to `run()` to change it. There was no limit before.
- **`costExact` is `false` only when a request that can bill was sent and no price came back.** A step that failed before sending no longer makes the total inexact. A custom endpoint is not NanoGPT spending, so it never does.
- **Bad files are refused.** `links` that is not an array, two steps with one ID, or a file that is not UTF-8 is a load error. A byte-order mark is accepted.
- A saved number that is not a number counts as unset (`"5abc"` was read as 5). A wired one is an `invalid-setting` error.
- **The API key never follows a redirect to another origin.** Such a request fails with the code `redirect`. Redirects within the same origin are followed, except in browsers, which do not say where they lead. From http to https counts as another origin: use the https address.
- **A picture wired to a model that cannot see, or sound to one that cannot hear, is refused before paying** when a catalog is given. LLM steps used to drop it and pay for an answer about nothing.
- **A slow answer is waited for: 30 minutes, for the provider and for a custom endpoint.** Node gave up after five minutes and lost the paid answer. Set `timeouts.submit` to change it.
- An error answer such as a 500 or 429 without a price makes `costExact` `false`, since the work may have been billed. A 401, 402, 403 or 404 does not. A price on an error answer is counted.
- A job is given up after 60 status checks in a row that fail or name no known status. The code is `poll-timeout` and the message names the job. Set `maxPollFailures` to change it.
- **A portrait, character image or 3D image wired to a model that the catalog says takes none is refused before paying.** It used to be left out, and the result was paid for without it. A leftover keyframe is still left out, now with a warning.
- **Settings outside their limits are refused** with the code `invalid-setting`: more than 48 frames, a resize over 8192 pixels a side, a sprite pitch over 90 and so on. Where the value is saved or supplied, that happens before anything is billed.
- **Links from a custom endpoint stay with that endpoint.** A relative link is joined to its address. It was read from NanoGPT with your key before, and a full NanoGPT link was too. A `file:` link is an error.
- Local steps look for what they need before the run pays: `ffprobe`, and an H.264 encoder that works, not just `ffmpeg`.
- A resized picture is no longer refused for its size in bytes. Steps that send a picture shrink it.
- `extraJson` that is not a JSON object, an unusable LoRA link or CivitAI id, more than 10 score levels and more than 255 labels are reported before the run pays for anything.
- A finished result is no longer refused for its size. Only requests have a limit, now counted in bytes.
- `RunError.code` is the code of the step that failed first. An answer that cannot be read as JSON is a `NanoodleError` with the code `empty-result`, and the parser's error is its `cause`.
- `errors` is in graph order, and each entry has a `code` when the cause is known, including `upstream-failed` and `inputs-skipped`.
- Aborting with a plain `controller.abort()` reports the code `aborted` instead of a number. The original reason is the error's `cause`.
- **The CLI exits 2 when the command is typed wrong**, with the reason and a short usage. It was 1. A run or graph that fails still exits 1.
- **`nanoodle run` always prints the same report keys.** `contract`, `remainingBalance`, `payments`, `promptTrims`, `gated`, `warnings`, `runError` and `nodes` are there when the run was refused too, and a missing `nodeId`, `name`, `ms`, `costUsd` or `error` is `null`. Ctrl-C is the code `cancelled`.
- **A missing file has the code `file-not-found`, a folder or an unreadable file `file-unreadable`**, in the report and on errors of `Workflow.load`. They were `ENOENT` and `EISDIR`, which are now on the error's `cause`.
- **`--input k=@file` is read by what the input takes**, not by the file's name, and must be UTF-8 for text. `--set k=@file` reads the file too; it used to set the text `@file`. Write `@@` for a value that starts with `@`.
- An API key in `--env-file` still wins over `NANOGPT_API_KEY`, now with a warning when the two differ. A blank key counts as none.
- An output that could not be saved keeps its link or text in the report, as `url` or `text` of the error. That link can be signed, so treat the report like the result itself.
- Results that arrived before `--timeout` ran out are written to disk. They used to be dropped.
- An input or setting of a locked step is refused with the code `locked`. An input was `unknown-input`.
- A wire into `onError`, or into `branch` of a Decide step, is reported on load and refused by `run()` with the code `unsupported-target-port`.
- A cycle is reported in `loadWarnings` and by `inspect`, not in `warnings`. `run()` still refuses it.
- An injected `fetch` gets `redirect: "manual"` on every provider request, not only when it reads a result.
- A custom endpoint address that is not allowed is refused before anything is billed. A wired one is checked when it arrives.
- An API key with a line break or a non-ASCII character is refused with the code `auth`, and is never printed.
- Clips and pictures saved in the graph that are too large to send, and uploaded clips wired to Clean voice, are refused before anything is billed.
- `timeouts.video`, `audio` and `model3d`: 0 means no limit. Bad values are refused with `invalid-timeout`.
- Output file names are cut to 100 characters, and Windows device names such as `CON` get a leading `_`.
- A Choice whose options come from another step can be left out of the inputs, and is checked when the options are known.
- A blank value for a media input means no file. A required input keeps its saved one.
- `quiet: true` silences the warning about a shortened prompt as well. It is in `result.promptTrims`.
- A share link that cannot be decoded has the code `invalid-graph`, one that cannot be looked up `network`.

### Added
- TypeScript types for `nanoodle` and `nanoodle/browser`.
- `nanoodle inspect --json`.
- `--catalog` with lists for chat, image, video, audio and 3D models. `--video-models` still works.
- `--api-key`, `--base-url`, `--timeout-ms`, `--submit-timeout-ms`, `--max-concurrency` and `--poll-interval-ms`. Every flag can be written as `--flag=value`.
- `workflow.loadWarnings`: the warnings with codes, and also whether a damaged share link was recovered.
- `nodeId` on an error about one step's input, setting or deadline.
- `docs/SPEC-report.md` describes the command line, the report and all error codes for the JavaScript, Python and Rust versions, and lists where they differ. `docs/report.schema.json` is the report as a JSON Schema.
- `AGENTS.md` for people and coding agents who change this package, and `docs/ESTIMATE.md` for price forecasts. The README is shorter.
- The docs, the schema and this changelog are in the npm package. `nanoodle --help` ends with where they are.
- `result.promptTrims`, `skipReason` on steps skipped by a gate or after failing, `ms` on failed steps, and `code` on `node-error` and `node-skipped` events.
- `result.warnings`, with an `input-dropped` entry for each wired picture that a model does not take.
- `timeouts.submit` and `maxPollFailures` on `Workflow` and `NanoClient`.
- Prices in the `x-nanogpt-pricing` header.
- Requests to the provider carry the User-Agent `nanoodle-js/VERSION`.
- Stable codes on input, setting, media and preflight errors.
- A 3D step that accepts text or an image takes an image as `nodeId.image`.

### Fixed
- **Lipsync sends its request again only when the provider refused it** (400, 413 or 422). A gateway timeout or a server error could start, and bill, a second job.
- **x402 payment works with a browser's own `fetch`.** A busy or failed completion check is repeated until the invoice ends, instead of losing what was paid.
- A companion file, or one of several pictures, that cannot be collected is left out with a `download` warning. It used to fail the paid step.
- A price in the headers counts even when the run ends before the body does. A refusal after a 301, 302 or 303 on a submit makes `costExact` `false`.
- A learned prompt limit is kept for the model that was asked.
- Media steps work when the temporary folder's path has a `%`.
- A crafted SVG answer or a very long endpoint address no longer takes the process hostage.
- Combine, Soundtrack, Render 3D and Depth shift work with ffmpeg builds that have no libx264. OpenH264 and the platform's own encoder are tried too.
- Photos are used the way the camera held them. Resize, masks, Decide and composites ignored the orientation of a JPEG or did so depending on the ffmpeg version.
- Joining matching clips with `dedup: false` keeps picture and sound together. Each clip used to add to the delay.
- Joining clips with different frame rates no longer drops the last picture.
- A soundtrack can replace the sound of a video with an odd width or height.
- Trim reads 64-bit float WAV files. The result was noise.
- Resize and masks download a hosted picture once, so a link that works once is enough.
- Taking many frames from a clip reads it once instead of once per frame. 48 frames of a one-minute 720p clip take 9 seconds of processor time instead of 31.
- Work on large pictures no longer holds up other steps, and stops when the run does.
- Local media errors have codes and no longer show temporary folder names.
- A custom endpoint that is wired hosted audio in chat mode gets the sound itself instead of the link's text.
- When one of the two orders of a Decide Pick fails, the cost of the other is still counted.
- An async `onProgress` that rejects no longer ends the process.
- The CLI gives the real reason for a skipped step instead of "gate undefined said no".
- A finished result, and a hosted file to send, is fetched again after a passing error, up to three times. One 503 used to lose a paid result. If it still fails, the message names the job.
- A 409 or 425 on a status check no longer ends a paid job.
- One bad item in an image answer no longer loses the others.
- The provider's reason for a failed job is shown wherever it is in the answer.
- A 502 that mentions a "load balancer" is no longer reported as out of balance.
- A web page or an empty answer is not saved as audio.
- Choose sends labels that are numbers in your order.
- Spaces around a model id no longer switch off its LoRA, catalog and prompt-limit rules.
- A prompt cut to a model's limit does not end on half of an emoji.
- Large graphs run, and resolve many inputs or settings, in time proportional to their size.

## 0.16.1 (2026-12-20)

- Meshy T3 Preview estimates now use the catalog entry for the selected textures, rigging and animation. A static 4K model with PBR maps uses the same price as a static 2K model.

## 0.16.0 (2026-12-19)

55 changes since 0.15.2.

### Changes you may notice
- **Outputs are never overwritten.** A repeat `nanoodle run` writes `Image_2.png`, `Image_3.png`, … next to the earlier file instead of replacing it. Scripts that read a fixed path such as `noodle-out/Image.png` after a second run should read the path printed in the run's JSON output. (#130)
- **Bad workflow JSON throws `NanoodleError` (`code: "invalid-json"`)** from `Workflow.load` and `Workflow.fromJSON`, naming the file. It used to be a bare `SyntaxError`. (#127)
- **`--set` overrides are checked before anything is billed.** An unknown choice, a non-numeric number or a bad yes/no value stops the run with the node and setting named. (#126)
- **Ctrl-C keeps what you paid for.** Video job ids are printed as they are submitted; Ctrl-C stops the run, lists accepted but unfinished jobs, saves finished outputs and exits 130. A second Ctrl-C quits at once. (#129)
- Run deadlines also cover media downloads (#101, #88); malformed wires, node records and out-of-range deadlines are rejected before the run (#94–#98).

### CLI
- Clear one-line errors for a missing graph or input file, broken JSON, a missing API key and unknown commands or flags; `nanoodle help` exits 0. (#127)
- `--env-file` reads `export`, quoted values, trailing `#` comments and CRLF the way dotenv does, and reports an empty key. (#128)
- Network failures name the host and say whether the request may have been delivered, with a proxy hint. (#131)
- `--save-step` saves selected intermediate steps beside the final results. (#119)

### Pricing
- Estimates price the request the runner actually sends, including catalog-driven and free-form settings, MiniMax H3 Hyper by mode and duration, and strict options for servers that sell runs. (#90, #124, #125)

### Nodes and media
- New local nodes: composite, depthshift, render3d; vframes stride/range; model3d multi-view and companion assets. (#81–#86, #91, #93, #108)
- Many fixes to local video previews, MP4 timing, frame extraction across FFmpeg builds, soundtracks and sprite renders. (#106–#123)
- Decide defaults to Perplexity Decider v1.2. Share-link decoding is bounded. (#124)
