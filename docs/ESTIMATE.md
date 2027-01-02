# Estimate what a run will cost

`estimateGraphCost` adds up a price forecast from saved model lists. It sends nothing. Python has the same as `estimate_graph_cost`. Rust has no estimate.

```js
import { readFile } from "node:fs/promises";
import { estimateGraphCost } from "nanoodle";

const graph = JSON.parse(await readFile("noodle-graph.json", "utf8"));
const catalogs = {
  chat: [{ id: "z-ai/glm-5.3-flash", pricing: { prompt: 0.28, completion: 0.42, unit: "per_million_tokens" } }],
  image: [{ id: "nano-banana-2-fast", pricing: { per_image: { "2k": 0.05 } } }],
};
const estimate = estimateGraphCost(graph, catalogs);
console.log(estimate.usd.toFixed(4), estimate.priced, estimate.unpriced);
```

For the workflow that `npx nanoodle init` writes, and with these example prices, it prints `0.0503 2 0`.

Get the lists from the provider's public model pages, such as `https://nano-gpt.com/api/v1/video-models`, and pass the `data` list of each. `graphModelKinds(graph)` says which lists a graph needs.

## The answer

| Key | Meaning |
| --- | --- |
| `usd` | Sum of the steps that could be priced. |
| `priced`, `unpriced` | How many steps are in that sum, and how many could not be priced. With `unpriced` above 0, `usd` is only a part. |
| `guessed` | How many prices are guesses. |
| `exact` | `true` only when every priced step has a fixed price. |
| `items` | One entry per paid step: `nodeId`, `type`, `kind`, `model`, `usd`, `exact`, `basis`, `guesses`, and for [a step in parts](#steps-in-parts) `requests`, `requestsAtMost` and `note`. |

- `basis` is `"catalog"` when the list gives a price for exactly what the run sends, `"guess"` when it does not, and `null` when there is no price. `guesses` has the reasons in words.
- A guess takes the dearest price that the list allows, where the list sets a bound. Otherwise, as with a source picture of unknown size, the run can cost more.
- A price with the basis `"catalog"` can rest on an assumed length, as the table shows. Then `exact` is `false`.
- An `exact` price can still differ from the bill. What was really charged is `costUsd` in the result.
- Local steps and custom endpoints have no entry.
- Every other step counts, also one that a Decide, a Compare or a wire into `runIf` may keep from running. So the run can cost less.

`estimateGraphCost(graph, catalogs, { strict: true })` leaves guesses out of `usd` and counts them as `unpriced`. It also treats every step with something in `modelOpts` or `extraJson` as a guess. Use it when you charge other people.

## What is priced

The estimate prices what the run sends, with the [same defaults](SPEC-engine.md#empty-lengths-and-sizes). A length or size of `0` counts as unset. A repair limit of `0` is a choice.
Give the run the same lists with `catalog` or `--catalog`. Without them it can omit [model-specific settings](SPEC-engine.md#settings-that-only-some-models-take), send a saved length unchanged or stop if [the job requires its catalog entry](SPEC-engine.md#models-without-an-entry).

An empty upload counts as filled, even when optional, because the run can fill it. A video step that [cannot supply an input its model needs](SPEC-engine.md#what-a-model-needs) has no price. Ordinary reference lists count only the entries sent. [MAGIXX](SPEC-engine.md#magixx) refuses a list above its limit.

| Topic | What is priced | A guess when |
| --- | --- | --- |
| Text steps | 200 input tokens plus one per four UTF-16 units in `system` and `prompt` combined, rounded to the nearest token. The full input selects the context tier. `max_billable_prompt_tokens` limits the number of input tokens billed. Output uses `maxTokens` or 500 for a blank or zero setting. A nonzero setting below 1 has no price. Never exact. | a sound, a clip or a document is wired. It is billed by a length that is not known |
| Art Director | Same approximate text allowance as Motion director for one edit. An unknown asset target is `invalid-setting`. Spell Forge and Living Worlds are local and free. | — |
| Motion director | An [invalid target](SPEC-motion-diff.md#before-the-request) fails the estimate with `invalid-setting`, even without a catalog. For any valid target, 950 tokens in plus the combined length of the prompt and starting plan divided by four, rounded to the nearest token. The estimate counts 500 tokens out and is never exact. An unknown prompt counts 14 characters and an unknown plan 12. The local animation or transition costs nothing. | — |
| Image size | the size that the run sends: the one on the step when the model offers it, else its first size. With `matchSource` the size that goes with the picture | the list has no price for that size, or the sizes that `matchSource` can choose have different prices and the picture is not known |
| Image settings | the prices of the chosen `rendering_speed`, and a web search on top | the list does not have that speed |
| Image quality | the listed price, at every quality that the model takes | the id has `gpt-image` in it and the `quality` is above the default of the model, or above `high` when it states none: a higher one costs more, and no list says how much. Or the model does not take that quality |
| A picture setting that [the catalog leaves out](SPEC-engine.md#settings-that-the-catalog-leaves-out) | the listed price for one picture, first multiplied by what its settings say, then with what they add, rounded to a millionth of a dollar. So `ideogram/vector` with `vector_operation` `convert` costs 0.625 of the listed price. Settings without a `$` change nothing | a value costs more than the listed price, and no list says how much, or can cost more still. Or the setting has a price and does not take that value |
| An animation, `output_format` `gif` in `modelOpts` in any case | the listed price | always: the model bills one sheet of all its pictures, and no list says what that costs |
| A version with a price list of its own (Riverflow) | the `per_image` under the name in `modelOpts.version` | always for a newer version, by the table |
| Price by the size of the result (Bria Upscale Exact) | the first entry of `bands` with room for the pixels of the picture, after it is made smaller for the model, times the factor twice | the size of the picture is not known. `starting_at` is the least |
| LoRA on an id with `flux-3/klein` in it | the listed price | always: it costs more, and no list says how much |
| Price per block of megapixels (Topaz) | the rate of the algorithm for every started block, by the size of the picture and the factor, or by the target size | no algorithm is named and their prices differ, or the size of the picture is not known |
| Price per megapixel of the source (MoGe) | every started megapixel, after the picture is made smaller for the model | the size of the picture is not known |
| A size that follows the picture (Ideogram 4.6) | on `inpaint`, and on `edit` at size `auto`: the price of `4096x4096` for a picture of more than 2048 × 2048 pixels, else that of `auto` | the size of the picture is not known |
| Number of pictures | [as many as the run asks for](SPEC-engine.md#picture-sets) | — |
| Reference pictures | the extra charge in the list. A wire from `images` counts [every picture that its step makes](SPEC-engine.md#picture-sets) | the model bills actual use, or large references by tokens. Or only the run can tell how many pictures `images` brings, and the price depends on it |
| Video with references, an edit, a longer clip, motion from a clip | the job selected by the inputs and options, including fees for pictures or the request | the [job's rules](SPEC-engine.md#what-the-inputs-of-a-video-step-cost) have to assume a clip length or choose between possible charges |
| Video length | the length on the step, or the sum of the [shots](SPEC-engine.md#a-list-of-shots) that go out in place of the prompt, else the default in the list, at least the minimum the model bills. Models that bill whole seconds are rounded up. | see below |
| Video resolution | the one on the step, also inside its `size`, else the default in the list | the list has no price for it, or `auto` follows the size of a source |
| Frame rate | the one on the step, else the default in the list. The dearer rate counts above the limit in the list, or above 30, and when no frame rate is known | — |
| Sound in a video | the default in the list, or the model's own switch in `modelOpts` | another switch is set that may change the price |
| End frame | the start-to-end price, when the list has one | — |
| [Avatar](SPEC-engine.md#pricing-a-voice-or-a-selected-length) | Follow the job's length rule. For a voice, use its recording, the step's duration or about 2.8 words per second for speech. Two voices use the longer one or their sum when they take turns. New lips for a clip use the shorter of clip and sound | two voices, an uncertain recording length, a higher charge at the requested length or billing by the final generated length |
| Jobs with a [source length rule](SPEC-engine.md#measured-sources-on-video-edit) | the measured clip and any new seconds billed by that job | an [uncertain length](#the-length-of-the-step-before) can be used. A required length that cannot be established leaves the job unpriced |
| Other video as source | the length that is sent, else `duration` of the step before, or the longer one of the clip and the sound for its lips. The rate is the one for an edit, else the one for a reference video | the length is not sent and [not certain](#the-length-of-the-step-before), it is none that the model lists, the clip and the sound differ in length, the list has a price by the frame, or a price of its own for a clip and does not say that only the new seconds are billed, or it lists no clip among the inputs of the model. Models that bill by the second of source video are `unpriced` when the step before has no `duration`. A price that follows the size of the clip is the one for 1080p, as a guess |
| Music, Remix | the length on the step, held to the range in the list as the run does, else the default in the list, else 30 seconds | the price depends on a length that nobody states |
| Music for a video | the same with the default for a video, but not longer than the video and not below the least length for one. [The rule](SPEC-engine.md#a-picture-or-a-video-for-music) | the length of the video is [not certain](#the-length-of-the-step-before) and matters |
| Speech | the words sent in each [part](#steps-in-parts), measured in the model's units. For prices by the second use the duration or its default | a wire leaves the spoken length unknown and the price depends on it |
| Transcribe | the length of the recording, else 30 seconds. Each of its [parts](#steps-in-parts) on its own | the price depends on it and it is [not certain](#the-length-of-the-step-before) |
| Split song, Sound for video | the seconds that [the run tells](SPEC-engine.md#split-song-and-sound-for-video) for a song or a clip of that length, else for 180 and for 5 seconds | the length is [not certain](#the-length-of-the-step-before) |
| Clean voice | the length of the recording, else 30 seconds. With a sound and a clip wired, Clean voice sends the sound | the price depends on it and it is [not certain](#the-length-of-the-step-before) |
| Price per minute | every started minute unless the transcription terms specify a different rule | — |
| Per song or per sample | the number that is sent, else the default in the list, else the most it allows | the list has no default |
| 3D model | the input that is sent (text, picture, several pictures or a mesh) and the chosen variant | what is wired differs from what the model takes |
| Minimum charge | always applied | it is the only price in the list |

The size of a source picture is known when the graph holds the picture itself, in the step or in the Image input before it. Nothing is fetched. Without it the price is that of the smallest picture, so the run can cost more.

### Steps in parts

A long text for `tts` and a long recording for `transcribe` go out [in parts](SPEC-engine.md#paid-parts), each a request with a price of its own. Minimum charges and started minutes count for each.

- `requests` is their number when it is above 1, and `note` says it in words, or why the run refuses the step.
- `requestsAtMost` stands there for a recording by link: the number when NanoGPT cannot open the link. `usd` is then for one request.
- The number for `transcribe` takes for granted that ffmpeg can write Opus. A computer where it cannot needs more parts.

For `transcribe`, a reservation of `ceil(verified_input_audio_seconds)` or a `rounding` of `ceil` with a one-second billing increment counts each started second. A 1.2-second recording reserves two seconds, including silence. Multiple uploads use their average length and carry a guess because the cuts can move. A `proportional` rate uses fractional seconds within the minimum and maximum billable limits. For instance, Scribe v3 has a ten-second minimum. These rules apply per request. The final charge comes from the provider's response.

Speech uses the saved prompt or the text that a known wire brings. An `extraJson` wire replaces the whole saved object, including any length or sample count. For a model that takes `input` and can speak in parts, `extraJson.input` replaces the prompt before splitting. A short override goes out verbatim, once. If a wire leaves the text unknown, the forecast assumes 600 units. Strict mode leaves the step unpriced when the amount depends on that assumption.

The [model's counting rule](SPEC-engine.md#a-long-text-to-speak) determines both the request limit and the price. Speech normally counts UTF-16 units. Qwen Audio 4 TTS declares two units per Han character and one per other Unicode code point. A model such as Kotoba that declares both a UTF-8 byte price and an input byte limit counts the bytes in the text. For example, `日😀A` counts as four units under the Qwen rule and eight bytes under the Kotoba rule. The estimate excludes spaces removed at split points.

### The length of the step before

A sound or a clip that the graph holds is as long as its bytes say, when they are WAV, MP3, MP4, FLAC or OGG. A cut by `trim` or `extractaudio` is as long as it is set to, but not longer than what is left of its source. A text that is [known before the run](SPEC-engine.md#checks-before-a-run) can set it. Both are certain.

Otherwise the `duration` of the step is taken as the length of the sound or clip that it hands on, in the form in which it is sent. That is certain only for these:

- an `aupload`, a `vupload` or a `render3d`
- a step that sends the length to a model whose entry in the list takes one

It is a guess when a wire sets the `duration`, `model`, `modelOpts`, one of its options, or `extraJson` of that step, or when its `modelOpts` or `extraJson` can change the length. It is always a guess behind an avatar, which can last as long as its voice instead, and behind music for a wired video, which can end sooner with the video.

### Lengths of video

For jobs that use an existing clip, start with [what the model charges for](SPEC-engine.md#what-the-inputs-of-a-video-step-cost). A direct upload can supply the length from the file itself, even if a saved duration disagrees. No URL is fetched. A compatible model can still be unpriced when an essential measurement is missing.

- **An edit.** Aleph 2 charges by the fraction of a second. A known 8.25-second source at $0.37 per second costs $3.0525. An unknown length or a clip outside 2–30 seconds gives no price.
- **An extension.** [MAGIXX](SPEC-engine.md#magixx-prices) charges for new seconds and three seconds to read the source. Adding six seconds at $0.08 with one $0.015 picture gives $0.735 regardless of the source length. MAGI 2.5 charges only the added seconds after checking the source minimum.
- **Multiple references.** Count the [active inputs](SPEC-engine.md#combining-input-and-output-lengths). A wired list replaces the saved one. MAGIXX counts at least two seconds per clip and rounds their sum up once. Clips of 1.1, 2.3 and 2.4 seconds add seven seconds.
- **Provider selection.** A [PixVerse V7](SPEC-engine.md#pixverse-v7-provider) job at 720p for five seconds costs $0.40 on `auto` without references or $0.3552 on `fal`. Keep the provider rate at its full precision.
- **Unknown output size.** FLUX 3 Video Upscale uses the highest rate for the chosen creativity mode as a guess. In strict mode that guess is left out.

When the job charges for a requested output length, the estimate follows the setting sent to the provider.

| Case | Priced as |
| --- | --- |
| A length that the model lists | that length |
| Any other length on the step | what the run sends in its place: the model's default, or the nearest step when the model takes a range in fine steps |
| A length in `modelOpts` between two listed ones | the next one up, as a guess |
| A length in `modelOpts` longer than all listed ones | the length asked for, as a guess |
| A fraction in `modelOpts` where the model takes whole seconds | the next whole second, as a guess |
| No length, and no default in the list | the longest listed one, as a guess |
| Text that is no number, such as `"auto"` | a guess, unless the model lists that text |
| A model without a length setting | Text→Video and Image→Video still send one, so it is a guess where the length changes the price |

### Voice and video measurements

A step can have both a voice and a requested length. When the provider could charge either, compare the two prices with the same source and reference clips. If the requested length costs more, use it as a guess. A job that [specifies the length to bill](SPEC-engine.md#pricing-a-voice-or-a-selected-length) takes precedence.

- **Fabric** uses the selected version's resolution, rate and time limit. Version 2.0 defaults to 720p. A 3.01-second voice costs four seconds at $0.12, or $0.48. Past 300 seconds there is no quote for this version.
- **VibeMV** needs a known track from 10 to 360 seconds before rounding. At 720p, 10.01 seconds costs $0.66. An unknown length leaves the job unpriced.
- **LTX 2.5** with audio uses the voice at 1080p. For Fast, 6.1 seconds gives a guess of $0.98. For a [video edit](SPEC-engine.md#ltx-25-video-sizes), the job chooses between output resolution, short side and pixel count. Unknown dimensions use the highest applicable rate as a guess.
- **MagiHuman** bills the selected output even with a longer voice. **HeyGen Avatar 6** and **Turbo** bill the generated length, so every quote is a guess. **Pruna P-Video 2 Pro** in talking-avatar mode estimates started voice seconds and marks a fractional length as a guess.

### Free settings

`modelOpts` and `extraJson` go out with the request and can change the price.

For PixVerse V7 and versioned Fabric, [combine the options](SPEC-engine.md#text-wires-into-settings) before choosing the rate. A known JSON wire into `modelOpts` replaces the saved object. Individual option wires win over that object. On PixVerse V7 a known prompt over the `fal` byte limit leaves the step unpriced. A prompt still to be written is checked when it arrives.

- Known keys are priced: length, resolution, sound, frame rate, tier, number of samples.
- Keys that look like they change the price make it a guess: another model, a number of outputs, media, a LoRA, a length or size under another name.
- Other keys are not looked at, except with `strict`.
- When a length is in both places, the dearer one counts. This includes a model's default when the step has no length of its own. On SkyAudio, `supported_parameters.duration.default` is five seconds at $0.0025 per second. A wire supplying `{"duration":2}` sends two seconds and yields a conservative estimate of $0.0125. A wire supplying `{"duration":8}` sends eight seconds and yields $0.02. Both are guesses. The provider reports the actual charge.

### Always a guess

**Face Rig** forecasts one placement edit using the token counts for inspecting a Build 3D result.
The provider's recorded usage determines the final cost. **Lip Sync 3D** runs locally and costs zero.

**Circuit, Case and Program** read `rounds` and `reasoningEffort` from known text wires, including a selected Choice. An empty optional input leaves the saved value in place. A blank or unreadable saved repair limit means 4. The [steps](SPEC-engine.md#a-circuit-board-and-its-case) allow up to 8.

**Circuit** and **Case** each forecast a list of what is asked for, one design, one repair and two comparisons. With `rounds` 0 there is no repair and one comparison. A blank circuit wire still means a new design. Changing an existing circuit forecasts the list, the change and one comparison, and with more than one round also a repair and another comparison. The sizes of a design and a repair come from three trial runs of one model in January 2027. Those of the list and comparison come from a recorded example and a guess at the thinking. Each includes one picture. Each further wired picture adds 1,100 tokens to the list, the design or requested change, and each comparison. With an effort other than `low` the answers count six times, as for a 3D model. A run can need up to `rounds` repairs and 4 comparisons. The note gives the estimated cost with every repair. The circuit kit and its parts search are free.

**Program** forecasts one request of 3,400 tokens with an answer of 5,000, the size of two trial runs of one model at medium effort in January 2027, with one picture. With an effort of `high` or more, or `default`, the answer counts three times. The estimate assumes no repair. Its note prices all allowed repairs at 8,400 input and 3,000 answer tokens each. Each further wired picture adds 1,100 input tokens to the first request and every repair. Reading the program is free.

**Animated** forecasts one edit at the same rates as a change to an existing Build 3D model.
It can spend more on a rejected edit, up to `rounds` further calls to the same chat model.
No repair call is needed for a valid first edit.

- A wire sets the model, length, size, shape, frame rate, number, free settings or an option of the model. A model or a text that is [known before the run](SPEC-engine.md#checks-before-a-run) counts as in the run, and that is priced. It is still a guess, because a run can be given another text. Otherwise the saved value is priced, except that a Speech step with an unknown `extraJson` wire leaves out the saved settings it replaces.
- The list has the same model id twice with different prices. The dearest counts.
- The list bills in a way that the estimate does not know.

Skeleton estimates one Patchling edit at 1,000 input tokens plus the fitting notes and 150 output tokens. The image cost depends on the selected model. Moveset has no provider charge.
