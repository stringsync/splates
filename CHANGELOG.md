# Changelog

## 2.6.0 (2026-12-06)

### Added

- **Rec shows when a session is open.** A red dot sits on the Rec icon in the sidebar and phone drawer while rec has a session open.

- **Rigs shows when a rig is running.** A green dot sits on the Rigs icon in the sidebar and phone drawer while any rig run has not exited, styled like the other menu dots.

### Changed

- **Steps notes take images and files.** The note beside a Steps card's Done is now the composer box, so you can paste or attach screenshots and files, add `@` references or dictate, and they go to the agent with Done.

  ![A Steps card with the note box focused, its attach button showing](changelog/media/steps-done-composer.png)

- **Done on a Steps card sends at once, with an optional note.** Done no longer asks to confirm when steps are left unchecked, and a note box beside it sends what you write to the agent along with it.

### Fixed

- **The Budget page shows the models vet really uses.** A user config under `$XDG_CONFIG_HOME` now counts, and overriding one effort keeps the defaults for the others.

- **Dictation responds the moment you tap.** The mic shows it is starting or transcribing right away instead of waiting on the hardware, Send shows a spinner while the last words are transcribed, and stopping no longer cuts off the stop tone on iPhone speakers.

- **Creds cards stay aligned on hover.** Kept credential cards now show Replace beside a quiet overflow menu for History, Expiry, How to get it, Clear value, and Remove instead of expanding four inline buttons that crushed names and spilled into neighboring cards. Cleared rows also fade Delete in without shifting controls.

  ![Before: hovering a kept credential card crushed the name and overflowed buttons into the adjacent card](changelog/media/creds-hover-before.png)

  ![After: kept credential cards stay aligned in two columns with Replace and a quiet overflow menu](changelog/media/creds-hover-after.png)

- **Person-typed remarks show in Rec timelines.** Rec session timelines now include remarks typed in Chrome's panel and read command logs and store retention policy directly from `rec`.

- **Ships picker refreshes after a run.** Returning from a ship run to the Ships picker now reloads unshipped commit counts, current versions, targets, and bump suggestions instead of showing pre-ship numbers.

- **Open tabs reload after a server restart.** A tab left open across a `splates server` restart now notices when the server serves a newer page build and reloads itself (at most once a minute per tab) instead of crashing on changed data shapes.

- **Expired Cloudflare Access shows a Signed out indicator.** When your Cloudflare Access session lapses, the web app now detects it right away and shows an amber `Signed out` button in the top bar (opening a popover with a `Refresh` button) instead of waiting two minutes and reloading automatically over unsaved work.

  ![Before: generic refresh spinner with no signed-out cue until automatic reload](changelog/media/signed-out-indicator-before.png)

  ![After: amber Signed out button in the top bar with a Refresh popover](changelog/media/signed-out-indicator-after.png)

## 2.5.1 (2026-12-05)

### Changed

- **The changelog loads a page at a time.** It opens with what waits to ship and the 10 newest releases, and loads the next 10 as you near the end, so a long history no longer arrives all at once.

    ![Show more at the end of a page of changelog releases](changelog/media/changelog-show-more.png)

- **Changelog releases keep their header pinned.** On desktop, a release's project, version and date stay at the top while you read it, until the next release pushes them out.

    ![A release header pinned at the top of the changelog](changelog/media/changelog-pinned-release.png)

- **Next waiting conversation bar above the composer.** Once the open conversation needs nothing from you, a dismissable single-line bar with the yellow warning triangle stays pinned above the composer while the agent works and falls back to waiting conversations in other projects.

    ![Pinned next-waiting bar above the composer](changelog/media/next-waiting-bar.png)

- **Agents settle process questions themselves.** The splates skill now tells agents never to ask whether to wait on another task, split a follow-up, fold work in, retry, or tidy local git; they decide and record the call in the task notes.

- **Settled work builds without re-asking.** A task whose `Settled:` block covers its choices, visual ones included, builds directly and shows its result once before merge; parents that split work write that block for every child.

### Fixed

- **Bounced question cards no longer block merge.** A question card the card check sent back no longer stays open, so `splates merge` lands once the replacement is answered or the question is dropped.

- **Post-merge trunk fast-forward retries brief git index.lock collisions.** After pushing a merged branch to the remote, the coordinator now retries brief `.git/index.lock` contention when fast-forwarding the local trunk checkout instead of immediately leaving it stuck behind upstream.

## 2.5.0 (2026-12-05)

### Added

- **Buddy offers the next conversation.** Once a conversation needs nothing more from you, Buddy's status line names the next one waiting on you; one tap hops you there.

  ![Buddy's status line reading "Next: Learn tab lessons"](changelog/media/buddy-next-conversation.png)

- **Cards that will not draw get sent back.** When an agent's reply holds a card the page cannot draw, such as a plan titled `### Plan` or a question written in bold, `splates server` sends it back once with the exact lines to fix, so the card arrives in shape. `splates card check` runs the same check on a draft.

### Changed

- **Fix entries show before and after.** Changelog entries for a fix with before and after screenshots now show both pictures, captioned `Before:` and `After:`, so readers see what changed.

- **Steps waiting on you show a purple triangle.** A conversation whose agent handed you a Steps card now shows a purple triangle in the sidebar and phone inbox, and sends a notice, until you press Done or reply.

## 2.4.0 (2026-12-04)

### Added

- **Changelog page.** A new Workspace page shows every project's changelog in one feed: what waits to ship first, then all releases by date, with their screenshots, GIFs and code samples. Tap a project's chip to see only that project.

### Changed

- The splates skill now asks agents to land a bug fix or behavior change in package code with a fast test that fails without the change and passes with it. Skills, docs, config and evals stay out of scope.

## 2.3.0 (2026-12-04)

### Added

- Buddy now follows what the agent is doing in a conversation: it reads, types while editing, watches tests run, leans in when they pass, tilts its head at a failure, looks toward a card waiting on you, hops once on a merge, and naps after a long idle stretch until you come back. Poses spring into each other, a moment plays only on a real change, and everything holds still with reduced motion.

- Buddy follows your mouse with his eyes while waiting for a reply, then looks toward the composer as you type.

- Buddy now turns toward the composer while you write a reply, and nods once when you send.

- Buddy starts with two plates and gains a third on the first merge in a conversation. The merged row shows the full count.

### Changed

- The Ships page no longer suggests a group of targets to release together; each target still suggests its own bump.

## 2.2.0 (2026-12-03)

### Added

- `splates server` now checks outgoing Plan and standalone Question cards with Jev (or Clef fallback) before pausing for the user and bounces back at most once per round with `[SPLATES CARD CHECK]` when a visual question is missing a screenshot/mockup, a non-visual question is a rubber-stamp default, or a plan is overcomplicated relative to the opening ask.

- Add an opt-in **Send to an agent when saved** toggle on the Rec page (defaulting to Autopick, with an inline Cancel send control while a clip processes) that starts a read-only agent review conversation server-side once processing finishes.

- Show suggested version bumps on the Ships Pick screen and move changelog previews and version overrides onto Review.

- Show a Suggested release tray on the Ships page when targets are ready to release (with one-tap jump to Review and quiet dismissal) alongside a muted Ships nav count badge.

- Queued and Autopick-started tasks now include a one-line planning hint derived from confident Jev `clarity`, `stakes`, and `verification` scores, nudging unresolved asks to align early, visual asks to prepare mockups, and settled routine automatically checkable asks to build directly when appropriate.

- The tab icon shows a yellow dot while agents wait on you, and the tab title's count now includes every project, matching the sidebar's waiting line.

### Changed

- A Plan card opens on the plan with its first question under it again, instead of showing the plan alone on its own step.

- Pass `--random-names` to `rec record` when the Rec session name was left as an untouched suggestion so subsequent clips pick fresh random names, while custom-typed names continue to increment (`-2`, `-3`).

- The splates skill now lets agents build directly on settled, reversible, precedented non-UI tasks (including child tasks carrying `Settled:` choices from an approved lane plan), trims permission-seeking and padded questions, and documents `[SPLATES CARD CHECK]` bounce-backs.

### Fixed

- Add `splates remove --reason done` for completed non-code tasks (such as `Design:` tasks) and keep and unblock downstream dependent tasks when closing with `--reason done` or `--reason nothing`, instead of cascading and deleting them. Discarding a task with `--reason moot`, `--reason superseded`, or removing it from the board continues to remove its dependents.
