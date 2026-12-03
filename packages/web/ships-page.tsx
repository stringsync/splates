import type { Snapshot } from "@splates/server/tasks";
import { useReactive } from "core/react";
import { CheckIcon, HistoryIcon } from "lucide-react";
import { type JSX, useCallback, useEffect, useRef, useState } from "react";
import {
	dismissSuggestedRelease,
	shipCurrent,
	shipPlan,
	shipRuns,
	shipSuggestions,
	shipTargets,
	shipUnshipped,
	shipVersions,
	startShip,
} from "./api/ship";
import { Button } from "./components/ui/button";
import type { ConversationFeed } from "./conversation-feed";
import { PLANNER_COLUMN } from "./history-row";
import { cn } from "./lib/utils";
import { SHIP_HISTORY, shipRunAddress } from "./page-address";
import { PageHeaderIconButton } from "./page-header";
import { PageSection } from "./page-section";
import { RouteTrail } from "./route-trail";
import { ShipAgents } from "./ship-agents";
import { ShipAutoApprove } from "./ship-auto-approve";
import { ShipFlow } from "./ship-flow";
import { ShipHeading } from "./ship-heading";
import { backToShipDepth, shipDepth, useShipHistory } from "./ship-history";
import { ShipNeededFirst } from "./ship-needed-first";
import { ShipPastRuns, ShipRunList } from "./ship-past-runs";
import { chosen, ShipPickList, ShipPickLoading } from "./ship-pick-list";
import { ShipReview } from "./ship-review";
import { SHIP_BUS } from "./ship-run-bus";
import { ShipRunScreen } from "./ship-run-screen";
import { useSpawnedOf } from "./ship-spawned-of";
import { ShipSuggestedTray } from "./ship-suggested-tray";
import { ShipSupervise } from "./ship-supervise";
import { TopBar } from "./top-bar";
import {
	knownActiveShip,
	knownShippedActive,
	knownShipRuns,
} from "./use-ships-waiting";
import {
	markSuggestedReleaseDismissed,
	refreshSuggestedRelease,
	useSuggestedRelease,
} from "./use-suggested-release";

const TITLES = {
	pick: "Ships",
	needed: "Needed first",
	review: "Review",
};

/**
 * The Ships page: pick targets, add what they depend on, review the plan
 * and ship it. Given `run`, it shows that run live instead; `onRun` opens a
 * run once shipped, and `onClose` goes back to the pick, by default by moving
 * the page's address.
 */
export function ShipsPage({
	run = null,
	onRun = openRun,
	onClose = closeRun,
	snapshot = null,
	talk = null,
}: {
	/** The run shown, by id, or null for the pick. */
	run?: string | null;
	/** The project's board and tasks, for what a run spawned. */
	snapshot?: Snapshot | null;
	/** The project's conversations, for where what a run spawned stands. */
	talk?: ConversationFeed | null;
	onRun?: (id: string) => void;
	onClose?: () => void;
}): JSX.Element | null {
	const [flow] = useState(() => {
		const next = new ShipFlow({ plan: shipPlan, start: startShip });
		const known = knownShippedActive();
		if (known !== null) {
			if (known.status === "running") {
				next.underWay([known]);
			} else {
				next.newest(known);
			}
		}
		return next;
	});
	const {
		listing,
		failed,
		unshipped,
		current,
		shippable,
		suggestions,
		counting,
		readingVersion,
		readingSuggestions,
		picks,
		added,
		stage,
		planning,
		refused,
		starting,
		active,
		supervise,
		autoApprove,
	} = useReactive(flow, (flow) => flow.state, ["changed"]);
	const spawnedOf = useSpawnedOf(snapshot, talk);
	const suggestedRelease = useSuggestedRelease();
	const [dismissingSuggested, setDismissingSuggested] = useState(false);
	const depth = shipDepth(stage);
	// A failed ship stays shown, but only one under way holds the next back.
	const holding = active?.status === "running";
	const history = useShipHistoryRoute();
	const [openingRun, setOpeningRun] = useState<string | null>(() => {
		if (run !== null || location.hash === SHIP_HISTORY) {
			return null;
		}
		return knownActiveShip()?.id ?? null;
	});
	// Wait for the fast active-run check before showing the target picker when
	// the nav poll has not already reported whether a ship is active.
	const [checkingActive, setCheckingActive] = useState<boolean>(
		() =>
			run === null &&
			location.hash !== SHIP_HISTORY &&
			knownShipRuns() === null,
	);
	const initialRun = useRef(run);
	const initialOpeningRun = useRef(openingRun);
	const mounted = useRef(true);
	const opened = useRef(run !== null || openingRun !== null);
	const readRuns = useRef(false);
	const loadedPicker = useRef(false);
	const shownRun = run ?? openingRun;
	const shouldLoadPicker = shownRun === null && !history && !checkingActive;
	useShipHistory(flow, depth);
	useEffect(() => {
		if (run !== null && openingRun !== null) {
			setOpeningRun(null);
		}
	}, [run, openingRun]);
	const readUnderWay = useCallback(
		(opening: boolean) => {
			readRuns.current = true;
			const stamp = flow.reading();
			let settled = false;
			const finish = () => {
				if (opening && !settled) {
					settled = true;
					if (mounted.current) {
						setCheckingActive(false);
					}
				}
			};
			shipRuns({ running: true }).then((runs) => {
				flow.underWay(runs, stamp);
				// Opening the page while a ship runs goes to it, once.
				const running = runs.find((each) => each.status === "running");
				if (opening && running !== undefined && !opened.current) {
					opened.current = true;
					if (mounted.current && location.hash === "#ships") {
						if (onRun === openRun) {
							setOpeningRun(running.id);
						}
						onRun(running.id);
					}
				}
				if (running === undefined && (!opening || !opened.current)) {
					// With none running, the newest run goes to its recap once, until seen.
					shipRuns({ limit: 1 }).then((all) => {
						const latest = all.at(0);
						flow.newest(latest, stamp);
						if (
							opening &&
							(latest?.status === "failed" ||
								(latest?.status === "done" &&
									latest.recapSeen === undefined)) &&
							!opened.current &&
							mounted.current &&
							location.hash === "#ships"
						) {
							opened.current = true;
							if (onRun === openRun) {
								setOpeningRun(latest.id);
							}
							onRun(latest.id);
						}
						finish();
					}, finish);
					return;
				}
				finish();
			}, finish);
		},
		[flow, onRun],
	);
	useEffect(() => {
		mounted.current = true;
		if (initialOpeningRun.current !== null) {
			onRun(initialOpeningRun.current);
		} else if (initialRun.current === null && location.hash !== SHIP_HISTORY) {
			readUnderWay(true);
		}
		const off = [
			SHIP_BUS.on("run", ({ state }) => flow.moved(state)),
			// Back after the stream dropped, a ship may have ended unsaid: read again.
			SHIP_BUS.on("open", (again) => {
				if (again) {
					readUnderWay(false);
				}
			}),
		];
		return () => {
			mounted.current = false;
			for (const unlisten of off) {
				unlisten();
			}
		};
	}, [flow, onRun, readUnderWay]);
	useEffect(() => {
		if (!shouldLoadPicker || loadedPicker.current) {
			return;
		}
		loadedPicker.current = true;
		shipTargets().then(
			(listing) => {
				flow.listed(listing);
				// The server's last listing shows at once; the fresh one replaces it.
				if (listing.stale) {
					shipTargets({ fresh: true }).then(
						(fresh) => flow.listed(fresh),
						() => {},
					);
				}
			},
			(error: unknown) => flow.unlisted(error),
		);
		// Counted apart, so a slow or failing count never holds the targets.
		shipUnshipped().then(
			(counts) => flow.counted(counts),
			() => flow.counted({}),
		);
		// Read apart too: a slow registry never holds the targets or a ship.
		shipCurrent().then(
			(versions) => flow.versioned(versions),
			() => flow.versioned({}),
		);
		shipVersions().then(
			(versions) => flow.shippables(versions),
			() => flow.shippables({}),
		);
		shipSuggestions().then(
			(found) => flow.suggested(found),
			() => flow.suggested({}),
		);
		if (!readRuns.current) {
			readUnderWay(false);
		}
	}, [shouldLoadPicker, flow, readUnderWay]);

	const handleClose = () => {
		setOpeningRun(null);
		onClose();
	};
	if (shownRun === null && history) {
		return (
			<>
				<TopBar
					title={
						<RouteTrail
							items={[
								{ label: "Ships", onClick: handleClose },
								{ label: "History" },
							]}
						/>
					}
				/>
				<div className={cn(PLANNER_COLUMN, "gap-3")}>
					<ShipPastRuns />
				</div>
			</>
		);
	}

	if (shownRun !== null) {
		return (
			<>
				<TopBar
					title={
						<RouteTrail
							items={[
								{ label: "Ships", onClick: handleClose },
								{ label: "Shipping" },
							]}
						/>
					}
				/>
				<div className={cn(PLANNER_COLUMN, "gap-3")}>
					<ShipRunScreen
						key={shownRun}
						id={shownRun}
						spawned={spawnedOf}
						agents={<ShipAgents id={shownRun} talk={talk} />}
					/>
				</div>
			</>
		);
	}

	if (checkingActive) {
		return null;
	}

	return (
		<>
			<TopBar
				title={
					stage.at === "pick" ? (
						TITLES.pick
					) : (
						<RouteTrail
							items={[
								{
									label: TITLES.pick,
									onClick: () => backToShipDepth(depth, 0),
								},
								...(stage.at === "review" && depth === 2
									? [
											{
												label: TITLES.needed,
												onClick: () => backToShipDepth(depth, 1),
											},
										]
									: []),
								{ label: TITLES[stage.at] },
							]}
						/>
					)
				}
				utility={
					stage.at === "pick" ? (
						<PageHeaderIconButton
							label="History"
							onClick={() => {
								location.hash = SHIP_HISTORY;
							}}
						>
							<HistoryIcon />
						</PageHeaderIconButton>
					) : undefined
				}
			/>
			<div
				className={cn(
					stage.at === "pick" ? "flex min-w-0 flex-col" : PLANNER_COLUMN,
					"gap-5",
				)}
			>
				{stage.at === "needed" && (
					<ShipHeading
						title="Ship these first?"
						line="Your picks depend on unshipped changes here. Unticked ones are skipped."
					/>
				)}
				{stage.at === "review" && (
					<ShipHeading
						title={`Ready to ship ${targets(stage.plan.targets.length)}`}
						line={
							stage.plan.waves.length > 1
								? `${stage.plan.waves.length} groups, in order: each starts once the one before is done.`
								: "Approve starts the ship."
						}
					/>
				)}
				{active !== null && (
					<PageSection title="Shipping now" as="h3">
						<ShipRunList runs={[active]} bar />
					</PageSection>
				)}
				{stage.at === "pick" && (
					<>
						{failed !== null && (
							<p className="text-destructive text-sm">
								Could not read the ship targets: {failed}
							</p>
						)}
						{listing === null && failed === null && <ShipPickLoading />}
						{listing !== null && listing.targets.length === 0 && (
							<p className="text-muted-foreground text-sm">
								No ship targets: list ship commands under <code>ships</code> in
								splates.config.ts.
							</p>
						)}
						{active !== null &&
							listing !== null &&
							listing.targets.length > 0 && (
								<PageSection title="Targets" as="h3" className="gap-0" />
							)}
						{!holding &&
							listing !== null &&
							listing.targets.length > 0 &&
							suggestedRelease !== null &&
							!suggestedRelease.dismissed &&
							suggestedRelease.targets.length > 0 && (
								<ShipSuggestedTray
									bundle={suggestedRelease}
									targets={listing.targets}
									current={current}
									suggestions={suggestions}
									planning={planning}
									dismissing={dismissingSuggested}
									onReview={() => {
										void flow.reviewSuggested(suggestedRelease);
									}}
									onDismiss={() => {
										if (dismissingSuggested || suggestedRelease.key === "") {
											return;
										}
										setDismissingSuggested(true);
										markSuggestedReleaseDismissed(suggestedRelease.key);
										void dismissSuggestedRelease(suggestedRelease.key)
											.catch(() => refreshSuggestedRelease())
											.finally(() => {
												if (mounted.current) {
													setDismissingSuggested(false);
												}
											});
									}}
								/>
							)}
						{listing !== null && listing.targets.length > 0 && (
							<ShipPickList
								targets={listing.targets}
								unshipped={unshipped}
								loadingDetails={
									counting || readingVersion || readingSuggestions
								}
								current={current}
								shippable={shippable}
								suggestions={suggestions}
								picks={picks}
								onPicks={(picks) => flow.pick(picks)}
							/>
						)}
						{listing?.errors.map((error) => (
							<p key={error.command} className="text-destructive text-sm">
								<code>{error.command}</code>: {error.error}
							</p>
						))}
					</>
				)}
				{stage.at === "needed" && listing !== null && (
					<ShipNeededFirst
						offered={stage.offered}
						targets={listing.targets}
						unshipped={unshipped}
						current={current}
						shippable={shippable}
						suggestions={suggestions}
						added={added}
						onAdded={(added) => flow.add(added)}
					/>
				)}
				{stage.at === "review" && (
					<ShipReview
						plan={stage.plan}
						current={current}
						suggestions={suggestions}
						planning={planning}
						onOverride={(name, bump) => {
							void flow.overrideBump(name, bump);
						}}
					/>
				)}
				{stage.at === "review" && (
					<ShipSupervise
						on={supervise.on}
						budget={supervise.budget}
						onOn={(on) => flow.supervising(on)}
						onFixes={(budget) => flow.fixes(budget)}
					/>
				)}
				{stage.at === "review" && (
					<ShipAutoApprove
						on={autoApprove}
						onOn={(on) => flow.autoApproving(on)}
					/>
				)}
				{refused !== null && (
					<p className="text-destructive text-sm">{refused}</p>
				)}
				{holding && (
					<p className="text-muted-foreground text-sm">
						One ship runs at a time: the next can start once this one ends.
					</p>
				)}
				{listing !== null && listing.targets.length > 0 && (
					<div className="sticky bottom-0 z-30 bg-background pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
						{stage.at === "pick" && (
							<Button
								block
								disabled={
									picks.size === 0 || !chosen(picks) || planning || holding
								}
								onClick={() => flow.next()}
							>
								{planning ? "Planning…" : "Next"}
							</Button>
						)}
						{stage.at === "needed" && (
							<Button
								block
								disabled={planning || !chosen(added)}
								onClick={() => flow.next()}
							>
								{planning ? "Planning…" : "Next"}
							</Button>
						)}
						{stage.at === "review" && (
							<Button
								block
								className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-600/90 dark:bg-emerald-600 dark:hover:bg-emerald-600/90"
								disabled={
									starting ||
									planning ||
									holding ||
									stage.plan.targets.some((each) => each.error !== undefined)
								}
								onClick={async () => {
									const started = await flow.ship();
									if (started !== null) {
										void refreshSuggestedRelease();
									}
									if (
										started !== null &&
										mounted.current &&
										location.hash === "#ships"
									) {
										// A read still in flight must not send the page elsewhere.
										opened.current = true;
										onRun(started.id);
									}
								}}
							>
								{starting ? (
									"Starting…"
								) : (
									<>
										<CheckIcon data-icon="inline-start" />
										Approve
									</>
								)}
							</Button>
						)}
					</div>
				)}
			</div>
		</>
	);
}

/** "1 target" or "3 targets". */
function targets(count: number): string {
	return count === 1 ? "1 target" : `${count} targets`;
}

/** Whether the address is `#ships/history`, kept as the hash changes. */
function useShipHistoryRoute(): boolean {
	const [on, setOn] = useState(() => location.hash === SHIP_HISTORY);
	useEffect(() => {
		const sync = () => setOn(location.hash === SHIP_HISTORY);
		window.addEventListener("hashchange", sync);
		return () => window.removeEventListener("hashchange", sync);
	}, []);
	return on;
}

/** Shows run `id`, at its own address, so a reload lands on it. */
function openRun(id: string): void {
	// Replaces the Review entry, so Back from the run is not the screen shipped.
	location.replace(shipRunAddress(id));
}

/** Back to the pick from a run. */
function closeRun(): void {
	location.hash = "#ships";
}
