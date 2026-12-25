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
| `items` | One entry per paid step: `nodeId`, `type`, `kind`, `model`, `usd`, `exact`, `basis`, `guesses`. |

- `basis` is `"catalog"` when the list gives a price for exactly what the run sends, `"guess"` when it does not, and `null` when there is no price. `guesses` has the reasons in words.
- A guess takes the dearest price that the list allows, where the list sets a bound. Otherwise, as with a source picture of unknown size, the run can cost more.
- A price with the basis `"catalog"` can rest on an assumed length, as the table shows. Then `exact` is `false`.
- An `exact` price can still differ from the bill. What was really charged is `costUsd` in the result.
- Local steps and custom endpoints have no entry.

`estimateGraphCost(graph, catalogs, { strict: true })` leaves guesses out of `usd` and counts them as `unpriced`. It also treats every step with something in `modelOpts` or `extraJson` as a guess. Use it when you charge other people.

## What is priced

The estimate prices what the run sends, with the [same defaults](SPEC-engine.md#empty-lengths-and-sizes). Empty means not set, `0` included.

| Topic | What is priced | A guess when |
| --- | --- | --- |
| Text steps | 1000 tokens in, 500 or `maxTokens` out | never exact. `maxTokens` below 1 has no price |
| Image size | the size on the step, else `1024x1024`. With `matchSource` the size that goes with the picture | the list has no price for that size, or the sizes that `matchSource` can choose have different prices and the picture is not known |
| Image settings | the prices of the chosen `rendering_speed`, and a web search on top | the list does not have that speed |
| Price per block of megapixels (Topaz) | the rate of the algorithm for every started block, by the size of the picture and the factor, or by the target size | no algorithm is named and their prices differ, or the size of the picture is not known |
| Price per megapixel of the source (MoGe) | every started megapixel, after the picture is made smaller for the model | the size of the picture is not known |
| Number of pictures | `variations` on Image, one on Edit and Inpaint, or the fixed number of the model | — |
| Reference pictures | the extra charge in the list | the model bills actual use |
| Video length | the length on the step, else the default in the list, at least the minimum the model bills. Models that bill whole seconds are rounded up. | see below |
| Video resolution | the one on the step, else the default in the list | the list has no price for it |
| Sound in a video | the default in the list, or the model's own switch in `modelOpts` | another switch is set that may change the price |
| End frame | the start-to-end price, when the list has one | — |
| Avatar | the length of the voice: `duration` of the step before, or its words at about 2.8 a second | the length is not known |
| Video as source | `duration` of the step before | not known. Models that bill by the second of source video are then `unpriced` |
| Music, Remix | a length that the model takes, else the default in the list, else 30 seconds | the price depends on a length that nobody states |
| Speech | the text, else 600 characters | — |
| Transcribe | one minute, whatever the real length | — |
| Clean voice | one minute, whatever the real length | — |
| Price per minute | every started minute | — |
| Per song or per sample | the number that is sent, else the default in the list, else the most it allows | the list has no default |
| 3D model | the input that is sent (text, picture, several pictures or a mesh) and the chosen variant | what is wired differs from what the model takes |
| Minimum charge | always applied | it is the only price in the list |

The size of a source picture is known when the graph holds the picture itself, in the step or in the Image input before it. Nothing is fetched. Without it the price is that of the smallest picture, so the run can cost more.

### Lengths of video

| Case | Priced as |
| --- | --- |
| A length that the model lists | that length |
| A length between two listed ones | the next one up, as a guess |
| Longer than all listed ones | the length asked for, as a guess |
| A fraction where the model takes whole seconds | the next whole second, as a guess |
| No length, and no default in the list | the longest listed one, as a guess |
| Text that is no number, such as `"auto"` | a guess, unless the model lists that text |
| A model without a length setting | Text→Video and Image→Video still send one, so it is a guess where the length changes the price |

### Free settings

`modelOpts` and `extraJson` go out with the request and can change the price.

- Known keys are priced: length, resolution, sound, frame rate, tier, number of samples.
- Keys that look like they change the price make it a guess: another model, a number of outputs, media, a LoRA, a length or size under another name.
- Other keys are not looked at, except with `strict`.
- When a length is in both places, the dearer one counts.

### Always a guess

- A wire sets the model, length, size, number or free settings. The saved value is priced.
- The list has the same model id twice with different prices. The dearest counts.
- The list bills in a way that the estimate does not know.
