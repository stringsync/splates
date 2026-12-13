# Workflows

Workflows are durable, ordered checklists with runtime state, automatic versioning, notes, loops, detours, and human or external handoffs.

## Law → Process → Craft

Keep repository instructions in the right tier:

- **`AGENTS.md` (Law):** Always-loaded repo invariants. Never tutorials or step-by-step checklists.
- **`.agents/workflows/` (Process):** Ordered repeatable checklists with runtime state, versions, notes, loops, detours, and handoffs.
- **`.agents/skills/` (Craft):** Stateless domain expertise, APIs, rules, and tool usage.

**One-way dependency:** Workflows may invoke skills inside a step; skills never track workflow state or hardcode workflow pipelines.

## Authoring `.agents/workflows/<name>/`

Create a directory under `.agents/workflows/<name>/` where `<name>` is a single-segment slug (`[a-z0-9][a-z0-9._-]*`).

```text
.agents/workflows/release-check/
  WORKFLOW.md
  steps/
    01-verify.md
    02-review.md
```

`WORKFLOW.md` holds YAML frontmatter and an ordered numbered step list:

```markdown
---
name: release-check
description: Verify a release candidate and collect sign-off.
group: splates
paths:
  - splates/**
---

1. [Verify build and tests](steps/01-verify.md)
2. [Review render output](steps/02-review.md) (loop)
3. Publish release (user)
4. Wait for rollout signal (external)
```

- **Frontmatter:** `name`, `description`, and optional `group` (or `project`) and `paths` globs.
- **Step markers:** Append `(loop)` for repeatable rounds, `(user)` for a human action, or `(external)` for an outside wait.
- **Step bodies:** Link relative `steps/*.md` files from numbered items (or keep short steps inline).
- **Auto-versioning:** Editing a checked-in workflow automatically records a new numbered version (`v1`, `v2`, ...) on the next read or start. Inspect history with `splates workflow show <name> --version <n> --diff <m>`.

## One-off discovery and promotion

Ad-hoc runs (`v0` one-offs) let you track multi-step work without checking in a template first.

1. **Check prior work first:** Before starting a new one-off, run `splates workflow search <query>` or `splates workflow list --one-offs` to see prior runs, linked tasks, and conversations.
2. **Clone or start fresh:** Reuse a prior run with `splates workflow start --from-run <run-id>` (optionally overriding `--title`, `--description`, or `--step`), or start a new one-off with repeated `--step` flags (`--step "Draft outline" --step "Review (loop)"`).
3. **Promote repeated one-offs:** When a one-off proves repeatable, propose promoting it into a checked-in template with `splates workflow promote <run-id> <name>` (supporting `--description`, `--group`, `--paths`, `--summary`, and `--overwrite`).

## Running a workflow

### Fresh-read rule

You may open `steps/*.md` files on disk whenever you want to peek ahead, and you must always rely on the fresh active-step Markdown printed by `splates workflow start`, `splates workflow current`, and `splates workflow next` right before executing each step.

### Single-owner semantics

Every live run has a single owner lease (defaulting to `conversation:$SPLATES_CONVERSATION`, `task:<slug>`, or `cli:local`; override with `--owner`).

- **Pause to hand off or wait:** Run `splates workflow pause [run] --reason "..."` (or `splates workflow next --pause --pause-reason "..."`) to release the lease cleanly.
- **Explicit transfer:** Pass `--takeover` to `next`, `pause`, or `detour` only when intentionally transferring an active lease from another owner.
- **Child tasks:** Link child tasks to a step with `splates workflow link-task <run> <task> [--step <step>] [--label <label>]`. Child tasks never take the run lease or mutate workflow progress.

### Loops and external steps

- **Loop rounds:** On an active `(loop)` step, `splates workflow next --note "..."` records the round and starts another round; `splates workflow next --done --note "..."` advances out of the loop.
- **External / user steps:** `splates workflow next --external-done` marks an active `(external)` or `(user)` step done without holding the agent lease.

## Detours and version notes

- **Copy-by-value detours:** Use `splates workflow detour <target>` for creative review loops or side-quests referenced in prose, never hardcoding template foreign keys inside a workflow. Pass a checked-in template name, or an inline label with `--step` (repeatable) or `--body`. Finishing the detour returns its settled outcome to the parent step.
- **Version notes:** Record concise lessons when they emerge with `splates workflow note <workflow> "<text>" [--version <n>] [--run <run-id>]`. Omit `--version` for a workflow-level note.

## CLI reference

All commands support `--json`. Run `splates workflow <command> --help` for full options.

| Command | Purpose | Key flags |
| --- | --- | --- |
| `list` | List templates, runs, or one-offs | `--runs`, `--one-offs`, `--live`, `--workflow`, `--group`, `--cursor`, `--limit` |
| `search <query>` | Search runs and one-offs | `--one-offs`, `--live`, `--workflow`, `--cursor`, `--limit` |
| `show <target>` | Show a template or run | `--version`, `--diff`, `--cursor`, `--limit` |
| `start [workflow]` | Start a template, one-off, or clone | `--from-run`, `--title`, `--description`, `--group`, `--step`, `--summary`, `--task`, `--lane` |
| `current [run]` | Print outline and fresh active step | `--conversation`, `--task`, `--lane` |
| `next [run]` | Advance step, loop round, or detour | `--note`, `--done`, `--pause`, `--pause-reason`, `--external-done`, `--takeover` |
| `pause [run]` | Pause run and release lease | `--reason`, `--takeover` |
| `detour <target>` | Snapshot a template or inline detour | `--run`, `--step`, `--body`, `--takeover` |
| `note <workflow> <text>` | Record a workflow or version note | `--version`, `--author`, `--run` |
| `link-task <run> <task>` | Link a child task to a step | `--step`, `--label` |
| `promote <run> <name>` | Promote a run to `.agents/workflows/` | `--description`, `--group`, `--paths`, `--summary`, `--overwrite` |
