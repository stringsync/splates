import {
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	CircleAlertIcon,
	CopyIcon,
} from "lucide-react";
import { type JSX, type ReactNode, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { cn } from "#web/lib/utils.ts";
import { copiedLabel, useCopy } from "./card";

export type InlineFailureTone = "destructive" | "warning" | "muted";

const ICON_TONE: Record<InlineFailureTone, string> = {
	destructive: "text-destructive",
	warning: "text-warning",
	muted: "text-muted-foreground",
};

/**
 * Shared borderless inline row for thread-level failures (agent crashes, failed
 * turns, lost connections, and unsent user messages): semantic leading icon,
 * label, optional muted aside, compact inline action buttons, and a quiet
 * Details/Hide toggle opening a recessed selectable monospace drawer with Copy.
 */
export function InlineFailure({
	tone,
	icon,
	label,
	aside,
	actions,
	details,
	align = "start",
	role,
	slot,
	className,
}: {
	tone: InlineFailureTone;
	icon?: ReactNode;
	label: string;
	aside?: string;
	actions?: ReactNode;
	details?: string;
	align?: "start" | "end";
	role?: "alert" | "status";
	slot?: string;
	className?: string;
}): JSX.Element {
	const [open, setOpen] = useState(false);
	const { copied, copy } = useCopy();
	const hasDetails = details !== undefined && details.length > 0;
	const end = align === "end";
	return (
		<div
			role={role}
			data-slot={slot}
			className={cn(
				"flex flex-col gap-2 text-sm",
				end ? "w-full sm:items-end" : "my-2",
				className,
			)}
		>
			<div
				className={cn(
					"flex flex-wrap items-center gap-x-2 gap-y-1.5",
					end && "sm:justify-end",
				)}
			>
				<span
					className={cn(
						"inline-flex items-center gap-1.5",
						tone === "muted"
							? "text-muted-foreground"
							: "font-medium text-foreground",
					)}
				>
					<span
						aria-hidden
						className={cn(
							"inline-flex shrink-0 items-center [&_svg]:size-3.5",
							ICON_TONE[tone],
						)}
					>
						{icon ?? <CircleAlertIcon />}
					</span>
					<span>{label}</span>
				</span>
				{aside !== undefined && aside.length > 0 && (
					<span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
						<span aria-hidden>·</span>
						<span className="break-words">{aside}</span>
					</span>
				)}
				{actions}
				{hasDetails && (
					<button
						type="button"
						aria-expanded={open}
						onClick={() => setOpen(!open)}
						className="inline-flex cursor-pointer items-center gap-0.5 rounded-sm text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
					>
						{open ? "Hide" : "Details"}
						{open ? (
							<ChevronUpIcon aria-hidden className="size-3.5" />
						) : (
							<ChevronDownIcon aria-hidden className="size-3.5" />
						)}
					</button>
				)}
			</div>
			{open && hasDetails && (
				<div
					data-slot="inline-failure-details"
					className={cn(
						"flex items-start gap-2 rounded-lg bg-muted/75 px-2.5 py-2 text-start",
						end ? "w-full sm:w-auto sm:max-w-[min(100%,30rem)]" : "ml-5",
					)}
				>
					<pre className="min-w-0 flex-1 select-text whitespace-pre-wrap break-words font-mono text-muted-foreground text-xs leading-relaxed">
						{details}
					</pre>
					<Button
						type="button"
						size="xs"
						variant="outline"
						className="shrink-0 bg-background"
						title={copied.state === "failed" ? copied.error : undefined}
						onClick={() => copy(details)}
					>
						{copied.state === "copied" ? <CheckIcon /> : <CopyIcon />}
						<span aria-live="polite">{copiedLabel(copied, "Copy")}</span>
					</Button>
				</div>
			)}
		</div>
	);
}
