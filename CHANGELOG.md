# Changelog

## 0.17.0 (unreleased)

### Changes you may notice
- **A run that is certain to fail stops before anything is billed.** A step with no model, missing text or media, a Choice without options, a Pick with fewer than two images, a list or object given as text, a missing ffmpeg or Chromium and an unusable `--out` folder are all reported first. Steps behind a gate or branch, or with `onError: "skip"`, are not checked in advance.
- **At most 32 steps work at once.** Pass `maxConcurrency` to `run()` to change it. There was no limit before.
- **`costExact` is `false` only when a request that can bill was sent and no price came back.** A step that failed before sending no longer makes the total inexact. A custom endpoint call that timed out or lost its connection now does.
- **Bad files are refused.** `links` that is not an array, two steps with one ID, or a file that is not UTF-8 is a load error. A byte-order mark is accepted.
- A saved number that is not a number counts as unset (`"5abc"` was read as 5). A wired one is an `invalid-setting` error.
- **The API key never follows a redirect to another host.** Such a request fails with the code `redirect`. Redirects within the host work as before.
- **A picture wired to a model that cannot see, or sound to one that cannot hear, is refused before paying** when a catalog is given. LLM steps used to drop it and pay for an answer about nothing.
- **A slow answer is waited for: 30 minutes, for the provider and for a custom endpoint.** Node gave up after five minutes and lost the paid answer. Set `timeouts.submit` to change it.
- An error answer such as a 500 or 429 without a price makes `costExact` `false`, since the work may have been billed. A 401, 402, 403 or 404 does not. A price on an error answer is counted.
- A job is given up after 60 status checks in a row that fail or name no known status. The code is `poll-timeout` and the message names the job. Set `maxPollFailures` to change it.
- `extraJson` that is not a JSON object, an unusable LoRA link or CivitAI id, more than 10 score levels and more than 255 labels are reported before the run pays for anything.
- A finished result is no longer refused for its size. Only requests have a limit, now counted in bytes.
- `RunError.code` is the code of the step that failed first. An answer that cannot be read as JSON is a `NanoodleError` with the code `empty-result`, and the parser's error is its `cause`.
- `errors` is in graph order, and each entry has a `code` when the cause is known, including `upstream-failed` and `inputs-skipped`.
- Aborting with a plain `controller.abort()` reports the code `aborted` instead of a number. The original reason is the error's `cause`.

### Added
- `result.promptTrims`, `skipReason` on steps skipped by a gate or after failing, `ms` on failed steps, and `code` on `node-error` and `node-skipped` events.
- `result.warnings`, with an `input-dropped` entry for each wired picture that a model does not take.
- `timeouts.submit` and `maxPollFailures` on `Workflow` and `NanoClient`.
- Prices in the `x-nanogpt-pricing` header.
- Requests to the provider carry the User-Agent `nanoodle-js/VERSION`.
- Stable codes on input, setting, media and preflight errors.
- A 3D step that accepts text or an image takes an image as `nodeId.image`.

### Fixed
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
