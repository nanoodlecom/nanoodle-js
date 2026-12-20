# Changelog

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
