# Patchling

An unchanged copy of the [Patchling 0.3.6](https://github.com/255BITS/patchling/releases/tag/v0.3.6) modules that `gptdiff.js` reaches, taken from the copy that [nanoodle.com](https://github.com/nanoodlecom/nanoodle/tree/main/vendor/patchling) serves. The MIT license is in [LICENSE](LICENSE). `index.js` is our own and names what the steps use.

It is copied in, so that the package keeps having no dependencies. It is loaded only when a step edits a page or a script that a model wrote, and by Motion director. The browser build leaves it out: there the page that hosts the engine passes its own copy as `ctx.patchling`.

To update, copy the same files again from the site and run `node --test tests/game.test.mjs tests/motion-director.test.mjs` and the shared cases `provider/motion`. [SPEC-motion-diff](../../docs/SPEC-motion-diff.md) says what of it Motion director reaches, for the ports, which have no Patchling.
