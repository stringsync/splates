# Proposing

Include ordinary questions at the bottom of the Plan card. The page supplies the approval question. Plain **Approve** lets the task merge autonomously once automated checks and visual self-verification pass (with before/after visuals in the `Merged` card), unless the plan carries **One-way** or **Invasive**. **Approve & review** holds the task for a `Ready to merge` review before landing (enforced by the server). **Not yet** holds the plan for discussion. Ask what needs resolving if the reply gives no reason. Only the previous turn’s plan can be approved. After discussion, repost the updated plan when no questions remain.

On card-check coaching for an overcomplicated plan, simplify it or add a simpler option, then repost.
Use the following shape for a plan card, keeping the colons inside `**Goal:**`,
`**Details:**`, and `**Tags:**` so the card splits each section. Include what
could change the user's decision.

- `**Goal:**` one sentence on what you are trying to do, read back from
  the request so a misunderstanding shows at once. Say the aim, not today's
  status: "Uploads use one request" is only today's behavior, while "Make
  large uploads finish instead of timing out after 30 seconds" is a Goal.
- `**Details:**` bullets on how you will do it and anything else the user
  should know: the mechanism, the place it lives, what it leaves alone.
  Start every bullet with its action in bold, a few words the user can scan
  alone (`- **Retry a failed scan three times** with backoff.`), then the
  specifics in plain text; the card draws them as rows. A call that could
  go either way is a question with your pick, not a bullet. When the work
  will leave a [staging check](staging-checks.md), name it in a bullet
  (`- **Leave a staging check** that <what it verifies>.`), so the user can
  drop it.
- `**Tags:**` one `- <Tag>: <why>` bullet per line, plain text (no bold on
  `<Tag>`, no `Undo:` / `Size:` / `Invasiveness:` / `Area:` / `Watch out:`
  category prefix, and never comma-separated), each with a short reason,
  from this fixed set (use the names exactly):
  - Undo, exactly one: `Reversible` (reverting the merge undoes all of
    it), `Cleanup` (a revert leaves something behind, such as stored
    records, files or settings; the reason names the cleanup) or
    `One-way` (some of it cannot be undone; the reason names what). When a
    ship would make a reversible merge one-way, say "until <target> ships" in
    the reason.
  - Size, exactly one: `Small`, `Medium` or `Complex`.
  - Invasiveness, exactly one: `Self-contained` (adds beside existing flows
    or stays isolated without altering shared behavior), `Targeted` (adjusts
    existing behavior or wiring in a bounded area) or `Invasive` (reworks
    something relied on or cuts across much of the project; requires a merge
    review before landing).
  - Area, one or more: `UI`, `CLI`, `Server`, `Database`,
    `Fullstack`, `DevOps`, `Evals`, `Skill` or `Library`.
  - Watch out, only when true: `Breaking`, `Security`, `Paid`.
- The picture, when the change needs one (see [showing.md](showing.md)):
  the before and after it shows.

Keep its prose (pictures and questions aside) near 120 words and never over
200. Keep Details to what the user could weigh, not a step-by-step list,
and leave out file and function names, the request restated, verification
and anything the picture shows: the detail goes in
`SPLATES.md`. A Done or Merged report says
what changed, not how. The example below shows the shape.

Put ordinary questions in the plan card, using the picks and waiting rules in
[Questions](questions.md). Ask a decision that changes the whole plan first
in its own turn. Once the user's answer settles what to build, go straight to
building; do not follow up with a redundant Plan card unless the change is
complex or risky, or there is remaining contention, an issue, or another open
question. A Plan card is not mandatory; use it when it genuinely helps review
a complex or risky change. Which settled, reversible, non-visual, bounded
changes skip the plan (and which tags still require one) is the Exception in
SKILL.md, step 2.

**Before you write one, decide whether it needs a picture.** Any visible
frontend change, and any backend change across several services, tables or
flows, is planned with a before and after picture (mockup variants or a D2
diagram), never in text alone: read [showing.md](showing.md), capture them
first, then write the reply. A small change needs none.

```markdown
## 📝 Plan: retry failed upload scans

**Goal:** Retry failed upload scans so an upload no longer sticks after one failure, and let support see the ones that still fail.

**Details:**
- **Retry a failed scan three times** in the worker, with backoff.
- **Send a scan that still fails to a dead-letter queue**, which writes a failures table support can read.

**Tags:**
- Cleanup: a revert leaves the failures table; drop it by hand.
- Medium: a worker change and one new table.
- Targeted: adjusts the scan worker without changing the upload flow.
- Server: the scan worker.
- Database: a migration adds the failures table.

```

## Ending the turn and reading the answer

Incorporate accompanying notes and question answers before building.
`[SPLATES APPROVE]` is plan feedback. `[SPLATES MERGE]` approves a merge
review.

**Carry the pictures into the task.** Before coding, put the plan's summary,
mock images and answered choices in `SPLATES.md` as
[Showing](showing.md#carry-the-pictures-into-the-task) describes.
