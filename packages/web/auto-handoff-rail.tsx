import type { ConversationState } from "@splates/server/conversations";
import type { ChainStatus } from "@splates/server/queue/browser";
import { ArrowRightLeftIcon } from "lucide-react";
import { type JSX, useState } from "react";
import { cn } from "#web/lib/utils.ts";
import {
	BranchInHandoffCard,
	BranchOutRail,
	CHAIN_DOT,
	ConnectedConversationsDialog,
	ConnectedTreeButton,
	displayAgent,
} from "./auto-queued-rail";
import type { AgentChoice } from "./conversation-feed";
import { reportedAs, reportsDone, useNameOf } from "./conversation-names";
import { useHeldConversations } from "./handed-out";
import { useNow } from "./hooks/use-now";
import { quotaHandOffInfo } from "./server-messages";
import { ago } from "./signal-of";

interface ResolvedOrigin {
	originId: string | null;
	origin: ConversationState | undefined;
	fromAgent: string | null;
	reason: string;
}

/**
 * The branch-in handoff card atop a conversation started by an automatic
 * handoff, reusing `BranchInHandoffCard` and the connected-conversations chain
 * dialog from auto-queued tasks.
 */
export function AutoHandoffBranchIn({
	conversation,
	agents,
	onOpen,
}: {
	conversation: ConversationState;
	agents: readonly AgentChoice[];
	onOpen: (address: string) => void;
}): JSX.Element | null {
	const held = useHeldConversations();
	const nameOf = useNameOf();
	const [open, setOpen] = useState(false);
	const resolved = resolveAutoHandoffOrigin(conversation, held, agents);
	const now = useNow(resolved !== null);
	if (resolved === null) {
		return null;
	}
	const { originId, origin, fromAgent, reason } = resolved;
	const toAgent = agentDisplayName(agents, conversation.agent);
	const parentTitle =
		origin !== undefined
			? nameOf(origin)
			: (conversation.task ?? conversation.lastTask ?? "Previous conversation");
	const archiveMeta =
		origin?.archived === true
			? origin.archivedAt !== null
				? `archived ${ago(origin.archivedAt, now)}`
				: "archived"
			: null;
	const parentMeta =
		[fromAgent, archiveMeta]
			.filter((part) => part != null && part !== "")
			.join(" · ") || null;
	const detail =
		fromAgent !== null && toAgent !== null
			? `${fromAgent} → ${toAgent}`
			: (toAgent ?? fromAgent);
	const chain = handoffChainOf(conversation, held);
	const onOpenParent =
		originId !== null && (origin !== undefined || held.length === 0)
			? () => onOpen(originId)
			: null;
	return (
		<div role="status" aria-label="automatic handoff" className="md:mx-2">
			<BranchInHandoffCard
				heading="Auto handed off"
				detail={detail}
				icon={
					<ArrowRightLeftIcon
						aria-hidden="true"
						className="size-3.5 shrink-0"
					/>
				}
				parentTitle={parentTitle}
				parentMeta={parentMeta}
				why={reason}
				chainCount={chain.length >= 2 ? chain.length : null}
				onOpenParent={onOpenParent}
				onOpenChain={chain.length >= 2 ? () => setOpen(true) : null}
			/>
			{chain.length >= 2 && (
				<HandoffChainDialog
					open={open}
					onOpenChange={setOpen}
					chain={chain}
					current={conversation.id}
					agents={agents}
					onOpen={onOpen}
				/>
			)}
		</div>
	);
}

/**
 * The branch-out fork rail at the end of an origin conversation that was
 * automatically handed off, reusing `BranchOutRail` and the connected
 * conversations chain dialog from auto-queued tasks.
 */
export function AutoHandoffBranchOut({
	conversation,
	agents,
	onOpen,
}: {
	conversation: ConversationState;
	agents: readonly AgentChoice[];
	onOpen: (address: string) => void;
}): JSX.Element | null {
	const held = useHeldConversations();
	const nameOf = useNameOf();
	const [open, setOpen] = useState(false);
	const targetId = conversation.handedOffTo;
	if (targetId === undefined) {
		return null;
	}
	const target = held.find((each) => each.id === targetId);
	const fromAgent = agentDisplayName(agents, conversation.agent);
	const toAgent =
		target !== undefined ? agentDisplayName(agents, target.agent) : null;
	const targetTitle =
		target !== undefined
			? nameOf(target)
			: (conversation.lastTask ?? "Continuation");
	const reason =
		conversation.handedOffReason ??
		target?.handedOffFrom?.reason ??
		(fromAgent !== null ? `${fromAgent} ran out of quota` : "Ran out of quota");
	const targetState = conversationChainStatus(target);
	const chain = handoffChainOf(conversation, held);
	const onOpenTarget =
		target !== undefined || held.length === 0 ? () => onOpen(targetId) : null;
	return (
		<div className="md:mx-2">
			<BranchOutRail
				label="automatic handoff"
				icon={
					<ArrowRightLeftIcon
						aria-hidden="true"
						className="size-3.5 shrink-0"
					/>
				}
				caption={
					<>
						<strong className="font-semibold text-foreground">
							Auto handed off
						</strong>
						{fromAgent !== null && toAgent !== null && (
							<>
								{" "}
								· {fromAgent} → {toAgent}
							</>
						)}
					</>
				}
				chainCount={chain.length >= 2 ? chain.length : null}
				onOpenChain={chain.length >= 2 ? () => setOpen(true) : null}
				items={[
					{
						id: targetId,
						subject: targetTitle,
						why: reason,
						badge: toAgent,
						status: targetState.status,
						statusLabel: targetState.label,
						ringed: false,
						onOpen: onOpenTarget,
					},
				]}
			/>
			{chain.length >= 2 && (
				<HandoffChainDialog
					open={open}
					onOpenChange={setOpen}
					chain={chain}
					current={conversation.id}
					agents={agents}
					onOpen={onOpen}
				/>
			)}
		</div>
	);
}

/** Display name of the agent a conversation was automatically handed off to, when known. */
export function handedOffToAgentName(
	conversation: ConversationState,
	held: readonly ConversationState[],
	agents: readonly AgentChoice[],
): string | null {
	if (conversation.handedOffTo === undefined) {
		return null;
	}
	const target = held.find((each) => each.id === conversation.handedOffTo);
	return target === undefined ? null : agentDisplayName(agents, target.agent);
}

/**
 * Resolves the origin conversation and plain-English reason for an automatic
 * handoff destination, using stored `handedOffFrom` first and falling back to
 * older quota-handoff prompt text or an origin's `handedOffTo` pointer.
 */
export function resolveAutoHandoffOrigin(
	conversation: ConversationState,
	held: readonly ConversationState[],
	agents: readonly AgentChoice[],
): ResolvedOrigin | null {
	const stored = conversation.handedOffFrom;
	if (stored !== undefined) {
		const origin = held.find((each) => each.id === stored.id);
		const fromAgent = agentDisplayName(agents, origin?.agent ?? stored.agent);
		return {
			originId: stored.id,
			origin,
			fromAgent,
			reason: stored.reason,
		};
	}

	const first = conversation.messages[0];
	const firstText =
		first?.role === "user"
			? first.parts
					.flatMap((part) => (part.type === "text" ? [part.text] : []))
					.join("\n")
			: null;
	const parsed = firstText === null ? null : quotaHandOffInfo(firstText);
	const reverseOrigin = held.find(
		(each) => each.handedOffTo === conversation.id,
	);
	if (parsed === null && reverseOrigin === undefined) {
		return null;
	}
	const originId = parsed?.fromId ?? reverseOrigin?.id ?? null;
	const origin =
		reverseOrigin ??
		(originId === null ? undefined : held.find((each) => each.id === originId));
	const fromAgent =
		agentDisplayName(agents, origin?.agent) ?? parsed?.fromAgent ?? null;
	const reason =
		origin?.handedOffReason ??
		(fromAgent !== null ? `${fromAgent} ran out of quota` : "Ran out of quota");
	return { originId, origin, fromAgent, reason };
}

/**
 * Walks the linked list of automatic handoffs backwards and forwards from
 * `conversation` to return all hops in chronological order (origin first).
 */
export function handoffChainOf(
	conversation: ConversationState,
	held: readonly ConversationState[],
): ConversationState[] {
	const byId = new Map<string, ConversationState>();
	for (const each of held) {
		byId.set(each.id, each);
	}
	byId.set(conversation.id, conversation);

	const originOf = (item: ConversationState): ConversationState | undefined => {
		const fromId =
			item.handedOffFrom?.id ??
			firstQuotaOriginId(item) ??
			held.find((each) => each.handedOffTo === item.id)?.id;
		return fromId === undefined ? undefined : byId.get(fromId);
	};

	const visited = new Set<string>([conversation.id]);
	const before: ConversationState[] = [];
	let cur: ConversationState | undefined = conversation;
	while (cur !== undefined) {
		const prev = originOf(cur);
		if (prev === undefined || visited.has(prev.id)) {
			break;
		}
		visited.add(prev.id);
		before.push(prev);
		cur = prev;
	}
	before.reverse();

	const after: ConversationState[] = [];
	cur = conversation;
	while (cur?.handedOffTo !== undefined) {
		const next = byId.get(cur.handedOffTo);
		if (next === undefined || visited.has(next.id)) {
			break;
		}
		visited.add(next.id);
		after.push(next);
		cur = next;
	}

	return [...before, conversation, ...after];
}

function firstQuotaOriginId(conversation: ConversationState): string | null {
	const first = conversation.messages[0];
	if (first?.role !== "user") {
		return null;
	}
	const text = first.parts
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n");
	return quotaHandOffInfo(text)?.fromId ?? null;
}

function agentDisplayName(
	agents: readonly AgentChoice[],
	id: string | undefined,
): string | null {
	if (id === undefined || id === "") {
		return null;
	}
	return agents.find((each) => each.id === id)?.name ?? displayAgent(id);
}

function conversationChainStatus(conversation: ConversationState | undefined): {
	status: ChainStatus;
	label: string;
} {
	if (conversation === undefined) {
		return { status: "removed", label: "deleted" };
	}
	if (conversation.status === "running" || conversation.status === "starting") {
		return { status: "running", label: "running" };
	}
	if (reportsDone(conversation)) {
		const ended = reportedAs(conversation);
		return { status: "merged", label: ended === "merged" ? "merged" : "done" };
	}
	if (conversation.handedOffTo !== undefined) {
		return { status: "removed", label: "handed off" };
	}
	if (conversation.archived) {
		return { status: "removed", label: "archived" };
	}
	if (conversation.status === "failed") {
		return { status: "held", label: "failed" };
	}
	return { status: "queued", label: conversation.status };
}

function HandoffChainDialog({
	open,
	onOpenChange,
	chain,
	current,
	agents,
	onOpen,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	chain: readonly ConversationState[];
	current: string;
	agents: readonly AgentChoice[];
	onOpen: (address: string) => void;
}): JSX.Element {
	const nameOf = useNameOf();
	return (
		<ConnectedConversationsDialog
			open={open}
			onOpenChange={onOpenChange}
			count={chain.length}
		>
			{chain.map((hop, index) => {
				const you = hop.id === current;
				const status = conversationChainStatus(hop);
				const agentName = agentDisplayName(agents, hop.agent);
				return (
					<li key={hop.id}>
						<ConnectedTreeButton
							depth={Math.min(index, 3)}
							current={you}
							onClick={() => {
								onOpenChange(false);
								onOpen(hop.id);
							}}
						>
							<span
								className={cn(
									"size-2 shrink-0 rounded-full",
									index === 0 ? "bg-foreground" : CHAIN_DOT[status.status],
								)}
							/>
							<span className="min-w-0 flex-1 truncate">{nameOf(hop)}</span>
							{agentName !== null && (
								<span className="shrink-0 text-muted-foreground text-xs">
									{agentName}
								</span>
							)}
							<span className="shrink-0 text-muted-foreground text-xs">
								{you ? "you" : status.label}
							</span>
						</ConnectedTreeButton>
					</li>
				);
			})}
		</ConnectedConversationsDialog>
	);
}
