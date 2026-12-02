import type {
	CredPolicy,
	CredRequest,
	Provider,
	Scope,
} from "@splates/server/creds";
import { EllipsisIcon, KeyRoundIcon, TimerIcon } from "lucide-react";
import { type JSX, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#web/components/ui/dropdown-menu.tsx";
import { Input } from "#web/components/ui/input.tsx";
import { cn } from "#web/lib/utils.ts";
import { clearCred, removeCred, saveCred, setCredPolicy } from "./api";
import { useWide } from "./app-nav";
import { touchItems } from "./board";
import { CredHistoryPanel } from "./cred-history";
import { RequestBody } from "./cred-how";
import { Paste } from "./cred-paste";
import {
	formatAliveSince,
	isEphemeral,
	PolicyPicker,
	policiesEqual,
	policyStripLabel,
} from "./cred-policy";
import { ProviderPicker, ScopeChip, scopeLabel } from "./cred-scope";
import { GalleryCardAction, IconBadge } from "./gallery-card";
import { usePendingWrites } from "./pending";

const DEFAULT_POLICY: CredPolicy = { kind: "keep" };

/**
 * A kept cred: its name, scope, and live-since time, with History and Replace,
 * plus How, Expiry, Clear value, and Remove. Ephemeral creds carry an amber
 * timer icon and an always-visible bottom strip showing their countdown/task
 * and a Clear value action on both desktop and phone.
 */
export function KeptRow({
	name,
	scope,
	provider = "system",
	savedBy,
	policy = DEFAULT_POLICY,
	aliveSince = null,
	project,
	request,
	picked = false,
	onChanged,
}: {
	name: string;
	scope: Scope;
	provider?: Provider;
	savedBy: string | null;
	policy?: CredPolicy;
	aliveSince?: string | null;
	historyCount?: number;
	project: string;
	/** The request it was saved for, saying what for and how to get it. */
	request?: CredRequest;
	/** Whether the address set the page on it. */
	picked?: boolean;
	onChanged: () => void;
}): JSX.Element {
	const wide = useWide();
	const [replacing, setReplacing] = useState(false);
	const [showing, setShowing] = useState(false);
	const [showingHistory, setShowingHistory] = useState(false);
	const [editingPolicy, setEditingPolicy] = useState(false);
	const [nextPolicy, setNextPolicy] = useState<CredPolicy>(policy);
	const [removing, setRemoving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const writes = usePendingWrites();
	const busy = writes.pending();
	const ephemeral = isEphemeral(policy);
	const linkedTask =
		(policy.kind === "task" ? policy.task : null) ?? request?.task ?? null;

	const remove = () =>
		busy
			? undefined
			: writes
					.run("remove", () => removeCred(name, scope, provider))
					.then(onChanged)
					.catch((caught: Error) => setError(caught.message));

	const clearValue = () =>
		busy
			? undefined
			: writes
					.run("clear", () => clearCred(name, scope, provider))
					.then(onChanged)
					.catch((caught: Error) => setError(caught.message));

	const savePolicy = () =>
		busy
			? undefined
			: writes
					.run("policy", () => setCredPolicy(name, scope, provider, nextPolicy))
					.then(() => {
						setEditingPolicy(false);
						setError(null);
						onChanged();
					})
					.catch((caught: Error) => setError(caught.message));

	const toggleReplacing = () => {
		const opening = !replacing;
		setReplacing(opening);
		if (opening) {
			setRemoving(false);
			setEditingPolicy(false);
			setNextPolicy(policy);
		}
	};

	const toggleEditingPolicy = () => {
		const opening = !editingPolicy;
		setEditingPolicy(opening);
		if (opening) {
			setRemoving(false);
			setReplacing(false);
			setNextPolicy(policy);
		}
	};

	const keep = (
		<Button variant="ghost" size="sm" onClick={() => setRemoving(false)}>
			Keep
		</Button>
	);
	const open =
		replacing || showing || showingHistory || editingPolicy || removing;
	return (
		<Card
			render={<li />}
			aria-label={name}
			data-cred={name}
			className={cn(
				"group/gallery-card interactive-surface flex min-w-0 flex-col gap-2 overflow-visible px-3.5 py-3 text-sm shadow-none",
				picked && "ring-2 ring-ring",
				// Open, it takes the grid's whole row, so its field or trail has room.
				open && "sm:col-span-2",
			)}
		>
			<div className="flex min-w-0 items-center gap-3">
				<IconBadge tone={ephemeral ? "amber" : "neutral"}>
					{ephemeral ? <TimerIcon /> : <KeyRoundIcon />}
				</IconBadge>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<code
						title={name}
						className="min-w-0 truncate font-medium font-mono text-[13px] leading-[1.3]"
					>
						{name}
					</code>
					<span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
						<ScopeChip scope={scope} project={project} provider={provider} />
						{aliveSince !== null && (
							<span className="truncate">
								alive since {formatAliveSince(aliveSince)}
							</span>
						)}
						{savedBy !== null && (
							<span className="truncate">saved by {savedBy}</span>
						)}
					</span>
				</div>
				{wide ? (
					removing ? (
						<span className="flex shrink-0 items-center gap-1">
							<Button
								variant="ghost"
								size="sm"
								className="text-destructive"
								disabled={busy}
								onClick={remove}
							>
								Remove {name}
							</Button>
							{keep}
						</span>
					) : (
						<span className="flex shrink-0 items-center gap-1">
							<span
								className={cn(
									"flex shrink-0 items-center",
									// Out of the way until hovered, so the name has the room.
									!open &&
										"hidden group-focus-within/gallery-card:flex group-hover/gallery-card:flex",
								)}
							>
								{request !== undefined && (
									<Button
										variant="ghost"
										size="sm"
										className="text-muted-foreground"
										aria-expanded={showing}
										onClick={() => setShowing(!showing)}
									>
										How
									</Button>
								)}
								<Button
									variant="ghost"
									size="sm"
									className="text-muted-foreground"
									aria-expanded={editingPolicy}
									onClick={toggleEditingPolicy}
								>
									Expiry
								</Button>
								{!ephemeral && (
									<Button
										variant="ghost"
										size="sm"
										className="text-muted-foreground"
										disabled={busy}
										onClick={clearValue}
									>
										Clear value
									</Button>
								)}
								<Button
									variant="ghost"
									size="sm"
									className="text-muted-foreground hover:text-destructive"
									onClick={() => setRemoving(true)}
								>
									Remove
								</Button>
							</span>
							<Button
								variant={showingHistory ? "secondary" : "ghost"}
								size="sm"
								className={cn(!showingHistory && "text-muted-foreground")}
								aria-expanded={showingHistory}
								onClick={() => setShowingHistory(!showingHistory)}
							>
								History
							</Button>
							<GalleryCardAction
								aria-expanded={replacing}
								onClick={toggleReplacing}
							>
								Replace
							</GalleryCardAction>
						</span>
					)
				) : (
					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<Button
									variant="ghost"
									size="icon"
									aria-label={`Actions on ${name}`}
									className="-mr-1.5 size-10 shrink-0 text-muted-foreground"
								/>
							}
						>
							<EllipsisIcon />
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className={`w-44 ${touchItems}`}>
							{request !== undefined && (
								<DropdownMenuItem onClick={() => setShowing(!showing)}>
									{showing ? "Hide how" : "How to get it"}
								</DropdownMenuItem>
							)}
							<DropdownMenuItem
								onClick={() => setShowingHistory(!showingHistory)}
							>
								{showingHistory ? "Hide history" : "History"}
							</DropdownMenuItem>
							<DropdownMenuItem onClick={toggleEditingPolicy}>
								Expiry
							</DropdownMenuItem>
							<DropdownMenuItem disabled={busy} onClick={clearValue}>
								Clear value
							</DropdownMenuItem>
							<DropdownMenuItem
								onClick={() => {
									setRemoving(false);
									setEditingPolicy(false);
									setNextPolicy(policy);
									setReplacing(true);
								}}
							>
								Replace
							</DropdownMenuItem>
							<DropdownMenuItem
								variant="destructive"
								onClick={() => {
									setReplacing(false);
									setEditingPolicy(false);
									setRemoving(true);
								}}
							>
								Remove
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
			{ephemeral && (
				<div className="flex items-center justify-between gap-2 border-border/60 border-t pt-2">
					<span className="inline-flex min-w-0 items-center truncate rounded-md bg-amber-500/14 px-2 py-0.5 font-medium text-[11.5px] text-amber-700 dark:text-amber-400">
						{policyStripLabel(policy)}
					</span>
					<button
						type="button"
						disabled={busy}
						onClick={clearValue}
						className="shrink-0 rounded px-1.5 py-0.5 font-medium text-foreground text-xs outline-none hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 max-md:min-h-8 max-md:px-2"
					>
						Clear value
					</button>
				</div>
			)}
			{!wide && removing && (
				// As a request's footer: the way out, then the red one last.
				<div className="flex justify-end gap-2 [&>button]:h-10 [&>button]:px-4">
					{keep}
					<Button
						variant="destructive"
						size="sm"
						aria-label={`Remove ${name}`}
						disabled={busy}
						onClick={remove}
					>
						Remove
					</Button>
				</div>
			)}
			{editingPolicy && (
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2">
					<PolicyPicker
						policy={nextPolicy}
						task={linkedTask}
						onPick={setNextPolicy}
					/>
					<div className="flex items-center gap-1.5">
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="text-muted-foreground"
							onClick={() => setEditingPolicy(false)}
						>
							Cancel
						</Button>
						<Button
							type="button"
							size="sm"
							disabled={busy || policiesEqual(nextPolicy, policy)}
							onClick={savePolicy}
						>
							Save expiry
						</Button>
					</div>
				</div>
			)}
			{showingHistory && (
				<CredHistoryPanel name={name} scope={scope} provider={provider} />
			)}
			{request !== undefined && (showing || replacing) && (
				<div className="-mx-3.5 [&>div]:px-3.5 [&>div]:py-1">
					<RequestBody request={request} />
				</div>
			)}
			{replacing && (
				<div className="flex flex-col gap-2">
					<PolicyPicker
						policy={nextPolicy}
						task={linkedTask}
						onPick={setNextPolicy}
					/>
					<Paste
						name={name}
						save={(value) => saveCred(name, value, scope, provider, nextPolicy)}
						onSaved={() => {
							setReplacing(false);
							onChanged();
						}}
						besides={
							!wide && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="text-muted-foreground"
									onClick={() => setReplacing(false)}
								>
									Cancel
								</Button>
							)
						}
					/>
				</div>
			)}
			{error !== null && (
				<p role="alert" className="text-destructive text-xs">
					{error}
				</p>
			)}
		</Card>
	);
}
/**
 * A cred the person adds of their own accord: a name, where, expiry policy, and
 * the value, with Remove to drop it unsaved.
 */
export function AddCred({
	project,
	providers,
	initial,
	onAdded,
	onRemoved,
}: {
	project: string;
	/** Who can keep it, the system's first. */
	providers: Provider[];
	/** A name and scope to start on, as a link to a cred not yet kept gives. */
	initial?: { name: string; scope: Scope };
	onAdded: () => void;
	onRemoved: () => void;
}): JSX.Element {
	const [name, setName] = useState(initial?.name ?? "");
	const [scope, setScope] = useState<Scope>(initial?.scope ?? "project");
	const [provider, setProvider] = useState<Provider>("system");
	const [policy, setPolicy] = useState<CredPolicy>(DEFAULT_POLICY);
	return (
		<Card className="flex flex-col gap-2 px-4 py-3">
			<div className="flex flex-wrap items-center gap-2">
				<Input
					aria-label="Name"
					placeholder="NAME_OF_THE_CRED"
					value={name}
					onChange={(event) => setName(event.target.value.trim())}
					className="max-w-72 font-mono max-md:placeholder:font-sans max-md:max-w-none max-md:basis-full"
				/>
				<fieldset className="flex rounded-md border p-0.5">
					<legend className="sr-only">Kept for</legend>
					{(["project", "device"] as const).map((each) => (
						<button
							key={each}
							type="button"
							aria-pressed={each === scope}
							onClick={() => setScope(each)}
							className="rounded px-2 py-0.5 text-muted-foreground text-xs outline-none max-md:px-3 max-md:py-1.5 max-md:text-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent aria-pressed:text-foreground"
						>
							{scopeLabel(each, project)}
						</button>
					))}
				</fieldset>
				<ProviderPicker
					providers={providers}
					provider={provider}
					onPick={setProvider}
				/>
				<Button
					variant="ghost"
					size="sm"
					className="ml-auto text-muted-foreground hover:text-destructive"
					onClick={onRemoved}
				>
					Remove
				</Button>
			</div>
			<PolicyPicker policy={policy} onPick={setPolicy} />
			{name !== "" && (
				<Paste
					key={`${name}:${scope}:${provider}`}
					name={name}
					save={(value) =>
						saveCred(
							name,
							value,
							scope,
							provider,
							policiesEqual(policy, DEFAULT_POLICY) ? undefined : policy,
						)
					}
					onSaved={() => {
						setName("");
						setPolicy(DEFAULT_POLICY);
						onAdded();
					}}
				/>
			)}
		</Card>
	);
}
