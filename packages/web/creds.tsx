import type { CredPolicy, CredRequest, Provider } from "@splates/server/creds";
import { KeyRoundIcon, PlusIcon } from "lucide-react";
import { type JSX, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card, CardList } from "#web/components/ui/card.tsx";
import { cn } from "#web/lib/utils.ts";
import { dismissCred, type KeptCreds, keptCreds, saveCred } from "./api";
import { ClearedRow } from "./cleared-creds";
import { ReadFailed } from "./countdown";
import { RequestBody } from "./cred-how";
import { Paste } from "./cred-paste";
import { PolicyPicker, policiesEqual } from "./cred-policy";
import { ProviderPicker, ScopeChip } from "./cred-scope";
import { GalleryGrid, IconBadge } from "./gallery-card";
import { AddCred, KeptRow } from "./kept-creds";
import { CardGridSkeleton } from "./loading-skeleton";
import { PageHeaderCta } from "./page-header";
import { useReading } from "./page-readings";
import { PageSection } from "./page-section";
import { usePendingWrites } from "./pending";
import { TaskChip } from "./reference-chip";
import { TopBar } from "./top-bar";

/** The requests still waiting on the person. */
export function openRequests(requests: CredRequest[]): CredRequest[] {
	return requests.filter((each) => each.status === "open");
}
/** A request on the Creds page: what, for whom, what for, how to get it, the field. */
function RequestRow({
	request,
	project,
	providers,
	picked,
	onChanged,
}: {
	request: CredRequest;
	project: string;
	/** Who can keep it, for the person to pick from. */
	providers: Provider[];
	/** Whether the address set the page on it. */
	picked: boolean;
	onChanged: () => void;
}): JSX.Element {
	const [error, setError] = useState<string | null>(null);
	const [provider, setProvider] = useState<Provider>(request.provider);
	const [policy, setPolicy] = useState<CredPolicy>(request.policy);
	const writes = usePendingWrites();
	return (
		<Card
			render={<li />}
			aria-label={`requested ${request.name}`}
			data-cred={request.name}
			className={cn("border-warning/40", picked && "ring-2 ring-ring")}
		>
			<header className="flex min-w-0 items-center gap-3 px-3.5 pt-3">
				<IconBadge tone="amber">
					<KeyRoundIcon />
				</IconBadge>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<code
						title={request.name}
						className="min-w-0 truncate font-medium font-mono text-[13px] leading-[1.3]"
					>
						{request.name}
					</code>
					<span className="flex min-w-0 items-center gap-2 truncate text-muted-foreground text-xs">
						<ScopeChip
							scope={request.scope}
							project={project}
							provider={request.provider}
						/>
						{request.task !== null && (
							<span className="flex min-w-0 items-center gap-1.5">
								for <TaskChip task={request.task} inline />
							</span>
						)}
					</span>
				</div>
				<ProviderPicker
					providers={providers}
					provider={provider}
					onPick={setProvider}
				/>
			</header>
			<div className="[&>div]:px-3.5">
				<RequestBody request={request} />
			</div>
			<div className="flex flex-col gap-2 px-3.5 pb-3.5">
				<PolicyPicker policy={policy} task={request.task} onPick={setPolicy} />
				<Paste
					name={request.name}
					save={(value) =>
						saveCred(
							request.name,
							value,
							undefined,
							provider,
							policiesEqual(policy, request.policy) ? undefined : policy,
						)
					}
					onSaved={onChanged}
					besides={
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="text-muted-foreground"
							disabled={writes.pending()}
							onClick={() =>
								writes
									.run("dismiss", () => dismissCred(request.name))
									.then(onChanged)
									.catch((caught: Error) => setError(caught.message))
							}
						>
							Dismiss
						</Button>
					}
				/>
			</div>
			{error !== null && (
				<p role="alert" className="px-3.5 pb-3 text-destructive text-xs">
					{error}
				</p>
			)}
		</Card>
	);
}
/**
 * The Creds page: the creds agents asked for, each with how to get it and a
 * field to paste it in, then those the stores keep, by name. A value only
 * ever goes from here to a store.
 */
export function CredsPage({
	requests,
	project,
	cred = null,
}: {
	requests: CredRequest[];
	project: string;
	/** The cred the address sets the page on, by name, to scroll to and mark. */
	cred?: string | null;
}): JSX.Element {
	const open = openRequests(requests);
	const last = useReading("creds", () => ({ kept: null as KeptCreds | null }));
	const [kept, setKept] = useState(last.kept);
	const [error, setError] = useState<string | null>(null);
	const [adding, setAdding] = useState(false);
	const read = useCallback(() => {
		keptCreds()
			.then((read) => {
				last.kept = read;
				setKept(read);
				setError(null);
			})
			.catch((caught: Error) => setError(caught.message));
	}, [last]);
	// Read again whenever a request moves, as one filled from a thread does.
	const moved = JSON.stringify(requests);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `moved` is when to read again
	useEffect(read, [read, moved]);
	const page = useRef<HTMLElement>(null);
	// Once the creds are drawn: scroll to the cred, mark it, and for a request
	// put the cursor in its field, ready to paste.
	useEffect(() => {
		if (cred === null || kept === null) {
			return;
		}
		const row = [...(page.current?.querySelectorAll("[data-cred]") ?? [])].find(
			(each) => each.getAttribute("data-cred") === cred,
		);
		row?.scrollIntoView({ block: "center" });
		row?.querySelector<HTMLElement>("input, textarea")?.focus({
			preventScroll: true,
		});
	}, [cred, kept]);
	// A link to a cred nothing has asked for, kept, or cleared opens the form on its name.
	const unkept =
		cred !== null &&
		kept !== null &&
		!kept.kept.some((each) => each.name === cred) &&
		!kept.cleared.some((each) => each.name === cred) &&
		!open.some((each) => each.name === cred);
	const system = kept?.labels.system.device.replace(/ as ".*"$/, "") ?? null;

	return (
		<section
			ref={page}
			aria-label="creds"
			className="flex min-w-0 flex-col gap-8"
		>
			<TopBar
				title="Creds"
				primaryAction={
					<PageHeaderCta
						aria-expanded={adding}
						onClick={() => setAdding(!adding)}
					>
						<PlusIcon aria-hidden />
						Add credential
					</PageHeaderCta>
				}
			/>
			{open.length > 0 && (
				<PageSection title="Requested" count={open.length}>
					<ul className="flex flex-col gap-2.5">
						{open.map((request) => (
							<RequestRow
								key={`${request.name}:${request.requestedAt}`}
								request={request}
								project={project}
								providers={kept?.providers ?? [request.provider]}
								picked={request.name === cred}
								onChanged={read}
							/>
						))}
					</ul>
				</PageSection>
			)}
			<PageSection
				title="Kept"
				description={
					system !== null
						? `in ${system}. Values never come back to this page.`
						: undefined
				}
				count={kept === null ? undefined : kept.kept.length}
			>
				{(adding || unkept) && (
					<AddCred
						project={project}
						providers={kept?.providers ?? ["system"]}
						initial={
							unkept && !adding ? { name: cred, scope: "device" } : undefined
						}
						onAdded={() => {
							setAdding(false);
							read();
						}}
						onRemoved={() => setAdding(false)}
					/>
				)}
				{error !== null && <ReadFailed error={error} onRetry={read} />}
				{kept === null && error === null && (
					<CardGridSkeleton label="reading kept creds" header={false} />
				)}
				{kept !== null &&
					(kept.kept.length === 0 ? (
						<p className="text-muted-foreground text-sm">
							Nothing kept yet. Agents request what they need here, or add one.
						</p>
					) : (
						<GalleryGrid as="ul">
							{kept.kept.map((each) => (
								<KeptRow
									key={`${each.provider}:${each.scope}:${each.name}`}
									{...each}
									picked={each.name === cred}
									project={project}
									request={requests.find(
										(request) =>
											request.name === each.name &&
											request.scope === each.scope &&
											request.status === "saved",
									)}
									onChanged={read}
								/>
							))}
						</GalleryGrid>
					))}
			</PageSection>
			{kept !== null && kept.cleared.length > 0 && (
				<PageSection
					title="Cleared"
					description={
						system !== null
							? `Removed from ${system}. Instructions and live-window history kept for refilling and audits.`
							: "Removed from store. Instructions and live-window history kept for refilling and audits."
					}
					count={kept.cleared.length}
				>
					<Card>
						<CardList>
							{kept.cleared.map((each) => (
								<ClearedRow
									key={`${each.provider}:${each.scope}:${each.name}`}
									{...each}
									picked={each.name === cred}
									project={project}
									onChanged={read}
								/>
							))}
						</CardList>
					</Card>
				</PageSection>
			)}
		</section>
	);
}
