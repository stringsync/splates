import type {
	Bump,
	Currents,
	Listed,
	Pick,
	Shippable,
	Shippables,
	Suggestion,
	Suggestions,
	Unshipped,
} from "@splates/server/ship";
import { GlobeIcon, PackageIcon, RocketIcon, Undo2Icon } from "lucide-react";
import type { JSX } from "react";
import { Badge } from "./components/ui/badge";
import { Card } from "./components/ui/card";
import { Checkbox } from "./components/ui/checkbox";
import { Input } from "./components/ui/input";
import {
	NativeSelect,
	NativeSelectOption,
} from "./components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "./components/ui/toggle-group";
import { GalleryGrid, IconBadge, type IconBadgeTone } from "./gallery-card";
import { cn } from "./lib/utils";
import { PageSection } from "./page-section";
import { BumpToggle } from "./ship-bump-toggle";
import { isBumpOverridden, nextVersion } from "./ship-version";

/**
 * What a picked target ships at: a bump, an exact `version` for a target
 * that takes artifact versions, or null for the target's own default (a
 * deploy that takes none, or a versioned target's default bump), or
 * `{ follow: true }` for a target that follows a dependency, shipping the
 * version that dependency releases.
 */
export type Choice = Bump | { version: string } | { follow: true } | null;

/** What is picked to ship: each target's name and its {@link Choice}. */
export type Picks = ReadonlyMap<string, Choice>;

/**
 * Picks what to ship from every target, given as a flat list: tap a line to
 * pick it, and choose patch, minor or major on a picked one that takes a
 * bump. A picked versioned target switches between a bump and an exact
 * version, its control wrapping under the name on a narrow screen. Each
 * change comes back through `onPicks` as the whole pick. An unpicked target
 * shows its unshipped count once `unshipped` has it, and a target
 * shows its current version under its name once `current` has it.
 */
export function ShipPickList({
	targets,
	unshipped = {},
	current = {},
	shippable = {},
	suggestions = {},
	loadingDetails = false,
	picks,
	onPicks,
}: {
	targets: readonly Listed[];
	unshipped?: Unshipped;
	current?: Currents;
	shippable?: Shippables;
	suggestions?: Suggestions;
	loadingDetails?: boolean;
	picks: Picks;
	onPicks: (picks: Picks) => void;
}): JSX.Element {
	const served = new Map(targets.map((each) => [each.plan.name, each]));
	// Following a dependency ticks its whole follow chain too, even with nothing unshipped.
	const withFollowed = (
		next: Map<string, Choice>,
		choice: Choice,
		of: string,
	) => {
		const seen = new Set<string>([of]);
		let current = of;
		let currentChoice: Choice | undefined = choice;
		while (isFollow(currentChoice)) {
			const followed = served.get(current)?.plan.follows;
			if (followed === undefined || seen.has(followed)) {
				break;
			}
			seen.add(followed);
			const dependency = served.get(followed);
			if (dependency === undefined) {
				break;
			}
			if (!next.has(dependency.plan.name)) {
				const depChoice = firstChoice(
					dependency,
					suggestions[dependency.plan.name],
				);
				next.set(dependency.plan.name, depChoice);
				currentChoice = depChoice;
			} else {
				currentChoice = next.get(dependency.plan.name);
			}
			current = dependency.plan.name;
		}
		return next;
	};
	const toggle = (target: Listed) => {
		const { name } = target.plan;
		const next = new Map(picks);
		if (next.has(name)) {
			next.delete(name);
			// What followed it ships the newest listed version instead.
			for (const [other, choice] of next) {
				if (
					typeof choice === "object" &&
					choice !== null &&
					"follow" in choice &&
					served.get(other)?.plan.follows === name
				) {
					next.set(other, { version: shippable[other]?.[0]?.version ?? "" });
				}
			}
		} else {
			const choice = firstChoice(target, suggestions[name]);
			next.set(name, choice);
			withFollowed(next, choice, name);
		}
		onPicks(next);
	};
	const choose = (name: string, to: Choice) => {
		onPicks(withFollowed(new Map(picks).set(name, to), to, name));
	};
	const groups = new Map<string, Listed[]>();
	for (const target of targets) {
		const group = groupOf(target);
		groups.set(group, [...(groups.get(group) ?? []), target]);
	}
	return (
		<div className="flex flex-col gap-6">
			{[...groups].map(([group, members]) => (
				<PageSection
					key={group}
					label={group}
					as="h3"
					title={group}
					aside={
						<span className="font-medium text-muted-foreground text-xs tabular-nums">
							{`${members.length} ${members.length === 1 ? "target" : "targets"}`}
						</span>
					}
				>
					<GalleryGrid as="ul">
						{members.map((target) => {
							const { name } = target.plan;
							const picked = picks.has(name);
							const choice = picks.get(name) ?? null;
							const versioned = target.plan.versioned === true;
							const deploy = target.plan.bump === undefined && !versioned;
							const count = unshipped[name];
							const now = current[name];
							const follows = target.plan.follows;
							const versions = shippable[name] ?? [];
							const suggestion =
								follows === undefined && !deploy
									? suggestions[name]
									: undefined;
							const activeBump =
								suggestion !== undefined
									? typeof choice === "string"
										? choice
										: suggestion.bump
									: undefined;
							const overridden = picked && isBumpOverridden(choice, suggestion);
							const nextVer = nextVersion(now, activeBump);
							const suggestedVer = nextVersion(now, suggestion?.bump);
							const own = picked
								? ownNotes({
										choice,
										now,
										versions,
										follows,
										released:
											follows === undefined
												? undefined
												: followedVersion(follows, served, picks),
									})
								: [];
							const notes = [
								deploy ? "deploy" : undefined,
								now !== undefined ? `current ${now}` : undefined,
								count === undefined ? undefined : sinceLastShip(count),
								...own,
								loadingDetails ? "loading" : undefined,
							].filter((note) => note !== undefined);
							const face = faceOf(target);
							const control =
								suggestion !== undefined
									? null
									: follows !== undefined
										? picked && (
												<FollowChoice
													target={target}
													choice={choice}
													versions={versions}
													onChoice={(to) => choose(name, to)}
												/>
											)
										: versioned
											? picked && (
													<VersionChoice
														target={target}
														choice={choice}
														onChoice={(to) => choose(name, to)}
													/>
												)
											: !deploy &&
												picked &&
												typeof choice === "string" && (
													<BumpToggle
														name={name}
														bump={choice}
														onBump={(to) => choose(name, to)}
													/>
												);
							return (
								<Card
									key={name}
									render={<li />}
									data-picked={picked || undefined}
									className={cn(
										"interactive-surface flex min-w-0 flex-col overflow-visible px-3.5 shadow-none",
										picked && "border-foreground ring-1 ring-foreground",
									)}
								>
									<div className="flex min-h-[62px] min-w-0 items-center gap-3">
										<Checkbox
											checked={picked}
											onCheckedChange={() => toggle(target)}
											aria-label={name}
										/>
										{/* The card is the line's wide tap target; the checkbox is what a keyboard or reader uses. */}
										<span
											aria-hidden="true"
											onClick={() => toggle(target)}
											className="flex min-w-0 flex-1 cursor-pointer select-none items-center gap-3 self-stretch py-3"
										>
											<IconBadge tone={face.tone}>{face.icon}</IconBadge>
											<span className="flex min-w-0 flex-1 flex-col gap-0.5">
												<span className="flex min-w-0 items-center justify-between gap-2">
													<span className="flex min-w-0 items-center gap-2">
														<span
															className={cn(
																"truncate text-[14px] leading-[1.3]",
																picked ? "font-semibold" : "font-medium",
															)}
														>
															{name}
														</span>
														{picked &&
															typeof choice === "object" &&
															choice !== null &&
															"follow" in choice && (
																<Badge variant="secondary">
																	follows {follows}
																</Badge>
															)}
													</span>
													{picked && suggestion !== undefined && (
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
												</span>
												{/* Always a line high, so a count or version coming in never moves the cards. */}
												{suggestion !== undefined ? (
													<span className="min-h-[17px] truncate text-[12.5px] text-muted-foreground leading-[1.35]">
														{now !== undefined && nextVer !== undefined ? (
															<>
																<span
																	className={cn(
																		"tabular-nums",
																		picked && "font-medium text-foreground",
																	)}
																>
																	{now} → {nextVer}
																</span>
																{overridden ? (
																	<>
																		{" · "}
																		suggested {suggestedVer ?? suggestion.bump}
																	</>
																) : picked ? (
																	suggestion.reason ? (
																		<> · {suggestion.reason}</>
																	) : null
																) : (
																	<>
																		{" · "}Suggested
																		{suggestion.reason
																			? ` · ${suggestion.reason}`
																			: ""}
																	</>
																)}
															</>
														) : (
															[
																overridden
																	? `${activeBump} · suggested ${suggestion.bump}`
																	: picked
																		? activeBump
																		: `Suggested ${suggestion.bump}`,
																!overridden && suggestion.reason
																	? suggestion.reason
																	: undefined,
																loadingDetails ? "loading" : undefined,
															]
																.filter((part) => part !== undefined)
																.join(" · ")
														)}
													</span>
												) : (
													<span
														className={cn(
															"min-h-[17px] truncate text-[12.5px] leading-[1.35]",
															count !== undefined && count > 100
																? "text-warning"
																: "text-muted-foreground",
														)}
													>
														{notes.join(" · ")}
													</span>
												)}
											</span>
										</span>
									</div>
									{control && (
										<div className="flex min-w-0 items-center pb-3 pl-[76px]">
											{control}
										</div>
									)}
								</Card>
							);
						})}
					</GalleryGrid>
				</PageSection>
			))}
		</div>
	);
}

/** Placeholder cards the size of the list's, held while the targets are first read so nothing shifts. */
export function ShipPickLoading(): JSX.Element {
	return (
		<section
			aria-label="reading the targets"
			aria-busy="true"
			className="flex flex-col gap-3"
		>
			<span className="h-[18px] w-20 rounded bg-muted" />
			<GalleryGrid>
				{[0, 1, 2, 3].map((each) => (
					<Card
						key={each}
						className="flex h-[64px] flex-row items-center gap-3 px-3.5 shadow-none"
					>
						<span className="size-4 shrink-0 rounded bg-muted" />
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

/** A target's icon and tint: a package for a release, a rocket for a deploy, an undo arrow for a rollback. */
export function faceOf({ plan }: Listed): {
	icon: JSX.Element;
	tone: IconBadgeTone;
} {
	if (/rollback/i.test(plan.name)) {
		return { icon: <Undo2Icon />, tone: "amber" };
	}
	if (plan.bump !== undefined || plan.name.startsWith("@")) {
		return { icon: <PackageIcon />, tone: "violet" };
	}
	return plan.versioned === true
		? { icon: <RocketIcon />, tone: "teal" }
		: { icon: <GlobeIcon />, tone: "blue" };
}

/**
 * The choice a target is picked at first: its suggested bump when one is
 * known, its own bump or default, or an empty version for a versioned target
 * that resolves none by itself.
 */
export function firstChoice({ plan }: Listed, suggestion?: Suggestion): Choice {
	if (plan.follows !== undefined) {
		return { follow: true };
	}
	if (suggestion !== undefined && (plan.bump !== undefined || plan.versioned)) {
		return suggestion.bump;
	}
	if (plan.versioned && plan.version === undefined && !plan.bump) {
		return { version: "" };
	}
	return plan.bump ?? null;
}

/** Whether every picked exact version has been typed in. */
export function chosen(picks: Picks): boolean {
	return [...picks.values()].every(
		(choice) =>
			choice === null ||
			typeof choice === "string" ||
			"follow" in choice ||
			choice.version.trim() !== "",
	);
}

/** The picks as the plan and start routes take them. */
export function picksOf(picks: Picks): Pick[] {
	return [...picks].map(([name, choice]) =>
		choice === null
			? { name }
			: typeof choice === "string"
				? { name, bump: choice }
				: "follow" in choice
					? { name, follow: true as const }
					: { name, version: choice.version.trim() },
	);
}

/** The count as a line: "717 commits since last ship". */
function sinceLastShip(count: number): string {
	return count === 0
		? "up to date"
		: `${count} ${count === 1 ? "commit" : "commits"} since last ship`;
}

/**
 * The group a target sits under: the program of the command that serves it,
 * so every target one project's commands list shares a heading.
 */
function groupOf({ command }: Listed): string {
	const program = command.split(/\s+/)[0] ?? command;
	return program.split("/").at(-1) ?? program;
}

const DEFAULT = "default";

/**
 * A versioned target's Bump | Version switch, then its bump or a version
 * field: on the row beside the name, or on a line of its own under it on a
 * narrow screen.
 */
function VersionChoice({
	target,
	choice,
	onChoice,
}: {
	target: Listed;
	choice: Choice;
	onChoice: (choice: Choice) => void;
}): JSX.Element {
	const { name, version } = target.plan;
	const exact =
		choice !== null && typeof choice === "object" && "version" in choice;
	return (
		<div className="flex w-full min-w-0 items-center gap-2">
			<ToggleGroup
				aria-label={`${name}'s bump or version`}
				variant="outline"
				size="sm"
				spacing={0}
				value={[exact ? "version" : "bump"]}
				onValueChange={(value: string[]) => {
					const to = value[0];
					if (to === "version" && !exact) {
						onChoice({ version: "" });
					} else if (to === "bump" && exact) {
						onChoice(version === undefined ? "patch" : null);
					}
				}}
			>
				{(["bump", "version"] as const).map((each) => (
					<ToggleGroupItem
						key={each}
						value={each}
						className="data-pressed:bg-foreground data-pressed:text-background data-pressed:hover:bg-foreground data-pressed:hover:text-background pointer-coarse:h-9 pointer-coarse:px-3 pointer-coarse:text-sm"
					>
						{each === "bump" ? "Bump" : "Version"}
					</ToggleGroupItem>
				))}
			</ToggleGroup>
			{exact && "version" in choice ? (
				<Input
					aria-label={`${name}'s version`}
					placeholder="version"
					value={choice.version}
					onChange={(event) => onChoice({ version: event.target.value })}
					className="h-7 min-w-0 flex-1 sm:w-28 sm:flex-none"
				/>
			) : (
				<BumpToggle
					name={name}
					bump={typeof choice === "string" ? choice : null}
					// The target's own default bump, shown by the version it resolves to.
					{...(version !== undefined && {
						own: { value: DEFAULT, label: `default · ${version}` },
					})}
					onBump={(to) => onChoice(to)}
					className="min-w-0 flex-1 sm:flex-none"
				/>
			)}
		</div>
	);
}

const FOLLOW = "follow:";

/**
 * A follower's version dropdown, "Follow <dependency>" first, then each
 * version it may ship with its note; a version no list has yet can be typed
 * when the list is empty.
 */
function FollowChoice({
	target,
	choice,
	versions,
	onChoice,
}: {
	target: Listed;
	choice: Choice;
	versions: readonly Shippable[];
	onChoice: (choice: Choice) => void;
}): JSX.Element {
	const { name, follows } = target.plan;
	const following =
		choice !== null && typeof choice === "object" && "follow" in choice;
	const picked =
		choice !== null && typeof choice === "object" && "version" in choice
			? choice.version
			: "";
	return (
		<div className="flex w-full min-w-0 items-center gap-2">
			<NativeSelect
				size="sm"
				aria-label={`${name}'s version`}
				value={following ? FOLLOW : picked}
				onChange={(event) =>
					onChoice(
						event.target.value === FOLLOW
							? { follow: true }
							: { version: event.target.value },
					)
				}
				className="min-w-0 flex-1 sm:flex-none"
			>
				<NativeSelectOption value={FOLLOW}>Follow {follows}</NativeSelectOption>
				{versions.map((each) => (
					<NativeSelectOption key={each.version} value={each.version}>
						{each.version}
						{each.note === undefined ? "" : ` · ${each.note}`}
					</NativeSelectOption>
				))}
				{picked !== "" && !versions.some((each) => each.version === picked) && (
					<NativeSelectOption value={picked}>{picked}</NativeSelectOption>
				)}
			</NativeSelect>
		</div>
	);
}

function isFollow(choice: Choice | undefined): boolean {
	return (
		choice !== null &&
		choice !== undefined &&
		typeof choice === "object" &&
		"follow" in choice
	);
}

/**
 * The version a followed target will release: its picked exact version, what
 * the target it follows will release across chained followers, or its plan's
 * default version.
 */
function followedVersion(
	start: string,
	served: ReadonlyMap<string, Listed>,
	picks: Picks,
): string | undefined {
	const seen = new Set<string>();
	let name: string | undefined = start;
	while (name !== undefined && !seen.has(name)) {
		seen.add(name);
		const choice = picks.get(name);
		if (choice !== null && choice !== undefined && typeof choice === "object") {
			if ("version" in choice) {
				return choice.version === "" ? undefined : choice.version;
			}
			if ("follow" in choice) {
				name = served.get(name)?.plan.follows;
				continue;
			}
		}
		return served.get(name)?.plan.version;
	}
	return undefined;
}

/**
 * The row subtitle's version change for a picked follower: `current →
 * picked`, with the item's note, or what the followed dependency will
 * release.
 */
function ownNotes({
	choice,
	now,
	versions,
	released,
	follows,
}: {
	choice: Choice;
	now: string | undefined;
	versions: readonly Shippable[];
	released: string | undefined;
	follows: string | undefined;
}): string[] {
	if (follows === undefined || choice === null || typeof choice !== "object") {
		return [];
	}
	const from = now === undefined ? "" : `v${now.replace(/^v/, "")} → `;
	if ("follow" in choice) {
		return [
			released === undefined
				? `${from}once ${follows} deploys`
				: `${from}${released}, once ${follows} deploys`,
		];
	}
	if ("version" in choice && choice.version !== "") {
		const note = versions.find((each) => each.version === choice.version)?.note;
		return [`${from}${choice.version}`, ...(note === undefined ? [] : [note])];
	}
	return [];
}
