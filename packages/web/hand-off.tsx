import type { ConversationState } from "@splates/server/conversations";
import { RotateCwIcon, UserRoundPlusIcon } from "lucide-react";
import { type ContextType, type JSX, useContext, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { cn } from "#web/lib/utils.ts";
import { still } from "./board";
import { handOffConversation, restartConversation } from "./conversation-api";
import { Dispatching } from "./dispatching";
import type { Refuse } from "./refusal";

/**
 * Stops and archives `conversation`, puts its handoff prompt into a new
 * conversation draft (in the same task's tree when on one), and opens the
 * New conversation screen so the person can pick agent, model, and edit the
 * prompt before sending. When `pick` is given, preselects that agent (and
 * model).
 */
export async function handOffToNew(
	conversation: ConversationState,
	context: NonNullable<ContextType<typeof Dispatching>>,
	pick?: { agent: string; model?: string },
): Promise<void> {
	const { state: archived, prompt } = await handOffConversation(
		conversation.id,
	);
	if (archived !== undefined) {
		context.dispatch.brought(archived);
	}
	context.open(
		context.dispatch.prepareHandOff(conversation.task, prompt, pick),
	);
}

/** Hands `conversation` off to a new conversation draft, for beside a task's actions. */
export function HandOffButton({
	conversation,
	refused,
	className,
}: {
	conversation: ConversationState;
	refused: Refuse;
	className?: string;
}): JSX.Element | null {
	const context = useContext(Dispatching);
	const [handingOff, setHandingOff] = useState(false);
	if (context === null || conversation.archived) {
		return null;
	}
	return (
		<Button
			size="sm"
			variant="outline"
			disabled={handingOff}
			className={cn(
				"w-fit gap-1 bg-transparent pointer-coarse:h-10 pointer-coarse:px-3",
				className,
			)}
			{...still}
			onClick={() => {
				setHandingOff(true);
				handOffToNew(conversation, context)
					.catch((error: unknown) => refused("Not handed off", error))
					.finally(() => setHandingOff(false));
			}}
		>
			<UserRoundPlusIcon data-icon="inline-start" />
			{handingOff ? "Handing off…" : "Hand to a new agent"}
		</Button>
	);
}

/**
 * Starts the agent of `conversation` again in a new session on its task,
 * told to claim it, for one stuck or dead there.
 */
export function RestartButton({
	conversation,
	refused,
	className,
}: {
	conversation: ConversationState;
	refused: Refuse;
	className?: string;
}): JSX.Element {
	const [restarting, setRestarting] = useState(false);
	return (
		<Button
			size="sm"
			variant="outline"
			disabled={restarting}
			className={cn(
				"bg-transparent pointer-coarse:h-10 pointer-coarse:px-3",
				className,
			)}
			onClick={() => {
				setRestarting(true);
				restartConversation(conversation.id)
					.catch((error: unknown) => refused("Not restarted", error))
					.finally(() => setRestarting(false));
			}}
		>
			<RotateCwIcon />
			{restarting ? "Restarting…" : "Restart"}
		</Button>
	);
}
