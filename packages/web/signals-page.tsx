import { BrushCleaningIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { type JSX, useEffect, useState } from "react";
import { Input } from "#web/components/ui/input.tsx";
import { cleanUpSignals } from "./api/signals";
import type { RunOpens } from "./automation-face";
import { HiddenSignals } from "./hidden-signals";
import { DetailFeedSkeleton } from "./loading-skeleton";
import { PageHeaderCta, PageHeaderIconButton } from "./page-header";
import { FilterPill, FilterPills, TopBarTab, TopBarTabs } from "./page-tabs";
import { RouteTrail } from "./route-trail";
import { checkFormOf, SignalCheckForm } from "./signal-check-form";
import { SignalDetail } from "./signal-detail";
import {
	type SignalFilter,
	SignalIndex,
	SignalIndexLoading,
} from "./signal-list";
import { SubscriptionsPanel } from "./subscriptions-panel";
import { type BarAction, TopBar } from "./top-bar";
import { useSignals } from "./use-signals";

/**
 * The Signals page, at `#signals`: the index of every signal, and at
 * `#signals/<name>` that signal on its own page.
 */
export function SignalsPage({
	onOpen,
	opens,
}: {
	/** Opens conversation `id`. */
	onOpen: (id: string) => void;
	/** Opens the task a subscription's run was for. */
	opens: RunOpens;
}): JSX.Element {
	const { signals, hidden, read, loaded } = useSignals();
	const [cleaned, setCleaned] = useState<number | null>(null);
	const at = useSignalsAddress();
	const [subscriptions, setSubscriptions] = useState<number | null>(null);
	const [searching, setSearching] = useState(false);
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<SignalFilter>("all");
	if (at.check !== null) {
		const probe = signals.find((each) => each.name === at.check)?.probe ?? null;
		return (
			<SignalCheckForm
				key={at.check}
				initial={checkFormOf(probe, at.check === NEW ? "" : at.check)}
				isNew={at.check === NEW}
				onBack={() => {
					location.hash =
						at.check === NEW ? "#signals" : signalAddress(at.check ?? "");
					void read();
				}}
			/>
		);
	}
	const chosen = signals.find((each) => each.name === at.signal);
	const index = at.signal === null && !at.subscriptions;
	const viewTabs =
		at.signal === null ? (
			<TopBarTabs label="signals views">
				<TopBarTab href="#signals" active={!at.subscriptions}>
					All signals
				</TopBarTab>
				<TopBarTab
					href={SUBSCRIPTIONS}
					active={at.subscriptions}
					// Held at a digit's width until counted, so the tab never grows.
					count={subscriptions ?? <span className="invisible">0</span>}
				>
					Subscriptions
				</TopBarTab>
			</TopBarTabs>
		) : null;
	const cleanUp: BarAction = {
		label: "Clean up idle",
		icon: <BrushCleaningIcon />,
		kebab: true,
		run: () => {
			void cleanUpSignals()
				.then((names) => setCleaned(names.length))
				.then(read);
		},
	};
	const filters = index ? (
		<div className="flex min-h-9 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
			<FilterPills label="signal filters">
				{FILTERS.map(([value, label]) => (
					<FilterPill
						key={value}
						active={filter === value}
						onClick={() => setFilter(value)}
					>
						{label}
					</FilterPill>
				))}
			</FilterPills>
			{searching && (
				<div className="relative min-w-0 max-sm:basis-full sm:w-60">
					<SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
					<Input
						autoFocus
						aria-label="Filter signals"
						placeholder="Filter signals"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Escape") {
								setQuery("");
								setSearching(false);
							}
						}}
						className="h-9 pl-9"
					/>
				</div>
			)}
		</div>
	) : undefined;
	const hiddenList = index ? (
		<>
			{cleaned !== null && (
				<p role="status" className="text-muted-foreground text-sm">
					{cleaned === 0
						? "Nothing was idle."
						: `Hid ${cleaned} idle ${cleaned === 1 ? "signal" : "signals"}.`}
				</p>
			)}
			<HiddenSignals hidden={hidden} onRevived={read} />
		</>
	) : null;
	return (
		<section aria-label="signals" className="flex min-w-0 flex-col gap-6">
			<TopBar
				title={
					at.signal === null ? (
						"Signals"
					) : (
						<RouteTrail
							items={[
								{
									label: "Signals",
									onClick: () => {
										location.hash = "#signals";
									},
								},
								{ label: at.signal },
							]}
						/>
					)
				}
				tabs={viewTabs}
				utility={
					index ? (
						<PageHeaderIconButton
							label={searching ? "Close search" : "Search signals"}
							aria-pressed={searching}
							onClick={() => {
								if (searching) {
									setQuery("");
								}
								setSearching(!searching);
							}}
						>
							{searching ? <XIcon /> : <SearchIcon />}
						</PageHeaderIconButton>
					) : undefined
				}
				primaryAction={
					at.signal === null ? (
						<PageHeaderCta
							title="New poll script"
							onClick={() => {
								location.hash = checkAddress(NEW);
							}}
						>
							<PlusIcon />
							Poll script
						</PageHeaderCta>
					) : undefined
				}
				filters={filters}
				actions={index ? [cleanUp] : []}
			/>
			{at.subscriptions && (
				<SubscriptionsPanel onCount={setSubscriptions} opens={opens} />
			)}
			{at.subscriptions ? null : at.signal !== null ? (
				chosen === undefined ? (
					loaded ? (
						<p className="text-muted-foreground text-sm">
							No signal {at.signal} in the last 7 days.
						</p>
					) : (
						<DetailFeedSkeleton label="reading the signal" />
					)
				) : (
					<SignalDetail
						key={chosen.name}
						signal={chosen}
						checkHref={checkAddress(chosen.name)}
						onOpen={onOpen}
						onChanged={read}
					/>
				)
			) : !loaded ? (
				<SignalIndexLoading />
			) : signals.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					Nothing has been raised, checked or waited on in the last 7 days.
				</p>
			) : (
				<SignalIndex
					signals={signals}
					address={signalAddress}
					query={query}
					filter={filter}
				/>
			)}
			{hiddenList}
		</section>
	);
}

/** The filter pills, in order. */
const FILTERS: [SignalFilter, string][] = [
	["all", "All"],
	["automations", "Automations"],
	["idle", "Idle"],
];

/** The address of the blank check form, `#signals/new`; no signal is named `new`, every name having a dot. */
const NEW = "new";

/** The address that shows signal `name`, `#signals/<name>`. */
function signalAddress(name: string): string {
	return `#signals/${encodeURIComponent(name)}`;
}

/** The address of signal `name`'s check form, `#signals/<name>/check`, or `#signals/new` for a blank one. */
function checkAddress(name: string): string {
	return name === NEW ? "#signals/new" : `${signalAddress(name)}/check`;
}

/** What the address shows: a check form (`new` for a blank one) or a signal, each null for none. */
interface SignalsAt {
	check: string | null;
	signal: string | null;
	/** Whether the Subscriptions tab shows. */
	subscriptions: boolean;
}

/** The address of the Subscriptions tab; no signal is named `subscriptions`, every name having a dot. */
const SUBSCRIPTIONS = "#signals/subscriptions";

export function signalsAt(hash: string): SignalsAt {
	if (hash === SUBSCRIPTIONS) {
		return { check: null, signal: null, subscriptions: true };
	}
	if (hash === "#signals/new") {
		return { check: NEW, signal: null, subscriptions: false };
	}
	const [, name, check] = hash.match(/^#signals\/([^/]+)(\/check)?$/) ?? [];
	if (name === undefined) {
		return { check: null, signal: null, subscriptions: false };
	}
	const decoded = decodeURIComponent(name);
	return check === undefined
		? { check: null, signal: decoded, subscriptions: false }
		: { check: decoded, signal: null, subscriptions: false };
}

function useSignalsAddress(): SignalsAt {
	const [at, setAt] = useState(() => signalsAt(location.hash));
	useEffect(() => {
		const changed = () => setAt(signalsAt(location.hash));
		window.addEventListener("hashchange", changed);
		return () => window.removeEventListener("hashchange", changed);
	}, []);
	return at;
}
