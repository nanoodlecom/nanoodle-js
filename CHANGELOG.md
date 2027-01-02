# Changelog

## 0.43.4 (2027-01-02)

### Fixed
- **Circuit** no longer lists what only the case can show, such as "the button sits near the bottom of the candle". A flat board can never have that, so a board that passed every check was called `NOT AS ASKED`, and **Case** and **Program** carried the same complaint. The comparison now judges such a point by whether the part is on the board.

## 0.43.3 (2027-01-02)

### Fixed
- Game checks its four trained network inputs before making a paid request. A new wire replaces the saved network at the same input. Both Game and Train Network check locally available network data before an unrelated writer can start.
- The maker page checks the names it imports at build time. Train Network limits and video and audio errors keep their exports in the bundled code.
- Two-speaker avatars use the active speaker setting, including overrides from JSON and individual wires. Missing or incompatible voices stop a job before a paid request. LongCat 1.6 accepts recordings beyond 64 seconds and trims them to its billing limit.
- VEED Fabric 2.0 defaults to 720p. Version and resolution wires now take effect before the first paid step. An unsupported pair or a recording over the selected version’s limit stops the job.
- Avatar forecasts use the selected MagiHuman duration, the voice at 1080p for LTX 2.5, and the measured track for VibeMV. Fabric and PixVerse follow their selected versions and providers. Incompatible jobs and recordings outside published limits have no quote.
- LTX 2.5 edits use the source dimensions and the selected operation’s billing rule. Where the output size is unknown the estimate uses the highest applicable rate and marks it as a guess.
- Circuit, Case and Program check saved board results, reports and kit files together. A board with a failed check cannot start a paid follow-up. Forecasts include wired settings and image inputs.
- MAGIXX now sends the intended text, starting frame, references, edit or extension. Check the prompt, seed, media and sound options before a writer or another paid step runs.
- Video steps stop before spending on inputs the model cannot take. Estimates leave these steps unpriced. PixVerse v7 uses the selected provider's rates and checks the media and UTF-8 prompt limit for fal.
- Source-video estimates account for measured clip lengths, reference totals, per-job rounding, output tiers, language, subtitle presets and sample counts. A minimum or an example clip no longer stands in for an unknown processing price. A strict estimate omits uncertain quotes.

## 0.43.2 (2027-01-02)

### Fixed
- The loop page for the Python and Rust executors keeps its latest answer until the next call. In Chrome 151 a Train Network step there often ended with "the loop page failed: Promise was collected". The browser lost an answer when it freed memory just before the delivery. Chromium 160 does not do this. Nothing changes for nanoodle-js itself, which does not use this page.

## 0.43.0 (2027-01-02)

### Added
- **Train Network** (`trainnet`) trains a small neural network for a game: waves, flames, floors, creatures, heights. A chat model writes a program that makes examples, the step checks and improves it, and the network learns from 512 of them on your own computer in one to three minutes. The training costs nothing. Live progress shows real examples next to what the network draws.
- Its `network` output goes into the new `trained`, `trained2`… inputs of Game. The Game model is told what the network shows, what can be chosen and how to call it, and a playtest that never uses it is a fault. The finished game runs the network offline.
- It also gives a small live `preview` page, pictures of new samples, a `guide` and a `report` that says how close the network came to examples it never saw. Wire `network` into another Train Network step to change it.
- `nanoodle/browser` has `networkPreview` for the preview in a card, and `trainerSource` for pages whose security policy allows no WebAssembly.

### Changed
- The loop page for other executors may compile WebAssembly (`'wasm-unsafe-eval'`), which Train Network needs. It still has no way to the network and runs no text as a script.

## 0.42.0 (2027-01-02)

### Added
- **Circuit** designs a small circuit board from a description and sketches: schematic, layout, 3D model, parts with stock and prices, and the files a factory asks for. A chat model lists what is asked for, looks for parts, and writes the board as code. The circuit kit checks it, and the model repairs what failed and then goes through its list. **Case** designs printed parts around that board and puts both together as a 3D model. Both steps need the [circuit kit](docs/SPEC-engine.md#a-circuit-board-and-its-case), which is kept in the website’s repository under `vendor/circuit-kit`. `NANOODLE_CIRCUIT_KIT` points to a copy of that folder, and nothing else is looked for. Without it a run ends before anything is paid for.
- **Program** writes the CircuitPython program for the module on such a board. Nobody runs it, and its report says so in the first line. It is [read against the wires](docs/SPEC-engine.md#the-program-of-a-board): every pin that it names is wired to what it uses it for, every wired pin is read or set somewhere, a button has its pull-up, every name is made somewhere, and nothing is imported that does not come with CircuitPython. What does not fit is repaired with a diff. It needs no circuit kit.
- The model that writes a program for a board with a microphone is told how a breath differs from speech and claps. The advice comes from programs that were played in a simulated room: a breath is loud, low and comes in gusts, so one quiet moment must not start the count again.
- A page, or another host that cannot start a program, gives the circuit kit as a function: the load option `circuitKit`, or `circuitKit` in the `ctx` of `RUNNERS`. While one job waits for another, `pause()` stops its clock. [How](docs/DESIGN.md#the-circuit-kit).
- A result with a failed check is shown and marked, and comes without files to order or print from. A check that could not be made is named and never counts as passed. Both are also the new warning `not-finished`.
- A result whose checks hold but that lacks something from the list is `NOT AS ASKED` and names it. A repair that takes away what was asked for to make a check hold is undone. When the model takes lights, buttons or chips away and says that none is missing, the result is `NOT COMPARED` and the report names the numbers. A point that the comparison could not judge makes it `NOT FULLY CHECKED`. A program for a board that lacks something, or that nobody compared, is not finished either.
- **Case** and **Program** stop before their first paid request when the board they get failed its checks.
- The archive of a **Circuit** or a **Case** has the report of the step in it, and says at its top how the result ended. Whoever gets only the archive reads the same as you.
- The estimate of `circuit`, `case` and `program` names the price with every repair, which is two to five times the usual one.
- **Circuit** and **Case** plan how large the finished object is, and measure the result against it. A board lies flat in its case, so a board that is too large for a slim object is `NOT AS ASKED`, and so is a case of another size or shape.
- [examples/candle-light.json](examples/candle-light.json) turns a sketch of a candle into a board, a case and its program.
- Python and Rust do not have `circuit`, `case` and `program` yet.

### Changed
- When `circuit`, `case` or `program` fails, runs out of time or is stopped after a paid answer, the error in the report has what the model wrote as `text`.

## 0.41.2 (2027-01-02)

### Fixed
- Game, Draw 2D and Build 3D apply an edit that adds lines in two places and ends with blank lines past the end of the file. They often asked the repair model about such an edit, which cost a second request. The bundled Patchling is now 0.4.2.

## 0.41.1 (2027-01-02)

### Fixed
- Speech honors the selected format, speed range and voice instructions, including values from wires and `--set`. Qwen Audio 4 keeps an explicit MP3 choice when the model defaults to WAV.
- Long speech splits on the model's actual limits, including Qwen's double weight for Han characters and Kotoba's UTF-8 byte limit. If a saved input or a known wire cannot fit, the run stops before other steps send requests.
- Transcribe prepares local audio for Qwen Audio 4 ASR, splits long recordings and checks the language, output and minimum duration before upload. It refuses requests for timestamps or speakers on this model.
- Estimates follow the words sent in each request and the catalog's duration default. Transcription prices respect whole-second reservations and proportional billing, including the ten-second minimum on Scribe v3.
- A long file path no longer hides a silent video's missing audio stream. Mixing in a soundtrack works, and a damaged file with similar words in its name still fails.

## 0.41.0 (2027-01-02)

### Changed
- The delivery ParticleGAN takes Natural, Upbeat or Gentle as an input. Compare the same character, line and take with different deliveries. Captions and mouth movements follow each reading.
- The English spelling ParticleGAN gets 175 more pronunciations exactly right on 12,633 held-out words. Custom name readings still take precedence.

## 0.40.1 (2027-01-02)

### Fixed
- The TypeScript declarations for `nanoodle/browser` now describe the Voice Network recipe, all four speakers and the cast, delivery and take controls. Game helpers now accept a voice wire and expose its named speakers.

## 0.40.0 (2027-01-01)

### Changed
- Games with a Voice Network now use eleven conditional ParticleGANs, including pronunciation, timing, accent selection and sound refinement. The same speaker, line and take repeat consistently offline. Existing graphs and cast settings still work.

## 0.39.2 (2027-01-01)

### Changed
- Patchling 0.4.0 now applies the edits of Game, Draw 2D, Build 3D, Motion director and the other steps that edit a file. More edits with slightly wrong lines or old names fit at once, so fewer repairs need a second request. The small model for repairs may also answer with edit blocks.
- A host that passes its own Patchling needs 0.4.0 or later. With an older one, the code steps load the copy in this package.
- Motion director accepts more diffs: mixed line endings, a blank line between two hunks, a hunk that starts with `@@ @@`. It now refuses an edit with a wrong end-of-file mark, a last hunk with too few lines when nothing closes the fence of the diff, and a few edits whose place is in doubt. The rules are in [SPEC-motion-diff](docs/SPEC-motion-diff.md).

### Fixed
- In Game, Draw 2D and Build 3D, an edit that is already in the page a few lines from its number no longer goes to a second copy of the same code. This includes an edit that only removes lines.
- When a part of an answer is in the page already, its lines now count for the line numbers of the parts below it. One of those could go to a wrong copy of the same line before.
- Several edit blocks in one fence, each with the name of the file, are now applied.
- A part that the end of the answer cuts off is no longer applied. The next repair request names it, without a request to the small model. This also goes for a part that belongs to another file, which was dropped without a word before.

## 0.39.1 (2027-01-01)

### Fixed
- On Linux, cancelling a browser step also stops its Chromium helpers, including those that have already closed their pipes.
- Avatar and lip-sync estimates use the measured length of an uploaded recording even when a saved duration is missing or stale. An 8.15-second voice now counts as nine seconds before the model’s billing limits apply.
- LLM steps keep the temperature within the selected model’s declared limits, even when a wire chooses the model. If a saved number or an override falls outside the range, a warning shows the value used. The saved workflow stays unchanged.

## 0.39.0 (2027-01-01)

### Added
- A game can give a character four readings of a line. Pass `{ take: 2 }` to `prepare` and `say` to use the second reading. Each take has its own timing for captions and mouth movements.

### Changed
- Voice Network games use a new offline English model. The same four speakers can change rhythm and emphasis across repeated phrases. Existing cast assignments and voice wires still work.

## 0.38.3 (2027-01-01)

### Fixed
- In Game, Draw 2D and Build 3D, an edit that fits several places needs a clear line number or more context. Even a single ambiguous edit now gets one repair attempt before it is reported.
- Repeating a numbered change in the same reply no longer sends it to a second copy of the code. A change already visible at its numbered lines can stay in place when the rest of the reply is applied.

## 0.38.2 (2027-01-01)

### Fixed
- Game, Draw 2D and Build 3D keep more of a model’s edit. When one part of it does not fit, every other part that fits still goes in, also one without a line number.
- Line numbers now follow the parts of an edit that went in before. A part with the right number no longer lands in the same lines further up. When the same lines stand in several places and the number is not clearly nearest to one of them, the part is asked for once more instead of guessed.
- A part that the small model leaves out of its answer is named in the next repair request. Before, it was forgotten without a word.
- In a page with Windows line endings, the last line of a part keeps its own when the edit has them too.

## 0.38.1 (2027-01-01)

### Fixed
- Chat estimates now honor `max_billable_prompt_tokens` from the catalog. The Universal Summarizer estimate counts at most 10,000 input tokens.

## 0.38.0 (2027-01-01)

### Added
- One Voice Network can give a Game up to four persistent characters. Set Cast to one assignment per line, such as `Pip = bright` and `Sol = deep`. Use `kitNetwork.voice("Pip")` for Pip’s speech, captions and mouth. Each character can speak or stop independently.
- Clear and Deep join Bright and Warm. A shared conditional ParticleGAN model speaks English locally. Existing games can keep using `kitNetwork.voice()`.

## 0.37.1 (2026-12-31)

### Fixed
- Game now rejects arrays and objects saved in its voice field with `invalid-setting` before any provider requests. To give a Game a voice, wire a Voice Network to it.

## 0.37.0 (2026-12-31)

### Added
- **Voice Network** gives a Game an offline English voice. Connect `voicenet.network` to `game.voice` through the same Network input as Collision, Effects and Steering for spoken announcements or character dialogue. Pick Bright or Warm, delivery and pace. Set pronunciations for names and abbreviations. The game uses embedded ParticleGAN models and needs no speech service.
- **Lip Sync 3D** can prepare a fitted face for live dialogue in `game` mode. Wire the model to Game alongside Voice Network. Recording mode still follows one audio file.

### Changed
- **Effects Network** now draws individual particles from its learned ParticleGAN rows. Each event keeps its overall profile, count and forces. Replays are deterministic, though the individual sparks differ from earlier builds.

## 0.36.2 (2026-12-31)

### Fixed
- Seedance 2.6 estimates use the source clip’s length for extensions, edits and motion control. A missing source length or an unlisted rate leaves the step unpriced.
- The estimate now follows source and output rates for Seedance 2.0 edits, Seedance 2.5 Flash, MAGI 2.5, DreamActor V2, 3D to Video, Video Background Remover Pro, Depth Pro 2 and Kandinsky Video SR. Clips outside a model’s accepted duration stay unpriced.
- Seedance 2.6 and Flash now price a single Video edit clip in reference mode by its measured length and the requested output. Unknown lengths, oversized clips and extra video references leave the step unpriced.
- Seedance 2.5 Standard and Turbo edits now bill the measured source plus the requested output. A fractional source length keeps the estimate tentative because the catalog gives no rounding rule.
- A saved video job setting containing a JSON object with a `toString` field no longer stops the graph’s price forecast.
- MP4 duration estimates account for reordered video frames. A 9.1-second source with a two-frame delay at 10 fps now bills as ten started seconds for a Seedance edit.

## 0.36.1 (2026-12-31)

### Fixed
- A valid setting override can replace a saved object or list even if it contains a field named `toString`.
- When a saved setting is an object or list, `--set` and library overrides now validate the replacement even if its text matches the old value’s string representation. Invalid overrides return `invalid-setting` before any request.

## 0.36.0 (2026-12-31)

### Added
- Connect Collision Network, Effects Network and Steering Network to Game individually or together. The three local steps output small, repeatable recipes. A downloaded game carries the trained generators it uses and runs them offline.

## 0.35.0 (2026-12-31)

### Added
- **Local Skeleton** uses a compact model and Patchling in your browser. No key is required.
- **Skeleton** fits a standing GLB with one Patchling edit and shows the joints from two angles.
- Follow long gloves past the wrist, keep material seams together and repair damaged normals on generated meshes.
- Share one skin across compatible Build 3D solids and track the corners of flat boot soles as they roll.
- **Moveset** runs locally. It gives a fitted character 24 moves with eight variations each. Choose one take or export all 192 clips in one model. Wire the resulting GLB to Game.
- Game can blend Moveset clips locally, keeping boots above the floor and guiding arms around the character.
- One-shot clips from Moveset reach the last pose in Render 3D and Slice 3D. Game can select a few moves from a large library.
- Choose a different take for each clip in one **Moveset**. For example, `All, Walk@3, Kick@7` keeps the other 22 clips on the default take. Clip names stay the same for Game.

## 0.34.1 (2026-12-30)

- Inspection preserves malformed saved defaults for validation and repair, even when an object contains a `toString` field.
- Use `nanoodle -- run` or `nanoodle -- inspect` with `--env-file`. This keeps Node from loading the file first and preserves the JSON error report if the file is missing or unreadable.
- Browser media and 3D tools now read saved numeric settings like the CLI. For example, `0x20` means 32 and `25px` falls back to the default.
- Resize / crop now keeps the position chosen in the editor with `focusX` and `focusY`. Older workflows still crop the center.
- Overlay video honors `fitInside` when a clip would extend beyond the frame. The default still allows clipping. Half-pixel positions round up just as they do in the editor.
- The Composite images step respects each overlay's size, position and stack order, even with an empty optional upload. Use `--set` to edit individual layers by their picture number.
- The report schema accepts Document inputs and outputs. The conformance runner checks each JSON report against that schema.
- Ignore out-of-range frame numbers when showing the minimum frame count for a damaged workflow.
- Video edit lists a keyframe time once even when several saved wire names refer to it.
- Choice no longer asks callers for a selection that a wire already supplies.
- Video edit and Avatar accept `size`, `aspect` and `duration` through `--set`. Omitting them still leaves the choice to the source and model.
- Inspection marks the CivitAI setting of a locked Image step as locked.

## 0.34.0 (2026-12-30)

### Changed
- Use **Build 3D** for characters. It takes a brief and optional reference pictures, and uses a paid chat. The experimental Creature Breeder node, parent inputs and browser helpers have been removed. Workflows that still contain the old node stop before a request. Replace it explicitly or reuse a saved GLB through a 3D input.
- **Art Director** now defaults to Spell Forge and can also target Living Worlds. Both local makers still run without a key.

## 0.33.0 (2026-12-29)

### Added
- **Creature Breeder**, **Spell Forge** and **Living Worlds** run locally with embedded ParticleGAN weights. Export animated characters, transparent spell sheets, islands and reusable DNA, animation layouts and terrain maps. A picture can set the accent color.
- **Art Director** uses one Patchling edit to turn a text brief into a checked design plan. Wire the plan into a maker, save it, or feed it into another edit. The CLI saves these plans as JSON with `--save-step`.

## 0.32.0 (2026-12-29)

### Added
- **Game** gives the model named references, clip timing and compact previews. Large images keep their resolution in the playable file when space allows. Edits send the new art and a playtest, and repairs reuse the file descriptions. Inline media are restored locally after each patch.
- **Draw 2D** sprite sheets carry their clip layout. Wire a sheet to Game to use the animations by name, including in saved games.
- **Game** exposes local measurements in `window.artInfo`, including visible image bounds and colors, 3D bounds and clip times, audio markers and estimated activity, and changes between sampled video frames.
- **Draw 2D, Build 3D and Animated** share compact reference previews. Repairs keep the current result and the measurements they need. Inline media in editable drawing and model programs stay local.

### Fixed
- **Game** can read changing pictures and cue times from short H.264 MP4 and opaque VP8 or VP9 WebM clips even when a paused browser player repeatedly paints the same frame.

## 0.31.0 (2026-12-29)

### Added
- **Face Rig** (`facerig`) uses one Patchling edit to place speech and expression controls on an uploaded or built GLB.
- **Lip Sync 3D** (`lipsync3d`) turns a voice into a one-shot morph animation locally. Edit timings, choose a ParticleGAN take and keep the original audio.
- **Game** accepts per-character facial controls and speech timed to an audio clock. The game runs with the assets locally. Its model sees the face interface, with no mesh, voice, trained weights or face screenshots.

## 0.30.0 (2026-12-29)

### Added
- **Animated** (`animated`) adds a motion clip to an existing GLB. Describe the move, name the clip and choose its duration. A chat model edits keyframes with Patchling. The step checks the resulting motion and outputs the model, a preview, a pose sheet and a report. It preserves the mesh, materials, skin and existing clips.
- `loop` defaults to true. Turn it off for a motion that ends in a held pose. Render 3D videos play the newest Animated clip by default and honor its loop setting.

## 0.29.0 (2026-12-29)

### Added
- Browser workflows can draw lettering, QR codes and textures, edit pictures and sound, render 3D models and make or edit videos using the page’s own media tools. The results are data URLs that later steps can read. If a required encoder is missing, the workflow warns before starting a model that would feed it.
- The shared test kit’s `--coverage` option checks for a successful run of every executable node type in each executor.

### Fixed
- **Game, Draw 2D and Build 3D** now run through `Workflow.run()` in a browser. They use sandboxed frames and the browser’s video decoder. The CLI still checks for sandboxed Chromium before any model call.
- **Soundtrack** preserves frames and timing in short H.264 movies that use an edit to align B-frames. These files work even in browsers without MediaRecorder.
- **Video lettering** can read the colors of an SVG background containing an HTML label in Chrome.
- **Combine and Soundtrack** can record clips in Firefox, where the canvas stream controls frame capture. Browsers without manual frame controls capture canvas changes automatically.
- Game, Lettering and other Chromium steps can start even when the system temporary directory is too long for a Unix socket. The runner uses a short, private directory and removes it when the browser closes.
- On Linux the runner prefers the installed Chrome over a Playwright download so Game can use its sandbox. An explicit `NANOODLE_CHROME` path still wins and is checked before model calls.

## 0.28.0 (2026-12-28)

### Added
- Library callers can set `hostMedia` on a workflow to provide temporary HTTPS links for wired files when a model requires a public URL. This lets a host connect uploads and files made during a run to steps such as Clean voice, Split song and Sound for video. The CLI and workflows without this option keep the existing public link checks.

## 0.27.0 (2026-12-28)

### Added
- **Transition image** (`transitionimage`) offers Particle morph and Ink transition under one `effect` setting. Existing `particlemorph` and `inktransition` workflows keep their effect, connections and output names. Motion director targets the selected effect.
- **Transition video** (`transitionvideo`) joins two clips with a crossfade or a wipe in any of four directions. `duration` sets the overlap in seconds. Sound fades across the join. If the sound starts before the first picture or ends after the last, the video holds that picture. The step runs locally with FFmpeg.
- **Particle morph** turns a picture into sparks that form a word or a second picture. **Ink transition** reveals a second picture through a spreading ink edge. Both make silent MP4s locally with Chromium and FFmpeg. They include sample artwork and support one-way playback and loops.
- **Animate 2D** keeps the step’s path, size and travel when a partial motion plan leaves them out. **Particle morph** can center both subjects automatically with `morphFit` set to `auto`. Existing workflows keep the original framing.
- **Motion director** can edit a Particle morph or Ink transition plan in one chat request. Set `target` to the selected effect. Directors without a target default to Animate 2D. The executor checks the target and known plan settings before paid work.

### Fixed
- A Motion director wired to an individual film setting such as `size` or `fit` could pay for an edit before the film rejected it. The executor now catches these wires before spending when the film is certain to use the setting.
- A blank or malformed Motion director target now stops the estimate and the run before any paid request, even when another step supplies the plan. A valid target override can repair a saved workflow.
- A workflow could hang after Chromium exited if one of its helpers kept a pipe open. Game, Draw 2D, Build 3D and steps that draw in Chromium now finish cleanup even after a failed or canceled start.
- Chromium steps retry temporary profile cleanup if a helper is still writing files when the step times out.

## 0.25.1 (2026-12-28)

### Fixed
- Motion director now refuses unsupported targets before a paid request. A workflow saved for Ink transition or Particle morph with an empty starting plan could buy an Animate 2D edit. That release required the Nanoodle editor for those transitions.

## 0.25.0 (2026-12-27)

### Added
- **Pictures of the website's newer Texture maker.** It has a second network, with more variety and straighter tiles, bricks and weaves. Recipes from it have `v: 3`, in an image input and as `codeTexture` or `backTexture` of a QR code. Older versions of this package leave out such a recipe in an image input, and draw another material in a QR code. Recipes with `v: 1` and `v: 2`, and the looks of the QR code, are drawn by the first network as before. The second one adds 0.9 MB to the package.

## 0.24.0 (2026-12-27)

### Added
- **The Particle backdrop step runs.** `particles` makes a silent loop of 1 to 30 seconds with fireflies, silk, star trails, an aurora, cherry blossoms, a galaxy or neon rain, alone or over a wired picture. It is free and local, and needs Chromium and ffmpeg. The pictures are the editor's, because its own modules draw them.
- **The Animate 2D step runs.** `animate2d` moves a picture along a path, or plays a clip of a sprite sheet from Draw 2D on it, on the sea, a color, a wired picture or moving lights. A model can write the path as a small JSON plan. The step reads the plan strictly, and nothing in it is run. It is free and needs the same programs.
- What these two steps are sure to refuse stops the run before anything is paid, in the editor's words. So does a wire of the wrong kind: a picture for a setting, or a text for a picture.
- **Motion director** (`motiondirector`): say how a picture should move, and a chat model changes the motion plan, which comes out as text for an Animate 2D step. It is one paid request and never a second one. A plan, a prompt or a model that cannot work is refused before the run, and an answer that does not fit fails the step with its price. [How the answer is read](docs/SPEC-motion-diff.md).

### Changed
- **A saved setting is no longer left out because `--catalog` was not given.** A video step saved as 480p ran in the 1080p that its model uses by itself, which costs more. Now the run asks NanoGPT for its public list first, when a step has a setting that only the list can place: the resolution, shape, length, frame rate or sound switch of a video step, the shape, steps, guidance, negative prompt or “match source” of a picture step, the language, format or number of versions of a sound, how a `remix` step sends its track, times or speakers of a transcription, and the size and options of a step whose model a wire names. `kling-4.0` and `vidu-q4` always need the list, because they have to be told which job they do. The request is free, has no key and is sent at most once in a run for each kind of model. When the list does not come or lacks the model, the setting is left out with a warning, as before. `inspect` and the estimate ask for nothing. [The rule](docs/SPEC-engine.md#when-a-run-asks-for-a-list).
- **More runs that are sure to fail are refused before anything is paid**: a text that is known before the run and is no use to a number, a color, `modelOpts`, `extraJson`, `timeoutMs` or the `url` of a sound, and a wire into an input that a video model has with none of its options, also while an earlier step still writes `modelOpts`.
- `matchSource` of an `edit` or `inpaint` step gets the warning `setting-dropped` when the model is in no list. The shape used to be left out without a word.
- The messages for a wire that leads to no step, output or input are those of the editor. They say which step to mend.

### Fixed
- `generateAudio` and `generate_audio` in `modelOpts` are one switch when the model lists only one of them. A clip that was saved without sound came back with it, and the estimate counted it wrong.
- MOSS Image LoRA (`moss-image/text-to-image-lora`) gets its LoRAs in the three places that it reads. They used to be left out.
- A workflow file with thousands of lists inside each other is refused with `invalid-json`. It used to end in `Maximum call stack size exceeded`. The same goes for such a text at `modelOpts` or `extraJson`, and for an answer of a transcription.
- A `compare` with a number of several megabytes no longer stops with that message.
- A text that is spoken one character at a time keeps an emoji whole.
- The estimate no longer calls the length of a broken recording known when the file names a rate of 0.

## 0.23.0 (2026-12-26)

### Added
- For a page that hosts the runners: `ctx.resume` picks up a 3D job by its `runId`. The step then needs none of its inputs and sends nothing that costs money. `NanoClient.video` takes `resume` in its options too.

### Changed
- **More than one picture for a 3D model that is not in `--catalog`**: the run asks NanoGPT for its public list of 3D models, which is free, and sends all of them under the names of that model. The same goes for a picture at `reference`. When the list does not come, the run is refused before anything is paid. It used to send the first picture and pay for a result without the others.
- **A setting of a 3D model that only counts beside another one** goes out with it alone, such as the animations of a model without its rig. When it was set, the warning `setting-dropped` names it, and the estimate leaves it out.
- `inspect` lists the prompt of a `model3d` step as required until a picture or a 3D file is wired.
- **Drawings in Chromium take turns.** `lettering`, `qr` in a decorated look and Texture maker pictures are drawn one at a time in a process, and the two minutes count from the turn of a step. Several at once could all run out of time on a computer without a graphics chip.
- The message for a 3D file that is too large names its size and the limit as the website does.
- **More graphs that are sure to fail are refused before anything is paid.** Two wires that always bring two values into one input are now found also when a text that nobody knows yet opens both steps at `runIf`, when other parts of the workflow hold more than 8 yes-or-no answers, and when there are more than 8 before the step itself and the two wires always bring something.
- **A known text that is no use to its step stops the run before anything is paid**: a blank one for a prompt, and words where a picture, sound, clip or 3D file belongs. The step used to fail at its turn, after others were paid for.
- A custom endpoint takes any text at `image`, `audio` and `video`, because a server of your own can know a file by a name. It used to be refused.
- **A picture that Image, Edit or Inpaint makes is refused as the `background` of `vedit`** before anything is paid, because it has no public link. Models of Recraft can answer with a link, so they start. The same now goes for `music`, which used to refuse them too, also while a wire still has to name the model that draws.
- **All pictures of a step go to more steps.** A wire from `images` brings the whole list to `composite`, `game`, `draw2d`, `build3d`, to the references and the middle pictures of a video step, and to a `model3d` model that takes several pictures and names no sides, as views of one object. So one wire is enough for a `composite`. What is over the limit of the model is left out with a warning. The estimate counts all of them.
- A model with a place for each picture, such as `google/virtual-try-on`, takes the first picture of such a list in each place. The run used to stop after the pictures were paid for.
- A custom endpoint gets a wire from `images` as a list also when there is one picture in it. It used to get the picture alone.
- `composite` with fewer than two pictures says “Connect at least two pictures.”

### Fixed
- **A sound is as long as its bytes say.** An MP3 with the silence that its encoder added, and an M4A or MP4 with a start or an end that is cut off, had a few hundredths of a second too much. So a recording of exactly 15 minutes went out in two parts, which can cost more, and a cut had silence at its end. A sound that begins later than its clip is cut at the right place.
- The length of a bare AAC file is right. It used to be a guess from its size.
- A sound file that is made to be slow to read no longer holds up a run.
- A part of a recording for which the model sends no text at all is empty, without the warning that the names of the speakers are missing.
- The longest sound that a model takes for a portrait that talks counts in every video step that sends it one, not only in `lipsync`.
- **No old picture goes out beside a new character.** A picture that is wired to `image` of a `vedit` that puts it into the clip now replaces every picture saved in `modelOpts`, whichever of the five names it has.
- A wire from `picture3` of a step that is sure to make two pictures is refused before anything is paid also when a known text sets the number and a failure of that step skips it.
- A graph is no longer refused because the `text` of a branching Decide at `runIf` was taken for empty.
- A `qr` with a texture that nobody knows is drawn as if it had none, so with the look `plain` that side is a plain color. It used to be the snow of the default look. A look such as `constructor` no longer fails the step.
- The estimate of a cut is certain when a known text sets its start or length.
- **A paid result is no longer lost when its link has no scheme**, such as `//files.example/a.png`.
- A link in an answer that is a number or an object fails the step with `empty-result` and its price. The step used to be `done`, and then saving failed.
- `splitsong` fails with `empty-result` when the finished job has no sound that can be used. It used to end as `done` without an output or a warning.
- A chat answer that is a list of plain texts is read. It used to be empty.
- An Image input that is wired to `images` gets the first picture, not the whole list, and so does an input that reads text.
- **A picture, sound or clip that is wired into a setting is refused**, before the run when an input step holds it. Its base64 could name a shape such as `7x3` by chance.
- The same text wired twice into one setting is checked before anything is paid.
- A recording that is served without a real type, such as `application/octet-stream`, is sent under the type that its first bytes show, and the estimate counts its parts like the run.
- The report names the job of an earlier run that a step went on with: `runId` used to be `null`.
- A step that gets a PNG with damaged pixels fails with the code `media-failed`. It used to pass on a message of zlib without a code of its own.
- Chromium no longer keeps running when the command that started it is killed.
- A step that draws in Chromium no longer fails when a network of the computer comes or goes at that moment, such as that of a container.

## 0.22.0 (2026-12-26)

### Added
- **New step `overlayvideo`**: lays one video over another, such as a cutout or a small picture in a corner. It has the inputs `video` and `top`. `place` or `x` and `y` say where the upper one goes, `scale` how wide it is in percent, `start` when it appears, `ending` whether its last picture stays, it starts again or it goes away, and `sound` which of the two is heard. Clear parts of a WebM or MOV let the lower video through. It is free and runs with ffmpeg. The same videos and settings always give the same file.
- A text on a wire can set `scale`, `x`, `y` and `start` of that step. `30%` counts as 30 there.
- **Words at a place of their own.** `lettering` and `vlettering` have the settings `x` and `y`: where the middle of the words goes, in percent of the picture. 0 is the left or top edge, 100 the right or bottom one. The words stay whole, and beside an edge they get smaller or take more lines. A text on a wire can set both, `30` or `30%`. In a film `y` takes over from `place`. Without them the pictures and films are the same as before.
- **A 3D file that the next step cannot read is refused before anything is paid.** The kind of the file in a 3D input is read from its first bytes, its name, its type or its link, and the message says what the step takes: an STL is no use to `tripo3d/smart-segment/model`, and Render 3D opens GLB and glTF. A file of an unknown kind still goes out.
- **A file for a Tripo model is refused before anything is paid**, because these models open only a public link.
- **Text wires reach the settings of about 160 more picture models**, which the catalog leaves out: steps, guidance, styles, file formats, upscale factors, reasoning and more. A wired model also keeps those of the saved settings that it has. A run without such wires sends what it sent before.
- **The estimate knows what these settings cost**: Max mode doubles the price of `flux-kontext`, HD detail makes a Midjourney picture cost half as much again. Where nobody says how much more a setting costs, the price is a guess. Bria Upscale Exact is priced by the size of its result, and version `2.7-pro` of Riverflow by its own list.
- **A cutout that is sure to be a JPEG is refused before anything is paid**, when a Mask step goes by its see-through parts.
- **More models make a portrait talk.** `lipsync` works with models that also make plain clips: Seedance 2.6, HappyWan and P-Video 2 Pro. It always asks them for that job, sends no length and no shape, and refuses a sound that is too long for it. Such a step used to get a plain clip when the mode was not saved.
- **New lips for a clip.** `vedit` with the mode `lipsync` gives the people in a clip new lips for the sound at `audio` (P-Video 2 Pro). The run used to be refused.
- **A list of shots in place of the prompt.** Models that take either one, such as Kling 3.0 Turbo, get the list from `multi_prompt` alone. `tvideo` then needs no prompt. The durations of the shots set the length of the clip, and a sum that the model does not make is refused before anything is paid.
- **Several keyframes, each with its time.** `vedit` has `keyframe2`, `keyframe3` and so on, with the settings `keyframeTime2` and `keyframeTime3`, for LTX-2.5 Shot Edit. Two at the same time, or a later one without a time, are refused.
- **Pictures in the middle.** `ivideo` has `middle1`, `middle2` and so on, for the pictures between the first and the last one (Kling 4.0).
- **A film from a 3D layout.** `vedit` with the mode `layout-to-render` gives the video of a 3D scene the look of the picture at `look` (LTX-2.5 Upscale).
- **Background music.** `tvideo` and `vedit` have the port `background_music` for models that load music from a link (Copycat).
- The estimate knows the prices of all these jobs, and those of models with a price for each mode.
- **A picture or a video for Music.** `music` has the inputs `image` and `video`, for models whose entry in the catalog names a key for one: Lyria 3.5 takes a picture and Mirelo SFX 2.0 a video. Only a public `https` link will do. A file, a picture that an earlier step draws, and a model that takes none are refused before anything is paid.
- The estimate knows the length of a sound for a video: it ends with the video, and has a default and a shortest length of its own, also when only `extraJson` names the video.

### Changed
- The conversion of `ideogram/vector` counts as 0.625 of the listed price, no longer as $0.17.
- A picture for Bria Upscale Exact is made smaller when more than its 72 megapixels would come out. The factor of an upscaler counts by the size that goes out, no longer by the saved one.
- A `model3d` step without the 3D file that it needs says “Connect a 3D file first.”, no longer “a model”.
- A `model3d` step whose model comes on a wire runs without the picture or the prompt that only the saved model needs.
- VP9 without a named matrix is read as BT.601 at any size, as a browser does. It used to be BT.709 from 720 lines on.
- **A `lipsync` step with one of those models, new lips and a 3D layout need the entry of the model.** Without `--catalog` the run asks NanoGPT for its public list of video models, which is free. When the list does not come, the run is refused: the model would make a plain clip at full price. A step with a list of shots asks for it too.
- When a mode belongs to another step, the message names that step.
- **More files are refused before the run where only a public link will do.** The run now looks through a Decide at the pictures that it can hand on, at the text that a wire brings to an input step or to the `start` of a Trim video, and past one that was left empty. When several wires can bring the file, the best of them counts.
- The estimate for `ideogram/v4.6` follows the size of the picture on `inpaint`, and on `edit` at size `auto`: more than 2048 × 2048 pixels cost twice as much.
- For `ideogram/v4.5/edit`, `ideogram/v4.6` and `bria/fibo-2`, `inpaint` sends no size and no shape, and warns when one is saved. The result has the size of the picture.
- `inspect` and `Workflow.settings` list a time for each wired keyframe.

### Fixed
- **Inpaint works with `ideogram/v4.5/edit`, `ideogram/v4.6` and `bria/fibo-2`.** They read the mask under another name than the one that it was sent under. The two Ideogram models change what is black in the mask, and the step turns it round for them. `client.image()` names the mask for them too, but does not turn it round.
- `combine` keeps the loudness of clips with mono sound. They used to come out 3 dB quieter when the clips were encoded again.
- When a wire names another video model, the step no longer asks it for a job that the step cannot do. A `vedit` step could ask for a clip from a picture, which was paid for and was not the edit.
- A list of shots or elements with a long run of blanks in it, as a model sometimes writes, is read at once. It could take minutes.
- When a wire names another model for a `model3d` step, the settings of the saved one stay behind. They used to go out with a request that is paid for.
- The estimate of an animated GIF is a guess. It used to be shown as the price of one still picture.
- `game`, `draw2d` and `build3d` are refused before anything is paid when Chromium cannot start its sandbox, as on a new Ubuntu. The steps in front of them used to be paid for nothing. The same goes for a picture in the graph on `drawing` that no `draw2d` step made.

## 0.21.0 (2026-12-26)

### Added
- **"Run only if".** Almost every step has a new input port, `runIf`. A wire into it decides whether the step runs, and nothing else. The `yes` or `no` of a branching Decide or a Compare opens it for that answer. Any other wire opens it when something comes: a text that is not blank, or a file. Several wires are fine, and one open one is enough. A step that does not run costs nothing and is `skipped` with the reason `branch`. The progress event then has `byRunIf: true`.
- **New step `compare`**: yes or no without a model. It reads the one number in a text and says whether it is at least, at most or equal to yours, or looks for a word. The text goes on through `yes` or `no`, as from a branching Decide. It is free. One that is sure to fail is refused before anything is paid.
- **A text on a wire turns a switch**: the switches among the options of a model, `instrumental` of `music` and `showThinking` of `llm`. `yes`, `on`, `true` and `1` are on, `no`, `off`, `false` and `0` are off, a blank text leaves the saved value, and anything else stops the step. The `yes` or `no` of a step cannot turn one, because it brings the text that was judged. Such a graph is refused before anything is paid.
- `planBranches()` also routes `compare` and `runIf`, and has `byRunIf(id)`.
- **A model that needs an input which the step has no port for is refused before anything is paid**, when the catalog has it: a talking picture on Image→Video needs a sound, an upscaler on Generate image needs a picture. The message names the step to use.
- **A 3D model without GLB is asked for glTF** when Render 3D or Slice 3D opens its file. When a model makes only FBX, 3MF, SPLAT or PLY and the next step cannot open that, the step runs with the new warning `file-not-opened`.
- **An `https` link that a text brings to the `model` port of a 3D step is the 3D file**, and no longer the name of a model.
- Some `edit` models need no instruction, such as upscalers and `bria/remove-background-guided`. The models that take none are known without a catalog too.
- **Every picture of a set has an output of its own.** `image`, `edit` and `inpaint` have the outputs `picture1` to `picture99` beside `image` and `images`. A wire from a picture that the step is not set to make stops the run before anything is paid, and one from a picture that the model did not make fails the step that waits for it.
- **`edit` and `inpaint` make variations**, as `image` does. The new setting `variations` is held to what the model makes, takes a wire, and counts in the estimate.
- **Lettering has a see-through ground and other shapes.** `backing: transparent` gives a PNG of the words and their shadow alone. `shape: background` gives the picture the shape of the wired background, up to 2048 pixels.
- **A QR code can be made of anything.** `codeTexture`, `codeColor`, `backTexture` and `backColor` change the code and what is behind it, and a picture wired to `material` or `background` takes their place. Colors that a camera could not tell apart are moved apart, with the warning `qr-colors`. So is a light code on a dark ground.
- **A text on a wire can set options that the catalog leaves out**: `quality` and `background` of the GPT Image models, and the conversion of `ideogram/vector` into lines. The estimate knows the price of that conversion.
- **FLUX.3 Klein takes a LoRA on `edit` too.** The estimate is then a guess, because no list says what a LoRA adds.
- **Long recordings are transcribed.** `transcribe` cuts a recording that its model does not take whole where it is quiet, sends the parts one after another, and makes one text, one list of times, one file of subtitles or one list of speakers of them. An hour takes 5 requests with models that read Opus and 37 with others. It used to be refused.
- **Long texts are spoken.** `tts` cuts a text that is over the limit of its model at the end of a sentence, and joins the sounds. It used to be cut off with an entry in `promptTrims`.
- **A paid part is never bought twice.** When a part of a recording or a text fails, or the run is stopped, the parts before it are kept. The command line keeps them in `unfinished-parts` in `--out`, with the new warning `parts-kept`, and a library in memory or in a `PartsFolder`, with the new option `parts`.
- **The Split song step runs.** `splitsong` takes a song by link apart into `vocals`, `drums`, `bass`, `guitar`, `piano` and `other`.
- **The Sound for video step runs.** `videosound` gives a clip by link the sound that you describe, as `video` and as `audio`.
- **`Elevenlabs-STT` gives times and subtitles**, although its entry in the catalog lists only JSON.
- The estimate knows how long a sound or a clip in the graph is and how long a cut will be, prices the new steps, and says in `requests`, `requestsAtMost` and `note` how many requests a long text or recording takes.

### Changed
- **A wire into `temperature` of `llm` and into `width` and `height` of `resize` reads its text as a person would**, like the other settings: `about 1.5` is 1.5, and `800 px` is 800. A number outside the limits is moved into them. It used to fail the step. A chat model with a temperature of its own ignores the wire.
- **A wire into `instrumental` needs the list of sound models**, which a run without `--catalog` asks for, as for the other settings of a song. Another word than yes or no used to count as no, and now stops the step.
- **The number in a text on a wire can start with its point or comma, and a minus can be the real one or a short dash**: `.5` is 0.5, and `−5` and `–5` are -5. They used to be 5.
- When a wire names a chat model with a temperature of its own, the saved temperature is left out.
- **A wired file that the model does not take stops the run before anything is paid.** It used to be left out with the warning `input-dropped`, and the rest was paid for. That goes for a reference, an end frame, a character, a background and a keyframe of a video step, for more of them or more pictures of an `edit` than the model takes, and for a 3D file for a model that builds from scratch. A portrait for an avatar model that needs none is now left out with that warning. It used to stop the run.
- **A saved mode of another step stops the run**, such as `extend` on Text→Video. The model would make a plain clip instead. A saved `task` of `edit` or `extend` is left out there.
- **A file for an input that takes only a public link is refused before the run**, also when a step such as Resize or Mix audio is sure to make one, or a Speech step that joins the parts of a long text. A saved link to your own network counts as a file here. `minimax/music-cover` takes only a link too.
- **A text that brings a link to your own network to a paid step is refused before the run.** The step used to fail, after others were paid for.
- A video model that puts a person into a clip is refused without a picture of that person, and Meshy N1 without a picture.
- An `extend-song` model is refused without lyrics, and so is any song model that needs them on a Speech step.
- A wired sound also turns on the switch that its description asks for: `reference_audios` of `vidu-q4` sets `generate_audio`.
- When an earlier step still writes an option of the model, the run is refused only when every choice of that option would fail.
- An optional `text` that is blank counts as no wire, as an optional input without a file does.
- A step that is wired to the video of a Sprite stack render without a turntable says how to get one.
- The estimate of a `lipsync` step with two voices takes the longer one, and both only when `order` lets them take turns. It stays a guess.
- A download that is refused because the file is gone says that its link may have expired.
- **An empty required input no longer stops the run when its step may not run**, for example a blank prompt on one side of a Decide. If that side is chosen, the step fails then, and sends nothing.
- **`trim` and `extractaudio` keep the full sound**, whatever they are wired to: the rate of the source, and up to two channels. A step that sends the cut makes a smaller copy for its request. A cut of more than 256 MiB is mono, with the new warning `sound-reduced`.
- **Several sounds in one request share the room.** `remix`, `tvideo`, `ivideo`, `vedit` and `endpoint` send the best copies that fit together, next to their pictures, with the warning `sound-reduced`. Such a run used to be refused.
- **`vframes` keeps the see-through parts of a clip.** Such a picture is a PNG, or a WebP when it is very large. It used to be a JPEG with the parts painted. That needs an ffmpeg with `libvpx` for VP8 and VP9. All other pictures are JPEG as before.
- **A cutout works as a mask for `inpaint`.** A picture with see-through parts and colors is painted over in its shape. Its dark parts used to be kept.
- A run with `variations` above 1, or with a wire from `picture2` or later, asks NanoGPT for its public list of image models first when `--catalog` does not have the model. That is free.
- The estimate of a GPT Image model is a guess when its `quality` is above the default, and exact at every other one.
- A run with a `tts` text of more than 200 characters or a large recording asks NanoGPT for its public list of audio models when `--catalog` does not have the model. That is free.
- **A sound that is longer than a video model takes is refused** when the catalog names the limit. It is not sent, and a file in the graph stops the run before anything is paid. `lipsync` used to send it, and cut it when the provider named a limit. It still does that for a model whose entry says nothing.

### Fixed
- A cut of an MP3 or an M4A begins with its sound. The first moments, up to a tenth of a second, were silent.
- The sound of a WebM clip that is cut from its start is complete. Its first 20 ms were missing.
- `combine` keeps the level of a clip whose sound has one channel. It was 3 dB quieter than the others.

## 0.20.0 (2026-12-26)

### Added
- **Document input runs.** `dupload` takes a PDF, or a `.txt`, `.md` or `.csv` file, from the graph, from `--input Document=@report.pdf` or from `mediaFromFile("report.pdf")`. Its output `document` goes into the new port `document` of an LLM step: a PDF as a file, the words of a text file under the prompt. Its output `text` goes anywhere that takes text. A file that cannot be read or is too large, a PDF whose text is wired, a model that cannot read documents, and a request that would be over the limit are refused before anything is paid.
- **Split text runs.** `split` takes fields out of a JSON answer, or lines out of a list, and has one output for each name. It is free. A step that is sure to fail is refused before anything is paid, and so is a wire from a name that the step does not have.
- `mediaFromFile()` also gives the `name` of the file. In a page, pass `{ data, name }` for a document.
- Saved files can end in `.pdf`, `.md` and `.csv`.
- **A text on a wire can set a length, a size, a shape, a voice or an option of the model**, as in the editor. An LLM that answers `about 8 seconds` makes a clip of 8 seconds, and `portrait` takes the upright size that the model lists. A picture or video step has a new port for each option of its model, `modelOpts.<key>`, such as `modelOpts.quality`. A text that fits nothing stops the step before its request, and the message lists the choices. When a Text, a Choice or a Document input holds the text, the whole run is refused before anything is paid.
- **`tts` can copy the voice of a recording**, wired to its new port `audio`. Models that open the recording themselves need a public link. For the others the file goes along, at most its first 30 seconds. A model that cannot copy a voice is refused before anything is paid, and so is F5 without a recording.
- The estimate prices the model, length, size or option that a wired Text, Choice or Document input sets. Such a price stays a guess.

### Changed
- **A wire into a setting such as `size`, `duration` or `voice` no longer passes its text on as it is.** It becomes a value that the model offers, or stops the step. A number outside the limits is moved into them. To know what the model offers, a run without `--catalog` asks NanoGPT for its public list of models first, without the key. That is free. A graph without such a wire asks for nothing.
- **A video model that needs a price quote is refused before anything is paid.** The provider rejects it without the token. A token that is saved in `modelOpts` still goes out.
- `vframes` with a time range takes the pictures of a WebM as a browser shows them at `startSec` and each `gap` after it. Those of an MP4 are counted as before.
- When a wire names the model, an automatic shape stays automatic, also when another wire sets the shape.
- **A model that a wired Text, Choice or Document input names is checked before anything is paid**, like one that is saved in the step. A picture for a chat model that cannot see used to stop the run only after the steps before it were paid.
- **When a wire names another model for a video step, options that this model does not have are left out**, and the others get a value that it lists, as in the editor.

### Fixed
- A text that a branching Decide or a Split text step brings to the `model` of a 3D step picks the model. It used to be taken for a mesh, and the step failed after the Decide was paid for.
- A graph file with a very long damaged `data:` URL no longer keeps the check before the run busy for minutes.
- Odd values in a list of models, such as a default that is a number, no longer end a run with an error of the language. An answer that is no list is asked for once, not three times.
- **A time limit that a Text brings to `split`, `dupload` or `vlettering` is checked before anything is paid.**
- A saved setting of these steps below a wire that brings nothing is read as it is without the wire, so `Empty` counts as `empty`.

## 0.19.0 (2026-12-26)

### Added
- **The Lettering step runs.** `lettering` cuts words from cloth or from a wired picture and sews them onto cloth or another picture. It is free and local, and needs Chromium like `render3d`. Its pictures are the editor's, because the editor's own module draws them.
- **The Video lettering step runs.** `vlettering` makes a film of your words, alone or over a wired clip or picture, with all 22 finishes and with the beat of a wired song. It is free and local, and needs Chromium and ffmpeg. The pictures are the editor's, because its own modules draw them. Blank words, an unknown finish and words that start after the end are refused before anything is paid. It draws without a graphics chip, which takes time: 5 seconds of cloth letters 10 to 20 seconds, of glowing ones 40 seconds to 2 minutes.
- **An image input can hold a Texture maker recipe in place of a picture.** Such a graph used to end with `missing-input`, for example one from a share link, which carries only the recipe. Now the step draws the picture when it runs. That is free, needs Chromium, and happens once for equal recipes in one run. A saved picture, `--input` and a wire win over the recipe. `inspect` shows the recipe as the input's `def`, which is then an object.
- **A video can be wired into an LLM step.** An `https` link goes out as it is, any other clip inline, up to about 4 MB. With `--catalog`, a model that cannot watch video is refused before anything is paid.
- **Video steps take every extra input that the model lists**: end frames, reference pictures, clips and sounds, a sound for the lips, a second voice, presenter and guest, and lists of shots, elements or keyframes. Each goes out under the name that the model's catalog entry uses, up to the number the model takes. What is left out is listed as a warning. A wire wins over a value that is saved for the same thing in `modelOpts`.
- **More settings that only some models take reach the model, as in the editor.** Pictures send `negativePrompt`, `steps`, `guidance` and `promptExpansion` beside `aspect`. Video and Music send `num_samples`. A video model with one list of sizes, such as PixVerse v5 or Pika 2.2, gets a `size`. It used to get an `aspect_ratio` that it does not know, and made its default shape. Most need `--catalog`. `inspect` lists them, and `--set` and wires can change them. On `edit` and `inpaint` that holds for `aspect` only, and the others go out as saved.
- **Every setting that the model does not get as chosen is reported** with the warning `setting-dropped`. In 0.17.2 only a language was. The warning names the setting and the model.
- **An SVG works in `resize`, `composite`, `depthshift` and every step that sends a picture to a model.** It is drawn by Chromium, as in the editor. Scripts in it do not run, and nothing is fetched for it.
- **`matchSource: true` on `edit` and `inpaint` keeps the shape of the source picture.** The model gets its automatic shape, or else the listed one that is nearest to the picture.
- **An LLM and a Decide step get every picture of a list wired from `images`.** They used to see only the first.
- The estimate covers Topaz upscalers and restorers, MoGe 3D models and web searches. When the size of a picture is not known, it is the least that the run can cost, and a guess.
- **Transcribe takes a public `https` link to a recording**, wired or in its new field `url`. It goes to the model as a link, so it can be longer than an upload allows. If the provider refuses the link, the file is uploaded once instead.
- **Transcribe works with models that answer later**, also when you pay per run without an account. The job is followed until it is done, can be resumed and is never submitted twice.
- **Transcribe has a new setting, `output`**: the text, lines with times, subtitles (`srt`) or speakers.
- **Remix sends the track as a link to models that list `audio_url`**, together with `music_mode`, `strength` and the part to repaint. Where only a link works, a local file or the result of `trim` or `extractaudio` is refused before anything is paid.
- **A finished 3D job counts when it returns any 3D file, picture or report.** A new output of `model3d`, `text`, holds the report.
- **The views of a 3D model go out with their sides on models that name them**, and work together with a 3D file on models that allow it.
- `model3d` has a new input, `reference`, for a texture, style or mask picture.
- When a step follows that opens the 3D model, such as `render3d`, `slice-3d` or `game`, it is asked for as GLB if the model offers that.
- `mupload` takes a public `https` link in `url` when no file is uploaded.
- `--catalog` takes a sixth list, `decision`. A Decide step reads its picture limits there first, then under `chat`. A text-only model in that list is refused before anything is paid.
- Settings have a new kind, `color`: six hexadecimal digits, with or without `#`.
- **New step `mask`**: a black and white picture of what is solid or bright in another one, for Inpaint. It can swap the colors, and grow or narrow the white. A picture that is sure to have no see-through parts is refused before anything is paid.
- **New step `qr`**: a QR code from a link or a text, alone or on a picture. Black and white needs no other program, except ffmpeg on a picture that is neither a PNG nor an SVG. Six looks, such as `snow` and `marble`, need Chromium and about half a minute.
- **New step `mixaudio`**: puts several sounds together or one after the other, each with its own volume and start.
- **New step `trimvideo`**: takes a part of a clip and makes it small enough to send, or fits it into a size you choose. The same clip and settings always give the same file, so a paid step after it finds a job that is already running.
- **`soundtrack` can keep the video's own sound** with `keepSound`, with a volume for each of the two.
- `composite` has a new layout, `layer`: it lays the other pictures on the first one, with `scale`, `x` and `y` in percent.
- Image, Audio and Video inputs can hold a public `https` link in `url`, as the editor saves it. It is used when no file is saved or given. Local steps download a linked file themselves.
- Settings in a report can carry `when`: they count only while another setting has a certain value.
- **A page that lets other executors run `game`, `draw2d` and `build3d`.** `src/page-assets/makers` holds the whole loop of these steps, made from this package's own source. nanoodle-py and nanoodle-rs can run it in Chromium and answer its questions, instead of translating it. Its README describes the protocol and what an executor must refuse. `page.html` is not in the npm package, which runs the same code directly.
- The conformance kit can play a chat model that answers differently from turn to turn, whole or streamed, and has cases for these steps.

### Changed
- **Everything that a step returned is saved, not only its main output.** A run used to pay for four variations and keep one. The other pictures, the matte, cutout and maps that come with a video or 3D model, the layout and preview of `slice-3d`, the picture and scores of `decide` and the layer notes of `edit` are now in `extraOutputs`, and with `--save-step` in `stepFiles`. One that cannot be saved fails the run with `output-save-failed` and its link.
- **With a catalog, a value that the model does not offer goes out as one that it does**, as in the editor. For a video that is the default, for a number of samples and for the length of Music and Remix the nearest one. It used to go out as it was, `fps` too. A blank `resolution` or `fps` of a video goes out as the default. The size and the `aspect` of a picture become the first one that the model offers, `aspect` also when it is blank, and a `reasoningEffort` becomes the model's own default, `medium` or the first one offered. It never becomes `none`: such a model decides for itself.
- **The step's own `fps` and picture `aspect` win over a copy in `modelOpts`**, as its length and resolution did before. In 0.17.2 the copy won. A warning names a copy that is not used.
- **With Show thinking, the model's thoughts are beside the answer**: in `result.nodes[id].out.thinking` in the library, and in `nodes.<id>.thinking` in the JSON report. The text is the answer alone, so the next step no longer gets the thoughts.
- **A branching Decide without text to pass on only says whether the next step runs.** A prompt that is typed there is no longer replaced by the word yes or no.
- An optional Text step that is left empty no longer blanks the field it is wired to.
- **When a wire names another model for an LLM, Image, Edit or Inpaint step, settings that this model does not have are left out.** Its size and aspect are held to the lists of the new model, and an effort that it does not list is left to it.
- **A link to your own computer or network is opened for a step at NanoGPT, which gets the file itself**, when you put it into an input step, or when it comes from a custom endpoint that is on your computer or network too. When the file cannot be read, the step stops before it is paid for. Such a link from any other custom endpoint is never opened: a graph from a stranger could otherwise read a camera or a server on your network.
- A graph in which two wires always compete for one input is refused before anything is paid.
- Speech sends its `language` without a catalog too, to the model families that are known to take one. The `ar` that the editor used to fill in for HeyGen still stays out unless somebody picked it. `auto` goes out to a model that lists it and has another default.
- **With a catalog, a LoRA goes only to a video model that lists one**, and a `reasoningEffort` only to a model that reasons, as in the editor.
- **A song model that needs lyrics and has none stops the run before it starts**: Mureka Generate Song and Yue2, in Music and Remix. The provider used to refuse the request, after the steps before it were paid.
- **Wired references ask for the job that uses them**, and a job that the step cannot do is no longer sent.
- **More problems of a video step stop the run before anything is paid**: a missing sound or second voice, an end frame together with references, a file where the model needs a public link, a list that is not valid JSON, and clips and sounds in the graph that are too large together. Sounds saved in `modelOpts` count, so graphs that give them there keep working.
- **`trim` and `extractaudio` keep the sample rate and stereo of the clip.** They write 16 kHz mono only for speech steps, or when the result would not fit in a request.
- **A missing side, too many pictures or too few stop a 3D step before it is paid for.** So do several pictures beside a 3D file, unless the model takes both, and several pictures for a model that takes only a 3D file. Before, pictures were left out.
- A setting of a 3D model with broken JSON is refused before it is paid for.
- A clip that `trim` or `extractaudio` will make is refused for Clean voice before an earlier step is paid for.
- A step that wants the video of a `render3d` set to a still picture stops before it is paid for.
- An LLM step with a wired sound or clip is a guess in the estimate, because it is billed by its length. With `strict` it is `unpriced`.
- A missing Chromium is reported in the same words for every step that needs it. In a browser build these steps end with `missing-tool`, also in the check before a run.
- A video that is too large to send can be given to an input that only feeds `trimvideo`, `extractaudio`, `vframes` or `vlettering`, and a large sound to one that only feeds `trim`, `mixaudio`, `vlettering` or `lipsync`. Messages about files that are too large say which step helps.
- A download that starts at a public address no longer follows a redirect to your own computer or network. A web page, JSON or an empty answer in place of a file is a clear download error.
- A saved file without any content is refused before anything is paid. It used to go out to the model.
- A Decide step with too few pictures, labels or levels is refused before the run also when another of its settings is wired.
- An Image step asks for as many pictures as its model always makes, such as the four of Midjourney. It used to ask for one, and four were made and billed.
- When the provider refuses a request, the message gives its reason in full, and no longer the start of the JSON around it.
- `timeoutMs` of a step covers the time to open its wired files. A slow link on your own computer used to hold the step up for as long as it liked, and then the step was paid for.

### Fixed
- **Mirelo SFX makes the number of samples that is saved in the step.** Music and video steps used to make, and bill, two. The file type goes out under the name the model knows, and sound effect models no longer get lyrics or `instrumental`.
- **The estimate of a video step follows its `num_samples`**, and the `fps` that goes out for a blank one.
- Reference pictures of a video are made smaller when the request would be too large. The step was refused before.
- **3D files whose link does not say what they are, such as NanoGPT's own links, reach the right output.** Before, a depth map or a mesh could be left out without a word.
- A link to a saved `game` works when its server says that it is a web page, which is what a game is.
- A video, a 3D model or a game on your own network can be wired into `game` and `build3d`. It was refused as an image that cannot be read.
- A Chromium that starts and cannot be reached is `missing-tool` in every step.
- **A 3D file from your computer works with the Meshy models.** They refused it, because the request named its type.
- A file of a 3D model that cannot be downloaded no longer costs you the others. A step that needs it stops before it is paid for.
- When a request is too large, the message names what takes the room: the 3D file, video, sound, pictures or text.
- A web page behind the link to the report of a 3D job is a lost file. It used to become the text of the step, and the next step was paid to read it.
- `trim` and `extractaudio` leave the samples of a 16-bit WAV as they are. Each pass used to make them a trace quieter.
- PNGs with 16 bits a color and plain 32-bit BMPs are read as in a browser.
- Signed links to finished files are used as they are, without your key, and without a download when it is known what they are.
- `render3d` and `slice-3d` say what kind of file they were given and which kinds they open, and say when the file behind a link cannot be read.
- A hosted file over the upload limit is refused by Transcribe without downloading all of it.
- **SVG, GIF, AVIF and other pictures are turned into PNG for models, which read only PNG, JPEG and WebP.** When the PNG is too large to send, it goes out as a JPEG of the same size.
- **Pictures larger than a model takes are made smaller before they are sent**, with the warning `image-resized`.
- `edit` and `inpaint` run without a prompt on models that take none, such as background removers.
- Google and Bria virtual try-on and Bria product holding are refused before payment when one of their two pictures is missing.
- When a custom endpoint returns another kind of result than a step is wired to, the step no longer runs, and is not paid for, on its saved prompt.
- A data URL written by hand may hold a bare percent sign, such as `width="50%"` in an SVG.
- **A picture that is made much smaller keeps its thin lines, and a cut-out gets no dark line at its edge.** Every pixel now counts in `resize`, `composite` and `inpaint`, and colors count by their opacity there and in `decide`. The pixels of such a picture differ from those of 0.17.
- **`vframes`, `combine` and `soundtrack` read uneven clips, screen and browser recordings, and clips that do not state their length.** They used to fail, drop or repeat pictures, or take an earlier picture than the last. Counting back from the end takes the picture that is on screen at that time.
- `vframes` and `combine` show clips with wide or narrow pixels, such as DV, in their real shape.
- `combine`, `soundtrack` and `vframes` work with ffmpeg 4.4 to 5.0, as in Ubuntu 22.04, and with ffmpeg 9.
- `trim` and `extractaudio` take a PCM WAV of any length. Above about nine minutes of stereo they used to stop with an error.
- FBX, OBJ, STL, USDZ and 3MF models, AVIF, BMP and icon pictures, MKV clips and more kinds of sound are saved with their own ending instead of `.bin`. Without a usable type from the server, the first bytes count, then the ending of the link.
- An LLM step and a custom endpoint in chat mode are told the real format of a sound, also when its type is missing. The endpoint was told `wav` for every sound.
- A custom endpoint needs no prompt when a picture, sound or clip is wired into it.
- `yes`, `on`, `no` and `off`, and a choice in another case such as `END`, now work in every step when they are saved or arrive by wire. Only `--set` read them. A blank one is the default.
- A blank wired into the `image` of a 3D model means that there is no picture. With a prompt the step still sent the picture that was saved in it.
- `modelOpts` and `loras` take a wire: the text is read as JSON. It used to be ignored. Text that does not fit ends the step before its request.
- A mesh wired to a 3D model that nobody knows is sent. `hyper3d/lowpoly` also builds from a prompt or a picture. Both were refused or lost the mesh.
- The retired Decide model `perplexity/pplx-decider-v1.1-27b` is replaced by its successor `perplexity/pplx-decider-v1.2`, as in the editor.
- **The estimate no longer gives a fixed price for an avatar or a video edit whose length nobody states.** It took the default length of the list, often 5 seconds or 1, also with `strict`. A video edit is a guess too when its size follows the source clip, the model does not list the length of the clip, the clip and the sound for its lips differ in length, or it is billed by the frame. So is a model that bills references by tokens.
- Transcribe and Clean voice are priced by the length of the recording when the step before has a `duration`. Without one the price is a guess, and with `strict` it is `unpriced`. It was always one minute or 30 seconds.
- **With `strict` the estimate trusts the length of the step before only when that step surely makes it**: an upload, a `render3d`, or a step that sends the length to a model that takes one. It used to call a price certain that followed a length nobody sent, a wired one, or the one saved in an avatar.
- Clean voice with a sound and a clip wired is priced by the sound, which is what it sends.
- Seedance Lite is no longer priced at double for its 5-second clip, and FLUX.3 is priced by its quality, by its resolution and as an edit.
- **The estimate uses the catalog's own rate for edits, longer clips, motion from a clip and references**, and adds the fees for reference pictures. An edit was often priced at about half. With a LoRA it uses the LoRA's rates and fees.
- **The estimate is a guess when the list bills a wired clip as well as the new video**, because the length of that clip is not known before the run. With `strict` it has no price.
- The estimate counts only the references that the model takes, and no longer charges reference clips and sounds as pictures. Videos above 30 frames a second get the dearer rate when the catalog has one. Two voices are priced by both lengths, as a guess.
- `resize` keeps the see-through parts of a WebP, GIF, AVIF or SVG by writing a PNG, as in the editor. They used to show the colors stored under them.
- The first picture of an animated WebP is used in `resize`, `inpaint`, `composite`, `depthshift` and `decide`.
- An AVIF file given as an input and an SVG that starts with a document type are recognised. They were called a video and text.
- A `render3d` video with a `transparent` background has soft edges on black. They were jagged.
- `render3d` left an empty folder named `org.chromium.Chromium.*` or `com.google.Chrome.*` in the temporary folder each time it ran with full Chrome.
- `render3d` with full Chrome no longer connects to Google. Chrome did so by itself when it started.
- A `NANOODLE_CHROME` that names a folder, or a file that is not a program, is reported before the run with `missing-tool`. The run used to start, and could pay for other steps first.
- `composite`, `depthshift` and `mask` blend the colors of a JPEG at sharp edges as browsers do. They could be far off there.
- **PNG files are up to a third smaller, with the same pixels**, so more pictures fit into a request, and those with see-through parts lose fewer pixels.
- A turn that is noted in a WebP is no longer applied when the picture is made smaller, as in browsers.
- The estimate no longer gives a price of 0 for `false` in a price table, or when a rule of the catalog names seconds without a rate for them.
- **A page that a model wrote could send UDP packets through WebRTC when the browser was full Chrome.** The setting that stops this has another name there than in the headless shell. Both are given now.
- Chromium no longer gets environment variables whose name holds "key", "token", "secret", "password" or "credential" when it runs what a model wrote. Full Chrome no longer leaves a folder `org.chromium.Chromium.*` in the temporary folder, unless the path of that folder is very long.
- `draw2d` and `build3d` take pictures and models from the page of a script only as files. Before, a script could put an address in their place.
- **When Chromium ends in the middle of a `game`, `draw2d` or `build3d`, no more repairs are paid for.** Each later playtest failed, and the model was asked to repair a page that nothing was wrong with. You get what is there so far, and the report says why it stopped.
- A `game`, `draw2d` or `build3d` saved with `format: JSON` asks for it only when the catalog says that the model can give it, like an LLM step.
- A saved `game` that is neither a page nor a link is refused before the run, unless a game is wired in.
- With a full Chrome in place of the headless shell, a `game`, `draw2d` or `build3d` page was 557 pixels high while it was tried out. It is 700 now, as everywhere else.
- Chromium that is there but does not start is `missing-tool`, and one that ends in the middle of a step is `media-failed`. Neither had a code.
- A `game` with more than 55 MB of sound and other files besides its videos is refused before anything is paid for. Chromium cannot take such a page, so every playtest failed after the build was paid.
- A video, a sound or a 3D file that is too large for a request can be given to an input that only feeds a `game` or `build3d`. The run was refused before, although these steps never send the file.
- `game`, `draw2d` and `build3d` turn an SVG, GIF or AVIF into a PNG for the model, make a linked picture smaller too, and keep to the size that the model takes, like every other step.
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
- Text on a media port that is no link and no file is an `invalid-input` error before the request. So is text that only starts like a link, such as `http://`.
- A file whose base64 text cannot be read is an error. An input step used to save it as an empty file.
- An error answer that states your balance and says something else is no longer reported as "out of balance".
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
