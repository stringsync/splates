import {
	cleared,
	type DeferralBlocker,
	deferralBlockers,
	type TaskRecord,
} from "@splates/server/board/browser";
import type { TaskReport } from "@splates/server/plans";
import { type JSX, useContext, useState } from "react";
import { blockersOf } from "./blockers-card";
import { Board, type BoardContext } from "./board";
import { CardBody, CardShell, ENDINGS } from "./card-shell";
import { type Named, SplatesEvent, type Words } from "./splates-event";

/**
 * Light inline timeline for a blocked task: one start hairline naming only the
 * blockers (assuming the current task), with a Show toggle for what the agent
 * wrote, followed by one hairline per settled blocker counting down what is
 * left until the last blocker settles and marks the task unblocked.
 */
export function BlockedLine({
	report,
	task,
	text,
}: {
	report: TaskReport;
	task: TaskRecord;
	/** What the agent said in the report. */
	text: string;
}): JSX.Element {
	const board = useContext(Board);
	const [open, setOpen] = useState(false);
	const { Icon, tone, title } = ENDINGS.deferred;
	const blockers = blockersOf(task, board.todos, board.elsewhere);
	const settled = settledBlockers(task, blockers);
	const legacy =
		task.deferred === undefined
			? []
			: deferralBlockers(
					task,
					board.todos,
					board.elsewhere?.blockers[task.id],
				).filter((each) => each.kind !== "task");
	const noteText = text !== "" ? text : (task.deferred?.why ?? "");
	const hasDetail = noteText !== "" || legacy.length > 0;
	const startWords = startLineWords(blockers, board);
	return (
		<section aria-label={`deferred ${report.task}`}>
			<SplatesEvent
				event={{
					words: startWords,
					at: task.deferred?.at ?? null,
					act: hasDetail
						? { label: open ? "Hide" : "Show", run: () => setOpen(!open) }
						: null,
				}}
			/>
			{open && hasDetail && (
				<CardShell
					label={`blocked report ${report.task}`}
					Icon={Icon}
					title={title}
					tone={tone}
					task={report.task}
				>
					{noteText !== "" && (
						<CardBody text={noteText} lead={report.reason !== null} />
					)}
					{legacy.length > 0 && (
						<ul
							aria-label="older notes"
							className="flex flex-col gap-1 rule-t px-4 py-2.5 text-muted-foreground text-xs"
						>
							{legacy.map((each) => {
								const label =
									each.kind === "question"
										? each.text.split("\n")[0]
										: each.kind === "outside"
											? each.what
											: "";
								return <li key={`${each.kind}:${label}`}>{label}</li>;
							})}
						</ul>
					)}
				</CardShell>
			)}
			{settled.map((entry, index) => {
				const remaining = blockers.length - (index + 1);
				const done = remaining <= 0;
				const suffix = done
					? `${entry.verb} · unblocked`
					: `${entry.verb} · ${remaining} ${remaining === 1 ? "blocker" : "blockers"} left`;
				return (
					<SplatesEvent
						key={`settled:${entry.blocker.project ?? ""}:${entry.blocker.id}`}
						event={{
							mark: entry.blocker.status === "merged" || done ? "landed" : null,
							words: [blockerChip(entry.blocker, board), suffix],
							at: entry.at,
						}}
					/>
				);
			})}
			{task.takenBy !== null && (
				<SplatesEvent
					event={{
						words: ["Resumed in", { kind: "task", task: task.takenBy }],
					}}
				/>
			)}
		</section>
	);
}

type TaskBlocker = Extract<DeferralBlocker, { kind: "task" }>;

interface SettledEntry {
	blocker: TaskBlocker;
	verb: "landed" | "fired" | "removed" | "unlinked";
	at: string | null;
	order: number;
}

/** Builds the block-start hairline words without repeating the current task. */
function startLineWords(
	blockers: readonly TaskBlocker[],
	board: Pick<BoardContext, "todos">,
): Words {
	const [first, second] = blockers;
	if (blockers.length === 1 && first !== undefined) {
		return ["Blocked on", blockerChip(first, board)];
	}
	if (blockers.length === 2 && first !== undefined && second !== undefined) {
		return [
			"Blocked on",
			blockerChip(first, board),
			"and",
			blockerChip(second, board),
		];
	}
	if (blockers.length > 2) {
		return ["Blocked on", blockers.map((each) => blockerRef(each)).join(", ")];
	}
	return ["Blocked"];
}

/**
 * Every blocker of `task` that has settled, ordered chronologically when
 * timestamps exist and otherwise in landed, lost, then deferral order.
 */
function settledBlockers(
	task: TaskRecord,
	blockers: readonly TaskBlocker[],
): SettledEntry[] {
	const landed = task.blockersLanded ?? [];
	const lost = task.blockersLost ?? [];
	const entries: SettledEntry[] = [];
	blockers.forEach((blocker, deferralIndex) => {
		if (!cleared(blocker)) {
			return;
		}
		if (blocker.status === "merged") {
			const hitIndex = landed.findIndex(
				(each) => each.id === blocker.id && each.project === blocker.project,
			);
			const hit = hitIndex === -1 ? undefined : landed[hitIndex];
			entries.push({
				blocker,
				verb: hit?.fired !== undefined ? "fired" : "landed",
				at: hit?.fired?.at ?? hit?.at ?? null,
				order: hitIndex === -1 ? 10_000 + deferralIndex : hitIndex,
			});
			return;
		}
		if (blocker.status === "removed") {
			const hitIndex = lost.findIndex(
				(each) => each.id === blocker.id && each.project === blocker.project,
			);
			const hit = hitIndex === -1 ? undefined : lost[hitIndex];
			entries.push({
				blocker,
				verb: "removed",
				at: hit?.at ?? null,
				order: hitIndex === -1 ? 20_000 + deferralIndex : 1_000 + hitIndex,
			});
			return;
		}
		entries.push({
			blocker,
			verb: "unlinked",
			at: null,
			order: 30_000 + deferralIndex,
		});
	});
	return entries.sort((first, second) => {
		if (first.at !== null && second.at !== null && first.at !== second.at) {
			return Date.parse(first.at) - Date.parse(second.at);
		}
		return first.order - second.order;
	});
}

function blockerChip(
	blocker: TaskBlocker,
	board: Pick<BoardContext, "todos">,
): Named {
	const subject =
		blocker.project === undefined
			? (board.todos.find((each) => each.id === blocker.id)?.subject ??
				blocker.subject)
			: blocker.subject;
	return {
		kind: "todo",
		id: blocker.id,
		subject,
		...(blocker.project === undefined ? {} : { project: blocker.project }),
		...(blocker.slug === undefined ? {} : { slug: blocker.slug }),
	};
}

function blockerRef(blocker: TaskBlocker): string {
	if (blocker.project === undefined) {
		return `#${blocker.id}`;
	}
	const slug =
		blocker.slug ??
		blocker.project.split("/").filter(Boolean).at(-1) ??
		blocker.project;
	return `${slug}#${blocker.id}`;
}
