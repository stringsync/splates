import type {
	ChangelogAttachment,
	ChangelogPage as ChangelogData,
	ChangelogGroup,
	ChangelogItem,
} from "@splates/server/changelog/browser";
import { useReactive, useResource } from "core/react";
import { type JSX, type ReactNode, useCallback, useEffect } from "react";
import {
	type ChangelogQuery,
	changelogMediaUrl,
	changelogPage,
} from "./api/changelog";
import {
	type ChangelogFeed,
	ChangelogFlow,
	type ChangelogShown,
} from "./changelog-flow";
import { Button } from "./components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "./components/ui/toggle-group";
import { ReadFailed } from "./countdown";
import { useNearEnd } from "./hooks/use-near-end";
import { DetailFeedSkeleton } from "./loading-skeleton";
import { useReading } from "./page-readings";
import { PageSection } from "./page-section";
import { TopBar } from "./top-bar";

/**
 * The Changelog page: one feed of every project folder that keeps a
 * `changelog/`, what waits to ship first and then releases by date, newest
 * first, with the pictures and code each change carries. It reads a page of
 * releases at a time, the next as the end comes into sight or on Show more.
 * A project's chip narrows it to that project, and tapping it again shows
 * them all. `load` reads a page, from the server by default.
 */
export function ChangelogPage({
	load = changelogPage,
}: {
	load?: (query: ChangelogQuery) => Promise<ChangelogData>;
} = {}): JSX.Element {
	const last = useReading<ChangelogShown>("changelog", () => ({
		projects: [],
		feed: undefined,
		picked: undefined,
	}));
	const flow = useResource(() => new ChangelogFlow(load, last), [load, last]);
	useEffect(() => {
		void flow.read();
	}, [flow]);
	const more = useCallback(() => void flow.more(), [flow]);
	const { projects, feed, loadingMore, failed, picked } = useReactive(
		flow,
		(each) => each.state,
		["changed"],
	);

	return (
		<>
			<TopBar
				title="Changelog"
				filters={
					projects.length > 1 ? (
						<ToggleGroup
							aria-label="Projects"
							variant="outline"
							size="sm"
							value={picked === undefined ? [] : [picked]}
							onValueChange={(value: string[]) => flow.pick(value[0])}
						>
							{projects.map((name) => (
								<ToggleGroupItem
									key={name}
									value={name}
									className="rounded-full px-3 data-pressed:bg-foreground data-pressed:text-background data-pressed:hover:bg-foreground data-pressed:hover:text-background"
								>
									{name}
								</ToggleGroupItem>
							))}
						</ToggleGroup>
					) : undefined
				}
			/>
			<div className="flex w-full min-w-0 flex-col">
				{failed !== undefined && feed === undefined && (
					<ReadFailed error={failed} onRetry={() => void flow.read()} />
				)}
				{feed === undefined && failed === undefined && (
					<DetailFeedSkeleton label="Reading changelog" blocks={3} />
				)}
				{feed !== undefined && projects.length === 0 && (
					<p className="text-muted-foreground text-sm">
						No project keeps a <Code>changelog/</Code> folder yet.
					</p>
				)}
				{feed !== undefined && projects.length > 0 && (
					<Feed feed={feed} loadingMore={loadingMore} onMore={more} />
				)}
				{failed !== undefined && feed !== undefined && (
					<p className="text-destructive text-sm">{failed}</p>
				)}
			</div>
		</>
	);
}

/** The projects' pending entries first, then the releases read so far. */
function Feed({
	feed,
	loadingMore,
	onMore,
}: {
	feed: ChangelogFeed;
	loadingMore: boolean;
	onMore: () => void;
}): JSX.Element {
	const hasMore = feed.next !== undefined;
	const end = useNearEnd(hasMore && !loadingMore);
	useEffect(() => {
		if (end.near) {
			onMore();
		}
	}, [end.near, onMore]);
	const empty = feed.releases.length === 0 && feed.pending.length === 0;
	return (
		<>
			{feed.pending.map((pending) => (
				<Row
					key={`${pending.project} unreleased`}
					project={pending.project}
					detail={
						pending.bump === undefined
							? "Unreleased"
							: `Unreleased · ${pending.bump}`
					}
				>
					<Groups groups={pending.groups} />
				</Row>
			))}
			{feed.releases.map((release) => (
				<Row
					key={`${release.project} ${release.version}`}
					project={release.project}
					detail={
						release.date === undefined
							? release.version
							: `${release.version} · ${formatDate(release.date)}`
					}
				>
					{release.intro !== "" && (
						<p className="text-muted-foreground text-sm">
							<Inline text={release.intro} />
						</p>
					)}
					<Groups groups={release.groups} />
				</Row>
			))}
			{hasMore && (
				<div className="border-border border-t py-2">
					<Button
						ref={end.ref}
						variant="ghost"
						size="sm"
						className="w-full text-muted-foreground"
						disabled={loadingMore}
						onClick={onMore}
					>
						Show more
					</Button>
				</div>
			)}
			{empty && (
				<p className="border-border border-t py-8 text-muted-foreground text-sm">
					Nothing logged yet.
				</p>
			)}
		</>
	);
}

function Row({
	project,
	detail,
	children,
}: {
	project: string;
	detail: string;
	children: ReactNode;
}): JSX.Element {
	return (
		<article
			aria-label={`${project} ${detail}`}
			className="border-border border-t py-7 md:grid md:grid-cols-[150px_minmax(0,1fr)] md:gap-10 md:py-9"
		>
			<header className="mb-4 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 md:sticky md:top-20 md:mb-0 md:flex-col md:self-start">
				<span className="font-semibold text-[15px]">{project}</span>
				<span className="text-muted-foreground text-xs">{detail}</span>
			</header>
			<div className="flex min-w-0 flex-col gap-6">{children}</div>
		</article>
	);
}

function Groups({ groups }: { groups: ChangelogGroup[] }): JSX.Element {
	return (
		<>
			{keyed(groups, (group) => group.title).map(([key, group]) => (
				<PageSection key={key} as="h3" title={group.title}>
					<ul className="flex flex-col gap-4">
						{keyed(group.items, (item) => item.text).map(([at, item]) => (
							<Item key={at} item={item} />
						))}
					</ul>
				</PageSection>
			))}
		</>
	);
}

function Item({ item }: { item: ChangelogItem }): JSX.Element {
	return (
		<li className="flex flex-col gap-3">
			<div className="flex items-start gap-2.5">
				<span
					aria-hidden="true"
					className="mt-2.5 size-1 shrink-0 rounded-full bg-muted-foreground/40"
				/>
				<div className="flex min-w-0 flex-1 flex-col gap-2 text-sm leading-relaxed">
					<Text text={item.text} />
				</div>
			</div>
			{item.attachments.length > 0 && (
				<div className="flex flex-col gap-3 pl-3.5">
					{keyed(item.attachments, (each) =>
						each.kind === "code" ? each.code : each.src,
					).map(([at, attachment]) => (
						<Attachment key={at} attachment={attachment} />
					))}
				</div>
			)}
		</li>
	);
}

function Text({ text }: { text: string }): JSX.Element {
	return (
		<>
			{keyed(text.split(/\n\s*\n/), (block) => block).map(([index, block]) => {
				const lines = block.split("\n");
				if (lines.every((line) => /^[-*]\s/.test(line))) {
					return (
						<ul key={index} className="ml-4 list-disc text-muted-foreground">
							{keyed(lines, (line) => line).map(([at, line]) => (
								<li key={at}>
									<Inline text={line.replace(/^[-*]\s+/, "")} />
								</li>
							))}
						</ul>
					);
				}
				return (
					<p key={index} className="text-muted-foreground">
						<Inline text={lines.join(" ")} />
					</p>
				);
			})}
		</>
	);
}

function Attachment({
	attachment,
}: {
	attachment: ChangelogAttachment;
}): JSX.Element {
	if (attachment.kind === "code") {
		return (
			<pre className="overflow-x-auto rounded-lg border border-border bg-muted/60 px-4 py-3 font-mono text-xs leading-relaxed">
				<code>{attachment.code}</code>
			</pre>
		);
	}
	return (
		<figure className="overflow-hidden rounded-xl border border-border bg-muted/40">
			<div className="flex justify-center bg-white p-3 md:p-5">
				<img
					src={changelogMediaUrl(attachment.src)}
					alt={attachment.alt}
					loading="lazy"
					className="block max-h-[320px] max-w-full object-contain"
				/>
			</div>
			{(attachment.alt !== "" || attachment.gif) && (
				<figcaption className="flex items-center justify-between gap-3 border-border border-t px-3.5 py-2 text-muted-foreground text-xs">
					<span className="min-w-0 truncate">{attachment.alt}</span>
					{attachment.gif && (
						<span className="shrink-0 font-mono text-[11px] uppercase tracking-wide">
							GIF
						</span>
					)}
				</figcaption>
			)}
		</figure>
	);
}

/** Draws `**bold**`, `` `code` `` and `[links](url)`; the rest stays text. */
export function Inline({ text }: { text: string }): JSX.Element {
	const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g);
	return (
		<>
			{keyed(parts, (part) => part).map(([index, part]) => {
				if (/^\*\*[^*]+\*\*$/.test(part)) {
					return (
						<strong key={index} className="font-semibold text-foreground">
							{part.slice(2, -2)}
						</strong>
					);
				}
				if (/^`[^`]+`$/.test(part)) {
					return <Code key={index}>{part.slice(1, -1)}</Code>;
				}
				const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
				if (link) {
					return (
						<a
							key={index}
							href={link[2]}
							target="_blank"
							rel="noreferrer"
							className="underline decoration-border underline-offset-2 hover:text-foreground"
						>
							{link[1]}
						</a>
					);
				}
				return part;
			})}
		</>
	);
}

function Code({ children }: { children: ReactNode }): JSX.Element {
	return (
		<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground">
			{children}
		</code>
	);
}

function formatDate(iso: string): string {
	const date = new Date(`${iso}T00:00:00Z`);
	return Number.isNaN(date.getTime())
		? iso
		: date.toLocaleDateString("en-US", {
				month: "short",
				day: "numeric",
				year: "numeric",
				timeZone: "UTC",
			});
}

/** Pairs each of `list` with a key from its content, counting repeats. */
function keyed<T>(
	list: readonly T[],
	name: (each: T) => string,
): [string, T][] {
	const seen = new Map<string, number>();
	return list.map((each) => {
		const base = name(each);
		const count = seen.get(base) ?? 0;
		seen.set(base, count + 1);
		return [count === 0 ? base : `${base}#${count}`, each];
	});
}
