import type { TaskRecord } from "@splates/server/board";
import type { ChainNode } from "@splates/server/queue/browser";
import { type JSX, useContext, useState } from "react";
import { agentQueuedBy } from "./agent-queued-mark";
import { arriveAtQueued } from "./arrivals";
import {
	BranchInHandoffCard,
	displayAgent,
	parentFinishMeta,
} from "./auto-queued-rail";
import { Board } from "./board";
import { addressOf, ChainDialog, useChain } from "./chain-card";
import { queuedAddress } from "./conversation-address";
import { useNow } from "./hooks/use-now";

/**
 * The branch-in handoff card atop a queued agent-queued task's page, showing
 * its parent conversation, why it was queued, and any sibling tasks.
 */
export function AgentQueuedBanner({
	todo,
	onOpen,
}: {
	todo: TaskRecord;
	/** Opens another conversation or queued task address in place. */
	onOpen?: (address: string) => void;
}): JSX.Element | null {
	const board = useContext(Board);
	const by = agentQueuedBy(todo);
	const chain = useChain(by?.conversation ?? null);
	const [open, setOpen] = useState(false);
	const now = useNow(chain !== null);
	if (by === null) {
		return null;
	}
	const known = new Set(chain?.nodes.map((node) => node.id) ?? []);
	const parentOf = (node: ChainNode) =>
		node.parent !== null && known.has(node.parent) ? node.parent : null;
	const self = chain?.nodes.find((node) => node.id === todo.id);
	const parentKey = self === undefined ? null : parentOf(self);
	const parentNode =
		chain === null || parentKey === null
			? undefined
			: chain.nodes.find((node) => node.id === parentKey);
	const fallbackName =
		by.task ?? (by.fromTask === undefined ? "an agent" : `#${by.fromTask}`);
	const parentTitle =
		parentNode !== undefined
			? `#${parentNode.id} ${parentNode.title}`
			: chain !== null
				? chain.root.title
				: fallbackName;
	const parentMeta =
		chain === null
			? null
			: parentNode === undefined
				? parentFinishMeta(chain.root.ended, chain.root.endedAt, now)
				: parentNode.status === "merged" || parentNode.status === "removed"
					? parentFinishMeta(parentNode.status, parentNode.endedAt, now)
					: null;
	const siblings =
		chain === null || self === undefined
			? []
			: chain.nodes.filter(
					(node) => node.id !== self.id && parentOf(node) === parentKey,
				);
	const parentConversation =
		self?.parentConversation ??
		parentNode?.conversation ??
		by.conversation ??
		null;
	const onOpenParent =
		onOpen !== undefined &&
		parentConversation !== null &&
		parentConversation !== ""
			? () => {
					arriveAtQueued(parentConversation, todo.id);
					onOpen(parentConversation);
				}
			: by.task !== null && board.tasks.includes(by.task)
				? () => board.openTask(by.task as string)
				: null;
	const openAddress = (address: string) => {
		if (onOpen !== undefined) {
			onOpen(address);
			return;
		}
		const match = /^queued\/(\d+)$/.exec(address);
		if (match !== null) {
			board.open(Number(match[1]));
		}
	};
	return (
		<section role="status" aria-label="Queued by an agent" className="mb-1">
			<BranchInHandoffCard
				taskId={todo.id}
				parentTitle={parentTitle}
				parentMeta={parentMeta}
				agentLabel={displayAgent(self?.queuedByAgent)}
				why={self?.why}
				siblings={siblings}
				chainCount={chain === null ? null : chain.nodes.length + 1}
				onOpenParent={onOpenParent}
				onOpenChain={chain === null ? null : () => setOpen(true)}
				onOpenSibling={(sibling) => openAddress(addressOf(sibling))}
			/>
			{chain !== null && (
				<ChainDialog
					open={open}
					onOpenChange={setOpen}
					chain={chain}
					current={queuedAddress(todo.id)}
					onOpen={openAddress}
				/>
			)}
		</section>
	);
}
