import type {
	Bump,
	Composed,
	ComposedTarget,
	Currents,
	Suggestion,
	SuggestionEntry,
	Suggestions,
} from "@splates/server/ship";
import { ChevronDownIcon } from "lucide-react";
import { type JSX, useState } from "react";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "./components/ui/collapsible";
import { ToggleGroup, ToggleGroupItem } from "./components/ui/toggle-group";
import { cn } from "./lib/utils";
import { PageSection } from "./page-section";
import { isBumpOverridden, nextVersion } from "./ship-version";

const BUMPS: readonly Bump[] = ["patch", "minor", "major"];

const CATEGORY_LABELS: Record<SuggestionEntry["category"], string> = {
	breaking: "Breaking",
	added: "Added",
	changed: "Changed",
	fixed: "Fixed",
};

/**
 * Shows `plan` as numbered groups run in order, each a card per target
 * shipping in it; the steps inside a target are left to the run page.
 */
export function ShipReview({
	plan,
	current = {},
	suggestions = {},
	planning = false,
	onOverride,
}: {
	plan: Composed;
	current?: Currents;
	suggestions?: Suggestions;
	planning?: boolean;
	onOverride?: (name: string, bump: Bump) => void;
}): JSX.Element {
	const byName = new Map(plan.targets.map((each) => [each.name, each]));
	const count = plan.waves.length;
	return (
		<div className="flex flex-col gap-3">
			{plan.waves.map((wave, index) => (
				<PageSection
					key={wave.join(" ")}
					label={`Group ${index + 1}`}
					as="h3"
					title={
						count > 1 || wave.length > 1
							? count > 1
								? `Group ${index + 1}`
								: `${wave.length} at the same time`
							: undefined
					}
					count={
						count > 1 && wave.length > 1
							? `· ${wave.length} at the same time`
							: undefined
					}
					className="gap-2"
				>
					{wave.map((name) => {
						const target = byName.get(name);
						return target === undefined ? null : (
							<TargetCard
								key={name}
								target={target}
								now={current[name]}
								suggestion={suggestions[name]}
								planning={planning}
								onOverride={onOverride}
							/>
						);
					})}
				</PageSection>
			))}
		</div>
	);
}

/**
 * One target's review card: its name, `current -> next` with a Suggested or
 * Overridden indicator, a quiet Override control (revealing `patch / minor /
 * major` plus one-tap Reset), a collapsible changelog preview, and any compose
 * error.
 */
function TargetCard({
	target,
	now,
	suggestion,
	planning,
	onOverride,
}: {
	target: ComposedTarget;
	now?: string;
	suggestion?: Suggestion;
	planning: boolean;
	onOverride?: (name: string, bump: Bump) => void;
}): JSX.Element {
	const [editing, setEditing] = useState(false);
	const [notesOpen, setNotesOpen] = useState(false);

	const activeBump = target.bump ?? suggestion?.bump;
	const nextVer = target.version ?? nextVersion(now, activeBump);
	const suggestedVer = nextVersion(now, suggestion?.bump);
	const overridden = isBumpOverridden(activeBump, suggestion);
	const canOverride =
		onOverride !== undefined &&
		activeBump !== undefined &&
		(suggestion !== undefined || target.bump !== undefined);
	const showPicker = canOverride && (editing || overridden);

	const entries = suggestion?.entries ?? [];
	const hasNotes =
		entries.length > 0 ||
		(suggestion?.notes !== undefined && suggestion.notes.trim() !== "");

	return (
		<Card
			render={<article />}
			aria-label={target.name}
			className="flex flex-col gap-2.5 px-4 py-3.5 shadow-none"
		>
			<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
					<span className="font-semibold text-sm">{target.name}</span>
					{now !== undefined && nextVer !== undefined ? (
						<span className="font-medium text-foreground text-sm tabular-nums">
							{now} <span className="text-muted-foreground">→</span> {nextVer}
						</span>
					) : (
						(target.version ?? target.bump) !== undefined && (
							<span className="font-normal text-muted-foreground text-xs">
								·{" "}
								{target.version === undefined
									? target.bump
									: `${target.version}${target.bump === undefined ? "" : ` (${target.bump})`}`}
							</span>
						)
					)}
					{suggestion !== undefined && (
						<span
							className={cn(
								"shrink-0 rounded-full px-2 py-0.5 font-medium text-[11px] leading-[1.2]",
								overridden
									? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
									: "bg-muted text-muted-foreground",
							)}
						>
							{overridden ? "Overridden" : "• Suggested"}
						</span>
					)}
				</div>
				{canOverride && (
					<div className="flex shrink-0 items-center gap-1.5">
						{overridden && suggestion !== undefined ? (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								disabled={planning}
								className="h-7 px-2 text-muted-foreground hover:text-foreground"
								onClick={() => {
									setEditing(false);
									onOverride(target.name, suggestion.bump);
								}}
							>
								Reset to {suggestedVer ?? suggestion.bump}
							</Button>
						) : editing ? (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								className="h-7 px-2 text-muted-foreground hover:text-foreground"
								onClick={() => setEditing(false)}
							>
								Close
							</Button>
						) : (
							<Button
								type="button"
								variant="outline"
								size="xs"
								disabled={planning}
								className="h-7 px-2.5 text-muted-foreground hover:text-foreground"
								onClick={() => setEditing(true)}
							>
								Override
							</Button>
						)}
					</div>
				)}
			</div>

			{showPicker && activeBump !== undefined && (
				<div className="flex flex-wrap items-center gap-2">
					<ToggleGroup
						aria-label={`${target.name}'s bump`}
						variant="outline"
						size="sm"
						spacing={0}
						value={[activeBump]}
						onValueChange={(value: string[]) => {
							const picked = BUMPS.find((each) => each === value[0]);
							if (picked !== undefined && picked !== activeBump) {
								onOverride(target.name, picked);
							}
						}}
					>
						{BUMPS.map((each) => {
							const preview = nextVersion(now, each);
							return (
								<ToggleGroupItem
									key={each}
									value={each}
									disabled={planning}
									className="tabular-nums data-pressed:bg-foreground data-pressed:text-background data-pressed:hover:bg-foreground data-pressed:hover:text-background pointer-coarse:h-9 pointer-coarse:px-3 pointer-coarse:text-sm"
								>
									{preview === undefined ? each : `${preview} ${each}`}
								</ToggleGroupItem>
							);
						})}
					</ToggleGroup>
				</div>
			)}

			{hasNotes && (
				<Collapsible
					open={notesOpen}
					onOpenChange={setNotesOpen}
					className="border-t pt-2.5"
				>
					<CollapsibleTrigger className="flex items-center gap-1 font-medium text-muted-foreground text-xs transition-colors hover:text-foreground">
						<span>
							{entries.length > 0
								? `${entries.length} changelog ${entries.length === 1 ? "entry" : "entries"}`
								: "Release notes"}
						</span>
						<ChevronDownIcon
							className={cn(
								"size-3.5 transition-transform",
								notesOpen && "rotate-180",
							)}
						/>
					</CollapsibleTrigger>
					<CollapsibleContent className="pt-2">
						{entries.length > 0 ? (
							<ul className="flex flex-col gap-1.5 text-xs">
								{entries.map((entry) => (
									<li key={entry.file} className="flex items-baseline gap-2.5">
										<span
											className={cn(
												"w-14 shrink-0 font-medium",
												entry.category === "breaking"
													? "text-amber-700 dark:text-amber-400"
													: "text-muted-foreground",
											)}
										>
											{CATEGORY_LABELS[entry.category]}
										</span>
										<span className="min-w-0 flex-1 text-foreground">
											{entry.summary}
										</span>
									</li>
								))}
							</ul>
						) : (
							<pre className="whitespace-pre-wrap font-sans text-foreground text-xs leading-relaxed">
								{suggestion?.notes}
							</pre>
						)}
					</CollapsibleContent>
				</Collapsible>
			)}

			{target.error !== undefined && (
				<p className="text-destructive text-xs">{target.error}</p>
			)}
		</Card>
	);
}
