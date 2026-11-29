# Adaptive host resource governor

Settled 2026-11-28 with the user (#4777). Every task in lane 412 builds from this
document. It covers architecture, safety flags and rollback, the control
laws, workload policies, exclusive benchmarks, bottleneck attribution, the
rollout health watch, the macOS audit, the UI, and acceptance criteria.

## Why

Agents, merge checks, rigs and benchmarks share one Mac with no coordination.
Today:

- the Scheduler places agents with no caps;
- the queue holds starts per project with a coarse rule;
- merge checks size their workers from a decaying load average;
- benchmarks run while everything else does;
- agents are asked to read `splates machine` and post a `Reason: busy` card
  before heavy work, which nothing enforces.

The governor replaces those guesses with one feedback loop. It watches what
the machine is actually doing, protects the server, the page and merge
checks, paces starts, and gives benchmarks a clean machine. It does all of
this behind switches that default to doing nothing.

## Principles

- **Productive throughput, not utilization.** The scored outcome is
  validated merges per hour, with protected latency as a guardrail. A busy
  CPU is not a goal.
- **85% is a sustained target, not a ceiling.** Priority is not a CPU quota.
  The machine may briefly run at 100%. The governor acts only on smoothed,
  sustained readings, and it keeps 15% for the page, the server and merges.
- **Observed consumption only.** There is no command classification, no
  expected-cost prediction, no rule list of heavy commands and no history
  database of commands. A workload's class comes from whoever starts it,
  never from what its command line looks like.
- **Deprioritizing does not free memory.** Background QoS and suspension cut
  CPU, not memory. Memory is governed by admission and draining. It is
  reclaimed only by ending something.
- **Exclusive is per operation.** A benchmark holds the machine for its own
  run and releases it when the run ends. It never holds it for a session.
- **The coordinator, the page and merge checks are always protected.**
- **Fail open.** If anything about the governor itself goes wrong, it
  restores every priority, releases every hold and falls back to observing.

## Before

```d2
direction: right
conv: "Conversation.place()"
sched: "Scheduler (no caps)"
queue: "Queue runner" {
  cap: "QueueCapacity per project\nhold at cpu or mem >= 90%\nor load > 1.5 x cores"
}
gate: "MergeGate" {
  cores: "gateCores from 1-min loadavg"
  lock: "TicketedLock per project"
}
m1: "Machine (server)"
m2: "Machine (each project)"
m3: "Machine (splates machine CLI)"
host: "WorkerProcessHost\nraw pids, no priority"
agent: "Agent reads splates machine\nasks Reason: busy"
bench: "vexml perf\n(no isolation)"
conv -> sched -> host
queue.cap -> m2
gate.cores -> "os.loadavg()"
m1 -> "/api/machine -> Busy pill"
agent -> m3
```

Three separate `Machine` instances each sample on their own. Only queued
board tasks are held. The busy check is a manual ask. Process tracking keeps
raw PIDs with no identity check and no priority control.

## After

```d2
direction: right
telemetry: "HostTelemetry (one per server, 1 Hz)" {
  probe: "HostProbe: cpu ticks, vm stats,\npressure level, swap, thermal"
  ledger: "ProcessLedger: (pid, start time) identity,\nroots, classes, per-QoS CPU, footprint"
}
gov: "Governor engine" {
  mode: "mode: off | observe | simulate | active"
  flags: "flags: admission, cpuPriority,\nmemoryControl, exclusiveBenchmarks,\nskipBusyApprovals"
  cpu: "CPU control law"
  mem: "Memory state machine"
  lease: "Exclusive lease"
  breaker: "Circuit breaker"
}
act: "Actuators" {
  admit: "AdmissionGate\n(Scheduler.take, queue runner)"
  prio: "PriorityActuator\ntaskpolicy -b / -B, journaled"
  drain: "Drainer (safe boundaries)"
}
watch: "Health watch" {
  trials: "Alternating trial windows"
  score: "Scorecard and watchdogs"
  signals: "governor.* signals"
}
triage: "Triage agent"
ui: "Resources page, header, inline badges"
telemetry -> gov: "readings"
gov -> act: "decisions (active + flag)"
gov -> "decision log": "every decision, simulated or real"
watch -> gov.flags: "switchback + lockout"
gov.breaker -> act.prio: "restoreAll()"
watch.signals -> triage: "automation"
triage -> "Lane tasks": "queues fix or retune"
triage -> gov.flags: "unlock + re-enable (inconclusive)"
telemetry -> ui
gov -> ui
watch -> ui
```

The server owns one telemetry sampler and one governor for the whole host,
shared by every project. The three `Machine` instances become views over
`HostTelemetry`, so `splates machine`, `/api/machine` and the queue all read
the same numbers. All new code lives in `packages/server/governor/` behind
thin adapters at four hooks:

- the admission point (`Conversation.place()` into `Scheduler.take`, and the
  queue runner's `overloaded` check);
- process spawn (to register a workload's root and class);
- the merge gate (to mark its tree Protected while it holds the lock);
- `splates machine` (to report governor state).

## Modes and flags

| Mode | What it does | Overhead |
| --- | --- | --- |
| `off` | Exactly today's behavior. No sampling beyond today's `Machine`, no hooks consulted, `restoreAll()` run on entry. | none |
| `observe` (default) | Samples, attributes bottlenecks, keeps the scorecard. Never acts. | <1% of one core |
| `simulate` | Runs the full control loop and logs each decision it would make, with its reason. Never acts. | same |
| `active` | Acts only through flags that are on. A flag that is off behaves as legacy. | same |

The five flags are independent and all default off:

| Flag | When on in `active` | When off |
| --- | --- | --- |
| `admission` | Paces every agent start (hand-started, queued, automation) to the CPU law and memory state. | Today's per-project queue hold only. |
| `cpuPriority` | Moves Background, then the largest Normal trees, to background QoS while over target, in rotation. | No priority changes. |
| `memoryControl` | Cuts admission off and drains under memory pressure, with emergency reclamation. | No memory action. |
| `exclusiveBenchmarks` | Grants exclusive leases to benchmark operations. | Benchmarks run as Normal. |
| `skipBusyApprovals` | `splates machine` reports "governed", and the skill tells agents to run heavy commands without a `Reason: busy` card. Risk and cost cards are unchanged. | Today's busy ask. |

Precedence, highest first: health-watch lockout, then manual override, then
flag, then mode. A locked flag stays off until the user unlocks it. Settings
live in machine storage as `governor.json` (mode, flags, target, lockouts,
overrides with expiry), served at `/api/governor`. A change applies on the
next tick with no restart.

### Circuit breaker (fail open)

The breaker trips on any of the following:

- an exception escaping a governor tick;
- 3 consecutive missed ticks, or the server's loop lag p99 over 1 s for 30 s;
- the governor's own sampling going over 2% of one core for 60 s;
- starvation: an admissible start held over 20 min while smoothed CPU is
  under 70%, or any tree in background QoS over 15 min continuously;
- a restore that fails verification (a process still accruing background
  QoS time 2 s after `-B`);
- a regression watchdog firing (see Health watch).

On a trip, within one tick (1 s), the breaker:

1. sets mode to `observe`;
2. runs `restoreAll()`;
3. releases every admission hold, so the starts go through as legacy;
4. releases any exclusive lease, marking that run `inconclusive`;
5. records the event;
6. raises `governor.tripped`;
7. turns the header pill red.

Leaving `observe` again is the user's call. A flag tied to 3 trips in 24 h is
locked (see Health watch).

In `simulate` (which never acts), a `loop-lag` trip records the event and
raises `governor.tripped` without dropping the mode to `observe`, clearing
shadow state, or turning the header pill red, so heavy host load does not end
the dry run it is meant to shadow. `active` keeps the fail-open fallback to
`observe`, and the breaker's other triggers (exception, missed ticks, own cost)
still demote `simulate`.

Settled for Checkpoint B (#4790), 2026-11-29, superseding "`active` keeps the
fail-open fallback" on loop lag: in `active`, loop lag no longer trips the
breaker. This host's loop lag runs over 1 s several times a day under the
legacy paradigm, so the trip ended every trial within minutes (at 02:42 a cost
trip, read from tick wall time inflated by that lag, did the same). The
trials judge lag instead, through the health watch's rule against the legacy
arm. While the loop lags (rolling p99 over 1 s) in a deciding mode, the cost
check waits, since a late loop stretches every tick without the governor
doing more work, and missed ticks need 30 in a row (30 s with no tick)
rather than 3. Out of lag, all three triggers are as before. Keeping the
absolute trip and raising its limit was the alternative.

Settled 2026-11-29 (#4957), after a cost trip at 13:30 read 6% from three
lowers and two restores in its minute: the governor's own cost is the CPU
time of the server's thread (`process.threadCpuUsage()`, user plus system)
over each tick and over each telemetry sample, not their wall time. Awaiting
`taskpolicy` spawns or waiting for a core on a busy host uses none of it, and
the process's other threads (GC, workers) are left out. A tick that trips is
not billed: its `restoreAll()` is the breaker's work, and billing it would
start the window after the trip already high. The CPU of other server work
interleaved while a tick awaits is still counted, which only overstates.

`restoreAll()` walks the ledger's journal of every PID the governor ever
deprioritized (with its start time) and every same-user descendant of each,
and runs `taskpolicy -B -p` on each whose identity still matches. It then
verifies through per-QoS CPU accounting. The journal is in machine storage,
so a restarted server replays it on boot before anything else. That covers
both a crash and the user switching mode to `off` mid-run.

## macOS platform audit (this host, 2026-11-28)

The host is an Apple M4 Max (12 performance and 4 efficiency cores, 64 GB)
on macOS 26.6.2. The audit ran as the user with no root. The script is
`resource-governor/audit.ts`.

| Capability | Finding |
| --- | --- |
| `taskpolicy -b -p <pid>` | Works on own-user processes without root. It confines the process to efficiency cores: performance-core user time went from 2730 of 2768 ms to 1.5 of 1655 ms over a 2.9 s burn. CPU received fell 40% while the host was 59–81% busy. On a quieter host a rerun received the same CPU (2862 against 2849 ms), all on efficiency cores. Background QoS takes the performance cores away; it is not a quota. |
| `taskpolicy -B -p <pid>` | Restores at once. A process backgrounded for 1 s and then restored accrued 500 ms background and the rest at default. |
| Inheritance | Children spawned **after** `-b` inherit background. Children that already existed are **not** affected. Apply and restore must both walk the tree, and new children of a backgrounded root must be checked each tick. |
| `taskpolicy -t/-l -p` | Accepted. They change the I/O and timer-latency tiers only, with no CPU effect. Kept as an optional I/O lever. |
| `renice 20` | Accepted, with no measurable effect while idle cores exist. Not used as the CPU lever on macOS. |
| Other users' processes | `EPERM` (tried on launchd). The governor acts only on processes owned by the server's uid. |
| `proc_pid_rusage` (v6, via `bun:ffi`) | Gives user and system time, phys footprint, per-QoS CPU time (proof a policy applied), performance-core time, and runnable time. Other users' PIDs return -1. Times are mach ticks, ×125/3 for ns on Apple Silicon. |
| `proc_pidinfo(PROC_PIDTBSDINFO)` | Start time to the microsecond, plus ppid, uid and nice. Process identity is `(pid, start sec, start usec)`. `ps -o lstart` agrees to the second. |
| `host_statistics64` | `HOST_CPU_LOAD_INFO` tick deltas give host CPU. `HOST_VM_INFO64` gives free, active, inactive, wired, speculative, purgeable and compressor pages. |
| `kern.memorystatus_vm_pressure_level` | Readable without root: 1 normal, 2 warn, 4 critical. Was 1. |
| `vm.swapusage`, `vm_stat` | Readable. Swapouts and compressions are cumulative counters, so the governor uses their rates. |
| Thermal | `pmset -g therm` reports recorded thermal and performance warnings. `powermetrics` needs root and is not used. |
| Sampling cost | `proc_pid_rusage` plus `proc_pidinfo` over all 421 own-user PIDs took **1.6 ms**. One `ps -axo` took 13 ms. The ledger samples through FFI at 1 Hz, and `ps` stays the fallback. |
| Memory caps | None exist without root on macOS (no cgroups). Memory is controlled by admission and draining only. |

### Platform-neutral interfaces

```ts
interface HostProbe { cpu(): Ticks; memory(): MemoryReading; pressure(): Pressure; thermal(): Thermal }
interface ProcessProbe { list(uid): Pid[]; identity(pid): Identity | null; usage(pid): Usage | null }
interface PriorityActuator { lower(id: Identity): Result; restore(id: Identity): Result; verify(id: Identity): boolean }
```

- **macOS** (this design): `host_statistics64`, sysctl, `proc_pid_rusage`,
  `proc_pidinfo` and `taskpolicy`.
- **Linux** (later): `/proc/stat` and `/proc/pressure/{cpu,memory}` (PSI);
  `/proc/<pid>/stat` for identity (starttime). On cgroups v2,
  `cpu.weight=1` for Background and `memory.high` for drain; otherwise
  `renice 19` plus `ionice -c3`.
- **Remote workers** (if they return): each worker host runs its own probe
  and actuator and reports readings to the coordinator, which governs each
  host separately. Nothing in the control law assumes one host.

## CPU control law

**Signal.** Host busy share `u` comes from tick deltas every second, smoothed
by an EWMA with τ = 10 s. A 60 s window decides "sustained". Load average is
not used.

| Band | Enter | Leave | What admission does | What priority does |
| --- | --- | --- | --- | --- |
| Green | Start, or leaving Near | n/a | Starts at once. One start per 10 s. | Restores everything in rotation order. |
| Near | `u` ≥ 75% for 30 s, or leaving Over | `u` ≤ 70% for 60 s | Paces one start per 30 s. Each start's draw is measured before the next. | Nothing new. |
| Over | `u` ≥ 85% for 30 s | `u` ≤ 78% for 60 s | Holds new Normal starts. | Moves Background trees to background QoS. |
| Hot | `u` ≥ 95% for 20 s | `u` ≤ 88% for 30 s | Holds as in Over. | Also moves the largest non-protected Normal tree by 30 s CPU, one per cooldown. |

- **Near hysteresis.** Near's lines sit 10 and 15 points under the target
  and move with it. The 5-point gap and the dwell times keep a host that
  swings between 69% and 77% in one band: checkpoint A saw 11 Green/Near
  changes in 9 minutes when Near followed the reading, against a budget of
  6 band changes an hour. Leaving Over lands in Near, and Green comes once
  Near's own leave has held.
- **Cooldown.** 20 s between priority actions and 30 s after any start, so
  each action's effect is seen before the next.
- **Starvation aging and rotation.** A held start gains age. When a slot
  opens, the oldest goes first. A start held for 20 min is admitted
  regardless of band unless memory is Critical. A tree is never kept in
  background QoS over 10 min at a stretch: it is restored and the next
  largest takes its place, with each tree capped at 15 min out of 30. A
  breach trips the breaker.
- **Never touched.** Protected trees are never lowered or held. Exclusive
  trees are never lowered.
- **Not a quota.** A backgrounded tree still uses the efficiency cores
  freely. The aim is performance cores for Protected work and fewer
  concurrent starts, not a lower total.
- **Merge check sizing.** While `admission` is on, `gateCores` reads the
  governor's smoothed headroom (performance cores not in use by Protected or
  Normal trees) instead of `loadavg`. When it is off, `gateCores` is
  unchanged.

## Memory state machine

```d2
direction: right
normal: Normal
watch: Watch
constrained: Constrained
critical: Critical
normal -> watch: "compressor >= 10% RAM or\navailable < 20% or\n10-min trend hits 10% free"
watch -> constrained: "pressure >= warn or\nswapouts > 0 for 60s or\navailable < 10%"
constrained -> critical: "pressure critical or\nswap +1 GB in 5 min or\navailable < 5%"
critical -> constrained: "2 min below"
constrained -> watch: "2 min below"
watch -> normal: "2 min below"
```

`available` is free + inactive + speculative + purgeable pages. The trend
is the summed footprint slope of governed trees over 10 min.

| State | Action with `memoryControl` on |
| --- | --- |
| Normal | Nothing. |
| Watch | Nothing enforced. The page shows the trend and the biggest growers. |
| Constrained | Admission cutoff for every new start, whatever the CPU. Drains at safe boundaries: no new merge-check or test starts by Normal work, running work allowed to finish, finished agents not replaced. |
| Critical | As Constrained, plus emergency reclamation: the governor stops leftovers whose owner has ended (orphaned browsers, rigs, language servers with no live task) and raises `governor.memory-critical`. Anything else is offered to the user as a one-tap stop and never stopped on its own. |

Suspension (SIGSTOP) is never used for memory, since it frees nothing.

## Workload policies

| Class | Who | Admission | Priority |
| --- | --- | --- | --- |
| Protected | The splates server and page; a merge check holding the premerge lock, with its tree; the user's pinned overrides | never held | never lowered; forced to default if it inherited background |
| Normal | Agent sessions and everything their tools spawn | paced | lowered only in Hot, largest first, in rotation |
| Background | Leftover shared services, idle rigs, language servers, probes | held first | lowered first in Over |
| Exclusive | A benchmark operation holding a lease | the lease itself | never lowered |

- **Declaration.** The spawner names the class: the Scheduler for agents,
  the merge gate for its check, the rig and probe runners for theirs. An
  agent or script declares a benchmark with `splates exclusive -- <cmd>`,
  which asks for a lease, runs the command and releases the lease. Nothing
  is inferred from command lines.
- **Inheritance.** A descendant takes its root's class. The ledger maps each
  new PID to a root through its ppid chain on first sight, keyed by
  identity.
  - A process that reparents to launchd (Chromium from Playwright, a rig
    daemon) keeps the root it had when first seen. A process never seen
    under a root is matched by process group or session.
  - A shared service used by several tasks takes the highest class among
    its live users. One with no live user becomes Background "leftover".
- **Restoration.** Nothing is needed on exit. On a flag off, mode change,
  trip or override, `restoreAll()` runs for the affected trees. On a server
  restart, the journal replays first.
- **TicketedLock.** The premerge lock stays per project. While a gate holds
  it, the gate's tree is Protected and counts against headroom. A gate
  waiting on the lock is not held by admission, since it is already queued.
  An exclusive lease that wants a clean machine waits for any running gate,
  and new lock grants wait for the lease (below).

## Exclusive benchmark contract

```d2
direction: right
req: Requested
drain: Draining
held: Running
done: Released
inc: Inconclusive
req -> drain: "lease granted"
drain -> held: "other CPU < 10% for 20s\nand memory Normal"
drain -> inc: "drain over 10 min"
held -> done: "command exits"
held -> inc: "contamination, breaker,\nor lease over 20 min"
```

- **Draining.** The lease holds new agent starts and new premerge lock
  grants, and lets a running merge check finish, waiting up to 10 min. It
  moves every Normal and Background tree to background QoS. The benchmark
  tree is Protected-plus: forced to default QoS, never lowered.
- **Telemetry at 1 Hz** for the run: other work's CPU share, the
  benchmark's share on performance cores, pressure level, swapouts, thermal
  warnings and power source.
- **Contamination rules.** The run is `inconclusive` if any of these hold:
  - other work's CPU is over 10% in more than 5% of samples, or any sample
    is over 25%;
  - the benchmark's share on performance cores is under 90%;
  - pressure reaches warn, or any swapout happens;
  - a thermal warning is recorded;
  - the Mac is on battery;
  - the breaker trips during the run.
  The verdict names the rule and the time.
- **Pairing.** Baseline and candidate run in the same lease, alternating
  (ABAB…, at least 3 pairs). Each pair is judged clean or inconclusive on
  its own, and only clean pairs are compared. The verdict reports the median
  difference and the spread.
- **Scope.** The lease ends when the command exits, or at 20 min. It is
  never held between runs. The `vexml.perf-due` flow runs its benchmark
  through `splates exclusive`.

## Bottleneck attribution

Each live task sits in exactly one category at every sampled second. The
first rule that matches wins, in this order:

| # | Category | Observed when |
| --- | --- | --- |
| 1 | Waiting on you (human approvals) | An open plan, question, run-command or merge-review card awaits the user. |
| 2 | Blocked by tasks (dependency blocking) | Blocked by an open task or signal, or held by an exclusive lease. |
| 3 | Rate limits (AI subscription/rate limits) | The harness reports a rate-limit or quota wait, or the agent is parked on `quota.restored`. |
| 4 | Memory pressure | Held by memory admission, or a running tool tree pages in while memory is Constrained or worse. |
| 5 | CPU contention | Held by CPU admission, or a running tool tree's runnable time exceeds its CPU time by over 50% of wall time (it wants CPU and is not getting it). |
| 6 | Merge queue (merge contention) | Waiting for the premerge lock. |
| 7 | Tests and checks (validation/testing) | The task's merge check or tool tree is running and not starved. |
| 8 | AI thinking (normal inference latency) | An agent turn is in flight with no tool running. |

Runnable-versus-CPU time comes straight from `proc_pid_rusage`. It is the
direct observation of CPU starvation and needs no guess about what the
command is.

**Metrics** (hourly and daily, in project storage):

- validated merges per hour;
- claim-to-merge median;
- wanted-to-run versus running (demand versus admitted);
- CPU-wait seconds per merge;
- interventions (busy cards, overrides, breaker trips);
- merge check median and p90;
- server loop lag p99;
- page API p95.

**Regression watchdogs** while `active`:

- page API p95 over 2× its legacy-window median for 10 min (trips the breaker);
- starvation as in the breaker (trips the breaker);
- merge check median over 1.5× the legacy median across 5 or more gates in a
  governor window: reports on the scorecard without tripping the breaker
  since Checkpoint B (see its run below), as merges per hour settles
  throughput over matched pairs;
- loop lag p99 over 250 ms for 5 min (the governor's own target is under
  50 ms): reports on the scorecard without tripping the breaker, since
  Checkpoint B (#4790) judges lag against the legacy arm through the health
  watch's lag rule.

## Health watch and switchback (#4797)

```d2
direction: down
g: "Governor window (30 min)"
l: "Legacy window (30 min, mode forced to observe)"
pair: "Matched pair?\nboth windows >= 2 running tasks\nfor half their length, demand within 25%"
score: "Score pair: merges/h, CPU-wait/merge,\nloop lag p99, merge check median"
verdict: "Verdict after >= 6 matched pairs\nand >= 20 merges per arm"
ok: "Keep flags; keep trialing\n(1 legacy window in 4 once ahead)"
regress: "Switch implicated flag(s) off and lock"
sig: "governor.regressed -> triage agent"
g -> pair
l -> pair
pair -> score: yes
pair -> "not counted": no
score -> verdict
verdict -> ok: "not worse"
verdict -> regress: "worse"
regress -> sig
```

- **Cadence.** Windows are 30 min (see the Checkpoint B notes below) and alternate in ABBA blocks, so neither arm
  always gets the same hours. A legacy window forces mode to `observe` for
  its length: telemetry and attribution stay on, so both arms are measured
  the same way. While a manual override is active, or the user pauses
  trials, no windows run.
- **Matching.** A pair counts only if both windows had 2 or more running
  tasks for at least half their length, and demand within ±25%.
- **Minimum samples.** At least 6 matched pairs and at least 20 merges per
  arm before any verdict. Before that, the page says "too early to call".
- **Regression** is either of these:
  - the governor arm's median paired difference in merges per hour is −10%
    or worse, with a one-sided Wilcoxon signed-rank test at p < 0.05;
  - loop lag p99 is worse by 50% or more in 4 of the last 6 pairs.
- **Switchback and lockout.**
  - On regression, the flags on during the governor windows are switched
    off and locked. If only one flag was on, only it locks. If several were
    on, all lock, and trials re-run one flag at a time after the fix.
  - A flag tied to 3 breaker trips in 24 h also locks.
  - A lock lasts until the user or the triage agent unlocks it. The
    governor never unlocks on its own; the triage agent unlocks an
    inconclusive lock at once, and a fix task's text unlocks it once the
    fix runs (2026-11-29, see Triage agent).
- **Once ahead.** After a non-worse verdict, trials thin to one legacy
  window in four, to keep catching drift.

**Signals.** These are standard signal functions, so subscriptions route
them to an agent:

| Signal | Payload |
| --- | --- |
| `governor.tripped` | `{trigger, mode, flags, at, restored: n, verifyFailures: n, decisionsTail: Decision[20], loopLagP99Ms}` |
| `governor.regressed` | `{flags, pairs: n, merges: {governor, legacy}, medianDiff, p, lagP99: {governor, legacy}, windowIds}` |
| `governor.verdict` | `{call: "not-worse" or "regressed", flags, rule, reason, pairs, merges, medianDiff, p, lagWorse, lagP99, windowIds, at}`, raised when the call for the capabilities on trial first lands or changes, with no cooldown (added 2026-11-29 for Checkpoint B to wait on) |
| `governor.locked` | `{flag, reason: "regressed" or "trips", until: null, tripIds or windowIds}` |
| `governor.starved` | `{workload, class, heldMs or backgroundMs, cpuSmoothed, memoryState}` |
| `governor.memory-critical` | `{available, pressure, swapDeltaMb, reclaimed: Workload[], offered: Workload[]}` |
| `governor.benchmark-inconclusive` | `{lease, rule, at, sample}` |

- **Dedup and cooldown.** One raise per `(signal, flag)` per 6 h. Later
  raises are counted in the next payload as `suppressed`. The triage agent
  is woken at most twice a day.
- **Triage agent.** A skill, `governor-triage`, follows the
  `prod-tuning` pattern. A default subscription runs it on `governor.regressed`,
  `governor.locked` and repeated `governor.tripped`. It reads the payload,
  the decision log and telemetry around the window, and decides:
  - **Fixable bug.** A decision broke this document: a Protected tree was
    lowered, a restore went unverified, a PID's identity did not match, the
    governor's own cost caused the lag, or an exception. It adds a fix task
    in lane 412 and queues it. The flag stays locked until the fix lands.
  - **Failing paradigm.** Decisions followed this document, and the arm
    still lost. For example, admission held agents that were only going to
    wait on inference. The flag stays on legacy, and it adds and queues a
    task to retune, or to retire the flag.
  - **Inconclusive.** Pairs were confounded (the user ran heavy work by
    hand, or demand swung), the trips came from outside the governor, or
    the cause is already fixed on main. It adds no task, and unlocks the
    flag and switches it back on itself (`PUT /api/governor` with
    `unlock`, `mode` and `flags`), so the trials resume.
  It acts without asking, as the user settled on 2026-11-29: "if there's an
  issue, go and fix it automatically, don't ask permission; if everything's
  healthy, just enable it." A queued fix or retune task's text ends by
  unlocking the flag and switching it back on once it merges and the server
  runs it. The agent changes no code, still wakes at most twice a day and
  keeps one task per cause, and ends with a Report card and a Done card,
  with no queue permission card.

## UI

The Resources page is one screen with three parts and no tabs. It sits in
the sidebar's Workspace section and shows everywhere. It is built from
`PageSection` and `Card`, phone first. The user settled this on 2026-11-28
after rejecting a busier four-tab version.

- **Controls.**
  - The mode as a segmented switch: Off, Observe, Simulate, Active.
  - The five capabilities as switches. Each shows On, Off, On · trial, or
    Locked.
  - A footer line with the CPU target as a stepper (60–95%, reset by
    long-press), the trial state ("governor window, 1h 12m left · pair 5
    of 6") and the breaker state.
  - Tapping a capability opens its **sheet**, a bottom sheet on the phone
    and a side sheet on desktop. The sheet shows what the capability does,
    its lock and reason with the triage link and task, its trial results
    (on against off, per window), its recent decisions, and actions: Unlock
    or Run trials again for a locked flag. The breaker line opens the same
    sheet for breaker history. These sheets are the only place the trial
    scorecard and decision log appear.
- **Diagram: a live core map.**
  - One square per core, 12 performance and then 4 efficiency, each filled
    by its busy share. The fill is colored by class: Protected, Normal,
    Background, or Other apps.
  - CPU against the target, with "over target 40s" when sustained.
  - A memory bar split by class, with the pressure state and swap.
  - What is held, and when the next start comes.
- **Table: Workloads.** One row per thing using or wanting the machine:
  - held starts;
  - agents, with their class;
  - merge checks;
  - a running benchmark (Exclusive);
  - the server and page;
  - other apps, ungoverned.

  Columns are workload (with a one-line reason and duration), class,
  waiting on (the bottleneck category), CPU in cores, memory, and how long.
  A row expands to its process tree, with Start now or Protect for 1 h.
  Above the table, a bar sums the 8 categories over 7 days, with a verdict
  line ("AI capacity, not this Mac"). A total row compares the Mac's cores
  in use to the target. On the phone, the class and category move under
  each row's reason.

**Header.** The pill shows only while the governor acts ("Holding 1") or
after a trip ("Governor tripped"). It replaces today's Busy pill, and its
popover keeps the CPU and memory bars with a link to Resources. In `off`
and `observe`, today's Busy pill shows as it does now.

**Inline.** These say why work waits wherever the work appears:

- the queue page's held rows ("Held · CPU", "Held · memory", "Waiting for
  benchmark");
- a conversation ThreadBar ("Waiting to start: CPU above the 85% target",
  with Start now);
- the task page status line (Background, with its duration and a Protect
  for 1 h link).

Overrides are temporary (15 min, 1 h or 4 h) and set from a table row or a
sheet, with one-tap clear. There are four kinds:

- protect a workload;
- start a held one now;
- pause the governor;
- clear a lockout.

An active override shows on its row or switch.

| Screen | Phone | Desktop |
| --- | --- | --- |
| Resources | ![Resources, phone](resource-governor/resources-phone.png) | ![Resources, desktop](resource-governor/resources-desktop.png) |
| Capability sheet | ![Sheet, phone](resource-governor/sheet-phone.png) | ![Sheet, desktop](resource-governor/sheet-desktop.png) |
| Header | ![Header, phone](resource-governor/header-phone.png) | ![Header, desktop](resource-governor/header-desktop.png) |
| Other views | ![Other views, phone](resource-governor/views-phone.png) | ![Other views, desktop](resource-governor/views-desktop.png) |

The HTML sources are beside the images. Open `resources.html#phone` for the
phone layout, and `header.html#b` for the settled header.

## Rollout stages and acceptance

This numbering supersedes the stage numbers in the lane's task texts. Those
had Stage 8, retiring busy approvals, after Stage 9's checkpoint.

| Stage | Tasks | Done when |
| --- | --- | --- |
| 1 Observe | #4778, #4781 (engine, `observe`) | Sampling plus ledger is under 1% of one core (p95) and under 50 MB. Host CPU is within ±5 points of `top`. Footprint is within ±10% of `footprint`. Pressure, swap and compressor match `memory_pressure` and `vm_stat`. 0 identity mismatches in 24 h of PID churn. Mode `off` measured as zero governor ticks. |
| 2 Visibility | #4779, #4782 | Every live task is attributed for at least 95% of its seconds, and the shares reconcile to 100%. Baseline merges per hour taken from merge history. Now and Bottlenecks match the mocks at 390 and 1280 px. |
| 3 Shadow and dry run | #4781 (`simulate`), #4797 (drills) | About 4 hours in `simulate` under normal multi-agent load: 0 exceptions, governor loop lag p99 under 50 ms, no band flapping (at most 6 band changes an hour), every decision has a reason. Injected faults trip back to `observe`, lock the capability and raise each signal once. A staged `governor.regressed` reaches the triage agent end to end. |
| **Checkpoint A** | #4783 | Gates switching a capability on, not building one: Stages 4, 5 and 7 build in parallel with every capability off. **Go** when CPU contention plus memory pressure is at least 10% of task wait time over the live window, or protected latency (loop lag p99 over 250 ms or page p95 over 1 s) occurs in it, **and** Stage 3 passed. **No-Go** leaves the governor in `observe` and keeps any merged enforcement code in, switched off. |
| 4 Admission | #4784 | In `active` with only `admission`: no start held over 20 min while CPU is under 70%. Held starts show their reason everywhere. Mode `off` releases every hold within 1 s. |
| 5 CPU priority | #4785 | `restoreAll()` verified in under 1 s for 100% of journaled trees in tests and in a live trip drill. A server killed mid-run restores on boot. No Protected tree is ever lowered (asserted per tick). Rotation holds no tree over 10 min. |
| 6 Memory | #4787 | A synthetic pressure drill reaches Constrained and cuts admission within 5 s. Critical reclaims only ownerless leftovers. Hysteresis holds at most 1 state change per 2 min. |
| 7 Exclusive benchmarks | #4786, #4788 | At least 90% of vexml perf runs are clean. Repeat-run spread is down 30% or more against the baseline before leases. A contaminated run is always marked inconclusive (injected-noise test). |
| 8 Controls and evidence | #4789 | Target, overrides, lockouts and trials work from the page at both widths. 6 or more matched pairs collected with `admission` and `cpuPriority` on. |
| **Checkpoint B** | #4790 | **Go** when the governor arm's merges per hour are no worse than legacy by more than 5% (one-sided at 95%), CPU-wait per merge is down 20% or more, loop lag shows no regression against the legacy arm, and there is at most 1 breaker trip over the trial period (the 2-week proof is #4791's). **No-Go** keeps busy approvals and leaves flags where the evidence puts them. |
| 9 Retire busy approvals | #4791 | `skipBusyApprovals` on under trials. After 2 weeks: busy cards near 0, no regression verdict, and risk and cost cards unchanged. |

## Decisions and alternatives

Settled with the user on 2026-11-28:

- Ships in `observe`, not `off`. Checkpoint A needs about a week of
  baseline.
- The header pill shows only while the governor acts or after a trip, and
  it replaces Busy.
- When memory is critical, the governor stops only leftovers whose owner
  has ended. Anything else is a one-tap stop for the user.
- Benchmarks clear the machine by holding starts, finishing the running
  merge check, and moving other work to the efficiency cores. Nothing is
  paused.
- A locked capability comes back only when the user or the triage agent
  unlocks it (2026-11-29).
- The Resources screen has three parts: controls, a live core map and the
  workloads table. Each capability's details open in a sheet.

Cheap local picks, with their alternatives:


- 1 s sampling with τ = 10 s EWMA; 0.5 s and 30 s are the alternatives.
- 2 h trial windows; 1 h was too noisy at our merge rate, and 4 h too slow. Superseded for Checkpoint B: see below.
- Background QoS (`taskpolicy -b`) as the CPU lever; `renice` showed no
  effect with idle cores, and SIGSTOP stalls tools and their timeouts.
- One governor per server for the host; per-project governors would fight
  over the same cores.
- The premerge lock stays per project; making it host-wide is a separate
  call.

Settled at Checkpoint A (#4783), 2026-11-28, superseding "about a week of
baseline" above:

- Checkpoint A takes same-day evidence: about 4 hours in `simulate` under
  normal load, plus fault-injection drills, rather than 7 days of baseline
  and 3 days in `simulate`. A week was the alternative.
- A/A trials are dropped from the checkpoint. Checkpoint B's live trials
  measure merges per hour against a legacy arm, with auto-switchback.
- The checkpoint gates turning capabilities on, not merging their code, so
  #4784, #4785 and #4786 build while it runs. On No-Go their code stays in,
  switched off; reverting it was the alternative.

Checkpoint A, first run (#4783), 2026-11-28, 18:16 to 20:37, decided
**Tune**:

- Worth governing: the server's loop lag p99 went over 1 s seven times in
  the day, with the governor costing about 0.14% of a core. CPU was 4% of
  task wait (9% leaving out waits on the user, 36% at 100% CPU); memory 0%,
  with normal pressure and no swap.
- Baseline from history: 1,155 merges in 7 days, 9.7 per active hour.
- Passed: overhead, compressor and pressure against `vm_stat`, a reason on
  every decision, the breaker, lock and signal tests, and a staged incident
  reaching triage, which judged it inconclusive.
- Failed: green and near flapped 11 times in 9 minutes; half the simulated
  holds said CPU was over the target while under it; a loop-lag trip
  dropped `simulate` to `observe` under load; 10% of task time was
  unattributed.
- #4883 to #4886 fix those, then a 1 to 2 hour `simulate` window reruns the
  checkpoint.

Checkpoint A, rerun (#4783), 2026-11-28 22:39 to 2026-11-29 00:20,
decided **Go** with the user:

- Confirmed live: unattributed task time fell from 10.4% to under 0.1%,
  and no loop-lag trip demoted `simulate`.
- Taken on their tests, not live data: the Green/Near hysteresis and the
  hold reasons. `simulate` ran only 20 minutes before a restart, the
  decision log does not survive a restart, and the night's load was light.
- Found: the breaker trips on missed ticks within seconds of every boot,
  dropping `simulate` or `active` to `observe`. #4910 fixes it, ahead of
  switching any capability on.
- The Go rests on protected latency (loop lag p99 over 1 s several times
  a day). CPU stayed about 4% of task wait, memory 0%, merge lock 16%.
- Capabilities are switched on by the user, one at a time, under the
  breaker and the health watch's switchback.

Settled while building the health watch (#4797), 2026-11-28:

- Trials start on their own once `active` has a capability on, and the user
  can pause them (`PUT /api/governor/health {paused}`). A pause, a mode or
  flag change, or a trip drops the window under way unscored. A window the
  server was down at the end of, by over 5 minutes, is dropped too.
- A change to the set of capabilities on starts the trials over.
- The triage agent subscribes to one signal, `governor.triage`, which the
  server raises for `governor.regressed`, `governor.locked`, and a
  `governor.tripped` with 2 or more trips under `active` in 24 h, at most
  twice in any 24 h. That keeps the twice-a-day cap in one place rather than
  in each subscription. The other `governor.*` signals still go out for
  anyone to wait on.
- The subscription is set once in each project that carries the
  `governor-triage` skill (only mono), so one incident wakes one agent. A
  person who removes it keeps it removed.
- The lag rule needs the same 6 pairs and 20 merges an arm as the merges
  rule. Calling a lag regression earlier was the alternative.
- Turning a locked capability on is refused until it is unlocked. Unlocking
  leaves it off.
- `governor.benchmark-inconclusive` is declared but raised by #4786, which
  wires the exclusive leases (done: raised once per inconclusive lease,
  under the 6 h dedup).

Settled while building exclusive leases (#4786), 2026-11-28:

- With `exclusiveBenchmarks` off, or outside `active`, `splates exclusive`
  runs the benchmark at once as Normal, clearing nothing, and still judges
  it by the contamination rules (the user's pick; an `unjudged` verdict was
  the alternative).
- With no server to lease from, the command still runs and the verdict is
  `inconclusive` (`no-telemetry`); failing was the alternative.
- The `splates exclusive` process is the root of the benchmark's tree, so
  the benchmark is Exclusive even under an agent's tree. A lost heartbeat
  (10 s) releases the lease, which is how a crashed caller lets go.
- Leases hold queued starts (shown as "waiting for benchmark: <label>"),
  automatic agent starts (ahead of the admission gate, whatever it says)
  and new premerge lock grants. The grant holds are announced in a marker
  file beside the premerge locks, which lapses 15 s after the server stops
  writing it. Hand-started conversations are not held, as admission never
  holds them.
- The drain's move to background QoS and `cpuPriority` share the priority
  journal by workload: when both lowered one tree, whichever restores first
  puts all of it back, and `cpuPriority` lowers it again on its next pass if
  still over target.
- The drain counts the machine clear at memory Normal or Watch, since Watch
  enforces nothing. Thermal state and power source come from `pmset` every
  5 s during a lease. Each run's measure is its wall time.

The user wants the legacy paradigm and its fallback removed once the
governor proves itself: #4810 evaluates the evidence and #4811 removes them,
gated on #4810's verdict.

Settled for Checkpoint B (#4790), 2026-11-28:

- Trial windows are 1 h, not 2 h, so 6 matched pairs take about 12 h rather
  than a day. At about 6 merges an hour, 20 merges an arm needs about 7 h
  whatever the window length, so 1 h windows still clear the minimum. Waiting
  days for evidence was the alternative, and the user turned it down.
- Checkpoint B counts breaker trips over its own trial period ("at most 1 a
  week" scaled to the period) instead of over 2 weeks. The 2-week proof
  moves to #4791, which runs 2 weeks of `skipBusyApprovals` under trials
  with switchback on.
- Switchback, lockout persistence and triage dispatch are drilled by the
  health watch's tests. The kill switch (mode `off` restoring every tree in
  under 1 s) is drilled live.
- Superseding the 1 h windows above, 2026-11-29: windows are 30 min, so 6
  matched pairs take about 6 h, run while the user is at work so the queue
  keeps 2 or more tasks running. A 30 min window holds only 3 to 5 merges,
  so a single pair is noisy, but the verdict still waits for 20 merges an
  arm, which at 6 to 10 merges an hour is the real floor (5 to 7 h).
- The protected-latency criterion is relative: Checkpoint B passes with no
  loop-lag regression against the legacy arm (the health watch's lag rule),
  not with zero absolute watchdog firings, since legacy alone runs over 1 s
  several times a day. Both capabilities are trialed together; a regression
  locks both, and they then re-run one at a time.

Checkpoint B, first run (#5015, originally #4790), 2026-11-29, on the data
there was, at the user's call rather than waiting for matched pairs:

| Criterion | Governor arm (0.53 h, 6 merges) | Legacy arm (18.5 h, 163 merges) | Call |
| --- | --- | --- | --- |
| Merges per hour no worse than 5% | 11.2 | 8.8 | untestable: 0 matched pairs |
| CPU-wait per merge down 20% | 105 s | 75 s | not met (+39%) on 6 merges |
| No loop-lag regression against legacy | p99 2.06 s | p99 1.08 s | untestable: 0 matched pairs |
| At most 1 breaker trip | 4 | not counted | not met, none from governor harm |

- **Verdict: no regression seen, too little evidence; trials resume.** Busy
  approvals stay. The flags stay `admission` and `cpuPriority` together.
- **The 4 trips.** 02:42 `cost` from tick wall time inflated by loop lag
  (fixed by thread CPU time, #4957); 07:10 `watchdog: loop-lag` (loop lag no
  longer trips in `active`, #4914); 13:30 `cost` from three lowers and two
  restores billed by wall time (#4957, live 16 min later); 14:16
  `watchdog: merge-check`, a false trip. From 13:30 to 14:16 the governor
  lowered no tree and held no start (one admit after 0 s), so it could not
  have slowed a check.
- **Merge-check watchdog tuned.** Merge checks are bimodal by project (about
  20 s for small changes, about 140 s for vexml and large splates suites;
  162 landed gates on 2026-11-29, median 31 s, p90 146 s). Resampling those
  legacy gates, the median of 5 passed 1.5× legacy's on 27.5% of windows,
  85% over 6 governor windows; no factor under 4× brought 6 windows under
  10%, and a 30 min window rarely holds more than 5 gates. So it reports
  only, and throughput is judged by the merges-per-hour rule over pairs.
  Requiring more gates or a higher factor were the alternatives.
- **Attribution: inference, not the host, is the limit.** Shares of task
  wait, legacy then governor: inference 23% / 36%, waiting on the user 45% /
  12%, validation 16% / 19%, merge queue 6% / 15%, CPU 4% / 5%, memory 0% /
  0%, rate limits 0%. CPU and memory together stay under the 10% that
  Checkpoint A set as worth acting on.
- **Per flag.** `admission` and `cpuPriority`: unlock and trial again, no
  harm seen. `memoryControl`: leave off, memory caused no waits.
  `exclusiveBenchmarks`: leave off, never trialed. `skipBusyApprovals`:
  waits on a not-worse verdict (#5016).
- **Defaults otherwise unchanged.** CPU target, hysteresis, cooldowns,
  memory cutoffs, drain pacing and trial margins have no active-arm
  evidence behind a change.
- **Drills.** The governor tests (switchback, lockout persistence, triage
  dispatch, restart) pass, 248 of 248; the kill switch passed live at 02:39.
- **What runs next, with no one watching.** Both flags were unlocked at the user's word
  and the trials restart. A not-worse `governor.verdict` closes the gate
  task that holds #5016 (busy approvals), #5017 (evaluation, over a day of
  evidence rather than 2 weeks, the user's call) and #5018 (legacy removal)
  in turn; a regression, a lock or repeated trips raise `governor.triage`.

