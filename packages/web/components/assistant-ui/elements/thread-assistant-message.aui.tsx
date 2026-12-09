"use client";

import {
	ErrorPrimitive,
	groupPartByType,
	MessagePrimitive,
	useAuiState,
} from "@assistant-ui/react";
import type { TaskReport } from "@splates/server/plans/browser";
import { SystemTimer } from "core/time";
import {
	type FC,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	BuddyAvatar,
	BuddyStatusRow,
	LiveBuddyContext,
} from "#web/buddy-avatar.tsx";
import { useListening, useNoteSends } from "#web/buddy-listen.ts";
import { MarkdownText } from "#web/components/assistant-ui/elements/markdown-text.tsx";
import {
	Reasoning,
	ReasoningContent,
	ReasoningRoot,
	ReasoningText,
	ReasoningTrigger,
} from "#web/components/assistant-ui/elements/reasoning.aui.tsx";
import {
	ThreadComponentsContext,
	ThreadExtrasContext,
	type ThreadGroupPart,
} from "#web/components/assistant-ui/elements/thread-context.aui.ts";
import { ToolFallback } from "#web/components/assistant-ui/elements/tool-fallback.aui.tsx";
import {
	ToolGroupContent,
	ToolGroupRoot,
	ToolGroupTrigger,
} from "#web/components/assistant-ui/elements/tool-group.aui.tsx";
import { Spinner } from "#web/pending.tsx";
import { Stamp, useStamps } from "#web/stamp.tsx";
import { SAID, type Work } from "#web/work.ts";

const ASKING = ["questions", "review", "permission"];
const reasoningDuration = (timing: ThreadGroupPart["timing"]) =>
	timing?.completedAt === undefined
		? undefined
		: Math.round((timing.completedAt - timing.startedAt) / 1000);
const messageGroupBy = groupPartByType({
	reasoning: ["group-chainOfThought", "group-reasoning"],
	"tool-call": ["group-chainOfThought", "group-tool"],
	"standalone-tool-call": [],
});
type ThreadGroupKey =
	| "group-chainOfThought"
	| "group-reasoning"
	| "group-tool"
	| "group-task";
const TASK_GROUP_PATH: readonly ThreadGroupKey[] = [
	"group-chainOfThought",
	"group-task",
];
const taskAwareGroupBy = (
	part: Parameters<typeof messageGroupBy>[0],
	context?: Parameters<typeof messageGroupBy>[1],
): readonly ThreadGroupKey[] => {
	const path = messageGroupBy(part, context);
	return part.type === "tool-call" &&
		part.messages !== undefined &&
		path.length > 0 &&
		!context?.toolUIs?.[part.toolName]?.length
		? TASK_GROUP_PATH
		: path;
};
const MessageError: FC = () => {
	return (
		<MessagePrimitive.Error>
			<ErrorPrimitive.Root className="aui-message-error-root border-destructive bg-destructive/10 text-destructive dark:bg-destructive/5 mt-2 rounded-md border p-3 text-sm dark:text-red-200">
				<ErrorPrimitive.Message className="aui-message-error-message line-clamp-2" />
			</ErrorPrimitive.Root>
		</MessagePrimitive.Error>
	);
};
/** Whether assistant-ui synthesized an empty trailing reply after an unsent or queued user message. */
function isSyntheticAfterQueued(
	messages: readonly {
		role: string;
		content: readonly unknown[];
		metadata: { custom: Record<string, unknown> };
	}[],
	index: number,
): boolean {
	const entry = messages[index];
	if (entry?.role !== "assistant" || entry.content.length > 0) {
		return false;
	}
	const prev = messages[index - 1]?.metadata.custom;
	return (
		prev?.pending === true ||
		prev?.queued != null ||
		prev?.queuedPending === true
	);
}
export const AssistantMessage: FC = () => {
	const {
		AssistantText = MarkdownText,
		ToolFallback: ToolFallbackComponent = ToolFallback,
		ToolGroup,
		ReasoningGroup,
		TaskGroup: TaskGroupComponent,
	} = useContext(ThreadComponentsContext);
	const { agent } = useContext(ThreadExtrasContext);
	const groupBy = TaskGroupComponent ? taskAwareGroupBy : messageGroupBy;
	const id = useAuiState((s) => s.message.id);
	const stamps = useStamps();
	const stamped = useAuiState((s) => {
		const at = s.message.metadata.custom.at;
		return typeof at === "string" ? at : null;
	});
	const at = stamps.shown ? stamped : null;
	const isSlotOnly = useAuiState(
		(s) => s.message.metadata.custom.slot === true,
	);
	const syntheticAfterQueued = useAuiState((s) =>
		isSyntheticAfterQueued(s.thread.messages, s.message.index),
	);
	const isLatestAssistant = useAuiState((s) => {
		for (let i = s.thread.messages.length - 1; i >= 0; i--) {
			const entry = s.thread.messages[i];
			if (
				entry?.role === "assistant" &&
				entry.metadata.custom.slot !== true &&
				!isSyntheticAfterQueued(s.thread.messages, i)
			) {
				return i === s.message.index;
			}
		}
		return false;
	});
	const mergeCount = useAuiState((s) => {
		if (!isLatestAssistant) return 0;
		let count = 0;
		for (const message of s.thread.messages) {
			if (message.role !== "assistant") continue;
			for (const part of message.content) {
				if (
					part.type === "data" &&
					part.name === "report" &&
					(part.data as { report: TaskReport }).report.ending === "merged"
				) {
					count++;
				}
			}
		}
		return count;
	});
	const buddy = useMemo(
		() =>
			isLatestAssistant && agent !== undefined
				? { ...agent, track: id, mergeCount }
				: null,
		[isLatestAssistant, agent, id, mergeCount],
	);
	const listening = useListening(buddy !== null);
	useNoteSends(buddy !== null);
	const tail = useAuiState((s) => {
		const last = s.message.parts.at(-1);
		return last?.type === "text" ? last.text : null;
	});
	const streaming = useStreaming(tail);
	const sending = useAuiState(
		(s) =>
			s.thread.messages[s.message.index - 1]?.metadata.custom.pending === true,
	);
	const hasWorkingRow = useAuiState((s) =>
		s.message.parts.some(
			(part) =>
				part.type === "data" &&
				part.name === "work" &&
				(part.data as { work: Work }).work.working,
		),
	);
	const stopped = useAuiState((s) =>
		s.message.parts.some(
			(part) =>
				part.type === "data" &&
				(part.name === "stopped" || part.name === "interrupted"),
		),
	);
	const lastIsReasoning = useAuiState(
		(s) => s.message.parts.at(-1)?.type === "reasoning",
	);
	const running = useAuiState(
		(s) =>
			s.message.status?.type === "running" ||
			s.message.metadata.custom.going === true,
	);
	// A card it ended on that only the user can answer.
	const asking = useAuiState((s) =>
		s.message.parts.some(
			(part) => part.type === "data" && ASKING.includes(part.name),
		),
	);
	const outcomeKey = useAuiState((s) => {
		for (let i = s.message.parts.length - 1; i >= 0; i--) {
			const part = s.message.parts[i];
			if (part?.type === "data" && part.name === "report") {
				const report = (part.data as { report: TaskReport }).report;
				if (report.ending === "merged") {
					return report.base ? `merged:${report.base}` : "merged";
				}
				if (report.ending === "done") {
					return "done";
				}
			}
		}
		return "";
	});
	const liveRunning = running && !stopped;
	const showIndicator =
		liveRunning && !hasWorkingRow && !lastIsReasoning && !streaming && !sending;
	const showFooterBuddy = buddy !== null && !hasWorkingRow && !showIndicator;

	if (syntheticAfterQueued) {
		return null;
	}

	if (isSlotOnly) {
		return (
			<MessagePrimitive.Root
				data-slot="aui_slot-event-root"
				data-message-id={id}
				className="px-2"
			>
				<MessagePrimitive.Parts />
			</MessagePrimitive.Root>
		);
	}

	return (
		<MessagePrimitive.Root
			data-slot="aui_assistant-message-root"
			data-role="assistant"
			// Read tracking and scroll anchoring identify messages by this id.
			data-message-id={id}
			// Always laid out, never `content-visibility: auto`: a reply it skips
			// stands in at a guessed height for a frame, whenever it mounts or
			// stops being the last, and a new turn is anchored against that.
			className="fade-in slide-in-from-bottom-1 animate-in relative duration-150"
		>
			<div
				data-slot="aui_assistant-message-content"
				className="text-foreground relative px-2 leading-relaxed wrap-break-word"
			>
				<LiveBuddyContext value={buddy}>
					<MessagePrimitive.GroupedParts groupBy={groupBy} indicator="always">
						{({ part, children }) => {
							switch (part.type) {
								case "group-chainOfThought":
									return <div data-slot="aui_chain-of-thought">{children}</div>;
								case "group-task":
									return TaskGroupComponent ? (
										<TaskGroupComponent group={part} />
									) : null;
								case "group-tool":
									if (ToolGroup) {
										return <ToolGroup group={part}>{children}</ToolGroup>;
									}
									return (
										<ToolGroupRoot variant="ghost">
											<ToolGroupTrigger
												count={part.indices.length}
												active={part.status.type === "running"}
											/>
											<ToolGroupContent>{children}</ToolGroupContent>
										</ToolGroupRoot>
									);
								case "group-reasoning": {
									if (ReasoningGroup) {
										return (
											<ReasoningGroup group={part}>{children}</ReasoningGroup>
										);
									}
									const reasoningRunning = part.status.type === "running";
									return (
										<ReasoningRoot streaming={reasoningRunning}>
											<ReasoningTrigger
												active={reasoningRunning}
												duration={reasoningDuration(part.timing)}
											/>
											<ReasoningContent aria-busy={reasoningRunning}>
												<ReasoningText>{children}</ReasoningText>
											</ReasoningContent>
										</ReasoningRoot>
									);
								}
								case "text":
									return <AssistantText {...part} />;
								case "reasoning":
									return <Reasoning {...part} />;
								case "tool-call":
									return part.toolUI ?? <ToolFallbackComponent {...part} />;
								case "data":
									return part.dataRendererUI;
								case "indicator":
									return showIndicator ? <WorkingRow /> : null;
								default:
									return null;
							}
						}}
					</MessagePrimitive.GroupedParts>
				</LiveBuddyContext>
				<MessageError />
				{showFooterBuddy ? (
					liveRunning && !sending ? (
						<BuddyStatusRow agent={buddy} state="working" />
					) : outcomeKey !== "" ? (
						<BuddyStatusRow
							agent={buddy}
							state="merged"
							listening={listening}
							label={
								outcomeKey === "done"
									? "Done"
									: [
											outcomeKey.startsWith("merged:")
												? `Merged onto ${outcomeKey.slice(7)}`
												: "Merged",
											`${mergeCount} ${mergeCount === 1 ? "merge" : "merges"} here`,
										].join(" · ")
							}
						>
							{at !== null && <Stamp at={at} />}
						</BuddyStatusRow>
					) : (
						<BuddyStatusRow
							agent={buddy}
							state={asking ? "waiting" : "idle"}
							listening={listening}
							idleSince={stamped === null ? null : Date.parse(stamped)}
						>
							{at !== null && <Stamp at={at} />}
						</BuddyStatusRow>
					)
				) : (
					at !== null && <Stamp at={at} className="mt-1 block w-fit" />
				)}
			</div>
		</MessagePrimitive.Root>
	);
};
/**
 * Whether `tail`, the text ending a reply, changed within `SAID`, so it is
 * still streaming: false again once it holds still that long.
 */
function useStreaming(tail: string | null): boolean {
	const [streaming, setStreaming] = useState(false);
	const seen = useRef(tail);
	useEffect(() => {
		if (tail === null || tail === seen.current) {
			seen.current = tail;
			return;
		}
		seen.current = tail;
		setStreaming(true);
		const timer = new SystemTimer().setTimeout(() => setStreaming(false), SAID);
		return () => timer.dispose();
	}, [tail]);
	return streaming && tail !== null;
}

/**
 * The shimmering Working label under a reply while the agent's turn goes on:
 * render it for a message's `indicator` part.
 */
export const WorkingIndicator: FC = () => {
	// The text at the end of the reply, which moving means it is streaming.
	const tail = useAuiState((s) => {
		const last = s.message.parts.at(-1);
		return last?.type === "text" ? last.text : null;
	});
	const streaming = useStreaming(tail);
	const sending = useAuiState(
		(s) =>
			s.thread.messages[s.message.index - 1]?.metadata.custom.pending === true,
	);
	const labelled = useAuiState((s) => {
		const last = s.message.parts.at(-1);
		return (
			last?.type === "reasoning" ||
			s.message.parts.some(
				(part) =>
					part.type === "data" &&
					(part.name === "stopped" ||
						(part.name === "work" &&
							(part.data as { work: Work }).work.working)),
			)
		);
	});
	// Something else already says the turn works (the streaming reply or
	// reasoning, a work row saying Working), it has no turn yet, or the user
	// stopped it.
	if (labelled || streaming || sending) {
		return null;
	}
	return <WorkingRow />;
};

/**
 * The shimmering Working label, for where a reply's turn goes on with no
 * reply yet to hold it.
 */
export const WorkingRow: FC = () => {
	const buddy = useContext(LiveBuddyContext);
	return (
		<div
			data-slot="aui_assistant-message-indicator"
			role="status"
			className="mt-1 mb-5 flex items-center gap-x-2 text-muted-foreground/70 text-xs tabular-nums"
		>
			{buddy !== null && (
				<BuddyAvatar
					agent={buddy.id}
					name={buddy.name}
					state="working"
					track={buddy.track}
					mergeCount={buddy.mergeCount}
				/>
			)}
			<Spinner className="size-3.5 shrink-0" />
			<span className="min-w-0 truncate shimmer motion-reduce:animate-none">
				Working
			</span>
		</div>
	);
};
