import { type RecState, recPrompt } from "@splates/server/rec/browser";
import { useDisposerEffect, useReactive, useResource } from "core/react";
import { ChevronRightIcon, Circle, DicesIcon, HistoryIcon } from "lucide-react";
import {
	Fragment,
	type JSX,
	useContext,
	useEffect,
	useId,
	useState,
} from "react";
import { Badge } from "#web/components/ui/badge.tsx";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "#web/components/ui/collapsible.tsx";
import { Input } from "#web/components/ui/input.tsx";
import { Switch } from "#web/components/ui/switch.tsx";
import type { ConversationFeed } from "./conversation-feed";
import { Dispatching } from "./dispatching";
import { GalleryCard } from "./gallery-card";
import { DetailFeedSkeleton } from "./loading-skeleton";
import { useReading } from "./page-readings";
import { PageSection } from "./page-section";
import { RecAutoSendRow } from "./rec-auto-send-row";
import { RecCloudLogs } from "./rec-cloud-logs";
import { groupSources } from "./rec-groups";
import { RecHistory } from "./rec-history";
import { RecKeys } from "./rec-keys";
import { Live } from "./rec-live";
import { SavedRow } from "./rec-saved-row";
import { RecSession } from "./rec-session";
import { RecStartController } from "./rec-start-controller";
import { RouteTrail } from "./route-trail";
import { TopBar } from "./top-bar";

/**
 * The Rec page: opening a session, the history of saved ones (`#rec/history`)
 * and one session (`#rec/<name>`).
 */
export function RecPage({
	feed = null,
}: {
	feed?: ConversationFeed | null;
}): JSX.Element {
	const route = useRoute();
	const dispatching = useContext(Dispatching);
	if (route === null) {
		return <RecStart />;
	}
	return (
		<section aria-label="rec" className="flex min-w-0 flex-col gap-6">
			<TopBar
				title={
					<RouteTrail
						items={[
							{
								label: "Rec",
								onClick: () => {
									location.hash = "rec";
								},
							},
							...(route === HISTORY
								? [{ label: "History" }]
								: [
										{
											label: "History",
											onClick: () => {
												location.hash = `rec/${HISTORY}`;
											},
										},
										{ label: route },
									]),
						]}
					/>
				}
			/>
			{route === HISTORY ? (
				<RecHistory />
			) : (
				<RecSession
					name={route}
					sendToAgent={
						feed === null || dispatching === null
							? undefined
							: async (name) => {
									dispatching.open(
										dispatching.dispatch.prepare(recPrompt(name)),
									);
								}
					}
					gone={(renamedTo) => {
						location.hash =
							renamedTo === undefined
								? `rec/${HISTORY}`
								: `rec/${encodeURIComponent(renamedTo)}`;
					}}
				/>
			)}
		</section>
	);
}

const readRoute = () => location.hash.match(/^#rec\/([^/]+)$/)?.[1] ?? null;

/** The `<x>` of `#rec/<x>`, kept as the hash changes. */
function useRoute(): string | null {
	const [route, setRoute] = useState(readRoute);
	useEffect(() => {
		const sync = () => setRoute(readRoute());
		window.addEventListener("hashchange", sync);
		return () => window.removeEventListener("hashchange", sync);
	}, []);
	return route === null ? null : decodeURIComponent(route);
}

/** What `#rec/history` opens: every saved session. */
const HISTORY = "history";

/** What `#rec` shows: a name and what else to follow. */
function RecStart(): JSX.Element {
	const nameId = useId();
	const last = useReading("rec", () => ({
		state: undefined as RecState | undefined,
	}));
	const controller = useResource(
		() => new RecStartController(undefined, last),
		[last],
	);
	useDisposerEffect(
		(disposer) => disposer.use(controller.start()),
		[controller],
	);
	const {
		state,
		name,
		chosen,
		adding,
		opening,
		problem,
		outcome,
		summary,
		policy,
		followed,
		autoSendEnabled,
		autoSendAgent,
		autoSendCancelled,
		autoSendDispatched,
	} = useReactive(
		controller,
		(each) => ({
			state: each.state,
			name: each.name,
			chosen: each.chosen,
			adding: each.adding,
			opening: each.opening,
			problem: each.problem,
			outcome: each.outcome,
			summary: each.summary,
			policy: each.policy,
			followed: each.followedSources(),
			autoSendEnabled: each.autoSendEnabled,
			autoSendAgent: each.autoSendAgent,
			autoSendCancelled: each.autoSendCancelled,
			autoSendDispatched: each.autoSendDispatched,
		}),
		["changed"],
	);

	const autoSend = {
		enabled: autoSendEnabled,
		agent: autoSendAgent,
		cancelled: autoSendCancelled,
		dispatched: autoSendDispatched,
		onToggle: (enabled: boolean) => controller.setAutoSendEnabled(enabled),
		onPickAgent: (agent: typeof autoSendAgent) =>
			controller.setAutoSendAgent(agent),
		onCancelClip: (clipName: string) => controller.cancelAutoSend(clipName),
	};

	const available = state?.available === true;
	const groups = groupSources(state?.sources ?? [], state?.project);
	const running = state?.status.running === true;

	return (
		<section aria-label="rec" className="flex min-w-0 flex-col gap-6">
			<TopBar title="Rec" />
			<div className="flex min-w-0 flex-col gap-4">
				<GalleryCard
					href="#rec/history"
					icon={<HistoryIcon />}
					title="History"
					description={summary ?? null}
					trailing={
						<ChevronRightIcon
							aria-hidden
							className="size-4 text-muted-foreground"
						/>
					}
				/>
				{state !== undefined && !available && (
					<p role="alert" className="rounded-xl border p-4 text-sm">
						Rec is not on this server's PATH. It comes with splates: install{" "}
						<code>@stringsync/splates</code> globally (<code>bun add -g</code>)
						so its <code>rec</code> is on the PATH, then restart the server;
						until then Rec stays off. Rec needs Chrome and ffmpeg;{" "}
						<code>OPENAI_API_KEY</code> adds a transcript and{" "}
						<code>TYPESAFE_API_KEY</code> ranks the moments better. Run{" "}
						<code>rec skills add</code> in a project to teach its agent to read
						sessions.
					</p>
				)}
				{state?.here === false && (
					<p className="text-muted-foreground text-sm">
						Rec records on {state.host}, the machine running this server: Chrome
						opens there, so Rec only works in front of it.
					</p>
				)}
				{outcome !== undefined && <SavedRow outcome={outcome} />}
				{state === undefined ? (
					<DetailFeedSkeleton label="Loading rec" />
				) : running ? (
					<Live
						status={state.status}
						host={state.host}
						onClosed={() => controller.refreshState()}
						autoSend={autoSend}
					/>
				) : (
					<PageSection title="New session">
						<Card className="flex flex-col gap-4 p-4">
							<div className="grid gap-4">
								<div className="flex flex-col gap-1.5 text-sm">
									<label htmlFor={nameId} className="font-medium">
										Session name
									</label>
									<span className="flex gap-2">
										<Input
											id={nameId}
											value={name}
											onChange={(event) =>
												controller.setName(event.target.value)
											}
											className="flex-1 font-mono"
										/>
										<Button
											type="button"
											variant="secondary"
											size="icon"
											aria-label="Suggest another name"
											disabled={!available}
											onClick={() => controller.suggest()}
										>
											<DicesIcon />
										</Button>
									</span>
								</div>
							</div>
							<div className="flex flex-col gap-2 text-sm">
								<span className="font-medium">Also follow</span>
								{followed.length > 0 && (
									<ul className="flex flex-col divide-y rounded-md border px-3">
										{groups.map((group) => {
											const on = group.sources.filter(
												(each) => chosen[`docker:${each.name}`] ?? false,
											).length;
											const all = on === group.sources.length;
											return (
												<Fragment key={`group:${group.project}`}>
													<li className="-mx-3 flex items-center gap-3 bg-muted/40 px-3 py-2">
														<Badge variant="secondary">
															{group.project === "" ? "Docker" : "Compose"}
														</Badge>
														<span className="flex-1 truncate font-medium text-xs">
															{group.project === "" ? "Other" : group.project}
															<span className="ml-2 font-normal text-muted-foreground">
																{on} of {group.sources.length} on
															</span>
														</span>
														<Switch
															aria-label={`Follow every container in ${group.project === "" ? "Other" : group.project}`}
															checked={on > 0}
															className={
																on > 0 && !all ? "opacity-60" : undefined
															}
															onCheckedChange={() =>
																controller.toggleGroup(
																	group.sources.map((each) => each.name),
																	!all,
																)
															}
														/>
													</li>
													{group.sources.map((each) => (
														<li
															key={`docker:${each.name}`}
															className="flex items-center gap-3 py-2 pl-3"
														>
															<Badge variant="secondary">Docker</Badge>
															<span className="flex-1 truncate font-mono text-xs">
																{each.name}
															</span>
															<Switch
																aria-label={`Follow ${each.name}`}
																checked={chosen[`docker:${each.name}`] ?? false}
																onCheckedChange={(next) =>
																	controller.setSource(
																		`docker:${each.name}`,
																		next,
																	)
																}
															/>
														</li>
													))}
												</Fragment>
											);
										})}
										{followed
											.filter((each) => each.kind === "file")
											.map((each) => (
												<li
													key={`file:${each.name}`}
													className="flex items-center gap-3 py-2"
												>
													<Badge variant="secondary">File</Badge>
													<span className="flex-1 truncate font-mono text-xs">
														{each.name}
													</span>
													<Switch
														aria-label={`Follow ${each.name}`}
														checked={each.on}
														onCheckedChange={(next) =>
															controller.setSource(`file:${each.name}`, next)
														}
													/>
												</li>
											))}
									</ul>
								)}
								<RecCloudLogs
									logs={state?.logs ?? []}
									error={state?.logsError}
									chosen={chosen}
									choose={(sourceName, on) =>
										controller.setSource(`logs:${sourceName}`, on)
									}
								/>
								{state?.sourcesError !== undefined && (
									<span className="text-muted-foreground text-xs">
										Docker containers are not listed: {state.sourcesError}
									</span>
								)}
								{adding === undefined ? (
									<button
										type="button"
										className="w-fit text-muted-foreground text-xs hover:text-foreground"
										onClick={() => controller.startAddingFile()}
									>
										+ Follow a log file
									</button>
								) : (
									<form
										className="flex gap-2"
										onSubmit={(event) => {
											event.preventDefault();
											controller.commitFile();
										}}
									>
										<Input
											autoFocus
											value={adding}
											placeholder="/path/to/dev.log"
											onChange={(event) =>
												controller.setAddingFile(event.target.value)
											}
											className="font-mono"
										/>
										<Button type="submit" variant="secondary" size="sm">
											Add
										</Button>
									</form>
								)}
							</div>
							{policy !== undefined && (
								<Collapsible>
									<CollapsibleTrigger className="text-muted-foreground text-xs hover:text-foreground">
										Where sessions are kept
									</CollapsibleTrigger>
									<CollapsibleContent className="pt-1 text-muted-foreground text-xs">
										{policy}
									</CollapsibleContent>
								</Collapsible>
							)}
							<RecAutoSendRow {...autoSend} />
							<div className="flex items-center gap-3 border-t pt-4">
								<span className="flex min-w-0 flex-1 flex-col gap-0.5 text-muted-foreground text-xs">
									<span>
										Nothing records until you press Start in Chrome's side panel
										{state === undefined ? "." : ` on ${state.host}.`}
									</span>
									{problem !== undefined && (
										<span className="text-destructive">{problem}</span>
									)}
								</span>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => void controller.reset()}
								>
									Reset
								</Button>
								<Button
									className="rounded-md bg-destructive px-4 text-white hover:bg-destructive/90 dark:bg-destructive dark:hover:bg-destructive/90"
									variant="destructive"
									disabled={!available || opening || name.trim() === ""}
									onClick={() => void controller.open()}
								>
									<Circle className="size-3 fill-current" />
									Rec
								</Button>
							</div>
						</Card>
					</PageSection>
				)}
				<RecKeys />
			</div>
		</section>
	);
}
