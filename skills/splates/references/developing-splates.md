# Developing splates

Use the splates skill for task commands and reply cards. “The server” means the splates server, also called the coordinator. Give service links with both local and remote URLs. Keep the skill in sync with CLI API changes.

Build conversational features as text exchanges that also work in a terminal. Page cards provide shortcuts for those messages.

## Module directories

`packages/server/` is moving from flat files into one directory per module, as the other projects lay out theirs.
`packages/server/conversations/` is the one to copy:

- Files drop the directory's prefix: `conversation-state.ts` became
  `conversations/state.ts`, its test `conversations/state.test.ts`; the
  module named for the directory keeps its name (`conversations.ts` became
  `conversations/conversations.ts`). Fakes and fixtures for other modules'
  tests go in `testing.ts` (`conversation-testing.ts`).
- `index.ts` is the directory's surface and holds nothing but re-exports, by
  name (`export { nameOf } from "./name"`, no `export *`), of everything used
  from outside the directory. Outside it, import `./conversations` or, in a
  test, `./conversations/testing`, never a file inside it. Inside it, import
  a sibling directly (`./state`), never `./index`, and the rest of the
  package as `../x`. A test inside it may import `./index`, the surface it
  tests.
- The page bundles for the browser, and an index that brings in agent
  processes or `bun:` modules breaks that build. When the page needs values
  from such a directory, put those in `browser.ts`, re-exported from
  browser-safe files only, and have the page import its values from
  `@splates/server/<dir>/browser`; `import type` from the index
  is erased and stays fine. Check with a browser `Bun.build` of `packages/web/main.tsx`.
- In `packages/server/package.json`, one `exports` entry per directory,
  `"./<dir>": "./<dir>/index.ts"`, replacing the entries of the files it took
  in, plus `"./<dir>/browser"` or `"./<dir>/testing"` only when another
  package imports it. Releases bundle each entry, so no `"./*"` wildcard.
- A move rebases every open task that edits the files it takes in, so check
  `splates list --files` and land between those tasks.

Assume any user may clone and run this public repository against their own
accounts. Personal hosts, ids and email addresses belong in local state, never
tracked files. Never commit secrets, including encrypted secrets; read them from
the creds store at runtime.

Pulled billing costs come from their providers, never hand entry, and an
unreachable provider must not be recorded as zero. Agent subscription fees are
auto-detected where possible and may be configured or overridden per provider
on the Billing page.

`designs/` holds decisions settled with the user, rather than live documentation.
Read their dates: later decisions may supersede earlier settled paragraphs.
