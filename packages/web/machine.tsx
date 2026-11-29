// vet-ignore-file splates-page-section-card: compact popover/menu readout, not a page section
import type { GovernorState } from "@splates/server/governor";
import { DEGREES, SHARE, strained } from "@splates/server/workers/browser";
import { WindowBackgroundObserver } from "core/browser";
import { Duration, SystemTimer } from "core/time";
import { type JSX, useEffect, useRef, useState } from "react";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#web/components/ui/popover.tsx";
import { cn } from "#web/lib/utils.ts";
import {
	type GovernorEnvelope,
	governorState,
	type MachineStatus,
	machine,
} from "./api";
import { STATUS_PILL } from "./status-pill";

/** How often the page asks how the machine is doing, while in front. */
const EVERY = Duration.secs(5);

/** How often a run card waiting on its answer asks, to be decided on live. */
const LIVE = Duration.secs(1);

/** How old a live reading may be and still be shown as live. */
const FRESH = Duration.secs(3);

/**
 * The machine's reading, asked every few seconds while the page is in front,
 * or null before the first and while the server does not answer.
 */
export function useMachine(): MachineStatus | null {
	const [reading, setReading] = useState<MachineStatus | null>(null);
	useAsking(EVERY, setReading);
	return reading;
}

/**
 * The host governor's summary, asked on the same cadence as `useMachine`
 * while the page is in front; null before the first answer or where the
 * server does not run a governor. When the Resources page is open and polling
 * faster, it publishes its fresh state here so both views stay in lockstep.
 */
export function useGovernorSummary(): GovernorEnvelope | null {
	const [state, setState] = useState<GovernorEnvelope | null>(null);
	useEffect(() => {
		const observer = new WindowBackgroundObserver();
		const accept = (next: GovernorEnvelope | null) =>
			setState(
				next?.settings !== undefined && next?.breaker !== undefined
					? next
					: null,
			);
		const ask = () => {
			if (!observer.isBackgrounded() && externalGovernorPollers === 0) {
				governorState().then(accept, () => setState(null));
			}
		};
		const onSync = (event: Event) => {
			accept((event as CustomEvent<GovernorEnvelope | null>).detail);
		};
		ask();
		observer.events.on("change", ask);
		addEventListener(ASK_NOW, ask);
		addEventListener(GOVERNOR_SYNC, onSync);
		const tick = new SystemTimer().setInterval(ask, EVERY);
		return () => {
			tick.dispose();
			observer.dispose();
			removeEventListener(ASK_NOW, ask);
			removeEventListener(GOVERNOR_SYNC, onSync);
		};
	}, []);
	return state;
}

/** A reading, and when it came, as epoch ms. */
export type TimedReading = { reading: MachineStatus; at: number };

/**
 * The machine's reading, asked every second while `live` and the page is
 * in front, and not at all otherwise. A failed ask keeps the last, whose `at`
 * then shows its age; null before the first.
 */
export function useLiveMachine(live: boolean): TimedReading | null {
	const [last, setLast] = useState<TimedReading | null>(null);
	useAsking(live ? LIVE : null, (reading) => {
		if (reading !== null) {
			setLast({ reading, at: Date.now() });
		}
	});
	return last;
}

/**
 * Asks for the machine's reading `every` while in front, answering null on
 * failure; never while `every` is null.
 */
function useAsking(
	every: Duration | null,
	answer: (reading: MachineStatus | null) => void,
): void {
	const answered = useRef(answer);
	answered.current = answer;
	useEffect(() => {
		if (every === null) {
			return;
		}
		const observer = new WindowBackgroundObserver();
		const ask = () => {
			if (!observer.isBackgrounded()) {
				machine().then(
					(reading) => answered.current(reading),
					() => answered.current(null),
				);
			}
		};
		ask();
		// Back in front, at once, rather than up to a tick late.
		observer.events.on("change", ask);
		addEventListener(ASK_NOW, ask);
		const tick = new SystemTimer().setInterval(ask, every);
		return () => {
			tick.dispose();
			observer.dispose();
			removeEventListener(ASK_NOW, ask);
		};
	}, [every?.ms, every]);
}

/** The window event that has every reading of the machine asked again at once. */
const ASK_NOW = "splates:machine";

/** The window event that pushes a fresh governor state to summary readers. */
const GOVERNOR_SYNC = "splates:governor";

/** Count of mounted views (such as the Resources page) polling governor state directly. */
let externalGovernorPollers = 0;

/**
 * Asks for the machine's reading again at once, as after an action that
 * changes what it says, rather than up to a tick later.
 */
export function askMachineNow(): void {
	dispatchEvent(new Event(ASK_NOW));
}

/**
 * Publishes a freshly fetched governor state so the menu and header stay in
 * sync with the Resources page without drifting on separate timers.
 */
export function publishGovernor(state: GovernorEnvelope | null): void {
	dispatchEvent(new CustomEvent(GOVERNOR_SYNC, { detail: state }));
}

/**
 * Pauses `useGovernorSummary`'s slower poll while a view polls `/api/governor`
 * itself and pushes updates through `publishGovernor`. Returns a disposer.
 */
export function holdGovernorPoll(): () => void {
	externalGovernorPollers++;
	return () => {
		externalGovernorPollers = Math.max(0, externalGovernorPollers - 1);
	};
}

/**
 * The machine's CPU, memory and, where it can be read, temperature, as bars
 * yellow from 80% and red from 90%, splates' own part of CPU and memory in
 * blue, with dashes for no reading. Give `at` and `now` to have a reading
 * older than a few seconds say how old.
 */
export function MachineStats({
	reading,
	at,
	now,
	className,
}: {
	reading: MachineStatus | null;
	at?: number;
	now?: number;
	className?: string;
}): JSX.Element {
	const kind = reading?.kind ?? "machine";
	const age =
		at === undefined || now === undefined ? null : Math.max(0, now - at);
	return (
		<section
			aria-label={`This ${kind}`}
			className={cn("flex flex-col gap-1.5 text-sm tabular-nums", className)}
		>
			<h3 className="flex justify-between font-medium text-muted-foreground text-xs">
				This {kind}
				{age !== null && age >= FRESH.ms && (
					<span className="font-normal">{secondsAgo(age)}</span>
				)}
			</h3>
			<ul className="grid grid-cols-[4rem_1fr_3rem] gap-x-2 gap-y-1.5">
				{reading === null ? (
					<>
						<Meter name="CPU" share={0} tone={null} shown="-" />
						<Meter name="Memory" share={0} tone={null} shown="-" />
					</>
				) : (
					<Readings reading={reading} />
				)}
			</ul>
		</section>
	);
}

function Readings({ reading }: { reading: MachineStatus }): JSX.Element {
	const { cpu, memory, temperature, splates } = reading;
	return (
		<>
			<Meter
				name="CPU"
				share={cpu}
				ours={splates?.cpu}
				tone={toneOf(cpu, SHARE)}
				shown={`${Math.round(cpu * 100)}%`}
			/>
			<Meter
				name="Memory"
				share={memory}
				ours={splates?.memory}
				tone={toneOf(memory, SHARE)}
				shown={`${Math.round(memory * 100)}%`}
			/>
			{temperature !== null && (
				<Meter
					name="Temp"
					// Of the hottest a CPU runs before throttling hard.
					share={temperature / 105}
					tone={toneOf(temperature, DEGREES)}
					shown={`${Math.round(temperature)}°`}
				/>
			)}
			{splates !== null && (
				<li
					aria-label="splates"
					className="col-span-full flex items-center gap-1.5 text-muted-foreground text-xs"
				>
					<span aria-hidden className="size-1.5 rounded-full bg-info" />
					splates {Math.round(splates.cpu * 100)}% CPU,{" "}
					{gigabytes(splates.bytes)}
				</li>
			)}
		</>
	);
}

/** Bytes as gigabytes, to a tenth: `4.8 GB`. */
function gigabytes(bytes: number): string {
	return `${(bytes / 2 ** 30).toFixed(1)} GB`;
}

/** How old a reading is: `4s ago`, `3m ago`. */
function secondsAgo(ms: number): string {
	const seconds = Math.floor(ms / 1000);
	return seconds < 60 ? `${seconds}s ago` : `${Math.floor(seconds / 60)}m ago`;
}

/** A bar of `share`, its first `ours` of it splates' own, when given. */
function Meter({
	name,
	share,
	ours,
	tone,
	shown,
}: {
	name: string;
	share: number;
	ours?: number;
	tone: Tone;
	shown: string;
}): JSX.Element {
	return (
		<li
			aria-label={name}
			className="col-span-full grid grid-cols-subgrid items-center"
		>
			<span>{name}</span>
			<span
				aria-hidden
				className="relative h-1 overflow-hidden rounded-full bg-foreground/15"
			>
				<span
					className={cn(
						"absolute inset-y-0 left-0 rounded-full bg-foreground",
						tone === "warning" && "bg-warning",
						tone === "destructive" && "bg-destructive",
					)}
					style={{ width: `${Math.min(share, 1) * 100}%` }}
				/>
				{ours !== undefined && (
					<span
						className="absolute inset-y-0 left-0 rounded-full bg-info"
						style={{ width: `${Math.min(ours, share, 1) * 100}%` }}
					/>
				)}
			</span>
			<span
				className={cn(
					"whitespace-nowrap text-right",
					tone === "warning" && "text-warning",
					tone === "destructive" && "text-destructive",
				)}
			>
				{shown}
			</span>
		</li>
	);
}

/**
 * Header status pill for the host: shows "Governor tripped" in red after a
 * breaker trip, "Holding N" (or "Governing") while the governor is active and
 * intervening, or today's "Busy" pill in off/observe/simulate when strained.
 * Silent when calm. Tapped, shows CPU/memory bars and a link to Resources.
 */
export function MachineBadge({
	reading,
	governor,
	onOpenResources,
	// vet-ignore objects-over-callbacks: a React component's props
}: {
	reading: MachineStatus | null;
	governor?: GovernorState | null;
	onOpenResources?: () => void;
}): JSX.Element | null {
	if (governor?.breaker?.tripped) {
		return (
			<Popover>
				<PopoverTrigger
					role="status"
					className={`${STATUS_PILL} border-destructive/30 bg-destructive/10 text-destructive`}
				>
					<span className="size-1.5 rounded-full bg-destructive" />
					Governor tripped
				</PopoverTrigger>
				<PopoverContent align="start" className="w-72 space-y-2.5">
					<MachineStats reading={reading} />
					<p className="text-muted-foreground text-xs">
						{governor.breaker.last?.reason ??
							"Circuit breaker tripped and returned to observe."}
					</p>
					{onOpenResources && (
						<button
							type="button"
							onClick={onOpenResources}
							className="font-medium text-info text-xs hover:underline"
						>
							Open Resources
						</button>
					)}
				</PopoverContent>
			</Popover>
		);
	}

	if (
		governor?.settings?.mode === "active" &&
		(governor.mode ?? "active") === "active"
	) {
		const held = governor.held.length;
		const lowered = governor.lowered.length;
		if (held === 0 && lowered === 0) {
			return null;
		}
		const targetPct = Math.round(governor.settings.target * 100);
		return (
			<Popover>
				<PopoverTrigger
					role="status"
					className={`${STATUS_PILL} border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400`}
				>
					<span className="size-1.5 rounded-full bg-amber-500" />
					{held > 0 ? `Holding ${held}` : "Governing"}
				</PopoverTrigger>
				<PopoverContent align="start" className="w-72 space-y-2.5">
					<div className="flex items-center justify-between gap-2">
						<span className="font-medium text-xs">
							This {reading?.kind ?? "Mac"}
						</span>
						<span className="rounded-full border border-info/30 bg-info/10 px-2 py-0.5 font-medium text-[11px] text-info">
							Governing
						</span>
					</div>
					<MachineStats reading={reading} />
					<p className="text-muted-foreground text-xs">
						{held > 0
							? `Holding ${governor.held.map((each) => each.label).join(", ")} until CPU drops under the ${targetPct}% target.`
							: null}
						{held > 0 && lowered > 0 ? " " : null}
						{lowered > 0
							? `${lowered} ${lowered === 1 ? "workload" : "workloads"} on efficiency cores.`
							: null}
					</p>
					{onOpenResources && (
						<button
							type="button"
							onClick={onOpenResources}
							className="font-medium text-info text-xs hover:underline"
						>
							Open Resources
						</button>
					)}
				</PopoverContent>
			</Popover>
		);
	}

	if (reading === null || !strained(reading)) {
		return null;
	}
	return (
		<Popover>
			<PopoverTrigger
				role="status"
				className={`${STATUS_PILL} border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400`}
			>
				<span className="size-1.5 rounded-full bg-amber-500" />
				Busy
			</PopoverTrigger>
			<PopoverContent align="start" className="w-64 space-y-2">
				<MachineStats reading={reading} />
				<p className="text-muted-foreground text-xs">
					Load {reading.load.toFixed(1)} on {reading.cores} cores. Agents may
					run slowly.
				</p>
				{onOpenResources && (
					<button
						type="button"
						onClick={onOpenResources}
						className="font-medium text-info text-xs hover:underline"
					>
						Open Resources
					</button>
				)}
			</PopoverContent>
		</Popover>
	);
}

type Tone = "warning" | "destructive" | null;

function toneOf(value: number, at: typeof SHARE): Tone {
	return value >= at.destructive
		? "destructive"
		: value >= at.warning
			? "warning"
			: null;
}
