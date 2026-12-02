# Conversation error states

Settled 2026-12-02 (lane 467): consolidate conversation-level start-queue waits,
start failures, idle stops, in-thread stalls, worker budget pauses, and inline
failure rows into two calm patterns: composer `ThreadBar` cards for
conversation-level status, and one shared borderless inline row for message- and
turn-level failures, leaving the top full-bleed strip strictly for app-wide
offline alerts.

## Start-queue waits and start failures (#5403)

- Move start-queue waiting and start-failure rendering out of the full-bleed top
  banner into the `ThreadBar` slot above the composer, keeping every bar on the
  uniform white `min-h-11 rounded-xl border bg-card` surface.
- **Routine waits** (`starting`, `waits on #N`, `paused`, `worker draining`,
  `no worker up`): tinted leading icon (`info` for routine starting/waits,
  `warning` for paused/draining/no worker up or late waits), single truncated
  status line, and a single trailing CTA (`Start next`, `Open #N`, or
  `Open Queue`).
- **Start failures** (`could not start: ...`): destructive leading icon,
  single-line summary, `Details` / `Hide` chevron toggle, and a compact
  secondary `Retry` button; expanding opens an attached detail tray with the
  full selectable monospace error, guidance line, and `Open Queue >` link.
- **Removed blocker** (`needs you`): destructive leading icon, single-line
  summary (`Blocked by removed #N`), and `Open #N >` navigation CTA.

## Idle-stop notice (#5403)

- Retire `IdleBanner` from the top strip with no replacement bar or caption.
- When a conversation is stopped after 30 minutes idle, set the composer
  placeholder to `"Stopped after 30m idle. Send a message to continue."`, which
  clears naturally as soon as a message is typed.

## In-thread stall, budget pause, and slow pause bars (#5404)

- Surface all three states inside the thread via uniform white `ThreadBar` cards
  above the composer, distinguished by leading icon color and action button (no
  amber surface wash):
  1. **Possibly stuck** (`useQuiet` while running): `warning` icon, duration
     (and in-flight tool/compaction name when wide enough), and a compact
     secondary `Stop turn` button.
  2. **Worker budget pause** (`budgetStop !== null` while stopped): `warning`
     wallet icon, budget reason, and a compact secondary `Resume` button.
  3. **Slow pause** (`pausing` past 3 minutes): muted clock icon and status line
     noting the agent has not checkpointed yet.
- When multiple bars coexist (e.g. a passive background-command wait and
  `Possibly stuck`), stack them with standard `gap-2` with the actionable bar
  closest to the composer.

## Unified inline failure rows (#5405)

- Replace the three mismatched inline layouts (`FailedUI`, `InterruptedUI`,
  `UnsentLine`) with one shared **borderless inline row**:
  - Leading semantic icon (`destructive` for agent stopped, last turn failed,
    and couldn't send; `warning` for connection lost), medium-weight label,
    compact inline action buttons (`Retry`, `Reconnect`, `Edit`), and a quiet
    `Details` / `Hide` chevron toggle.
  - Expanding `Details` reveals a recessed monospace block (`rounded-lg
    bg-muted/75`) with selectable raw error text and a compact `Copy` button,
    making unsent-message errors inspectable and copyable on phones.
  - **Connection lost** shows a spinner and `reconnecting…` while automatic
    reconnection is under way, and switches to the unplug icon with an inline
    `Reconnect` button when manual recovery is needed.
  - Earlier historical failures omit recovery buttons and stay muted with
    `Details` still available.
  - `Stopped by you` stays bare muted text with its square icon.

## Not picked

- Two-line tinted start-error bars above the composer.
- A persistent muted idle-stop caption above the composer.
- Soft amber surface washes on stall and budget-pause composer bars.
- Bordered inline failure strips around message- and turn-level failures.
- Consolidating 4-second composer refusal/dictation notices or changing sidebar
  crash-vs-idle icons (explicitly out of scope for lane 467).
