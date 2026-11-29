import { ArchiveIcon, XIcon } from "lucide-react";
import { type JSX, useState } from "react";
import { cn } from "#web/lib/utils.ts";
import { bleed } from "./bleed";

/**
 * Atop an archived conversation, across the pane's padding to its edges,
 * saying so and how it comes back, or linking to its continuation after an
 * automatic handoff.
 */
export function ArchivedBanner({
	phone,
	handedOffTo,
	handedOffToAgent,
	onOpen,
}: {
	phone: boolean;
	handedOffTo?: string;
	handedOffToAgent?: string | null;
	onOpen?: (id: string) => void;
}): JSX.Element | null {
	const [dismissed, setDismissed] = useState(false);
	if (dismissed) {
		return null;
	}
	const handoffLead =
		handedOffToAgent != null && handedOffToAgent !== ""
			? `Handed off to ${handedOffToAgent}.`
			: "This conversation was handed off.";
	return (
		<p
			role="status"
			className={cn(
				bleed(phone),
				"flex shrink-0 items-center gap-2 border-b bg-muted px-4 py-2 text-muted-foreground text-sm",
			)}
		>
			<ArchiveIcon className="size-4 shrink-0" />
			<span className="min-w-0 flex-1">
				{handedOffTo !== undefined ? (
					<>
						<span className="font-medium text-foreground">{handoffLead}</span>{" "}
						{onOpen !== undefined && (
							<button
								type="button"
								onClick={() => onOpen(handedOffTo)}
								className="cursor-pointer font-medium text-foreground underline underline-offset-2 hover:text-primary"
							>
								Open continuation
							</button>
						)}
					</>
				) : (
					<>
						<span className="font-medium text-foreground">
							This conversation is archived.
						</span>{" "}
						Sending a message unarchives it.
					</>
				)}
			</span>
			<button
				type="button"
				aria-label="Dismiss"
				onClick={() => setDismissed(true)}
				className="-mr-2 ml-auto shrink-0 rounded-md p-1 active:bg-background"
			>
				<XIcon className="size-4" />
			</button>
		</p>
	);
}
