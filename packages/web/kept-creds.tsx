import type { CredRequest, Provider, Scope } from "@splates/server/creds";
import { EllipsisIcon, KeyRoundIcon } from "lucide-react";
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
import { removeCred, saveCred } from "./api";
import { useWide } from "./app-nav";
import { touchItems } from "./board";
import { RequestBody } from "./cred-how";
import { Paste } from "./cred-paste";
import { ProviderPicker, ScopeChip, scopeLabel } from "./cred-scope";
import { GalleryCardAction, IconBadge } from "./gallery-card";
import { usePendingWrites } from "./pending";

/**
 * A kept cred: its name and scope, with Replace and Remove, and How, which
 * shows what it was asked for with, as Replace does, so getting it again on
 * another machine or after it expires needs no hunting. On a phone it is
 * one of the inbox's rows, led by a key, its scope under its name and its
 * actions in a menu. On desktop it is a calm gallery card whose one action
 * is Replace, with How and Remove shown on hover.
 */
export function KeptRow({
	name,
	scope,
	provider = "system",
	savedBy,
	project,
	request,
	picked = false,
	onChanged,
}: {
	name: string;
	scope: Scope;
	provider?: Provider;
	savedBy: string | null;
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
	const [removing, setRemoving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const writes = usePendingWrites();
	const busy = writes.pending();
	const remove = () =>
		busy
			? undefined
			: writes
					.run("remove", () => removeCred(name, scope, provider))
					.then(onChanged)
					.catch((caught: Error) => setError(caught.message));
	const keep = (
		<Button variant="ghost" size="sm" onClick={() => setRemoving(false)}>
			Keep
		</Button>
	);
	const saved = savedBy !== null && (
		<span className="text-muted-foreground text-xs">saved by {savedBy}</span>
	);
	const open = replacing || showing || removing;
	return (
		<Card
			render={<li />}
			aria-label={name}
			data-cred={name}
			className={cn(
				"group/gallery-card interactive-surface flex min-w-0 flex-col gap-2 overflow-visible px-3.5 py-3 text-sm shadow-none",
				picked && "ring-2 ring-ring",
				// Open, it takes the grid's whole row, so its field has room.
				open && "sm:col-span-2",
			)}
		>
			<div className="flex min-w-0 items-center gap-3">
				<IconBadge>
					<KeyRoundIcon />
				</IconBadge>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<code
						title={name}
						className="min-w-0 truncate font-medium font-mono text-[13px] leading-[1.3]"
					>
						{name}
					</code>
					<span className="flex min-w-0 items-center gap-2 truncate">
						<ScopeChip scope={scope} project={project} provider={provider} />
						{saved}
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
						<>
							{/* How and Remove show on hover; Replace is the card's one action. */}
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
									className="text-muted-foreground hover:text-destructive"
									onClick={() => setRemoving(true)}
								>
									Remove
								</Button>
							</span>
							<GalleryCardAction
								aria-expanded={replacing}
								onClick={() => setReplacing(!replacing)}
							>
								Replace
							</GalleryCardAction>
						</>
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
								onClick={() => {
									setRemoving(false);
									setReplacing(true);
								}}
							>
								Replace
							</DropdownMenuItem>
							<DropdownMenuItem
								variant="destructive"
								onClick={() => {
									setReplacing(false);
									setRemoving(true);
								}}
							>
								Remove
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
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
			{request !== undefined && (showing || replacing) && (
				<div className="-mx-3.5 [&>div]:px-3.5 [&>div]:py-1">
					<RequestBody request={request} />
				</div>
			)}
			{replacing && (
				<Paste
					name={name}
					save={(value) => saveCred(name, value, scope, provider)}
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
 * A cred the person adds of their own accord: a name, where, and the value,
 * with Remove to drop it unsaved.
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
			{name !== "" && (
				<Paste
					key={`${name}:${scope}:${provider}`}
					name={name}
					save={(value) => saveCred(name, value, scope, provider)}
					onSaved={() => {
						setName("");
						onAdded();
					}}
				/>
			)}
		</Card>
	);
}
