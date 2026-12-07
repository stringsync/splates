# core/skills

Use `ProjectSkills` to install a repository's agent skills from a release tag
and inspect the installed versions.

```ts
import { ProjectSkills } from "core/skills";

const skills = new ProjectSkills(root, { fs, ps, log, source: "owner/repo" });
await skills.add(["review"], "1.2.3"); // bunx skills@1 add owner/repo#v1.2.3 …
await skills.installed(); // ["review", …]
await skills.version("review"); // "1.2.3"
```

`add` skips symlinks and copies already at the requested version. If the tag
is missing, it warns and installs from the default branch. Check the installed
version before relying on release-specific instructions.
