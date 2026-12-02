import type { SignalOverview } from "@splates/server/signals";
import { idle } from "@splates/server/signals/browser";
import { SystemWallClock } from "core/time";
import {
	ActivityIcon,
	ArrowUpRightIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	CircleCheckIcon,
	ClockIcon,
	LayersIcon,
	RadioIcon,
	TriangleAlertIcon,
	ZapIcon,
} from "lucide-react";
import { type JSX, type ReactNode, useState } from "react";
import { Card } from "#web/components/ui/card.tsx";
import { cn } from "#web/lib/utils.ts";
import { GalleryCard, GalleryGrid, type IconBadgeTone } from "./gallery-card";
import { PageSection } from "./page-section";
import { ago } from "./signal-of";
import { isLive, type SignalTone, statusOf } from "./signal-status";
import {
	callParts,
	liveCount,
	namespaceOf,
	namespacesOf,
	raisesPerDay,
} from "./signal-summary";

const wallClock = new SystemWallClock();

/** Which signals the index shows: every one, those an automation runs on, or those cleanup would hide. */
export type SignalFilter = "all" | "automations" | "idle";

/** One card of a project's grid: a signal, or a family of them sharing a namespace, folded. */
type Item =
	| { kind: "signal"; signal: SignalOverview }
	| { kind: "family"; namespace: string; signals: SignalOverview[] };

/**
 * The Signals index: pass every signal and the address of each signal's
 * page. It shows a section per project with a gallery card per signal
 * saying how it stands, narrowed by `query` (a name) and `filter`.
 */
export function SignalIndex({
	signals,
	address,
	query = "",
	filter = "all",
	now = wallClock.now(),
}: {
	signals: SignalOverview[];
	/** The address of signal `name`'s page. */
	address: (name: string) => string;
	/** Shows only names holding it, opening every family. */
	query?: string;
	filter?: SignalFilter;
	now?: number;
}): JSX.Element {
	const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
	const toggle = (key: string) =>
		setOpen((was) => {
			const next = new Set(was);
			next.has(key) ? next.delete(key) : next.add(key);
			return next;
		});
	const wanted = query.trim().toLowerCase();
	const shown = signals.filter(
		(each) =>
			each.name.toLowerCase().includes(wanted) && filtered(each, filter, now),
	);
	return (
		<div className="flex flex-col gap-6">
			{shown.length === 0 && (
				<p className="text-muted-foreground text-sm">
					{wanted !== ""
						? `No signal matches “${query}”.`
						: filter === "automations"
							? "No signal runs an automation."
							: filter === "idle"
								? "Nothing is idle."
								: "No signals."}
				</p>
			)}
			{projectsOf(shown).map(([project, members]) => (
				<ProjectSection
					key={project}
					project={project}
					signals={members}
					open={open}
					opened={wanted !== ""}
					toggle={toggle}
					address={address}
					now={now}
				/>
			))}
		</div>
	);
}

/** Whether `signal` passes `filter`. */
function filtered(
	signal: SignalOverview,
	filter: SignalFilter,
	now: number,
): boolean {
	if (filter === "automations") {
		return signal.subscribers.some(
			(each) =>
				each.kind === "automation" && (each.live || each.state === "paused"),
		);
	}
	if (filter === "idle") {
		return idle(signal, now);
	}
	return true;
}

/** Placeholder cards the size of the index's, held while the signals are first read so nothing shifts. */
export function SignalIndexLoading(): JSX.Element {
	return (
		<section
			aria-label="reading signals"
			aria-busy="true"
			className="flex flex-col gap-3"
		>
			<span className="h-[18px] w-24 rounded bg-muted" />
			<GalleryGrid>
				{[0, 1, 2, 3].map((each) => (
					<Card
						key={each}
						className="flex h-[62px] flex-row items-center gap-3 px-3.5 shadow-none"
					>
						<span className="size-9 shrink-0 rounded-[9px] bg-muted" />
						<span className="flex flex-1 flex-col gap-1.5">
							<span className="h-3 w-2/5 rounded bg-muted" />
							<span className="h-2.5 w-3/5 rounded bg-muted/70" />
						</span>
					</Card>
				))}
			</GalleryGrid>
		</section>
	);
}

function ProjectSection({
	project,
	signals,
	open,
	opened,
	toggle,
	address,
	now,
}: {
	project: string;
	signals: SignalOverview[];
	open: ReadonlySet<string>;
	/** Whether every family shows its signals, as while filtering. */
	opened: boolean;
	toggle: (key: string) => void;
	address: (name: string) => string;
	now: number;
}): JSX.Element {
	const polling = signals.filter(
		(each) => each.probe?.state === "running" || each.probe?.state === "idle",
	).length;
	return (
		<PageSection
			aria-label={`project ${project}`}
			title={project}
			aside={
				<span className="font-medium text-muted-foreground text-xs tabular-nums">
					{`${signals.length} ${signals.length === 1 ? "signal" : "signals"}${polling > 0 ? ` · ${polling} polling` : ""}`}
				</span>
			}
		>
			<GalleryGrid as="ul">
				{itemsOf(project, signals).map((item) =>
					item.kind === "signal" ? (
						<li key={item.signal.name} className="min-w-0">
							<SignalCard
								signal={item.signal}
								href={address(item.signal.name)}
								now={now}
							/>
						</li>
					) : (
						<Family
							key={item.namespace}
							item={item}
							open={opened || open.has(item.namespace)}
							onToggle={() => toggle(item.namespace)}
							address={address}
							now={now}
						/>
					),
				)}
			</GalleryGrid>
		</PageSection>
	);
}

/** A signal's card: its icon by how it stands, its name, and a line of status, last firing and subscribers. */
function SignalCard({
	signal,
	href,
	now,
}: {
	signal: SignalOverview;
	href: string;
	now: number;
}): JSX.Element {
	const status = statusOf(signal, now);
	const { namespace, leaf } = namespaceOf(signal.name);
	const { args } = callParts(signal.name);
	const subscribers = subscribersOf(signal);
	const line = [
		status.short,
		signal.raises[0] === undefined || signal.probe !== null
			? null
			: ago(signal.raises[0].at, now),
		subscribers === "none" ? null : subscribers,
	].filter((each) => each !== null);
	const { icon, tone } = faceOf(signal, status.tone);
	return (
		<GalleryCard
			href={href}
			aria-label={`signal ${signal.name}`}
			icon={icon}
			tone={tone}
			title={
				<span className="font-mono text-[13px]">
					{namespace !== leaf && (
						<span className="text-muted-foreground">{namespace}.</span>
					)}
					{leaf}
					{args.length > 0 && (
						<span className="ml-1.5 text-[11.5px] text-muted-foreground">
							{args.map(([key, value]) => `${key}: ${value}`).join(" · ")}
						</span>
					)}
				</span>
			}
			description={
				<span className={cn(status.tone === "broken" && "text-destructive")}>
					{line.join(" · ")}
				</span>
			}
			cornerCue={
				<>
					Inspect <ArrowUpRightIcon className="size-3" />
				</>
			}
			trailing={
				<>
					<Spark
						counts={raisesPerDay(signal.raises, now).map((day) => day.count)}
					/>
					<ChevronRightIcon className="size-4 text-muted-foreground sm:hidden" />
				</>
			}
		/>
	);
}

/** A signal's icon and tint: a clock for clocks, a poll script by how it stands, else a broadcast, tinted while something listens. */
function faceOf(
	signal: SignalOverview,
	tone: SignalTone,
): { icon: ReactNode; tone: IconBadgeTone } {
	if (tone === "broken") {
		return { icon: <TriangleAlertIcon />, tone: "rose" };
	}
	if (signal.name.startsWith("clock.")) {
		return { icon: <ClockIcon />, tone: "blue" };
	}
	if (signal.probe !== null) {
		return tone === "passed"
			? { icon: <CircleCheckIcon />, tone: "green" }
			: tone === "polling"
				? { icon: <ActivityIcon />, tone: "teal" }
				: { icon: <ActivityIcon />, tone: "neutral" };
	}
	if (tone === "removed") {
		return { icon: <RadioIcon />, tone: "neutral" };
	}
	const automations = signal.subscribers.some(
		(each) => each.kind === "automation" && each.live,
	);
	if (automations) {
		return { icon: <ZapIcon />, tone: "green" };
	}
	return liveCount(signal) > 0
		? { icon: <RadioIcon />, tone: "amber" }
		: { icon: <RadioIcon />, tone: "neutral" };
}

/** A folded family: one card for its signals, opening to list them across the grid. */
function Family({
	item,
	open,
	onToggle,
	address,
	now,
}: {
	item: Extract<Item, { kind: "family" }>;
	open: boolean;
	onToggle: () => void;
	address: (name: string) => string;
	now: number;
}): JSX.Element {
	const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
	const latest = item.signals
		.map((each) => each.raises[0]?.at ?? "")
		.sort()
		.at(-1);
	const days = item.signals
		.map((each) => raisesPerDay(each.raises, now).map((day) => day.count))
		.reduce((sum, counts) => sum.map((count, at) => count + (counts[at] ?? 0)));
	const by = [
		...new Set(
			item.signals.flatMap((each) => each.raises.map((raise) => raise.by)),
		),
	];
	const subscribers = subscribersOf(...item.signals);
	const line = [
		`${item.signals.length} signals${by.length === 1 ? `, fired by ${by[0]}` : ""}`,
		latest === undefined || latest === "" ? null : ago(latest, now),
		subscribers === "none" ? null : subscribers,
	].filter((each) => each !== null);
	return (
		<>
			<li className="min-w-0">
				<GalleryCard
					onClick={onToggle}
					aria-expanded={open}
					aria-label={`${item.namespace}, ${item.signals.length} signals`}
					icon={<LayersIcon />}
					tone="indigo"
					title={
						<span className="font-mono text-[13px]">
							<span className="text-muted-foreground">{item.namespace}.</span>*
						</span>
					}
					description={line.join(" · ")}
					trailing={
						<>
							<Spark counts={days} />
							<Chevron className="size-4 text-muted-foreground sm:ml-3" />
						</>
					}
				/>
			</li>
			{open && (
				<li className="min-w-0 sm:col-span-2">
					<ul
						aria-label={`${item.namespace} signals`}
						className="grid grid-cols-1 gap-2.5 border-border border-l-2 pl-3 sm:grid-cols-2"
					>
						{item.signals.map((signal) => (
							<li key={signal.name} className="min-w-0">
								<SignalCard
									signal={signal}
									href={address(signal.name)}
									now={now}
								/>
							</li>
						))}
					</ul>
				</li>
			)}
		</>
	);
}

/** Firings per day over the week as small bars, today darkest. */
function Spark({ counts }: { counts: number[] }): JSX.Element {
	const most = Math.max(1, ...counts);
	const total = counts.reduce((sum, count) => sum + count, 0);
	return (
		<span
			role="img"
			aria-label={`${total} ${total === 1 ? "firing" : "firings"} in 7 days`}
			className="flex h-4.5 w-[54px] items-end gap-0.5 max-sm:hidden"
		>
			{counts.map((count, at) => (
				<span
					// biome-ignore lint/suspicious/noArrayIndexKey: the days are fixed, oldest first
					key={at}
					className={cn(
						"w-1.5 rounded-[2px]",
						count === 0
							? "h-0.5 bg-muted-foreground/30"
							: at === counts.length - 1
								? "bg-foreground"
								: "bg-muted-foreground/70",
					)}
					style={
						count === 0
							? undefined
							: { height: `${Math.max(12, (count / most) * 100)}%` }
					}
				/>
			))}
		</span>
	);
}

/** A tone's dot: a pulsing ring while polling, green for passed, red for broken, a ring once stopped. */
export function StatusDot({
	tone,
	className,
}: {
	tone: SignalTone;
	className?: string;
}): JSX.Element {
	return (
		<span
			aria-hidden
			className={cn(
				"size-2 shrink-0 rounded-full",
				tone === "polling" && "bg-info ring-[3px] ring-info/25",
				tone === "passed" && "bg-success",
				tone === "broken" && "bg-destructive ring-[3px] ring-destructive/20",
				tone === "quiet" && "bg-muted-foreground/45",
				(tone === "stopped" || tone === "removed") &&
					"border-[1.5px] border-muted-foreground/60",
				className,
			)}
		/>
	);
}

/** "2 waiting", "1 automation", "2 waiting · 1 automation", or "none". */
function subscribersOf(...signals: SignalOverview[]): string {
	const live = signals.flatMap((each) =>
		each.subscribers.filter((sub) => sub.live),
	);
	const waits = live.filter((sub) => sub.kind === "wait").length;
	const tasks = live.filter((sub) => sub.kind === "task").length;
	const automations = live.length - waits - tasks;
	const parts = [
		waits > 0 ? `${waits} waiting` : null,
		tasks > 0 ? `${tasks} ${tasks === 1 ? "task" : "tasks"}` : null,
		automations > 0
			? `${automations} ${automations === 1 ? "automation" : "automations"}`
			: null,
	].filter((each) => each !== null);
	return parts.length === 0 ? "none" : parts.join(" · ");
}

/** `signals` by project, a project with anything live first, then the one fired most lately. */
function projectsOf(
	signals: SignalOverview[],
): [project: string, signals: SignalOverview[]][] {
	const byProject = new Map<string, SignalOverview[]>();
	for (const each of signals) {
		byProject.set(each.project, [...(byProject.get(each.project) ?? []), each]);
	}
	const latest = (members: SignalOverview[]) =>
		members
			.map((each) => each.raises[0]?.at ?? "")
			.sort()
			.at(-1) ?? "";
	return [...byProject].sort(
		([one, first], [other, second]) =>
			Number(second.some(isLive)) - Number(first.some(isLive)) ||
			latest(second).localeCompare(latest(first)) ||
			one.localeCompare(other),
	);
}

/** A project's lines: a family for each namespace below the project's with more than one signal, the live first. */
function itemsOf(project: string, signals: SignalOverview[]): Item[] {
	const items = namespacesOf(signals).flatMap((group): Item[] =>
		group.namespace !== project && group.signals.length > 1
			? [{ kind: "family", namespace: group.namespace, signals: group.signals }]
			: group.signals.map((signal) => ({ kind: "signal", signal })),
	);
	const live = (item: Item) =>
		item.kind === "signal" ? isLive(item.signal) : item.signals.some(isLive);
	return items.sort((one, other) => Number(live(other)) - Number(live(one)));
}
