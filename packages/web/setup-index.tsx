import type { AreaProgress } from "@splates/server/setup";
import {
	CircleCheckIcon,
	DatabaseIcon,
	GlobeIcon,
	ListChecksIcon,
	MicIcon,
	ShipIcon,
	SparklesIcon,
	TriangleAlertIcon,
	Undo2Icon,
} from "lucide-react";
import type { JSX, ReactNode } from "react";
import { cn } from "#web/lib/utils.ts";
import { AgentIcon } from "./agent-icons";
import {
	GalleryCard,
	GalleryCardAction,
	GalleryGrid,
	type IconBadgeTone,
} from "./gallery-card";
import { PageSection } from "./page-section";

/** Ids of the agent setup areas, to show first, in this order. */
export const AGENT_JOURNEYS = ["claude", "codex", "kimi", "antigravity"];

/**
 * The setup index: a calm gallery card per area, "Set up Claude" and the
 * like, the agents first, each with its area's icon and a status pill: Done
 * once its steps are all done, how many to fix while one has something to
 * put right, else how far it is. A done card still opens, to review or redo
 * it.
 */
export function SetupIndex({
	areas,
	onSelect,
	onUndo,
	heading,
}: {
	areas: readonly AreaProgress[];
	onSelect: (id: string) => void;
	/** Lists the areas as one group under this heading, in the order given. */
	heading?: string;
	/** Asks to undo an area with a step done or started; none hides Undo. */
	onUndo?: (id: string) => void;
}): JSX.Element {
	return (
		<nav
			aria-label="setup areas"
			className="flex w-full min-w-0 flex-col gap-6"
		>
			{(heading === undefined ? ordered(areas) : [[...areas]]).map(
				(group, at) => (
					<PageSection
						key={group[0]?.id}
						title={
							heading ??
							(at === 0 && group[0] && AGENT_JOURNEYS.includes(group[0].id)
								? "Run agents"
								: "Set up more")
						}
						aside={
							<span className="text-muted-foreground text-xs tabular-nums">
								{group.filter((area) => area.complete).length} of {group.length}{" "}
								set up
							</span>
						}
					>
						<GalleryGrid as="ul">
							{group.map((area) => (
								<AreaCard
									key={area.id}
									area={area}
									onSelect={onSelect}
									onUndo={onUndo}
								/>
							))}
						</GalleryGrid>
					</PageSection>
				),
			)}
		</nav>
	);
}

/** How far an area is, as a line under its name. */
function progressLine(area: AreaProgress): string {
	const warned = area.steps.filter((step) => step.warning !== null).length;
	const line = doneLine(area);
	const extras =
		area.extras === 0
			? line
			: `${line}, ${area.extras} optional ${area.extras === 1 ? "step" : "steps"}`;
	return warned === 0 ? extras : `${extras}, ${warned} to put right`;
}

function doneLine(area: AreaProgress): string {
	if (area.complete) {
		return area.done === area.steps.length ? "All steps done" : "Set up";
	}
	if (area.done === 0 && !area.undoable) {
		return area.steps.length === 1 ? "1 step" : `${area.steps.length} steps`;
	}
	return `${area.done} of ${area.steps.length} steps done`;
}

function AreaCard({
	area,
	onSelect,
	onUndo,
}: {
	area: AreaProgress;
	onSelect: (id: string) => void;
	onUndo?: (id: string) => void;
}): JSX.Element {
	const undoable = area.undoable && onUndo !== undefined;
	return (
		<li className="min-w-0">
			<GalleryCard
				icon={<AreaIcon id={area.id} title={area.title} />}
				tone={AREA_TONES[area.id] ?? "neutral"}
				className="h-full cursor-pointer has-[[data-area-open]:focus-visible]:ring-2 has-[[data-area-open]:focus-visible]:ring-ring"
				title={
					// Stretched over the whole card, so a click anywhere opens it;
					// Undo sits above it.
					<button
						type="button"
						data-area-open
						aria-label={`Set up ${area.title}`}
						title={progressLine(area)}
						className="cursor-pointer text-left outline-none after:absolute after:inset-0 after:rounded-xl"
						onClick={() => onSelect(area.id)}
					>
						{area.title}
						{area.optional && (
							<span className="ml-1.5 font-normal text-[11.5px] text-muted-foreground">
								Optional
							</span>
						)}
					</button>
				}
				description={area.purpose}
				trailing={
					<span className="flex items-center gap-1.5">
						{undoable && (
							<GalleryCardAction
								aria-label={`Undo ${area.title}`}
								className="relative z-10 gap-1 text-muted-foreground [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:focus-visible:opacity-100 [@media(hover:hover)]:group-hover/gallery-card:opacity-100 [&_svg]:size-3"
								onClick={() => onUndo?.(area.id)}
							>
								<Undo2Icon aria-hidden /> Undo
							</GalleryCardAction>
						)}
						<AreaStatus area={area} />
					</span>
				}
			/>
		</li>
	);
}

/** Each area's badge color, the agents in their makers' hues. */
const AREA_TONES: Record<string, IconBadgeTone> = {
	claude: "amber",
	codex: "neutral",
	kimi: "indigo",
	antigravity: "blue",
	"remote-access": "teal",
	replica: "violet",
	dictation: "rose",
	ships: "blue",
	"auto-pick": "green",
};

const AREA_ICONS: Record<string, ReactNode> = {
	"remote-access": <GlobeIcon />,
	replica: <DatabaseIcon />,
	dictation: <MicIcon />,
	ships: <ShipIcon />,
	"auto-pick": <SparklesIcon />,
};

/** The area's icon: an agent's mark, or its own glyph, else a checklist. */
function AreaIcon({ id, title }: { id: string; title: string }): ReactNode {
	if (AGENT_JOURNEYS.includes(id)) {
		return <AgentIcon agent={id} name={title} />;
	}
	return AREA_ICONS[id] ?? <ListChecksIcon />;
}

/**
 * The pill after an area: Done when every step is, how many to fix while
 * one has something to put right, else how far it is.
 */
function AreaStatus({ area }: { area: AreaProgress }): JSX.Element {
	const warned = area.steps.filter((step) => step.warning !== null).length;
	const pill =
		"inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 font-medium text-[11.5px] tabular-nums [&_svg]:size-3";
	if (warned > 0) {
		return (
			<span
				className={cn(pill, "bg-warning/15 text-warning")}
				title={progressLine(area)}
			>
				<TriangleAlertIcon aria-hidden /> {warned} to fix
			</span>
		);
	}
	if (area.complete) {
		return (
			<span
				className={cn(pill, "bg-success/12 text-success")}
				title={progressLine(area)}
			>
				<CircleCheckIcon aria-hidden /> Done
			</span>
		);
	}
	return (
		<span
			className={cn(pill, "bg-muted text-muted-foreground")}
			title={progressLine(area)}
		>
			{area.done === 0 && !area.undoable
				? area.steps.length === 1
					? "1 step"
					: `${area.steps.length} steps`
				: `${area.done} of ${area.steps.length}`}
		</span>
	);
}

/** The areas in the order the index lists them: the agents, then the rest. */
function ordered(areas: readonly AreaProgress[]): AreaProgress[][] {
	const agents = AGENT_JOURNEYS.flatMap((id) =>
		areas.filter((area) => area.id === id),
	);
	const other = areas.filter((area) => !AGENT_JOURNEYS.includes(area.id));
	return [agents, other].filter((group) => group.length > 0);
}
