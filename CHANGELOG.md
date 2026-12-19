# Changelog

## 2.13.0 (2026-12-19)

### Added

- **Quiet hairline workflow milestones in the conversation thread.** Workflow step transitions, loop rounds, pauses, detours, and completions now render as lightweight hairline dividers in the thread (matching compaction lines) so long multi-step runs have clear scroll landmarks on desktop and phone.

### Changed

- **Two-step Backspace and dismiss button for composer chips.** Pressing Backspace or Delete adjacent to an inline composer chip now highlights (arms) the chip first and deletes it on the second press, while Escape, arrow keys, clicking, or typing disarm it without deleting; each composer chip also includes a quiet `×` button to dismiss it in one tap or click.

  ![Before: composer chips without dismiss buttons, deleted on the first Backspace](changelog/media/composer-chip-backspace-before.png)

  ![After: composer chips with quiet × dismiss buttons and an armed highlight ring on first Backspace](changelog/media/composer-chip-backspace-after.png)

- **Polished live workflow stepper on desktop and phone.** Active workflows now appear on desktop above the sticky user message (with an inline expandable tray and a quiet busy dot on the Widgets toggle when Widgets is closed), move above the composer on phone with unclipped detour chips, 44px bottom sheet touch targets, and a dismissible Done bar, and show distinct Running, Paused (with pause reason), and Waiting states, active loop rounds, clickable workflow and task links, and click-to-expand step instructions.

- **Live workflow runs open in one click and step instructions expand inline.** The Workflows page `Live now` tab now lists active and paused runs directly (including `v0` one-offs) with current step progress, status, pause reasons, and 1-click navigation into each run's conversation, while workflow detail pages let you click any step with instructions to expand its Markdown body and source file path inline.

### Fixed

- **Live workflow runs stay in sync.** Web-launched runs now match the CLI owner lease format so agents can advance or pause without lease conflicts, workflow start and manual-completion prompts render as quiet event lines instead of raw UUID text, task-attached runs stay visible in the stepper after conversation handoffs, and cancelled runs show `Cancelled` instead of active progress.

- **Replica rides out storage blips.** When the bucket answers a request with a passing 500 or 503, the server sends that request up to twice more before the batch counts as failed, so short outages no longer log a replica error or leave the replica behind.

- **Cleaned up the completed Steps card footer.** Once a Steps card is marked done, the footer now spans full width with the `Done` status pill and checked count on one row and any attached note on a clean row below.

## 2.12.0 (2026-12-15)

### Added

- **Overridable Decided cards and Decisions stats.** Agents now emit a quiet, collapsible Decided card whenever a prior decision settles a reversible question instead of asking, letting you inspect the cited precedent or overrule it in place (steering the agent and recording the newer decision). The Stats page adds a Decisions section charting skipped-vs-asked volume over time and overrule rate.

  ![Decided conversation card states showing collapsed bar, precedent evidence, inline overrule form, and overruled bar](changelog/media/decision-skip-card.png)

  ![Stats page Decisions section showing skipped-by-precedent share, overrule rate, and stacked skipped-vs-asked bars](changelog/media/stats-decisions.png)

### Changed

- **Handoffs link the previous conversation.** Open the original conversation from the draft or the sent message. Edit the instructions before sending. The chip gives the next agent access to the conversation log.

  ![The previous conversation in a handoff draft](changelog/media/handoff-source.png)

- **Debounced and sectioned `#` reference search.** Typing after `#` in splates web now debounces filtering against a pre-indexed, per-section-capped list, eliminating keystroke lag while grouping matches under quiet section headings by type across both the thread composer and card answer boxes.

  ![Before: flat ungrouped # reference search list across desktop and phone](changelog/media/hash-ref-sections-before.png)

  ![After: debounced # reference search grouped into match-type sections with capped counts across desktop and phone](changelog/media/hash-ref-sections-after.png)

### Fixed

- **Queue board and side-task merges stay accurate.** Queued tasks waiting on a running or queued blocker now appear in the Blocked column rather than Queued, and merging a side task from a conversation with an earlier open task returns to the earlier task instead of auto-archiving and orphaning it.

- **Mobile chat stays scrollable during agent question forms.** Agent question asks now collapse to a compact sheet bar on phones instead of expanding inside the sticky footer, and lingering asks are cleared when a turn finishes.

- **Staging checks find the server.** A ship step that runs `splates ships checks` no longer fails with "no splates server runs this project": the server now hands each step its URL, and the command falls back to this machine's server.

- **Card shape check ignores prose question headings.** `[SPLATES CARD CHECK]` no longer bounces ordinary answers or reports whose section headings end in a question mark, use `Details:` / `Goal:` in plain prose, or have a `## Permission ...` heading without a colon.

## 2.11.0 (2026-12-15)

### Added

- **Search prior decisions before asking.** Splates permanently captures answered question cards, plan decisions, and finished task `Decision:` notes in a local SQLite FTS5 index (backfilling existing history without touching `trust-decisions.jsonl`), exposes `splates decisions search` ranked by relevance, recency, and project, and instructs agents to check prior art before asking ordinary questions.

- **Replicate permanent decisions to R2.** Splates mirrors each project's captured and backfilled decisions into an unpruned `decisions.jsonl` log in replicated project storage and automatically re-indexes them after `splates replica restore`, so restoring a project on a new machine recreates its full searchable decision history.

- **Staging checks before prod.** A task can leave a one-off staging check with `splates task add --staging-check <target>` for a change only a deployed stage can prove. A ship step runs `splates ships checks <target>` to start each check the release carries as an agent of that ship, and the ship stops unless every check passes in time.

### Changed

- **Aligned plan decision and review styling.** Selected plan options now keep neutral white titles to match the review summary banner, and Archive after merge is a right-aligned checkbox row lined up under the radio options.

  ![Before: Decide step with tinted yellow title and toggle switch](changelog/media/plan-decision-before.png)

  ![After: Decide and Review steps with white titles and aligned Archive after merge checkbox row](changelog/media/plan-decision-after.png)

- **Unified inline media markup chips.** Marked-up images, video, and audio now share one inline composer chip with a binary pink dot and a unified preview popover showing the thumbnail, notes, View, Edit marks, and Remove, replacing the top composer tray.

  ![Before: marked-up images sat inline with a dropdown while video and audio expanded a top composer tray](changelog/media/composer-media-markup-before.png)

  ![After: marked-up images, video, and audio share inline chips with binary pink dots and one preview popover](changelog/media/composer-media-markup-after.png)

### Fixed

- **Checkout servers show the real release version.** Running `splates server` from a source checkout now reads the latest splates release tag from git instead of showing the stale version in `package.json`, falling back to `package.json` for npm installs and untagged checkouts.

## 2.10.0 (2026-12-13)

### Added

- **Large video uploads behind Cloudflare Access.** Conversations and board tasks now accept video and large-file uploads up to 2 GB in 16 MB chunks with inline progress, cancellation, and zero-copy byte-range playback from local disk, pruned on an isolated 14-day / 5 GB budget so screenshots, artifacts, and conversations are never evicted.

  ![Uploading a large video with inline progress and a Cancel action](changelog/media/video-upload-progress.png)

- **Inline video and audio review and annotator polish.** Agent-posted video (`.mp4`, `.webm`, `.mov`, `.m4v`, `.mkv`) and audio (`.mp3`, `.wav`, `.m4a`, `.ogg`) now always play inline in chat and question choices with direct `Annotate`, `Download`, and local-only `Reveal in Finder/Explorer/Files`, audio lightbox support, and transport, scrub ruler/cap, and range-handle controls in both annotators.

  ![Inline video and audio cards and question choices with Annotate and overflow actions](changelog/media/inline-media-annotator.png)

- **Live workflow APIs and conversation stepper.** The server now exposes paginated workflow endpoints with live SSE updates, and conversations show the active workflow timeline in the desktop right rail and as a pinned phone bar with a bottom sheet.

- **Checked-in workflows, auto-versions, and `splates workflow` CLI.** Splates now discovers `.agents/workflows/<name>/` templates, auto-snapshots numbered versions whenever template content changes, tracks durable single-owner runs with loops, copy-by-value detours, notes, and promotable `v0` one-offs, and surfaces the workflow catalog at conversation start.

- **Workflows playbook index and versioned detail page.** Added a top-level Workflows page showing grouped standalone workflow cards, `All / Live now / One-offs` filters, paginated `v0` one-off experiments with `Promote`, a `New` run launcher, and a versioned detail view with horizontal version switching, subtle step diff markers, inline notes, and paginated standalone per-version chat cards.

### Changed

- **Dropped the `## Next` to-do list and merge gate.** Agents no longer maintain a standing `## Next` checklist in `SPLATES.md` or block merges on unchecked items, writing handoff notes under `## Details` only on checkpoint or defer; running tasks now show their `## After` line as the subtitle.

- **Handoff opens New conversation before sending.** Clicking **Hand to a new agent** now archives the current conversation and opens the New conversation screen with the handoff prompt prefilled, so you can choose the agent, model, thinking level, and edit the prompt before sending. The agent submenu is removed from the Actions widget and failed-task bar, and picking an agent in the low-quota handoff dialog preselects it on New conversation too.

  ![Before: clicking Hand to a new agent opened an agent dropdown and sent immediately](changelog/media/handoff-new-conversation-before.png)

  ![After: clicking Hand to a new agent archives the old thread and opens New conversation with an editable draft](changelog/media/handoff-new-conversation-after.png)

- **Choose plan approval in one tap.** Reply only keeps the plan open. Choose Approve & review to pause before merging or Approve & merge to skip review. Archive after merge works independently and turns off when you switch back to Reply only.

  ![Before: Approval and merge options shared three checkboxes](changelog/media/plan-approval-before.png)

  ![After: Choose a plan outcome and set archiving separately](changelog/media/plan-approval-after.png)

- **Approve a plan as the final numbered question.** Plan cards now prompt "Approve this plan?" with a tinted question number badge instead of the shield icon and "Your decision" heading, while keeping the colored option rows.

### Fixed

- **Keep task diffs accurate while merging.** Live task diffs no longer include unrelated trunk commits during an in-progress rebase or earlier batch members' changes while stacked in a merge batch.

## 2.9.1 (2026-12-11)

### Fixed

- **Dictation waveform scrolls without stuttering.** The live dictation strip now animates smoothly across audio chunk jitter without re-rendering the composer bar on every tick.

## 2.9.0 (2026-12-09)

### Added

- **Annotate chat media.** Open any video or image an agent shows in chat (inline recordings, video artifacts, or sent attachments) in the lightbox with Mark up available, switching into the annotator in place and sending notes as pending chips to the composer for the next message.

- **Video and audio in the annotator.** Mark paused video frames with arrows or boxes, drag ranges across a timeline, annotate audio across one waveform row per stem, and collect notes as pending composer chips that travel with the next message or mid-turn steer.

  ![Video annotator with a pink frame box, timeline pins, range stretch, and bottom note bar](changelog/media/annotator-video-audio.png)

- **Rigs appear in conversation Widgets.** The hard-hat icon matches Rigs in the sidebar. Open an attached rig’s public link or check its run in splates. The run stops when its last attached conversation finishes or is archived.

  ![The attached rig’s live status and links above Background in phone Widgets.](changelog/media/conversation-rig-widget.png)

### Changed

- **Plain Approve and Settled UI tasks merge autonomously.** Tasks whose Plan card received plain Approve and Settled UI tasks matching their approved mock now merge directly once checks and visual self-verification pass, embedding before/after screenshots in the Merged card instead of stopping for a second Ready to merge gate. Ready to merge is reserved for Approve & review, One-way/Invasive changes, explicit review steps, unmocked new UI surfaces, or builds that deviate from the approved mock.

- **Queued messages now appear inline in the thread.** When an agent runs without steering, enqueued messages render at the bottom of the conversation as muted, dashed user bubbles with quiet plain-text Send now, Edit, and Discard links instead of a floating card above the composer. Messages transition in place once sent without jumping.

  ![Before: queued messages in a detached card above the composer](changelog/media/inline-queued-messages-before.png)

  ![After: queued messages inline in the thread on phone and desktop](changelog/media/inline-queued-messages-after.png)

- **Turn-finished conversations preload for faster switching.** Splates web now preloads full conversation history, report stats, and parsed messages into a shared revision-checked LRU cache (up to 16 conversations / 16 MB on desktop and 8 / 6 MB on phone) whenever a turn finishes or yields for an ask across sidebar projects, surviving project switches without showing stale history.

### Fixed

- **Fulfilled work uses the Done card.** Agents now end any fulfilled work that did not merge code with a `Done` card, whether or not a task was attached (including `Design:` tasks closed with `--reason done`), reserving `Removed` cards for superseded or dropped tasks.

- **Decision picks and churn counts stay accurate.** Task outcomes now parse `(chosen)` picks, overturns, amendments, and first-try Plan and Ready to merge approval rates from conversation logs, and edit churn measures changed lines rather than full-file payloads.

## 2.8.0 (2026-12-08)

### Added

- **Signal hooks self-expire by default.** `splates hook add --signal` and `splates hook edit` now accept `--once`, `--recurring`, and `--expires <duration|date>`, agent-created signal hooks default to one-shot unless `--recurring` is passed, and server-paused or finished hooks no longer block 24-hour idle signal cleanup.

- **Signal waits and gate tasks follow work lifecycles.** Open conversation signal waits auto-cancel silently when a turn ends with a terminal card (`Done`, `Merged`, or `Removed`) or when a new user message arrives, stopping orphaned probes right away. Gate tasks created with `--closes-on` also accept `--group <name>` so when one branch fires, its mutually exclusive sibling gate tasks (and their blocked downstream tasks) are removed automatically.

### Changed

- **Rec groups containers by Compose project.** Each project, your log files and cloud logs now sit in their own quiet block, rows show the service name (`web`, not `app-web-1`), and the badge on every row is gone.

- **Rig sections show their project's logo.** Each project heading on the Rigs page carries the logo its rigs declare and drops its rig count, so a project's rigs are quick to find while scanning; the Active panel still counts runs.

### Fixed

- **Idle probes expire after 10 minutes and broken probes stall gate tasks.** Unsubscribed `idle` probes now end as `orphaned` after a 10-minute grace window instead of pinning a signal until their full timeout. When a probe times out or exits with a broken status (anything other than `0` or `1`), the server stops the probe and marks open `--closes-on` gate tasks on that signal stalled so they stop keeping probes alive and unblock 24-hour idle cleanup while keeping the gate and its blocked downstream tasks on the board until a new probe starts or `--closes-on` is updated.

## 2.7.0 (2026-12-07)

### Added

- **Marked-up image chips show a pink dot.** In the composer, an image chip gets a small pink dot once its image is marked up, so it stands apart from plain images.

- **Active rig pages show the rig's logo.** A rig that declares a `logo` (a png, svg or ico path relative to the repository or its project folder) now shows it as a small tile beside its title; rigs without one look as before.

- **Restart a running rig from its page.** A Restart button beside Stop stops the run and starts it again on the same branch with the same options and preset, and the log starts fresh for the new run.

  ![After: Restart sits beside Stop on the active rig page](changelog/media/rig-restart-after.png)

- **Stop a rig from the Rigs page.** Running rigs now sit in their own Active panel as cards. Each live card has a Stop button, so a rig stops in one click without opening its run page.

  ![Rigs page with the Active panel and a Stop button on each live card](changelog/media/rigs-active-stop.png)

- **One-click rig start on main.** Each rig card now carries a split Start button: clicking Start launches the rig on `main` with default options and opens its run page, while the chevron opens the branch and options dialog. Rigs already running on `main` switch the quick action to Open.

### Changed

- **Active rig pages are calmer.** Running rigs now show a centered header with inline status and a quiet outline Stop pill instead of a full-width red bottom bar, clickable full-row links without empty option rows, and a theme-matched log that collapses to a one-line preview while healthy and expands automatically while starting, unhealthy, or exited.

  ![Before: the active rig page had a redundant Run card with empty options, a dark terminal slab, and a full-width red sticky Stop bar](changelog/media/active-rig-before.png)

  ![After: the active rig page uses a quiet header with an outline Stop pill, clickable link rows, and a collapsed log preview while healthy](changelog/media/active-rig-after.png)

- **Calm skeletons on Rigs, Creds, Setup, Welcome, ship history and runs, signal detail and subscriptions.** These pages now hold layout-matched placeholders while they first load instead of bare text, spinners or a blank screen, and Rigs, Creds and ship history offer Try again when a read fails.

- **The Next waiting bar dismisses with "Not now".** A quiet link beside Next replaces the X that sat behind a divider, so the bar reads as one surface.

  ![The Next waiting bar with a quiet Not now link beside Next](changelog/media/next-bar-not-now.png)

- **One action for the next conversation.** Click anywhere on the “Next ›” bar above the composer to open the waiting conversation.

  ![The next conversation bar above the phone composer](changelog/media/next-conversation-bar.png)

- **Rig Stop buttons show Stopping while shutting down.** Clicking Stop on an active rig card or its run page immediately disables the button, changes its label and status indicator to Stopping…, and keeps the run page open with its log expanded until the rig exits.

- **Pages remember what they last loaded.** Going back to Rigs, Ships, Changelog, Creds, Autopick or Rec shows what it showed before at once and refreshes quietly behind it; the loading skeleton appears only on a first visit or after switching projects.

- **Consistent calm loading skeletons across the web app.** Lazy-loaded pages now show matching static skeletons while loading instead of a blank screen, project opening and the phone inbox replace bare text and spinners with calm skeletons, Ships and Signals share the same skeleton cards with slow-load countdowns, and Stats, Billing, Autopick, Rec and Changelog show matching skeletons instead of "Reading…" text or spinners, with Changelog gaining Try again after a failed read.

- **Steps cards show only current steps.** When the agent changes a step, the card shows just its new wording, without the crossed-out old text or an "Updated" badge.

### Fixed

- **Merged conversations keep working in the main repository.** Replying after a task's worktree is removed now opens a fresh session in the main repository with the earlier transcript attached, and messages queued during a merge turn wait until the old process stops before running there.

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
