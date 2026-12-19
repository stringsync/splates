import { XIcon } from "lucide-react";
import type { JSX, ReactNode } from "react";
import { cn } from "./lib/utils";

/**
 * Shared inline pill frame for composer chips: owns the outer border, armed
 * two-step Backspace highlight ring, and quiet trailing `×` dismiss button
 * as a sibling of the chip's own interactive trigger.
 */
export function ComposerChipPill({
	label,
	armed = false,
	onDismiss,
	children,
}: {
	label: string;
	armed?: boolean;
	onDismiss: () => void;
	children: ReactNode;
}): JSX.Element {
	return (
		<span
			data-slot="composer-chip"
			data-armed={armed ? "true" : undefined}
			className={cn(
				"relative inline-flex h-6 max-w-full items-center rounded-md border bg-background/50 align-middle transition-[border-color,background-color,box-shadow]",
				"[&>:first-child]:static [&>:first-child]:h-full [&>:first-child]:rounded-none [&>:first-child]:rounded-l-[5px] [&>:first-child]:border-0 [&>:first-child]:bg-transparent [&>:first-child]:pr-1 [&>:first-child]:shadow-none",
				"has-[.border-destructive\\/60]:border-destructive/60",
				armed &&
					"border-info bg-info/15 ring-2 ring-info/30 [&>:first-child]:hover:bg-transparent",
			)}
		>
			{children}
			<button
				type="button"
				aria-label={`Remove ${label}`}
				onMouseDown={(event) => {
					// Keep focus in the composer editor when dismissing a chip.
					event.preventDefault();
				}}
				onClick={(event) => {
					event.preventDefault();
					event.stopPropagation();
					onDismiss();
				}}
				className={cn(
					"inline-flex h-full w-5 shrink-0 cursor-pointer items-center justify-center rounded-r-[5px] text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground",
					armed && "text-info hover:bg-info/20 hover:text-info",
				)}
			>
				<XIcon aria-hidden className="size-3" />
			</button>
		</span>
	);
}
