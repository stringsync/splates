import { makeAssistantDataUI, useAuiState } from "@assistant-ui/react";
import type { JSX } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { InMessage, useCardReply } from "./card-reply";
import { InlineFailure } from "./inline-failure";

/** What Retry sends: the agent carries on from where it stopped. */
export const CONTINUE = "Continue";

/** A `data-failed` part: what ended the conversation's last turn. */
export interface Failed {
	error: string;
	/** The agent itself stopped, not only its last turn. */
	stopped: boolean;
}

/**
 * Renders a `data-failed` part at the end of a reply: that the agent or its
 * turn stopped on an error, with an inline Retry on the latest unresolved
 * failure and an expandable, copyable error drawer.
 */
export const FailedUI = makeAssistantDataUI<Failed>({
	name: "failed",
	render: ({ data }) => (
		<InMessage>
			<FailedLine {...data} />
		</InMessage>
	),
});

function FailedLine({ error, stopped }: Failed): JSX.Element {
	const { reply, sent } = useCardReply();
	const last = useAuiState(
		(state) => state.message.index === state.thread.messages.length - 1,
	);
	const active = last && sent === null;
	const retry = active ? (reply?.send ?? null) : null;
	return (
		<InlineFailure
			role="alert"
			slot="failed"
			tone={active ? "destructive" : "muted"}
			label={stopped ? "The agent stopped" : "The last turn failed"}
			actions={
				retry !== null ? (
					<Button
						type="button"
						size="xs"
						variant="secondary"
						title={`Sends “${CONTINUE}”`}
						onClick={() => void retry(CONTINUE)}
					>
						Retry
					</Button>
				) : undefined
			}
			details={error}
		/>
	);
}
