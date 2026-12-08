import type {
	Group,
	Rig,
	RigsPage as RigsListing,
	RunView,
} from "@splates/server/rigs/browser";
import { useReactive, useResource } from "core/react";
import {
	BoxIcon,
	ChevronDownIcon,
	GaugeIcon,
	GlobeIcon,
	LayersIcon,
	PlayIcon,
	RefreshCwIcon,
	ServerIcon,
} from "lucide-react";
import { type JSX, type ReactNode, useEffect, useState } from "react";
import { renderAnsiLine } from "./ansi-line";
import {
	restartRun,
	rigLogoUrl,
	rigsPage,
	startRun,
	stopRun,
} from "./api/rigs";
import { ReadFailed } from "./countdown";
import { GalleryCard, GalleryGrid, type IconBadgeTone } from "./gallery-card";
import { cn } from "./lib/utils";
import { CardGridSkeleton } from "./loading-skeleton";
import { PageHeaderIconButton } from "./page-header";
import { useReading } from "./page-readings";
import { PageSection } from "./page-section";
import { FilterPill, FilterPills } from "./page-tabs";
import { RigRunPage } from "./rig-run-page";
import { RigStartDialog } from "./rig-start-dialog";
import { RunDot } from "./rig-state";
import { type RigsApi, RigsFlow } from "./rigs-flow";
import { RouteTrail } from "./route-trail";
import { TopBar } from "./top-bar";

const SERVER: RigsApi = { rigsPage, startRun, stopRun, restartRun };

/**
 * The Rigs page: the runs going now, each opening on its own page with its
 * links, log and stop, over the rigs the project's `rigs` commands declare,
 * grouped by the command that declares them, each started on main or a
 * task's worktree from a form of its options. `#rigs/<run>` opens a run.
 */
export function RigsPage({
	api = SERVER,
}: {
	/** Where it reads and stops runs; the server's by default. */
	api?: RigsApi;
} = {}): JSX.Element {
	const last = useReading("rigs", () => ({
		listing: null as RigsListing | null,
	}));
	const flow = useResource(() => new RigsFlow(api, last), [api, last]);
	useEffect(() => {
		const watching = flow.watch();
		return () => watching.dispose();
	}, [flow]);
	const { listing, failed, starting, quickStarting, stopping, refused } =
		useReactive(flow, (each) => each.state, ["changed"]);
	const open = useRunAddress();
	const opened = listing?.runs.find((run) => run.id === open) ?? null;
	const toList = () => {
		location.hash = LIST;
	};
	const [project, setProject] = useState<string | null>(null);
	const groups = listing?.groups ?? [];
	const shown =
		project !== null && groups.some((group) => group.name === project)
			? project
			: null;
	const refresh = () => void flow.refresh(true);

	return (
		<>
			<TopBar
				title={
					open === null ? (
						"Rigs"
					) : (
						<RouteTrail
							items={[
								{ label: "Rigs", onClick: toList },
								{
									label: opened === null ? "Run" : opened.label,
								},
							]}
						/>
					)
				}
				utility={
					open === null ? (
						<PageHeaderIconButton label="Read the rigs again" onClick={refresh}>
							<RefreshCwIcon />
						</PageHeaderIconButton>
					) : undefined
				}
				filters={
					open === null && groups.length > 1 ? (
						<FilterPills label="Rig projects">
							<FilterPill
								active={shown === null}
								onClick={() => setProject(null)}
							>
								All
							</FilterPill>
							{groups.map((group) => (
								<FilterPill
									key={group.name}
									active={shown === group.name}
									onClick={() => setProject(group.name)}
								>
									{group.label ?? group.name}
								</FilterPill>
							))}
						</FilterPills>
					) : undefined
				}
				actions={
					open === null
						? []
						: [
								{
									label: "Read the rigs again",
									icon: <RefreshCwIcon />,
									run: refresh,
								},
							]
				}
			/>
			<div className="flex w-full min-w-0 flex-col gap-6">
				{failed !== null && listing === null && (
					<ReadFailed error={failed} onRetry={refresh} />
				)}
				{listing === null && failed === null && (
					<CardGridSkeleton label="reading the rigs" />
				)}
				{listing !== null && open !== null && (
					<RunOrGone
						run={opened}
						stopping={
							opened !== null &&
							(opened.state === "stopping" || stopping.includes(opened.id))
						}
						refused={refused}
						onStop={(run) => {
							if (run.state === "exited") {
								toList();
							}
							void flow.stop(run.id);
						}}
						onRestart={(run) => flow.restart(run.id)}
						onAgain={(run) => {
							toList();
							void flow.again(run);
						}}
					/>
				)}
				{listing !== null && open === null && (
					<Listing
						listing={listing}
						project={shown}
						quickStarting={quickStarting}
						stopping={stopping}
						refused={refused}
						mainRun={(group, rig) => flow.mainRun(group, rig)}
						onQuickStart={(group, rig) => {
							void flow.quickStart(group, rig).then((id) => {
								if (id !== null) {
									location.hash = runAddress(id);
								}
							});
						}}
						onConfigure={(group, rig) => flow.startForm(group, rig)}
						onStop={(run) => void flow.stop(run.id)}
					/>
				)}
			</div>
			{starting !== null && listing !== null && (
				<RigStartDialog
					key={`${starting.group.name}/${starting.rig.name}`}
					group={starting.group.name}
					command={starting.group.command}
					rig={starting.rig}
					trees={listing.trees}
					tree={starting.tree}
					busy={flow.busy(starting.group.name, starting.rig.name)}
					presets={listing.presets}
					onPresets={(presets) => flow.presets(presets)}
					onStarted={(id) => {
						flow.started(id);
						location.hash = runAddress(id);
					}}
					onClose={() => flow.closeStart()}
				/>
			)}
		</>
	);
}

/** The address of the list, and of run `id` on its own page. */
const LIST = "#rigs";
const runAddress = (id: string) => `${LIST}/${encodeURIComponent(id)}`;

/** The run `hash` opens, or null for the list. */
function runIn(hash: string): string | null {
	const [, id] = hash.match(/^#rigs\/([^/]+)$/) ?? [];
	return id === undefined ? null : decodeURIComponent(id);
}

/** The run the address names, or a line saying it is gone. */
function RunOrGone({
	run,
	stopping,
	refused,
	onStop,
	onRestart,
	onAgain,
}: {
	run: RunView | null;
	stopping: boolean;
	/** Why the last restart was refused, if it was. */
	refused: string | null;
	onStop: (run: RunView) => void;
	onRestart: (run: RunView) => Promise<void>;
	onAgain: (run: RunView) => void;
}): JSX.Element {
	if (run === null) {
		return (
			<p className="text-muted-foreground text-sm">
				This run has stopped.{" "}
				<a href={LIST} className="underline underline-offset-2">
					Back to the rigs
				</a>
			</p>
		);
	}
	return (
		<>
			{refused !== null && (
				<p className="text-destructive text-sm">{refused}</p>
			)}
			<RigRunPage
				// A restart keeps the run's id, so its start time keys a fresh log.
				key={`${run.id}:${run.startedAt}`}
				run={run}
				stopping={stopping}
				onStop={() => onStop(run)}
				onRestart={() => onRestart(run)}
				onAgain={() => onAgain(run)}
			/>
		</>
	);
}

function Listing({
	listing,
	project,
	quickStarting,
	stopping,
	refused,
	mainRun,
	onQuickStart,
	onConfigure,
	onStop,
}: {
	listing: RigsListing;
	/** The project the pills picked, or null for all of them. */
	project: string | null;
	quickStarting: readonly string[];
	stopping: readonly string[];
	refused: string | null;
	mainRun: (group: string, rig: string) => RunView | null;
	onQuickStart: (group: Group, rig: Rig) => void;
	onConfigure: (group: Group, rig: Rig) => void;
	onStop: (run: RunView) => void;
}): JSX.Element {
	const label = (name: string) =>
		listing.groups.find((group) => group.name === name)?.label ?? name;
	// Exited runs sink below the live ones, which are what the user came for.
	const picked = listing.runs.filter(
		(run) => project === null || run.group === project,
	);
	const runs = [
		...picked.filter((run) => run.state !== "exited"),
		...picked.filter((run) => run.state === "exited"),
	];
	const groups = listing.groups.filter(
		(group) => project === null || group.name === project,
	);
	return (
		<>
			{refused !== null && (
				<p
					role="alert"
					className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-destructive text-sm"
				>
					{refused}
				</p>
			)}
			{runs.length > 0 && (
				<ActiveRuns
					runs={runs}
					groups={listing.groups}
					stopping={stopping}
					label={label}
					onStop={onStop}
				/>
			)}
			{listing.errors.map((each) => (
				<p
					key={each.command}
					className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"
				>
					<code className="font-mono text-xs">{each.command}</code> could not
					describe its rigs: {each.error}
				</p>
			))}
			{listing.groups.length === 0 && listing.errors.length === 0 ? (
				<NoRigs />
			) : (
				groups.map((group) => (
					<RigGroup
						key={group.name}
						group={group}
						quickStarting={quickStarting}
						mainRun={(rig) => mainRun(group.name, rig.name)}
						onQuickStart={(rig) => onQuickStart(group, rig)}
						onConfigure={(rig) => onConfigure(group, rig)}
					/>
				))
			)}
		</>
	);
}

/** The runs going now, and the exited ones after them, in a panel of their own above the rigs. */
function ActiveRuns({
	runs,
	groups,
	stopping,
	label,
	onStop,
}: {
	runs: RunView[];
	groups: readonly Group[];
	stopping: readonly string[];
	label: (group: string) => string;
	onStop: (run: RunView) => void;
}): JSX.Element {
	const live = runs.filter((run) => run.state !== "exited").length;
	return (
		<PageSection
			title={
				<span className="inline-flex items-center gap-2 text-foreground">
					{live > 0 && (
						<span aria-hidden className="size-1.5 rounded-full bg-success" />
					)}
					Active
				</span>
			}
			label="Active runs"
			count={runsTitle(runs)}
			className="rounded-2xl bg-muted/60 p-3.5"
		>
			<GalleryGrid as="ul">
				{runs.map((run) => {
					const rig = groups
						.find((group) => group.name === run.group)
						?.rigs.find((each) => each.name === run.rig) ?? {
						name: run.rig,
						label: run.label,
					};
					return (
						<li key={run.id} className="list-none">
							<RunCard
								run={run}
								group={label(run.group)}
								icon={rigIcon(rig)}
								tone={rigTone(rig)}
								stopping={run.state === "stopping" || stopping.includes(run.id)}
								onStop={() => onStop(run)}
							/>
						</li>
					);
				})}
			</GalleryGrid>
		</PageSection>
	);
}

/** A run as a card opening its page, with Stop while it is live. */
function RunCard({
	run,
	group,
	icon,
	tone,
	stopping,
	onStop,
}: {
	run: RunView;
	group: string;
	icon: ReactNode;
	tone: IconBadgeTone;
	stopping: boolean;
	onStop: () => void;
}): JSX.Element {
	const link = run.ports[0];
	const address =
		link === undefined
			? null
			: link.remote !== null
				? `${run.slot === null ? "" : `${run.slot.emoji} `}${bare(link.remote)}`
				: bare(link.local);
	const state = stopping ? "stopping" : run.state;
	const detail =
		state === "exited"
			? `Exited${run.exitCode === null ? "" : ` ${run.exitCode}`} · ${plain(run.lastLine ?? "")}`
			: state === "stopping"
				? "Stopping…"
				: state === "unhealthy"
					? `Unhealthy · ${run.health ?? ""}`
					: state === "starting"
						? "Starting…"
						: address;
	const exited = state === "exited";
	return (
		<GalleryCard
			icon={icon}
			tone={exited ? "neutral" : tone}
			className={cn("hover:bg-muted/40", exited && "opacity-75")}
			title={
				// The link stretches over the whole card so Stop can sit inside it without nesting a button in a link.
				<a
					href={runAddress(run.id)}
					aria-label={`${run.label} on ${run.tree}`}
					className="outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
				>
					{run.label}{" "}
					<span className="font-normal text-muted-foreground text-xs">on</span>{" "}
					<span className="font-mono font-normal text-[13px]">{run.tree}</span>
				</a>
			}
			description={
				<span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
					<RunDot state={state} />
					<span className="truncate">
						{group}
						{detail === null ? "" : ` · ${detail}`}
					</span>
				</span>
			}
			trailing={
				exited ? undefined : (
					<button
						type="button"
						aria-label={`Stop ${run.label} on ${run.tree}`}
						disabled={stopping}
						onClick={onStop}
						className="relative z-10 inline-flex h-8 items-center whitespace-nowrap rounded-md border border-border bg-secondary/70 px-2.5 font-medium text-[12px] text-foreground outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 sm:h-7"
					>
						{stopping ? "Stopping…" : "Stop"}
					</button>
				)
			}
		/>
	);
}

/** The rigs one command declares, as a calm gallery of cards with split Start/options controls. */
function RigGroup({
	group,
	quickStarting,
	mainRun,
	onQuickStart,
	onConfigure,
}: {
	group: Group;
	quickStarting: readonly string[];
	mainRun: (rig: Rig) => RunView | null;
	onQuickStart: (rig: Rig) => void;
	onConfigure: (rig: Rig) => void;
}): JSX.Element {
	const name = group.label ?? group.name;
	// A logo is declared per rig, but a project's rigs share one, so the heading takes the first.
	const marked = group.rigs.find((rig) => rig.logo !== undefined);
	return (
		<PageSection
			title={
				marked === undefined ? (
					name
				) : (
					<span className="inline-flex items-center gap-2">
						{/* A white backing in dark mode keeps dark marks such as vexml's note visible. */}
						<img
							src={rigLogoUrl(group.name, marked.name)}
							alt=""
							className="size-4.5 shrink-0 rounded-[5px] object-contain dark:bg-white dark:p-px"
						/>
						{name}
					</span>
				)
			}
			label={`rigs of ${name}`}
		>
			<GalleryGrid as="ul">
				{group.rigs.map((rig) => (
					<li key={rig.name} className="list-none">
						<GalleryCard
							icon={rigIcon(rig)}
							tone={rigTone(rig)}
							title={rig.label}
							description={rig.description}
							trailing={
								<RigSplitAction
									rig={rig}
									mainRun={mainRun(rig)}
									starting={quickStarting.includes(`${group.name}/${rig.name}`)}
									onQuickStart={() => onQuickStart(rig)}
									onConfigure={() => onConfigure(rig)}
								/>
							}
						/>
					</li>
				))}
			</GalleryGrid>
		</PageSection>
	);
}

/** Split card control: quick-start on main (or Open when running there) plus a chevron for branch/options. */
function RigSplitAction({
	rig,
	mainRun,
	starting,
	onQuickStart,
	onConfigure,
}: {
	rig: Rig;
	mainRun: RunView | null;
	starting: boolean;
	onQuickStart: () => void;
	onConfigure: () => void;
}): JSX.Element {
	return (
		<div
			data-slot="gallery-card-action"
			className="inline-flex h-8 shrink-0 items-stretch overflow-hidden rounded-md border border-border bg-secondary/70 sm:h-7"
		>
			{mainRun !== null ? (
				<a
					href={runAddress(mainRun.id)}
					aria-label={`Open ${rig.label} on main`}
					className="inline-flex items-center gap-1.5 whitespace-nowrap px-2.5 font-medium text-[12px] text-foreground outline-none transition-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
				>
					<span
						aria-hidden
						className={cn(
							"size-1.5 shrink-0 rounded-full",
							mainRun.state === "healthy" && "bg-success",
							mainRun.state === "starting" && "bg-info",
							mainRun.state === "unhealthy" && "bg-warning",
							mainRun.state === "stopping" && "bg-muted-foreground/60",
						)}
					/>
					Open
				</a>
			) : (
				<button
					type="button"
					aria-label={`Start ${rig.label} on main`}
					disabled={starting}
					onClick={onQuickStart}
					className="inline-flex items-center justify-center whitespace-nowrap px-2.5 font-medium text-[12px] text-foreground outline-none transition-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50"
				>
					{starting ? "Starting…" : "Start"}
				</button>
			)}
			<button
				type="button"
				aria-label={`Options for ${rig.label}`}
				title="Choose branch or options"
				onClick={onConfigure}
				className="inline-flex w-7 items-center justify-center border-border border-l text-muted-foreground outline-none transition-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:w-6"
			>
				<ChevronDownIcon className="size-3.5" aria-hidden />
			</button>
		</div>
	);
}

/** Icons a rig takes by a word in its name or label, first match winning. */
const RIG_ICONS: [RegExp, ReactNode][] = [
	[/play/i, <PlayIcon key="play" />],
	[/perf|bench/i, <GaugeIcon key="gauge" />],
	[/site|web|page/i, <GlobeIcon key="globe" />],
	[/stack|docker|compose/i, <BoxIcon key="box" />],
	[/conform|test|suite/i, <LayersIcon key="layers" />],
];

/** The icon a rig's name suggests, or a server. */
function rigIcon(rig: Pick<Rig, "name" | "label">): ReactNode {
	const words = `${rig.name} ${rig.label}`;
	return (
		RIG_ICONS.find(([pattern]) => pattern.test(words))?.[1] ?? <ServerIcon />
	);
}

const RIG_TONES: IconBadgeTone[] = [
	"blue",
	"green",
	"violet",
	"amber",
	"teal",
	"rose",
	"indigo",
];

/** A rig's tone, kept by its name. */
function rigTone(rig: Pick<Rig, "name">): IconBadgeTone {
	let hash = 0;
	for (const char of rig.name) {
		hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
	}
	return RIG_TONES[hash % RIG_TONES.length] ?? "neutral";
}

function NoRigs(): JSX.Element {
	return (
		<div className="flex flex-col gap-2 rounded-xl border border-dashed p-5 text-sm">
			<p className="font-medium">No rigs declared</p>
			<p className="text-muted-foreground">
				Name the commands that declare this project's dev servers in{" "}
				<code className="font-mono text-xs">splates.config.ts</code>, as{" "}
				<code className="font-mono text-xs">rigs: ["bin/app rig"]</code>. Each
				answers <code className="font-mono text-xs">describe</code> with its
				rigs and <code className="font-mono text-xs">start &lt;rig&gt;</code> to
				run one, listening on <code className="font-mono text-xs">PORT</code>.
			</p>
		</div>
	);
}

/** The run the address opens, following it as it changes. */
function useRunAddress(): string | null {
	const [open, setOpen] = useState(() => runIn(location.hash));
	useEffect(() => {
		const changed = () => setOpen(runIn(location.hash));
		window.addEventListener("hashchange", changed);
		return () => window.removeEventListener("hashchange", changed);
	}, []);
	return open;
}

/** "2 running", with "· 1 exited" after it when any has; "1 exited" when none runs. */
function runsTitle(runs: RunView[]): string {
	const exited = runs.filter((run) => run.state === "exited").length;
	const live = runs.length - exited;
	const parts = [
		...(live > 0 ? [`${live} running`] : []),
		...(exited > 0 ? [`${exited} exited`] : []),
	];
	return parts.join(" · ");
}

/** `href` without its scheme. */
function bare(href: string): string {
	return href.replace(/^https?:\/\//, "");
}

/** `line` as a terminal would show it, without its colours. */
function plain(line: string): string {
	return renderAnsiLine(line)
		.map((span) => span.text)
		.join("");
}
