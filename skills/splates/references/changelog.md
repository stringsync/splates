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
- Lead with a short bold phrase naming the change, then one or two plain
  sentences on what the user gains.
- A good entry shows the change: for anything visible, put a screenshot or
  GIF in `media/` and link it with a relative path (`../media/<file>`) on its
  own line, with alt text that reads as a caption, so the picture stays
  frozen and mirrors cleanly. Code samples go in fenced blocks.

## Internal-only changes

A change to an opted-in project's shipped paths that users never notice
(refactors, tests, tooling) has no entry; put `No-changelog: <reason>` in
the commit message or `splates merge --message`. It is logged into
`changelog/internal/<version>.md` on release.

## Reading changelogs

Open the Changelog page, or use the repository's bounded changelog command
(named in its `AGENTS.md`), rather than reading release folders whole.
