import { age } from "@splates/server/age";
import type {
	RecSessionSummary,
	RecSessions,
} from "@splates/server/rec/browser";
import { SearchIcon, VideoIcon } from "lucide-react";
import { type JSX, useEffect, useState } from "react";
import { Input } from "#web/components/ui/input.tsx";
import { LoadingState } from "#web/pending.tsx";
import { recSessions, searchRecSessions } from "./api";
import { GalleryCard, GalleryGrid } from "./gallery-card";
import { PageSection } from "./page-section";
import { bytesText, clock } from "./rec-format";

const WEEK = 7 * 24 * 60 * 60 * 1000;

/**
 * Every saved session, newest first, under This week and Earlier; the search
 * narrows them by name or by what was said, and each card opens its session.
 */
export function RecHistory(): JSX.Element {
	const [store, setStore] = useState<RecSessions | null>(null);
	const [failed, setFailed] = useState(false);
	const [query, setQuery] = useState("");
	const [matches, setMatches] = useState<Set<string> | null>(null);
	useEffect(() => {
		recSessions().then(setStore, () => setFailed(true));
	}, []);
	useEffect(() => {
		if (query.trim() === "") {
			setMatches(null);
			return;
		}
		let live = true;
		const timer = setTimeout(() => {
			searchRecSessions(query).then(
				(found) => live && setMatches(new Set(found.map((each) => each.name))),
				() => live && setMatches(new Set()),
			);
		}, 200);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [query]);
	const shown = (store?.sessions ?? []).filter(
		(each) => matches === null || matches.has(each.name),
	);
	const recent = shown.filter((each) => Date.now() - each.startedAt < WEEK);
	const earlier = shown.filter((each) => !recent.includes(each));
	return (
		<PageSection label="history" className="gap-4">
			<div className="relative">
				<SearchIcon
					aria-hidden
					className="absolute top-2.5 left-2.5 size-4 text-muted-foreground"
				/>
				<Input
					aria-label="Search sessions"
					placeholder="Search names and what was said"
					className="pl-8"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
				/>
			</div>
			{store === null ? (
				failed ? (
					<p className="text-muted-foreground text-sm">
						Rec's sessions could not be read. Is rec installed?
					</p>
				) : (
					<LoadingState label="Loading sessions" />
				)
			) : shown.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					{store.sessions.length === 0
						? "No sessions yet."
						: "No session matches."}
				</p>
			) : (
				<>
					<Group title="This week" sessions={recent} />
					<Group title="Earlier" sessions={earlier} />
				</>
			)}
			{store !== null && <Usage store={store} />}
		</PageSection>
	);
}

function Usage({ store }: { store: RecSessions }): JSX.Element {
	const share = Math.min(1, store.totalSize / store.limit);
	return (
		<div className="flex flex-col gap-1 text-xs">
			<div
				role="progressbar"
				aria-label="Storage used"
				aria-valuemin={0}
				aria-valuemax={store.limit}
				aria-valuenow={store.totalSize}
				className="h-1.5 overflow-hidden rounded-full bg-muted"
			>
				<div
					className="h-full bg-primary"
					style={{ width: `${share * 100}%` }}
				/>
			</div>
			<span>
				{bytesText(store.totalSize)} of {bytesText(store.limit)}
			</span>
			<span className="text-muted-foreground">{store.policy}</span>
		</div>
	);
}

function Group({
	title,
	sessions,
}: {
	title: string;
	sessions: RecSessionSummary[];
}): JSX.Element | null {
	if (sessions.length === 0) {
		return null;
	}
	return (
		<PageSection title={title} count={sessions.length}>
			<GalleryGrid as="ul">
				{sessions.map((each) => {
					const meta = `${each.moments} ${each.moments === 1 ? "moment" : "moments"} · ${clock(each.length)} · ${bytesText(each.size)}`;
					return (
						<li key={each.name} aria-label={each.name} title={meta}>
							<GalleryCard
								href={`#rec/${encodeURIComponent(each.name)}`}
								icon={<VideoIcon />}
								tone="rose"
								title={
									<span className="font-mono text-[13px]">{each.name}</span>
								}
								description={
									each.topSaid !== undefined ? `“${each.topSaid}”` : meta
								}
								trailing={
									<time
										dateTime={new Date(each.startedAt).toISOString()}
										className="whitespace-nowrap text-[12px] text-muted-foreground"
									>
										{age(new Date(each.startedAt).toISOString())} ago
									</time>
								}
							/>
						</li>
					);
				})}
			</GalleryGrid>
		</PageSection>
	);
}
