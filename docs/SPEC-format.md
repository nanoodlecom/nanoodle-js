# Nanoodle Workflow JSON Format (the downloadable "save")

Verified against /home/ntc/dev/nanoodlecom/nanoodle/index.html (editor). The 💾 Save button writes
`noodle-graph.json` = exactly `JSON.stringify(serializeGraph(), null, 2)` — no wrapper.

## Top-level shape
```json
{
  "v": 1,
  "nodes": [ { "id":"n1", "type":"text", "x":60, "y":130, "fields":{...}, "w":220, "sizes":{"system":120}, "name":"optional custom name" } ],
  "links": [ { "id":"l1", "from":{"node":"n1","port":"text"}, "to":{"node":"n2","port":"prompt"} } ],
  "nid": 4, "lid": 3,
  "view": { "panX":40, "panY":60, "scale":1 }
}
```
- `v` — always 1.
- Node: `id` (string "nN"), `type` (NODE_TYPES key), `x/y/w/sizes` layout-only (ignore), `fields` (param bag, type-specific), `name` (optional user label — the display name).
- Link: `{id, from:{node,port}, to:{node,port}}`.
- `nid/lid/view` — editor counters/camera; ignore for execution.
- ALL keys except `nodes` are optional to a loader: `d.nodes||[]`, `d.links||[]`. Accept `{nodes, links}` minimal form.

## Loader semantics (applyGraphData, index.html:8815-8860) — REPLICATE THESE
- Type alias: `audio` → `tts` (legacy).
- Each node record must be an object with a non-empty string `type` and a non-empty string or finite numeric `id`. The library converts numeric IDs to strings and reports a malformed record's position in the nodes array.
- The library keeps unknown nodes and wires with missing endpoint nodes or undeclared ports. Inspection reports a warning, and execution rejects the graph before sending any provider requests.
- An LLM video input is recognized on load. Use the nanoodle editor or player to run a workflow wired to this input.
- A single input can receive a value from one active source at a time. Inspection reports competing unconditional sources, and execution rejects them before sending any requests. Mutually exclusive branches may use the same input when only the selected branch supplies it.
- Migration: links into a `music`/`tts` node with `to.port === "text"` are rewritten to `"prompt"`.
- Media fields are `data:` URLs inline in `fields` (image/audio/video/mask). Share links may have them blanked to "".
- Library extension: a media field value that is NOT a `data:`/`http(s)` URL (a prose placeholder, a bare file path, an object) is blanked at load with a warning — the input then surfaces as genuinely required instead of posting garbage to the API. Authors/agents: leave media fields `""` and supply the file at run time.

## Node type registry (NODE_TYPES, index.html:5015-5679)
Port kinds: text | image | audio | video | model3d. Only matching kinds connect.
Every `<textarea>` field is also a wireable text input port with port name == field name
(EXCEPT on node types `text`, `choice`, comments, and the `extraJson` field). A wire into a
field-port overrides the typed field value at run time.

| type | title | static inputs | dynamic inputs | outputs | key fields |
|---|---|---|---|---|---|
| text | Text | — | — | text:text | text (the literal value; NOT wireable) |
| upload | Image input | — | — | image:image | image (data: URL) |
| aupload | Audio input | — | — | audio:audio | audio (data: URL) |
| vupload | Video input | — | — | video:video | video (data: URL) |
| mupload | 3D input | — | — | model:model3d | model (data: or https URL of a .glb) |
| choice | Choice | — | — | text:text | options (newline-separated), selected |
| join | Join | a:text, b:text | — | text:text | sep (default " "; literal "\n" means newline) |
| llm | LLM | — | img1..:image (vision), audio:audio | text:text | model, system, prompt, temperature, maxTokens, format(Text\|JSON), reasoningEffort, showThinking |
| image | Image | — | — | image:image | model, prompt, size, variations, seed, customCivitaiAir |
| edit | Edit | — | image,image2..:image | image:image | model, prompt, size, seed |
| inpaint | Inpaint | image:image, mask:image | — | image:image | model, prompt, size, seed, brush |
| resize | Resize/crop | image:image | — | image:image | mode(fit\|fill\|exact), width, height (LOCAL) |
| vision | Vision | image:image | — | text:text | model, q |
| decide | Decide | text:text | img1..:image (candidates) | text:text, image:image | model, mode(pick\|choose\|score\|yesno), question, options, levels, gate |
| tvideo | Text→Video | — | ref1..:image | video:video | model, prompt, duration, aspect, resolution, modelOpts |
| ivideo | Image→Video | image:image | endframe:image | video:video | model, prompt, duration, aspect, resolution, modelOpts |
| model3d | 3D model | image:image, model:model3d | — | model:model3d | model, prompt, modelOpts |
| render3d | Render 3D | model:model3d | — | image:image or video:video | mode, width, height, turntable, duration, fps |
| vedit | Video edit | video:video, image:image, keyframe:image, background:image | ref1…:image | video:video | model, prompt, resolution, keyframeTime, modelOpts |
| vframes | Video→frames | video:video | — | frame1..frameN:image (dynamic, fields.frames) | frames(1-12), gap, dir(end\|start) (LOCAL) |
| combine | Combine videos | — | clip1..:video | video:video | dedup (LOCAL) |
| soundtrack | Soundtrack | video:video, audio:audio | — | video:video | loop (LOCAL) |
| lipsync | Avatar/lipsync | image:image, audio:audio | — | video:video | model, prompt, resolution, modelOpts |
| music | Music | — | — | audio:audio | model, prompt, lyrics, instrumental, duration, negative_prompt, seed, extraJson |
| remix | Remix audio | audio:audio | — | audio:audio | model, prompt, lyrics, duration, extraJson |
| tts | Speech | — | — | audio:audio | model, prompt, voice, speed, instructions, extraJson |
| trim | Trim audio | audio:audio | — | audio:audio | start, length (LOCAL) |
| extractaudio | Extract audio | video:video | — | audio:audio | start, length (LOCAL) |
| transcribe | Transcribe | audio:audio | — | text:text | model, language |
| cleanvoice | Clean voice | audio:audio, video:video | — | audio:audio | model (default elevenlabs/audio-isolation), url |
| endpoint | Custom endpoint | text:text, image:image, audio:audio, video:video | — | port follows mode (chat/json→text, image, video, audio) | url, mode, model, prompt, system, auth, size |
| comment | Comment | none (note:true, never runs) | — | — | text, color |

Display name resolution (play.html `displayName`): `node.name` (trimmed, if set) → NODE_TYPES[type].title → type → "?".

## Try the format

[The local greeting](https://nanoodle.com/guide/greeting.json) joins two text nodes.
Follow `n1.text` to `n3.a` and `n2.text` to `n3.b`. The result is named `Greeting`.

The [CLI starter](https://github.com/nanoodlecom/nanoodle-js/blob/main/templates/starter-graph.json)
uses two model calls. `n1.text` feeds `n2.prompt`. The language model’s response
feeds `n3.prompt`, which produces the image. Inspect the file for current settings.

A model input can carry a text selection from a Choice step or a connected 3D
asset. The first selects the generator. The second supplies an existing mesh for
a processor such as rigging. Video-edit inputs likewise depend on the selected
model. A reference image, character image, timed keyframe and background have
different jobs. Connect each to the matching port.
