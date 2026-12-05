# Changelogs

A project that keeps a `<project>/changelog/` folder logs its user-facing
changes there, one small file per change, rather than in one growing
`CHANGELOG.md` (which costs agent context). The splates Changelog page shows
each such project's pending entries and releases, with their pictures, so
write entries for a reader who sees them there.

## Layout

- `<project>/changelog/unreleased/<slug>.md`: pending user-facing entries.
- `<project>/changelog/releases/<version>.md`: stamped user-facing releases
  (stitched into a `CHANGELOG.md` only in a public mirror, on ship).
- `<project>/changelog/internal/<version>.md`: internal commits, logged
  automatically on release and never shown on the page.
- `<project>/changelog/media/`: screenshots and GIFs the entries link.

## Writing an entry

Record each user-facing change as one file under `unreleased/` with YAML
frontmatter and a concise Markdown body:

```markdown
---
bump: patch | minor | major
category: breaking | added | changed | fixed
---

**Slurs clear accidentals.** Slurs keep wider air around accidental outer edges.

![A slur arching clear of a flat and a natural](../media/slur-accidental-clearance.png)
```

- Optional frontmatter: `highlight: true`, `targets:` or `scope:`.
- Open every entry with one bold orienting sentence of about 3 to 8 words
  that names the change and ends in a period (a sentence or a noun phrase:
  `**Wrapped slurs clear beams.**`). On the same line, follow it with one or
  two plain sentences on what the user gains. A reader skimming only the
  bold openers should learn what the release changed.
- Nothing comes before the bold opener: no plain lead sentence, and no list.
  When an entry bundles several points, the bold opener comes first, then
  the list under it.

  Don't:

  ```markdown
  Anchor system-break continuation slurs at the stem tip when the stem
  points toward the bow, so wrapped slurs arch above beamed notes.
  ```

  Do:

  ```markdown
  **Wrapped slurs clear beams.** Continuation slurs at a system break
  anchor at the stem tip when the stem points toward the bow, so they arch
  above beamed notes.
  ```
- A good entry shows the change: for anything visible, put a screenshot or
  GIF in `media/` and link it with a relative path (`../media/<file>`) on its
  own line, with alt text that reads as a caption, so the picture stays
  frozen and mirrors cleanly. Show motion with a short GIF, never a video
  file (`.mp4`, `.webm`, `.mov`). Code samples go in fenced blocks.
- A fix shown with before and after screenshots shows both, never only
  the after, each on its own line with alt text that opens `Before:` or
  `After:` and says what that picture shows (the page renders alt text as
  the caption), before first:

  ```markdown
  ![Before: a slur cutting through a flat](../media/slur-flat-before.png)

  ![After: the slur arching clear of the flat](../media/slur-flat-after.png)
  ```

## Internal-only changes

A change to an opted-in project's shipped paths that users never notice
(refactors, tests, tooling) has no entry; put `No-changelog: <reason>` in
the commit message or `splates merge --message`. It is logged into
`changelog/internal/<version>.md` on release.

## Reading changelogs

Open the Changelog page, or use the repository's bounded changelog command
(named in its `AGENTS.md`), rather than reading release folders whole.
