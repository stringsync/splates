# Agent slot limit

Settled with the user on 2026-12-01 (task #5300, lane 458 "Agent slot limit"),
for #5309 to build.

## Core rules

- **Machine-wide soft limit:** Defaults to **8** active agent slots across all
  projects on this Mac.
- **Temporary boosts (+4 at a time):** Offered strictly 4 slots at a time (e.g.,
  `+4` from 8 to 12, and `+4` again if needed), reverting automatically to the
  base limit once the waiting queue drains, with a one-tap `Revert to <base>`
  action anytime.
- **Slot lifecycle:** Slots stay held while waiting on a user reply (plan,
  question, review) and free on merge/remove, a Done/Blocked card,
  archive/stop/delete, or disconnect (including idle timeout).
- **Soft re-engagement:** Replying to a conversation after it freed its slot
  softly re-acquires a slot even when already at the limit (pushing active to
  `9/8` so queued tasks wait).

## Top bar & Queue boost strip (Variant A)

- **Top bar (desktop & phone):** Quiet `X/8 slots` pill (`X/12 slots · temp`
  while boosted, subtle blue dot when headroom is steady, warm amber when over
  limit). Opens the `This Mac` + `Agent slots` popover on desktop (bottom sheet
  on phone) with CPU/Memory/Temp meters, base limit `− / +` stepper, and `+4`
  temporary boost / `Revert to <base>` button.
- **Queue page:** Slim dismissible boost strip directly below the Queue controls
  bar when headroom is steady and tasks are waiting (`Boost to 12` / `Dismiss`),
  switching to a boosted status strip with `Revert to 8` while active.

![Quick slot controls and boost strip](agent-slots/quick-controls.png)

## Settings → Agents (Variant A)

- Dedicated **This Mac · all projects** section at the top of Settings → Agents,
  visibly separate from the cloud-synced per-project auto-queue section below
  it, showing live usage (`6 / 8 slots active now`) and a single-row card with
  the `− 8 +` stepper (matching the top-bar popover).
- While a temporary `+4` boost is active, an inline blue footer bar inside the
  card shows `Boosted to 12 · reverts when queue drains` with a `Revert to 8`
  button while the base limit stepper remains at `8`.

![Settings Agents slot limit](agent-slots/settings-agents.png)

## Conversation slot event lines (Variant A + clickable chip)

- Uses `SplatesEvent` hairline dividers (`splates-event.tsx` / `event-lines.tsx`):
  - Acquired: `Acquired slot` + quiet bordered slot-count chip (`3/8`)
  - Re-acquired under limit: `Re-acquired slot` + quiet bordered chip (`5/8`)
  - Re-acquired over limit: `Re-acquired slot` + warm amber bordered chip
    (`9/8 · over limit`)
  - Freed: plain muted hairline text with no chip (`Freed slot · merged`,
    `Freed slot · done`, `Freed slot · archived`, `Freed slot · disconnected`,
    `Freed slot · idle`).
- **Click action:** Clicking the slot-count chip (`3/8`, `5/8`,
  `9/8 · over limit`) opens **Settings → Agents** so the user can jump straight
  to the agent slot configuration.

![Conversation slot event lines](agent-slots/event-lines.png)

## Re-engaged indicator (Variant A, thread-only)

- **Thread header only:** Compact status pill (`STATUS_PILL`) beside the thread
  title on desktop and beside the project subtitle on 390px phone:
  - Under limit: cool blue `↺ Re-engaged`
  - Over limit: warm amber `↺ Re-engaged · 9/8`
- **Conversation list unchanged:** Do **not** add a re-engaged chip, badge, or
  extra status text in the desktop conversation sidebar or phone inbox list.

![Re-engaged thread header pill](agent-slots/reengaged-thread.png)

## Rejected along the way

- Putting the machine-wide slot limit inside the per-project limits card or at
  the bottom of Settings → Agents (kept scope separation clear at the top).
- Plain-text-only or heavy tinted-capsule event lines (kept native bordered chip
  contrast for acquires and plain text for releases).
- Showing re-engaged badges/chips in the conversation sidebar or phone inbox, or
  adding a full-width banner inside the thread.
