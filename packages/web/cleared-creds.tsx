import type { ClearedCred, CredPolicy } from "@splates/server/creds";
import { CircleIcon, EllipsisIcon } from "lucide-react";
import { type JSX, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#web/components/ui/dropdown-menu.tsx";
import { cn } from "#web/lib/utils.ts";
import { removeCred, saveCred } from "./api";
import { useWide } from "./app-nav";
import { touchItems } from "./board";
import { CredHistoryPanel } from "./cred-history";
import { Paste } from "./cred-paste";
import { formatLastAlive, PolicyPicker } from "./cred-policy";
import { ScopeChip } from "./cred-scope";
import { GalleryCardAction, IconBadge } from "./gallery-card";
import { Markdown } from "./markdown";
import { usePendingWrites } from "./pending";

/**
 * A cleared cred row inside the compact Cleared `CardList`: keeps its name,
 * scope, last live window, saved instructions (when any), expandable live-window
 * history, inline Fill (paste + policy picker), and permanent Delete with
 * confirmation.
 */
export function ClearedRow({
	name,
	scope,
	provider = "system",
	policy,
	lastWindow,
	recipe,
	project,
	picked = false,
	onChanged,
}: ClearedCred & {
	project: string;
	/** Whether the address set the page on it. */
	picked?: boolean;
	onChanged: () => void;
}): JSX.Element {
	const wide = useWide();
	const [showing, setShowing] = useState(false);
	const [showingHistory, setShowingHistory] = useState(false);
	const [filling, setFilling] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [nextPolicy, setNextPolicy] = useState<CredPolicy>(policy);
	const [error, setError] = useState<string | null>(null);
	const writes = usePendingWrites();
	const busy = writes.pending();
	const linkedTask =
		(policy.kind === "task" ? policy.task : null) ??
		recipe?.task ??
		lastWindow?.task ??
		null;

	const deleteEntry = () =>
		busy
			? undefined
			: writes
					.run("delete", () => removeCred(name, scope, provider))
					.then(onChanged)
					.catch((caught: Error) => setError(caught.message));

	const toggleFilling = () => {
		const opening = !filling;
		setFilling(opening);
		if (opening) {
			setDeleting(false);
			setNextPolicy(policy);
		}
	};

	const keep = (
		<Button variant="ghost" size="sm" onClick={() => setDeleting(false)}>
			Keep
		</Button>
	);

	return (
		<li
			aria-label={`cleared ${name}`}
			data-cred={name}
			className={cn(
				"group/cleared-row flex min-w-0 flex-col gap-2.5 px-3.5 py-3 text-sm",
				picked && "ring-2 ring-ring ring-inset",
			)}
		>
			<div className="flex min-w-0 items-center gap-3">
				<IconBadge tone="neutral">
					<CircleIcon className="size-3.5!" />
				</IconBadge>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<code
						title={name}
						className="min-w-0 truncate font-medium font-mono text-[13px] leading-[1.3]"
					>
						{name}
					</code>
					<span className="flex min-w-0 items-center gap-1.5 truncate text-muted-foreground text-xs">
						<ScopeChip scope={scope} project={project} provider={provider} />
						{lastWindow !== null && (
							<span className="truncate">
								· last alive {formatLastAlive(lastWindow)}
							</span>
						)}
					</span>
				</div>
				{wide ? (
					deleting ? (
						<span className="flex shrink-0 items-center gap-1">
							<Button
								variant="ghost"
								size="sm"
								className="text-destructive"
								disabled={busy}
								onClick={deleteEntry}
							>
								Delete {name}
							</Button>
							{keep}
						</span>
					) : (
						<span className="flex shrink-0 items-center gap-1">
							<Button
								variant="ghost"
								size="sm"
								className="text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-focus-within/cleared-row:opacity-100 group-hover/cleared-row:opacity-100"
								onClick={() => setDeleting(true)}
							>
								Delete
							</Button>
							{recipe !== null && (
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
								variant={showingHistory ? "secondary" : "ghost"}
								size="sm"
								className={cn(!showingHistory && "text-muted-foreground")}
								aria-expanded={showingHistory}
								onClick={() => setShowingHistory(!showingHistory)}
							>
								History
							</Button>
							<GalleryCardAction
								aria-expanded={filling}
								onClick={toggleFilling}
							>
								Fill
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
							{recipe !== null && (
								<DropdownMenuItem onClick={() => setShowing(!showing)}>
									{showing ? "Hide how" : "How to get it"}
								</DropdownMenuItem>
							)}
							<DropdownMenuItem
								onClick={() => setShowingHistory(!showingHistory)}
							>
								{showingHistory ? "Hide history" : "History"}
							</DropdownMenuItem>
							<DropdownMenuItem
								onClick={() => {
									setDeleting(false);
									setNextPolicy(policy);
									setFilling(true);
								}}
							>
								Fill
							</DropdownMenuItem>
							<DropdownMenuItem
								variant="destructive"
								onClick={() => {
									setFilling(false);
									setDeleting(true);
								}}
							>
								Delete
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
			{!wide && deleting && (
				<div className="flex justify-end gap-2 [&>button]:h-10 [&>button]:px-4">
					{keep}
					<Button
						variant="destructive"
						size="sm"
						aria-label={`Delete ${name}`}
						disabled={busy}
						onClick={deleteEntry}
					>
						Delete
					</Button>
				</div>
			)}
			{recipe !== null && (showing || filling) && (
				<div className="flex flex-col gap-2 py-1 text-sm leading-relaxed sm:pl-12">
					{recipe.purpose !== "" && (
						<p className="font-medium">
							<Markdown text={recipe.purpose} inline />
						</p>
					)}
					{recipe.instructions !== "" && (
						<Markdown text={recipe.instructions} />
					)}
				</div>
			)}
			{showingHistory && (
				<div className="sm:pl-12">
					<CredHistoryPanel name={name} scope={scope} provider={provider} />
				</div>
			)}
			{filling && (
				<div className="flex flex-col gap-2 sm:pl-12">
					<PolicyPicker
						policy={nextPolicy}
						task={linkedTask}
						onPick={setNextPolicy}
					/>
					<Paste
						name={name}
						save={(value) => saveCred(name, value, scope, provider, nextPolicy)}
						onSaved={() => {
							setFilling(false);
							onChanged();
						}}
						besides={
							!wide && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="text-muted-foreground"
									onClick={() => setFilling(false)}
								>
									Cancel
								</Button>
							)
						}
					/>
				</div>
			)}
			{error !== null && (
				<p role="alert" className="text-destructive text-xs sm:pl-12">
					{error}
				</p>
			)}
		</li>
	);
}
