import type { JSX, ReactNode } from "react";
import { Switch } from "#web/components/ui/switch.tsx";
import { cn } from "#web/lib/utils.ts";

/**
 * One block of Rec's "Also follow" picker: a quiet heading (with an optional
 * muted `note` and a follow-all `aside` switch) over its own bordered list of
 * `FollowRow`s, so each Compose project, the log files and the cloud logs
 * read as separate groups.
 */
export function FollowGroup({
	title,
	note,
	hint,
	aside,
	label,
	children,
}: {
	title: ReactNode;
	/** Muted text beside the title, such as "3 of 5". */
	note?: ReactNode;
	/** Tooltip on the heading for what the group is. */
	hint?: string;
	aside?: ReactNode;
	/** Accessible name for the list. */
	label: string;
	children: ReactNode;
}): JSX.Element {
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			<div className="flex min-h-6 items-center gap-3 px-0.5" title={hint}>
				<span className="flex-1 truncate font-medium text-xs">
					{title}
					{note !== undefined && (
						<span className="ml-1.5 font-normal text-muted-foreground">
							{note}
						</span>
					)}
				</span>
				{aside}
			</div>
			<ul
				aria-label={label}
				className="flex flex-col divide-y rounded-md border px-3"
			>
				{children}
			</ul>
		</div>
	);
}

/** One switchable row inside a `FollowGroup`. */
export function FollowRow({
	label,
	hint,
	mono = true,
	checked,
	switchLabel,
	onCheckedChange,
}: {
	label: ReactNode;
	/** Tooltip, such as a container's full name or a log command. */
	hint?: string;
	mono?: boolean;
	checked: boolean;
	switchLabel: string;
	onCheckedChange: (next: boolean) => void;
}): JSX.Element {
	return (
		<li className="flex items-center gap-3 py-2" title={hint}>
			<span className={cn("flex-1 truncate text-xs", mono && "font-mono")}>
				{label}
			</span>
			<Switch
				aria-label={switchLabel}
				checked={checked}
				onCheckedChange={onCheckedChange}
			/>
		</li>
	);
}
