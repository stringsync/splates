This is the public mirror of splates, which is developed in a larger private repository and pushed
here on each release. Change it here only for a fix you mean to send back as a pull request.

Read the splates skill and [the shared development rules](skills/splates/references/developing-splates.md). For page work, follow [Page structure](packages/web/page-structure.md).

After making code changes, run `bun test <path>` for the test files you changed or that reach
your change, and `bunx tsc --noEmit -p <package>` and `bunx biome check` for the package you
touched. Packages live in `packages/`; each runs its tests on its own, so test the package, not
the whole repository.

`bun install` at the root builds the page into `packages/server/web-build`,
which the server's tests import.
