import type { ConversationState } from "@splates/server/conversations";
import { useReactive } from "core/react";
import { useEffect } from "react";
import type { ConversationFeed } from "./conversation-feed";
import { ThreadAction } from "./thread-action";

/** Keeps a loaded thread visible while its summary is refreshed, never painting stale history. */
export function useThreadHistory(
	conversation: ConversationState,
	feed: ConversationFeed,
) {
	const { id, summary } = conversation;
	const failure = useReactive(feed.history, (history) => history.failure(id), [
		"changed",
	]);
	// Pin the open conversation against LRU eviction, and fetch if anything is
	// missing or the live stream is not confirmed fresh on open.
	useEffect(() => {
		feed.history.pin(id);
		const current = feed.current(id);
		if (current?.summary === true || !feed.fresh) {
			void feed.whole(id, { force: !feed.fresh });
		} else if (current !== undefined) {
			feed.history.warmOutcomes(current);
		}
		return () => feed.history.unpin(id);
	}, [feed, id]);
	useEffect(() => {
		if (summary) {
			void feed.whole(id);
		}
	}, [feed, id, summary]);
	return {
		conversation: feed.history.shown(conversation),
		failure:
			summary && failure !== null ? (
				<div
					role="alert"
					className="flex flex-col items-center py-4 text-muted-foreground text-sm"
				>
					{failure}
					<ThreadAction outline onClick={() => void feed.whole(id)}>
						Retry history
					</ThreadAction>
				</div>
			) : null,
	};
}
