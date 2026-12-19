# Publishing Nanoodle

Include a new npm version in every PR that changes the CLI, SDK, templates or
runtime dependencies. For a patch, run

```sh
npm version patch --no-git-tag-version --ignore-scripts
npm ci
npm test
```

Choose a minor or major bump when appropriate. Commit both npm manifests and
record the user-visible change in the changelog. Docs, tests, tooling and CI
alone can keep the current version.

The **Check npm release version** job compares the tested PR with its base and
the current release tag. If another PR releases first, update the branch and
choose a fresh version. The check runs again on main before packaging.

The [test workflow](https://github.com/nanoodlecom/nanoodle-js/actions/workflows/test.yml)
publishes the tested archive from a version-changing push to main. It verifies
the npm archive digest and tries `npx --yes nanoodle --version` outside the
checkout with an empty cache. Prereleases use `next`.

If npm accepted the upload but takes time to serve it, check the original run.
Rerun failed jobs on that commit. The publisher reuses a matching archive and
fails on different bytes. A failed install check can be rerun separately.

After a stable SDK release, update the exact SDK pin in
[Nanoodle MCP](https://github.com/nanoodlecom/nanoodle-mcp/blob/main/PUBLISHING.md)
and run its compatibility tests. The MCP public availability check compares the
installed SDK, npm tags, hosted servers and Registry.
