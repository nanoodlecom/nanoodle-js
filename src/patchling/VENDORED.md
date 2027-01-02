# Patchling

An unchanged copy of the [Patchling 0.4.2](https://github.com/255BITS/patchling/releases/tag/v0.4.2) modules that `gptdiff.js` and `partial.js` reach, from `src/` at commit `3a6e979e71fee009bbb06e1b2a5ecd35b57c7f8b`. Only `prompts.js` differs: it reads the same texts from `parity/prompts.js`, because not every browser can import the JSON file of the original. The MIT license is in [LICENSE](LICENSE). `index.js` is our own and names what the steps use.

Game, Draw 2D and Build 3D apply a reply with `applyPartial`. Motion director and the other steps that edit one JSON file use `smartapply`.

It is copied in, so that the package keeps having no dependencies. It is loaded only when a step edits a page, a script or a plan. The browser build leaves it out: there the page that hosts the engine passes its own copy as `ctx.patchling`. When that copy is older than 0.4.0 and has no `applyPartial`, the steps load this one for it.

To update:

1. Copy every module that `gptdiff.js` and `partial.js` import, directly or not, from `src/` of the release. Leave `prompts.js` and `parity/prompts.js`, unless the prompt texts changed.
2. Run `node --test tests/game.test.mjs tests/craft.test.mjs tests/motion-director.test.mjs` and the shared cases `provider/motion`.
3. Judge each answer in `provider/motion-answers` that comes out otherwise. [SPEC-motion-diff](../../docs/SPEC-motion-diff.md) says what of Patchling Motion director reaches, for the ports, which have no Patchling.
