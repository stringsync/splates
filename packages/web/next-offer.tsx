import { TriangleAlertIcon } from "lucide-react";
import { createContext, type JSX, useContext, useState } from "react";
import { ThreadBar } from "./thread-bar";

/**
 * The next conversation waiting on you, offered above the composer once the
 * open thread needs nothing from you.
 */
export interface NextOffer {
	/** Stable key for dismissal tracking (conversation id or cross-project URL). */
	key: string;
	/** Conversation or task title. */
	title: string;
	/** Other project's display name when outside the current project; null here. */
	project: string | null;
	/** Opens the next waiting conversation. */
	go: () => void;
}

/**
 * Provides the next conversation waiting on you to the open thread; null when
 * nothing else waits on you or the current conversation still does.
 */
export const NextOfferContext = createContext<NextOffer | null>(null);

/** The next conversation waiting on you in the open thread, or null. */
export function useNextOffer(): NextOffer | null {
	return useContext(NextOfferContext);
}

/**
 * Dismissable pinned bar above the thread composer that opens the next
 * conversation waiting on you, in this project or another.
 */
export function NextWaitingBar(): JSX.Element | null {
	const offer = useNextOffer();
	const [dismissed, setDismissed] = useState<string | null>(null);
	if (offer === null && dismissed !== null) {
		setDismissed(null);
	}
	if (offer === null || dismissed === offer.key) {
		return null;
	}
	return (
		<aside aria-label="Next waiting conversation">
			<ThreadBar
				Icon={TriangleAlertIcon}
				iconTone="warning"
				cta="Next"
				onPress={offer.go}
				dismiss={{
					onPress: () => setDismissed(offer.key),
					"aria-label": "Dismiss next waiting conversation",
				}}
				label={
					offer.project === null ? (
						offer.title
					) : (
						<span>
							<span className="font-normal text-muted-foreground">
								{offer.project} ·{" "}
							</span>
							{offer.title}
						</span>
					)
				}
			/>
		</aside>
	);
}
