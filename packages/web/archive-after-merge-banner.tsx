import { type JSX, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { cn } from "#web/lib/utils.ts";
import { ArchiveCheckIcon } from "./archive-check-icon";
import { bleed } from "./bleed";
import { setArchiveAfterMerge } from "./conversation-api";
import type { ConversationFeed } from "./conversation-feed";
import type { Refuse } from "./refusal";

/**
 * Under a conversation's header while archive-after-merge is armed, across
 * the pane's padding to its edges: shows that the conversation will archive
 * once its task merges and offers a button to stop that behavior.
 */
export function ArchiveAfterMergeBanner({
	id,
	feed,
	refused,
	phone,
}: {
	id: string;
	feed: ConversationFeed;
	refused: Refuse;
	phone: boolean;
}): JSX.Element {
	const [stopping, setStopping] = useState(false);
	const stop = () => {
		if (stopping) {
			return;
		}
		setStopping(true);
		setArchiveAfterMerge(id, false)
			.then((updated) => {
				if (updated !== undefined) {
					feed.put(updated);
				}
			})
			.catch((error: unknown) => {
				setStopping(false);
				refused("Not stopped", error);
			});
	};
	return (
		<div
			role="status"
			data-slot="archive-after-merge-banner"
			className={cn(
				bleed(phone),
				"flex shrink-0 items-center gap-2 border-y bg-muted px-4 py-2 text-muted-foreground text-sm",
			)}
		>
			<ArchiveCheckIcon className="size-4 shrink-0" />
			<span className="min-w-0 flex-1">
				<span className="font-medium text-foreground">
					Archiving after merge{!phone && "."}
				</span>
				{!phone && " This conversation will archive once the task merges."}
			</span>
			<Button
				type="button"
				variant="outline"
				size="sm"
				className="shrink-0"
				disabled={stopping}
				onClick={stop}
			>
				Don't archive
			</Button>
		</div>
	);
}
