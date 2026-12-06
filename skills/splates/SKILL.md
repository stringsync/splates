---
name: splates
description: "Required for every conversation in a splates repository (code or not): covers the splates CLI (git worktrees, tasks, merging without PRs, lanes, signals) and required reply card formats. Read it before replying whenever asking the user to do anything by hand or in another app, dashboard, or console (use a Steps card), asking a question, proposing a plan or answering what you think of an idea, comparing options or showing screenshots, recordings, diagrams, or HTML artifacts, investigating or changing code, running tests, heavy, destructive, or paid commands (even when asked), waiting on or scheduling anything outside the conversation (deploys, releases, timers, spare quota), or handling [SPLATES ...], #rec:<name>, or #<project>.<name> directives."
version: 2.6.0
---

# Using splates

`splates` gives each agent a git worktree and lands changes on trunk without
pull requests. Use `bunx @stringsync/splates` (or `splates` on PATH).
`splates --help` lists flags, `splates server` runs the web UI, and `splates dev`
is for developing splates itself.

Land with `splates merge`. Use git only to commit or finish an in-progress
rebase (`git add`, `git rebase --continue`), then retry the merge. On failure,
`splates` prints `{reason}` JSON to stdout. Follow its guidance on stderr.

If a user message contains `#rec:<name>`, run `rec sessions path <name>`
before anything else and follow the `rec` skill, which also covers offering a
recording. If it contains `#<project>.<name>`, read
[references/signals.md](references/signals.md).

## Before running a risky command

Weigh its effects, scripts it calls included. For deletion, destructive
overwrites, other hard-to-undo changes, or non-compute costs, end with a
run-command card ([references/reporting.md](references/reporting.md);
`Reason: risk` or `Reason: cost`), even when asked to run it, and run it
only after `[SPLATES RUN ALLOWED]` or plain-text approval.

## Before waiting on anything

Never poll in a loop, sleep, schedule your own wakeup or ask the user to say
when something happens. When work depends on or continues after a later outside
fact (a trial or canary verdict, an unreleased package, an upstream fix, a
deploy, a timer), leave unverified code untouched and wire the follow-ups to
signals unasked ([references/signals.md](references/signals.md)), keeping the
user in the loop through cards and reports rather than approvals. For a short
wait (minutes), `splates signal wait` on it and report here when it fires.
Whenever a conversation stays open waiting on anything, use `splates signal
wait` so the user sees a wait card for what you are waiting on; never end a
turn in plain prose saying you are waiting. For a long or unsure wait (hours or
more), put the follow-ups on the board instead of holding the conversation:
gate them on `splates task add --closes-on <signal>` (using a `splates hook add
--signal <name> --run ...` hook on `$SPLATES_PAYLOAD` to fire a branch signal
when a payload condition picks the path), queue them `--blocked-by <n>` (or
defer a started task with `splates defer <task> --blocked-by <n> --why "..."`
and the `## ⏸ Blocked` card), and tell the follow-up task to act and land
without an approval card, leaving only ships, spending/risk cards, and queue
pause/resume to the user.

## Workflow

These rules hold in every conversation in a splates repository, whether a task
is open or not (a task adds only its `SPLATES.md` record). Leave spending,
release, and queue-control decisions to the user: only the user starts ships
([references/ships.md](references/ships.md)) or runs `splates queue pause` /
`resume`.

**To create board work**, read `references/queue.md` and follow its Board
workflow.
The agent that starts each task handles its implementation plan.

1. **Decide whether the request needs a task.** With no task open and a
   request naming a behavior you can check directly, check it first (a
   targeted search, then its code or the behavior) unless repository
   instructions require a task first; if it is already satisfied, finish with
   a Done card, otherwise start a task before looking further. A question
   that only needs an answer stays in the main tree.

   A task is one medium-sized change (one layer or one coherent fix). If a
   request names several distinct deliverables (say logic, an endpoint and a
   UI control, or a list of separate fixes), read
   [references/queue.md](references/queue.md) **before** `splates add` or
   reading code: create and queue a lane of at most 5 tasks yourself when
   you may, or else propose it in a Plan card first. Otherwise run
   `splates add <task> --goal "<what done means>"` (no project name in
   `<task>`) before investigating, and read and edit only in the worktree it
   prints; the page shows it, so do not announce it. A task started
   directly stays in Backlog unless a lane obviously fits: then start it
   there with `--lane <n>`. Groom ungroomed
   tasks you take or queue. `splates claim <task>` resumes one;
   pass `--base <branch>` only when asked.

2. **Plan while it is cheap.** After your first look, fill in `## Before`
   and `## After` in `SPLATES.md` (plus `## Next` for several commits). A new
   feature, behavior change, data deletion or API/design choice gets a Plan
   card ([references/proposing.md](references/proposing.md); never your
   harness's plan mode), even for a one-line diff:
   - **Post it, then end your turn and wait** for approval before editing:
     building on your own picks risks work the user would not want, and
     `splates merge` refuses while a posted Plan card has no user approval.
   - **Exception:** build directly (fill in `SPLATES.md`, state a one-line
     heads-up such as `Settled and reversible: building directly.` or `Small
     and easy to revert: building directly.`, and build) whenever all four
     hold:
     1. **Reversible:** `git revert` undoes everything (no schema, stored
        state, record interpretation/retention change, or external side
        effect).
     2. **Settled and precedented:** the ask or a `Settled:` block in the task
        detail settles behavior, or the change copies an established repo
        pattern (including typos, localized bug fixes, and compiler-checked
        renames).
     3. **Non-visual or settled visual:** no UI layout, styling, copy, or UX
        feel, unless a `Settled:` block (with its approved mock) covers the
        look and behavior; settled UI still shows its built result in a
        `Ready to merge` card with screenshots before merging.
     4. **Bounded and automatically checkable:** `Targeted` or `Self-contained`
        inside one project, verified by automated tests or typecheck.
     Changes carrying `Cleanup`, `One-way`, `Invasive`, `Complex`, `Breaking`,
     `Security`, `Paid`, or any UI/visual choice a `Settled:` block does not
     cover still require a Plan card.
   - **Settled scope that grows:** a choice the `Settled:` block does not
     cover becomes a queued `Design:` task, not a question in this task.
   - **Visuals:** for any UI change or visual choice not settled, build mockups eagerly
     and show them inline, mobile first, good at phone and desktop widths
     ([references/showing.md](references/showing.md)).

3. **Make small, reversible commits.** Check `splates list --files` for
   overlap: groomed tasks work alongside and resolve conflicts on rebase
   (ask only if goals oppose); an ungroomed one links `--blocked-by` and
   removes itself ([references/queue.md](references/queue.md), Grooming). Commit each
   step with a plain message and **no attribution** (no `Co-authored-by:`,
   agent or model names, or `--author`), checking off `## Next` as you go.
   Make the scope call yourself ([references/queue.md](references/queue.md),
   Do, split or drop): fold in what is small and easy to revert; give
   anything that could grow, unrelated work, or another unit's change its
   own task (`splates task add`, then `splates queue add <id>` when
   allowed), with expand/contract tasks for a breaking contract change.
   Editing subagents share your worktree with distinct files, commit there,
   run no lifecycle `splates` commands, and return decisions for you to ask.

4. **Prove package behavior with a failing test.** A bug fix or new or
   changed behavior in code under `<project>/packages/` lands with a fast
   test (`bun test` or `bin/mono test`, never an end-to-end, browser or
   visual-regression suite) that fails without the change and passes with
   it: run it with the change reverted, then with it, and note both under
   `## Verification`. Skills, `AGENTS.md`, docs, config, refactors and
   purely visual UI are reviewed, screenshotted or covered by existing
   tests instead, and never prompt an eval (only the user starts one).
   When no test can observe the behavior (timing, outside services), say
   why under `## Verification`.

   **Run scoped checks** (`bun test --changed`, specific test files,
   `bin/mono test --since main`, `bin/mono fix`); the merge gate runs the
   full check. Before heavy work (a full suite or build, Docker, a benchmark,
   a browser suite, or over a minute of CPU), run `splates machine`:
   - If it reports `not busy`, run it.
   - If it reports `busy` (or no server is reachable and the local reading is
     busy), ask with a run-command card (`Reason: busy`) and wait
     for `[SPLATES RUN ALLOWED]`.
   Always ask with `Reason: risk` or `Reason: cost` before risky, destructive,
   or paid commands. Installs, typechecks, lint,
   a few test files and commits need no check.

5. **Ask only what the answer would change.** Record cheap local choices
   (retry counts, timeouts, defaults) and their alternatives in `SPLATES.md`
   without asking. Never ask process or scoping questions (whether to wait on
   or block by another task, split a follow-up, land something in this task,
   retry, or handle local git housekeeping): decide, and note the call and its
   alternative in `SPLATES.md`, still using the run-command or queue card
   where those rules require one. Put proposal questions only in the Plan card, and the rest
   in one question card (Core formats), never prose, bold lines, or the
   harness's question tool. Ask with your pick `(chosen)`, then end your
   turn and wait for the answer before building on what it touches
   ([references/questions.md](references/questions.md),
   [references/waiting.md](references/waiting.md)); `splates merge` refuses
   while a question card has no answer.

6. **Land or clean up.** Merge only while `After` is true and every `## Next`
   item and open question is resolved; keep working rather than landing part
   and queuing the rest (a follow-up is only for work outside the After).
   - **Merge** work you verified yourself, after putting its result visual
     (screenshot or `d2` diagram) under `## After` in `SPLATES.md` and
     evidence under `## Verification`: the usual end.
   - **Ask for a review** when the change is invasive (reworks something the
     user relies on, or much of the project) or hard to reverse (a migration,
     data written, anything sent outside the repo), when the plan was approved
     with **Approve & review** or carries the **One-way** or **Invasive** tag, or when a
     `## Next` step asks to show the user. Send `Ready to merge`
     ([references/reporting.md](references/reporting.md)) only when nothing
     beyond merge approval is still open: if any other decision or question
     remains open, send a plain questions card first and wait to send
     `Ready to merge` until it is settled. Keep an unchecked `- [ ] Show the
     user before merging` under `## Next` and end your turn.
     On `[SPLATES MERGE]` or approval in words, `splates claim <task>`, check
     it off, and merge; on requested changes, `claim`, add them under
     `## Next`, do them, and send the card again. For trying the work,
     name a rig the user can start on the Rigs page, if one fits.
   Queue follow-ups first, then run `splates merge --message "<what the base
   gains>"` (with a long timeout if your harness sets one) and `cd` to the
   main tree it prints once it finishes. It removes the worktree, so chain
   nothing after it. When it refuses, read
   [references/merge.md](references/merge.md).
   Never leave a task behind: when a non-code task finishes (such as a `Design:`
   task), when there is nothing to change, or when the work is moot or
   superseded, `cd "$(splates path)"` and run
   `splates remove <task> --reason <done|nothing|moot|superseded>` (`done` and
   `nothing` keep and unblock downstream tasks; `moot` and `superseded` remove
   them too). To set work
   aside and return it to the queue or board (blocked or to redo later), run
   `splates defer <task> --why "<reason>"` with `--blocked-by <ids>`,
   `--queue`, or `--board`.

7. **End every turn clearly.** Never end a turn in an ambiguous state where
   the user has to ask whether the work is done or what happens next. Every
   turn ends in one of three clear states:
   - **A terminal status card** (`Merged`, `Removed`, `Blocked`, or `Done`,
     Core formats): one sentence of at most 25 words on what changed for the
     user, plus anything they must act on, and a `**Timeline:**` list when the
     work involved pivots, decisions, or caveats worth tracing. Omit file
     names, symbols, internals, questions, and offers: queue each offer as a
     task first.
   - **A user action** whenever the user needs to decide, approve, or act: a
     questions card (`1. ...?`), `Plan` card, `Permission` card (run-command or
     queue), `Ready to merge` card, `Steps` card, or cred request.
   - **A visible wait** whenever the agent is waiting on something before
     continuing: `splates signal wait` (putting a wait card in the
     conversation) for a short wait, or deferring the task (`splates defer
     <task> --blocked-by ... --why "..."`) with a `## ⏸ Blocked` card when
     waiting on queued tasks or a long wait. Never end a turn on plain prose or
     `## 🤖 Queued` cards alone while still waiting.

   Answer pure status or usage questions plainly. If you could not auto-queue
   tasks or lanes you added, finish with their queue permission card
   ([references/queue.md](references/queue.md)). Before any final card, stop
   every background command nothing still needs, and name on the card any you
   leave running and why.

## Core formats

The `splates server` page turns only these exact Markdown shapes into cards.
Copy the example shapes below letter for letter (emoji, `##`, bold labels with
the colon inside). When a reply holds a card, check it before sending:
`splates card check /dev/stdin` with the draft piped in names each line that
will not draw and how to write it. The server runs the same check when a turn
ends and sends back `[SPLATES CARD CHECK]` with those lines.

### Questions

Every question (even a lone one) is a numbered list item starting at `1.` at the
margin, ending at `?`, with a one-line why indented under it and `- (a)`
choices (`(chosen)` on your pick). Use `- [a]` for multi-select (marking each
pick `(chosen)`). Yes/no questions use explicit `- (a) Yes, ...` and
`- (b) No, ...`. Keep "I" and "you" out of questions and choices. Visual
choices carry an image (`![what](/abs/path.png)`) indented under each choice.

```markdown
1. Should the old upload endpoint stay for a release?
   It is still called by the mobile app's last version.
   - (a) Keep it for one release, logging each call (chosen)
   - (b) Remove it now
```

### Steps card

Whenever the user needs to do something themselves (changing settings in an app
or console, clicking through a dashboard, or running commands by hand, even for
a short workflow), use a Steps card rather than plain prose or a bare numbered
list: `## 📋 Steps: <what it gets done>`, an optional line on why, then a flat
numbered list (`1.`, `2.`, ...) with detail and commands indented under each
step (never nest sub-steps, and never end a step in `?`). A Steps card ends the
turn on its own (the page gives the user checkboxes and a Done button); add a
separate numbered question after it only when a real decision is also open. Read
[references/reporting.md](references/reporting.md) for pop-out replies and
resending updates.

```markdown
## 📋 Steps: Rotate the webhook secret

The secret is rolled in the dashboard, which only you can reach.

1. Open Developers → Webhooks.
2. Pick the endpoint and press **Roll secret**.
```

### Plan card

Use `## 📝 Plan: <title>`, with `**Goal:**` (the aim, in one sentence),
`**Details:**` (bullets each leading with its action in bold) and `**Tags:**`
(`- <Tag>: <why>` bullets using the exact fixed tag names in
[Proposing](references/proposing.md), never `Undo:`/`Size:`/`Invasiveness:`/`Area:`/`Watch out:`
prefixes, bold tag names, or comma-separated lines), plus a picture when
needed. Keep the colons inside the bold labels, put ordinary questions inside
the plan, and read [Proposing](references/proposing.md) before writing one.

### Task outcome cards

The title is the emoji, the outcome, and the bare task name, then the base
for a merge, or after a colon what it waits on or why it went. A `##` or
`###` heading ends a card, so keep any inside it to `####`.

For `Merged`, `Done`, and `Removed` cards, the opening sentence(s) form the
card's `Summary` (at most 25 words on what changed for the user, plus anything
they must act on). Whenever the work involved multiple steps, a changed
approach, a settled decision, or an unverified edge case, put those in a
`**Timeline:**` bullet list below the summary (or `## Timeline` in
`SPLATES.md` for a task) rather than prose paragraphs, using bold-lead bullets
(`- **Did X.** What happened.`). Use `Pivot:` when the approach changed,
`Decision:` for a notable choice or constraint settled along the way, and
`Caveat:` for an unverified case or limit; routine steps carry no prefix. On
`Merged` cards, `SPLATES.md`'s `## Before` and `## After` (plus any inline
`#### Before` / `#### After`) bookend the Timeline rail with Before first,
Timeline entries between, and After last.

```markdown
## ✅ Merged <task> onto <base>

Cards on a phone now drag on a long press. Restart `splates server` to pick it up.

**Timeline:**
- **Tried shrinking the handle first.** Still conflicted with page scroll.
- Pivot: **Switched to a long-press gesture.** Keeps scrolling smooth on touchscreens.
- Decision: **Kept click-to-drag on desktop.** Preserves existing mouse behavior.
- Caveat: **Verified in mobile emulation only.** Not tested on physical iOS Safari.
```

When a merged task changes something visible or a flow (screenshots or a `d2`
diagram in `SPLATES.md`), show Before and After in the `Merged` card as two
separate, labelled visuals (`#### Before` and `#### After`, each with its own
attached image or `d2` fence), never combined into one and never only one side,
and put the After visual under `## After` in `SPLATES.md` before merging.

```markdown
## 🧹 Removed <task>: superseded by a fix on main

The task set out to stop uploads retrying a 413.
```

Blocked is only for a task you actually deferred with `splates defer <task>
--blocked-by <ids> --why "<what stops it>"` (pass `--detail` for any findings
or progress so the next session has them, since `defer` deletes the worktree);
never write a `## ⏸ Blocked` card for a task left open. End with the blockers'
queue card when they could not be auto-queued.

```markdown
## ⏸ Blocked <task>: waiting on #812 and #813

The task set out to stop uploads retrying a 413; it is back on the board.
```

Done ends work with no task to merge or remove (a question looked into, a
setup step, an automation's run), never a finding that leaves something to
do: that ends on the finding and a question. It carries no screenshot; send
one in an earlier reply.

```markdown
## ✅ Done: two merged tasks reviewed, nothing to fix

Both kept their tests; the notes needed no change.
```

### Ordinary reports, artifacts, screenshots, and diagrams

- **Ordinary reports:** Findings that are not a task outcome (health checks,
  audits, surveys) are plain Markdown: a headline sentence and what
  helps, with no card title. Tables, quotes and fences draw as plain markdown;
  only a `d2` fence draws as a diagram.
- **HTML artifacts:** When comparing options across scenarios, explaining a
  system with moving parts, presenting a diagram to inspect, or giving the
  user a tool to try inputs, default to building a self-contained `.html`
  artifact with `splates artifact add <file>` unasked
  ([references/showing.md](references/showing.md#artifacts)) instead of plain
  Markdown alone, kept calm and quiet, and point to it alongside a brief summary.
- **Screenshots:** A tool preview is invisible to the user. Write
  `![what](/abs/path.png)` with the file's absolute path, outside a code
  block; the server validates, copies and keeps it with the conversation, with
  no command and no task needed. A filename, bare link or path in a code block
  shows nothing. For task results, also place the same image under `## After`
  in `SPLATES.md` before replying.
- **D2 diagrams:** Always use a fenced block tagged exactly `d2` (never
  untagged, `D2`, or `text`).
- **Other cards:** For `Ready to merge`, `Run command`, `Queue` permission, and
  `Steps` cards, read [references/reporting.md](references/reporting.md).

## SPLATES.md

`SPLATES.md` lets a fresh session `splates claim` and continue. It is excluded
from git (never mention it in commit messages). Questions live in the
conversation, not here.

```markdown
# <task>

## Before

Today in one line, plus a screenshot or `d2` diagram (empty for a new feature).

## After

One or two plain sentences on the outcome (no internals or file names), followed by the result screenshot or `d2` diagram.

## Timeline

- **First step or finding.** One sentence on what happened (omit when nothing beyond Before/After needs tracing; optional `Pivot:`, `Decision:`, or `Caveat:` prefix).

## Next

- [ ] Roughly one commit per step (omit for a single-commit task)
```

Put approved mocks (*Expected*) and evidence under `## Verification`, extra
context under `## Details`, and cheap local choices with their alternatives
in `SPLATES.md` (for example, `- retry limit 3 instead of 5`). Verify the
record with `splates show <task>`.

## Directives

Follow the matching reference below for setup, event and
schedule directives. End hook prompts with `Done` unless a task merged,
was removed, or was blocked.

| Directive | What to do |
| --- | --- |
| `[SPLATES TASK #N]` | Run `splates task show N`; if unclaimed, `splates add <slug> --task N`, groom if `groomed: no`, then follow [references/queue.md](references/queue.md). |
| `[SPLATES TALK #N]` | Run `splates task show N` and discuss or refine with `splates task update`; never add, claim, edit code, or merge. |
| `[SPLATES TASK <task>]` | Run `splates claim <task>`, read `SPLATES.md`, and continue from where it stands. |
| `[SPLATES MERGE]` | Record merge review approval, then land ([references/merge.md](references/merge.md)). |
| `[SPLATES APPROVE]` | Read as feedback on the plan. |
| `[SPLATES CARD CHECK]` | One-shot bounce-back on a card you just posted. When it lists lines that will not draw, fix exactly those and post the whole reply again. Otherwise it coaches a Plan or Question card: attach missing mockups on a visual question, drop a rubber-stamp non-visual question in favor of its `(chosen)` default recorded in `SPLATES.md`, or revise/add a simpler option on an overcomplicated plan, then re-post cleanly. |
| `[SPLATES RUN ALLOWED]` | Run the command your run-command card asked for, then carry on. |
| `[SPLATES RUN DENIED]` | Skip that command; carry on without it or ask what to do instead. |
| `[SPLATES RETRIED]` | Merge again ([references/merge.md](references/merge.md), When a merge fails). |
| `[SPLATES CHECKPOINT]` | Your process is about to stop. Finish a running `splates merge`, start nothing new, note under the current `## Next` step what you were doing and what comes next, run `splates checkpoint` in a task (a `WIP: checkpoint` commit, pushed; squash it before merging), reply with one sentence on where you stand, and end your turn. |
| `[SPLATES RESUME]` | Read `SPLATES.md` again and go on from where the current `## Next` step says you stopped (with no task, from what you were asked). |
| `[SPLATES SIGNAL <name>]` | Handle the fired, timed-out, stopped, or removed signal ([references/signals.md](references/signals.md)). |
| `[SPLATES EVAL CANCELLED <eval>]` | The user cancelled that running eval from its card: it ends with no report; do not rerun it unasked. Carry on without its result, or ask what to do instead. |
| `[SPLATES RECONNECT]` | Check `git status` / `git log` for half-finished work, then continue silently with no interruption report. |

## Reference files

Read each triggered reference in full from its named path. Defer linked
guides and later steps until needed. Read triggered references again in a
new session.

### Common triggers

- **After your first look at a change that needs a plan, or when asked what
  you think:** [references/proposing.md](references/proposing.md).
- **Before asking a question or after the reply:**
  [references/questions.md](references/questions.md) (when to ask, writing
  the card, reading answers).
- **Before a plan or question for a UI change, a visual choice, or a backend
  change across several services, before showing screenshots or
  recordings, or when a reply compares options or explains moving parts:**
  [references/showing.md](references/showing.md).
- **When an answer arrives mid-turn, `claim` lists open questions, or you
  cannot go on without the user:** [references/waiting.md](references/waiting.md).
- **When `splates merge` refuses:** [references/merge.md](references/merge.md).
- **Before a Ready to merge, permission, or Steps card (or whenever asking the
  user to carry out manual actions):**
  [references/reporting.md](references/reporting.md).
- **Before queueing work, creating a lane or board, or changing queue order
  or blockers, before `splates task add`, or on `groomed: no`:**
  [references/queue.md](references/queue.md).

### Situational triggers

- **When a change is user-facing in a project with a `changelog/` folder,
  or when writing or reading changelog entries:**
  [references/changelog.md](references/changelog.md).
- **On `#<project>.<name>`, `[SPLATES SIGNAL ...]`, or
  before waiting on anything or wiring staged follow-ups (a canary or trial
  verdict, another task landing, an unreleased dependency or
  outside prerequisite, an outside fact, a timer):** [references/signals.md](references/signals.md).
- **On releases, deploys, ship-started tasks, failed ship steps, or "is this
  fix out?":** [references/ships.md](references/ships.md).
- **When writing an `eval-report` in a conversation:**
  [references/questions.md](references/questions.md); the `evals` skill writes and runs them.
- **Before reading/editing `splates.config.ts` or explaining options:**
  [references/config.md](references/config.md).
- **On `[SPLATES SETUP <step>]` or setting up splates on a machine:**
  [references/setup.md](references/setup.md).
- **When work needs a value only the user can supply (a token, key, password
  or webhook URL), before writing code that reads it:**
  [references/creds.md](references/creds.md).
- **When using `splates --project`, touching another splates project, or
  moving, backing up or restoring splates state:**
  [references/config.md](references/config.md).
