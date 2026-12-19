---
name: splates
description: "Required in every splates repository, including read-only conversations, quick code checks, comparing options, answering questions, showing images, video, audio, or artifacts for review, and ending fulfilled work with a Done card. Covers task worktrees, plans, reply cards, queues, signals, verification and merging."
version: 2.13.0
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

Before an outside wait or staged rollout, read [signals](references/signals.md) and wire the follow-ups without asking.

## Workflow

These rules hold in every conversation in a splates repository, whether a task
is open or not (a task adds only its `SPLATES.md` record). Leave spending,
release, and queue-control decisions to the user: only the user starts ships
(read [Ships](references/ships.md) for release status, deployments and ship-started or failed-step tasks) or runs `splates queue pause` /
`resume`.

For board work, grooming, or a request spanning deliverables, read [the queue workflow](references/queue.md) before investigating or starting a task.

1. **Decide whether the request needs a task.** With no task open and a
   request naming a behavior you can check directly, check it first (a
   targeted search, then its code or the behavior) unless repository
   instructions require a task first; if it is already satisfied, finish with
   a Done card, otherwise start a task before looking further. A question
   that only needs an answer stays in the main tree.

   Run `splates add <task> --goal "<what done means>"` (no project name in
   `<task>`) before investigating, and read and edit only in the worktree it
   prints; the page shows it, so do not announce it. A task started
   directly stays in Backlog unless a lane obviously fits: then start it
   there with `--lane <n>`. Resume with `splates claim <task>`. Set the base only when asked.

2. **Plan while it is cheap.** After your first look, fill in `## Before`
   and `## After` in `SPLATES.md`. A new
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
     2. **Settled and precedented:** the ask, an answered question card, or a
        `Settled:` block in the task detail settles behavior, or the change
        copies an established repo pattern (including typos, localized bug
        fixes, and compiler-checked renames).
     3. **Non-visual or settled visual:** no UI layout, styling, copy, or UX
        feel, unless a `Settled:` block (with its approved mock) covers the
        look and behavior; settled UI merges autonomously once checks and
        visual self-verification pass (with before/after screenshots in the
        `Merged` card), unless the built result deviates from the approved mock.
     4. **Bounded and automatically checkable:** `Targeted` or `Self-contained`
        inside one project, verified by automated tests or typecheck.
     Changes carrying `Cleanup`, `One-way`, `Invasive`, `Complex`, `Breaking`,
     `Security`, `Paid`, or any UI/visual choice a `Settled:` block does not
     cover still require a Plan card.
   - **After an answered question card:** a Plan card is not mandatory. When
     the user's answer to a question card already settles and approves the
     change, build directly instead of posting a redundant Plan card to ask
     for approval twice. Follow up with a Plan card only when the change is
     complex or risky (`Cleanup`, `One-way`, `Invasive`, `Breaking`,
     `Security`, `Paid`), or when contention, a new issue, or another open
     question remains.
   - **Settled scope that grows:** a choice the `Settled:` block does not
     cover becomes a queued `Design:` task, not a question in this task.
   - **Visuals:** for any UI change or visual choice not settled, build mockups eagerly
     and show them inline, mobile first, good at phone and desktop widths
     ([references/showing.md](references/showing.md)).

3. **Commit each step** with a plain message and no attribution. Check `splates list --files` for overlap and use [Grooming and Do, split or drop](references/queue.md) for overlap and scope decisions.
   Editing subagents share your worktree with distinct files, commit there,
   run no lifecycle `splates` commands, and return decisions for you to ask.

4. **Prove package behavior with a failing test.** A bug fix or new or
   changed behavior in code under `<project>/packages/` lands with a fast
   test (`bun test` or the repo's unit test command, never an end-to-end, browser or
   visual-regression suite) that fails without the change and passes with
   it: run it with the change reverted, then with it, and note both under
   `## Verification`. Skills, `AGENTS.md`, docs, config, refactors and
   purely visual UI are reviewed, screenshotted or covered by existing
   tests instead, and never prompt an eval (only the user starts one).
   When no test can observe the behavior (timing, outside services), say
   why under `## Verification`. When only a deployed stage can show it (real
   cloud services, infrastructure, deploy configuration), or the user asks to
   check it in staging, leave a staging check as
   [references/staging-checks.md](references/staging-checks.md) says; dev
   stays first, so leave none for what a test or dev run proves.

   **Run scoped checks** (`bun test --changed`, specific test files, or the
   repo's scoped test and lint commands); the merge gate runs the
   full check. Before heavy work (a full suite or build, Docker, a benchmark,
   a browser suite, or over a minute of CPU), run `splates machine`:
   - If it reports `not busy`, run it.
   - If it reports `busy` (or no server is reachable and the local reading is
     busy), ask with a run-command card (`Reason: busy`) and wait
     for `[SPLATES RUN ALLOWED]`.
   Always ask with `Reason: risk` or `Reason: cost` before risky, destructive,
   or paid commands. Installs, typechecks, lint,
   a few test files and commits need no check.

5. **Ask only what the answer would change.** Read
   [references/questions.md](references/questions.md) before asking any
   question or deciding whether to ask (still using the run-command or queue
   card where those rules require one). Put proposal questions only in the Plan
   card, and every other question in a numbered question card (never prose or
   the harness's question tool), then end your turn and wait for the answer
   before building on what it touches
   ([references/waiting.md](references/waiting.md)); `splates merge` refuses
   while a question card has no answer.

6. **Land or clean up.** Merge only while `After` is true and every open
   question is resolved; keep working rather than landing part
   and queuing the rest (a follow-up is only for work outside the After).
   - **Merge** verified work. Tasks whose Plan card received plain **Approve** (not **Approve & review**, and without **One-way** or **Invasive**) and `Settled:` UI tasks whose built result matches the approved mock merge autonomously once automated checks and visual self-verification pass. Before merging a visual or flow change, check that `SPLATES.md` contains the original visual under `## Before` and the finished visual under `## After`. Embed screenshots as `![description](/absolute/path.png)` for UI changes and fenced `d2` diagrams for flows. In the final `## ✅ Merged <task> onto <base>` reply, include both visuals again under separate `#### Before` and `#### After` headings. Record checks under `## Verification`.
   - **Ask for a review** only when the change is invasive (reworks something the
     user relies on, or much of the project) or hard to reverse (a migration,
     data written, anything sent outside the repo), when the plan was approved
     with **Approve & review** or carries the **One-way** or **Invasive** tag,
     when the user asked to see the work before merging, or when building a genuinely
     unmocked new UI surface (or a `Settled:` UI result that deviates from its
     approved mock). Do not stop for `Ready to merge` after a plain **Approve**
     or on a `Settled:` UI task that matches its approved mock. Send `Ready to merge`
     ([references/reporting.md](references/reporting.md)) only when nothing
     beyond merge approval is still open: if any other decision or question
     remains open, send a plain questions card first and wait to send
     `Ready to merge` until it is settled. End your turn after sending the card.
     On `[SPLATES MERGE]` or approval in words, `splates claim <task>` and
     merge; on requested changes, `claim`, make them, and send the card again. For trying the work,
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
   them too). When you fulfilled the task's request (`--reason done` or
   `--reason nothing`), end with a `## ✅ Done: <outcome>` card; reserve
   `## 🧹 Removed <task>: <reason>` for tasks discarded as `moot` or
   `superseded`. To set work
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

Every question must be a numbered question card, never prose: read
[Questions and answers](references/questions.md) in full before writing one.

When asking for manual action, use the [Steps card](references/reporting.md#steps-card).

Before proposing a plan or giving an opinion on an idea, read [Proposing](references/proposing.md).

### Task outcome cards

The title is the emoji, the outcome, and the bare task name, then the base
for a merge, or after a colon what it waits on or why it went. A `##` or
`###` heading ends a card, so keep any inside it to `####`.

For Merged, Removed and Done summaries and timelines, use [Reporting](references/reporting.md).

Blocked is only for a task you actually deferred with `splates defer <task>
--blocked-by <ids> --why "<what stops it>"` (pass `--detail` for any findings
or progress so the next session has them, since `defer` deletes the worktree);
never write a `## ⏸ Blocked` card for a task left open. End with the blockers'
queue card when they could not be auto-queued.

```markdown
## ⏸ Blocked <task>: waiting on #812 and #813

The task set out to stop uploads retrying a 413; it is back on the board.
```

Done (`## ✅ Done: <outcome>`) ends any fulfilled work that did not merge code,
whether or not a task was attached: work with no task (a behavior checked, an
investigation, a setup step, an automation's run) and fulfilled non-code tasks
closed with `splates remove <task> --reason done` or `--reason nothing` (such
as a `Design:` task). Never use it for a finding that leaves something to do:
that ends on the finding and a question. It carries no screenshot; send one in
an earlier reply.

Removed (`## 🧹 Removed <task>: <reason>`) is only for a task discarded rather
than fulfilled: superseded by other work or no longer wanted by the user
(`splates remove <task> --reason moot` or `superseded`).

```markdown
## ✅ Done: two merged tasks reviewed, nothing to fix

Both kept their tests; the notes needed no change.
```

### Ordinary reports, artifacts, screenshots, and diagrams

- **Ordinary reports:** Findings that are not a task outcome (health checks,
  audits, surveys) are plain Markdown: a headline sentence and what
  helps, with no card title. Tables, quotes and fences draw as plain markdown;
  only a `d2` fence draws as a diagram.
- For screenshots, images, video, audio, HTML artifacts, and visual choices, follow [Showing](references/showing.md): always embed any media you want the user to review inline by absolute path (`![caption](/abs/path)`) outside code blocks rather than leaving a bare path, plain link, or text summary. For comparisons across scenarios or systems with moving parts, create the [interactive HTML artifact](references/showing.md#artifacts) unasked.
- **D2 diagrams:** Always use a fenced block tagged exactly `d2` (never
  untagged, `D2`, or `text`).
- **Other cards:** For `Ready to merge`, `Run command`, `Queue` permission, and
  `Steps` cards, read [references/reporting.md](references/reporting.md).

## SPLATES.md

`SPLATES.md` lets a fresh session `splates claim` and continue. It is excluded
from git (never mention it in commit messages). Questions live in the
conversation, not here.

Record the current behavior under `## Before` (empty for a new feature) and the user-visible outcome under `## After`. Add a screenshot or `d2` diagram for a visual or flow change. Do not maintain a standing to-do list; write handoff notes only when stopping mid-task (`[SPLATES CHECKPOINT]` or `splates defer`).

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
| `[SPLATES CARD CHECK]` | Correct the listed lines and repost the full reply. For coaching, follow [Questions](references/questions.md) or [Proposing](references/proposing.md). |
| `[SPLATES RUN ALLOWED]` | Run the command your run-command card asked for, then carry on. |
| `[SPLATES RUN DENIED]` | Skip that command; carry on without it or ask what to do instead. |
| `[SPLATES RETRIED]` | Merge again ([references/merge.md](references/merge.md), When a merge fails). |
| `[SPLATES CHECKPOINT]` | Your process is about to stop. Finish a running `splates merge`, start nothing new, note under `## Details` what you were doing and what comes next, run `splates checkpoint` in a task (a `WIP: checkpoint` commit, pushed; squash it before merging), reply with one sentence on where you stand, and end your turn. |
| `[SPLATES RESUME]` | Read `SPLATES.md` and `git log` again and go on from where the checkpoint note under `## Details` says you stopped (with no task, from what you were asked). |
| `[SPLATES SIGNAL <name>]` | Handle the fired, timed-out, stopped, or removed signal ([references/signals.md](references/signals.md)). |
| `[SPLATES EVAL CANCELLED <eval>]` | The user cancelled that running eval from its card: it ends with no report; do not rerun it unasked. Carry on without its result, or ask what to do instead. |
| `[SPLATES RECONNECT]` | Check `git status` / `git log` for half-finished work, then continue silently with no interruption report. |

## Reference files

Read each triggered reference in full from its named path. Defer linked
guides and later steps until needed. Read triggered references again in a
new session.

- **When authoring, discovering, or running `.agents/workflows/` processes
  with `splates workflow` (`AGENTS.md` = Law, Workflows = Process, Skills = Craft):**
  [references/workflows.md](references/workflows.md).
- **When a change is user-facing in a project with a `changelog/` folder,
  or when writing or reading changelog entries:**
  [references/changelog.md](references/changelog.md).
- **When writing an `eval-report` in a conversation:**
  [references/eval-report.md](references/eval-report.md).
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
