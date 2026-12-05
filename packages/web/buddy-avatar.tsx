import { Duration, SystemTimer } from "core/time";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { createContext, type JSX, useRef, useState } from "react";
import { cn } from "#web/lib/utils.ts";
import { AgentMark } from "./agent-icons";
import { useBuddyGaze } from "./buddy-gaze";
import { useNodding } from "./buddy-listen";
import { useMoment, useNapping } from "./buddy-motion";
import type { BuddyPose } from "./buddy-pose";
import { hopOver, landedByHop, type NextOffer } from "./next-offer";
import { Spinner } from "./pending";

const systemTimer = new SystemTimer();

/** How long Buddy's hop plays before the next conversation opens. */
const HOP = Duration.ms(350);

/** The active agent identity shown by the thread's live Buddy avatar. */
export interface ThreadAgent {
	/** The agent's id on the roster (for example, `claude` or `gemini`). */
	id: string;
	/** The agent's display name (for example, `Claude` or `Gemini`). */
	name: string;
}

/** The expressive state of Buddy C1 in a conversation thread: its pose. */
export type BuddyState = BuddyPose;

/**
 * The live Buddy in a thread: the active agent, and `track`, the key its
 * poses are remembered under across the rows it moves between, so a moment
 * plays when its pose really changes and never just because a row mounted.
 */
export interface LiveBuddy extends ThreadAgent {
	track: string;
	mergeCount?: number;
}

/**
 * Provides the active agent to the latest assistant message's live working
 * row, so the single living Buddy rides inside that row while work runs.
 */
export const LiveBuddyContext = createContext<LiveBuddy | null>(null);

/**
 * Splates' animated stacked-plate buddy wearing the active agent's colored
 * brand mark in a crisp lower-right circular corner pin (Variant C1). It
 * springs between poses as `state` changes; `passed` and `stuck` play once
 * and settle back to `working`.
 */
export function BuddyAvatar({
	agent,
	name,
	state = "idle",
	size = 32,
	watchPointer = false,
	mark,
	track,
	mergeCount = 0,
	hop = false,
	className,
}: {
	agent: string;
	name?: string;
	state?: BuddyState;
	size?: number;
	watchPointer?: boolean;
	/** What the corner pin wears instead of the agent's brand mark (sized by the caller to `size * 0.36`). */
	mark?: React.ReactNode;
	/** The live Buddy's `track`, so a pose change across rows still plays its moment. */
	track?: string;
	mergeCount?: number;
	/** Whether Buddy plays its hop, as it carries you between conversations. */
	hop?: boolean;
	className?: string;
}): JSX.Element {
	const hasMerged = mergeCount > 0;
	const self = useRef<HTMLSpanElement>(null);
	const pinSize = Math.round(size * 0.54);
	const markSize = Math.round(size * 0.36);
	const { pose, moment } = useMoment(state, track);
	const eyes = useBuddyGaze(
		watchPointer && (pose === "idle" || pose === "waiting" || pose === "offer"),
	);
	const nodding = useNodding(track !== undefined);
	return (
		<span
			ref={self}
			data-slot="buddy-avatar"
			data-state={pose}
			data-moment={moment || undefined}
			data-nod={nodding || undefined}
			data-hop={hop || undefined}
			data-agent={agent}
			aria-hidden="true"
			title={name}
			style={{ width: size, height: size }}
			className={cn(
				"relative inline-flex shrink-0 items-center justify-center select-none",
				className,
			)}
		>
			<svg
				aria-hidden="true"
				viewBox="0 0 32 32"
				fill="none"
				width={size}
				height={size}
				className="shrink-0 overflow-visible"
			>
				{hasMerged && (
					<rect
						x="4"
						y="12"
						width="24"
						height="17"
						rx="6"
						strokeWidth="1.2"
						className="fill-zinc-200 stroke-zinc-900/15 dark:fill-[#18181d] dark:stroke-white/14"
					/>
				)}
				<g transform={hasMerged ? "translate(0 -1)" : undefined}>
					<g className="buddy-body">
						<g className="buddy-inner">
							<rect
								x="4"
								y="11"
								width="24"
								height="17"
								rx="6"
								className="fill-zinc-200 stroke-zinc-900/15 dark:fill-[#18181d] dark:stroke-white/14"
								strokeWidth="1.2"
							/>
							<rect
								x="3"
								y="6"
								width="26"
								height="19"
								rx="6.5"
								className="fill-white stroke-zinc-900/22 dark:fill-[#2c2c34] dark:stroke-white/22"
								strokeWidth="1.2"
							/>
							<g
								ref={eyes}
								data-slot="buddy-eyes"
								data-expression={pose}
								className="buddy-eyes"
							>
								<rect
									x="11.8"
									y="12.2"
									width="2.8"
									height="5.6"
									rx="1.4"
									className="buddy-eye fill-zinc-900 dark:fill-[#f4f4f5]"
								/>
								<rect
									x="17.4"
									y="12.2"
									width="2.8"
									height="5.6"
									rx="1.4"
									className="buddy-eye fill-zinc-900 dark:fill-[#f4f4f5]"
								/>
							</g>
							<g
								data-slot="buddy-happy"
								className="buddy-lids stroke-zinc-900 dark:stroke-[#f4f4f5]"
								data-shown={pose === "merged" || undefined}
								strokeWidth="1.9"
								strokeLinecap="round"
							>
								<path d="M10.8 15.6c.75-1.55 2.45-1.55 3.2 0" />
								<path d="M18 15.6c.75-1.55 2.45-1.55 3.2 0" />
							</g>
							<g
								data-slot="buddy-shut"
								className="buddy-lids stroke-zinc-900 dark:stroke-[#f4f4f5]"
								data-shown={pose === "napping" || undefined}
								strokeWidth="1.7"
								strokeLinecap="round"
							>
								<path d="M11.4 15.4c.8.9 2.4.9 3.2 0" />
								<path d="M17 15.4c.8.9 2.4.9 3.2 0" />
							</g>
						</g>
					</g>
				</g>
			</svg>
			<span
				data-slot="buddy-avatar-pin"
				style={{ width: pinSize, height: pinSize }}
				className="absolute -right-0.5 -bottom-0.5 flex items-center justify-center overflow-hidden rounded-full border-[1.5px] border-background bg-white text-zinc-900 ring-1 ring-zinc-900/15 dark:bg-[#141417] dark:text-zinc-100 dark:ring-white/15"
			>
				{mark ?? (
					<AgentMark
						agent={agent}
						className="shrink-0"
						style={{ width: markSize, height: markSize }}
					/>
				)}
			</span>
		</span>
	);
}

/**
 * Compact inline status row carrying the living Buddy beside the agent's
 * current state below the latest assistant reply. An idle Buddy naps once
 * `idleSince` (epoch ms) is long past, and wakes when the user comes back.
 */
export function BuddyStatusRow({
	agent,
	state,
	label,
	idleSince = null,
	listening = false,
	next = null,
	children,
	className,
}: {
	agent: ThreadAgent & { track?: string; mergeCount?: number };
	state: BuddyState;
	/** Optional status suffix after the agent's name (such as `Merged onto main`). */
	label?: string;
	/** When the agent went idle, as epoch ms; null when unknown, so it never naps. */
	idleSince?: number | null;
	/** Whether the user is writing a reply, so Buddy turns toward the composer. */
	listening?: boolean;
	/**
	 * The next conversation waiting on you, once this one needs nothing: Buddy
	 * leans toward it and the whole row opens it.
	 */
	next?: NextOffer | null;
	/** Optional trailing metadata such as a message timestamp. */
	children?: React.ReactNode;
	className?: string;
}): JSX.Element {
	const napping = useNapping(state === "idle" && !listening, idleSince);
	const [landed] = useState(landedByHop);
	const [leaving, setLeaving] = useState(false);
	const offering = next !== null && !listening;
	const pose: BuddyState = listening
		? "listening"
		: leaving
			? "merged"
			: offering
				? "offer"
				: napping
					? "napping"
					: state;
	const leave = () => {
		if (next === null || leaving) {
			return;
		}
		hopOver();
		if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
			next.go();
			return;
		}
		setLeaving(true);
		systemTimer.setTimeout(() => next.go(), HOP);
	};
	const Row = offering ? "button" : "div";
	return (
		<Row
			data-slot="buddy-status"
			data-state={state}
			type={offering ? "button" : undefined}
			onClick={offering ? leave : undefined}
			className={cn(
				"mt-2 flex items-center gap-2 text-xs tabular-nums",
				state === "merged" ? "text-success" : "text-muted-foreground/75",
				offering && "group cursor-pointer text-left",
				className,
			)}
		>
			<BuddyAvatar
				agent={agent.id}
				name={agent.name}
				state={pose}
				track={agent.track}
				watchPointer={agent.track !== undefined}
				mergeCount={agent.mergeCount}
				hop={leaving || landed}
			/>
			{state === "working" && <Spinner className="size-3.5 shrink-0" />}
			{state === "merged" && (
				<CheckIcon aria-hidden className="size-3.5 shrink-0" />
			)}
			<span className="min-w-0 truncate">
				{label === undefined ? agent.name : `${agent.name} · ${label}`}
			</span>
			{offering ? (
				<span className="flex min-w-0 items-center gap-1.5 text-foreground">
					<span aria-hidden className="text-muted-foreground/75">
						·
					</span>
					<span className="-mr-1 min-w-0 truncate font-medium">
						Next: {next.title}
					</span>
					<ChevronRightIcon
						aria-hidden
						className="size-3.5 shrink-0 transition-transform group-hover:translate-x-0.5"
					/>
				</span>
			) : (
				children
			)}
		</Row>
	);
}
