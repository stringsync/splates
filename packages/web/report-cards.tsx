import { makeAssistantDataUI } from "@assistant-ui/react";
import type { TaskReport } from "@splates/server/plans";
import { type JSX, useContext } from "react";
import { CardArchive, useArchivable } from "./archive-offer";
import { cardRecord } from "./before-after";
import { BlockedLine } from "./blocked-line";
import { BlockersCard, blockersOf } from "./blockers-card";
import { Board } from "./board";
import { InMessage } from "./card-reply";
import { CardBody, CardShell, ENDINGS, reportText } from "./card-shell";
import { deferredTask, HeldBlockers, heldTask } from "./deferred-body";
import { MergedStats, useLanded } from "./merged-stats";
import { QueueSummaryAfter } from "./queue-summary-card";
import {
	hasTerminalContent,
	TerminalBody,
	terminalContent,
} from "./report-timeline";

/**
 * Renders a `data-report` part as a card: how a task ended, or as light inline
 * event lines for a deferred task whose live blockers sit in the waiting bar
 * above the composer.
 */
export const ReportUI = makeAssistantDataUI<{ report: TaskReport }>({
	name: "report",
	render: ({ data }) => (
		<InMessage>
			<ReportCard report={data.report} />
			<QueueSummaryAfter report={data.report} />
		</InMessage>
	),
});

export function ReportCard({
	report,
}: {
	report: TaskReport;
}): JSX.Element | null {
	const ending = ENDINGS[report.ending];
	const merged = report.ending === "merged";
	const removed = report.ending === "removed";
	const terminal = merged || removed || report.ending === "done";
	const text = reportText(report);
	const archivable = useArchivable(report);
	const landed = useLanded(
		merged || removed ? report.task : null,
		removed ? "removed" : "merged",
	);
	// A deferral follows the board record of its task, when it has one.
	const board = useContext(Board);
	const deferral =
		report.ending === "deferred"
			? deferredTask(board.todos, report.task)
			: null;
	// An old deferral, recorded with no why or blockers, keeps its words and
	// lets the person link what its task waits on.
	const held =
		report.ending === "deferred" && deferral === null
			? heldTask(board.todos, report.task)
			: null;
	// A merge folds the record's Before, After, and Timeline into the card.
	const record = merged ? cardRecord(landed?.outcome.outcome) : null;
	// A merge shows once its outcome is read, so it never grows a footer.
	if (landed === undefined) {
		return null;
	}
	// A deferred task with blockers draws light inline start and settlement
	// hairlines in the thread while its active blockers sit in the waiting bar
	// above the composer; an unblocked deferral renders its Back in queue or
	// Back on board card directly.
	if (deferral !== null) {
		if (blockersOf(deferral, board.todos, board.elsewhere).length === 0) {
			return (
				<BlockersCard
					task={deferral}
					label={`deferred ${report.task}`}
					note={text}
				/>
			);
		}
		return <BlockedLine report={report} task={deferral} text={text} />;
	}
	const { Icon, tone } = ending;
	const content = terminal
		? terminalContent({
				reason: report.reason,
				body: report.body,
				record,
				legacyOutcome: merged ? landed?.outcome.outcome : undefined,
			})
		: null;
	const hasTerminal = content !== null && hasTerminalContent(content);
	return (
		<div>
			<CardShell
				label={`${report.ending} ${report.task}`.trim()}
				Icon={Icon}
				title={ending.title}
				tone={tone}
				// A Done report names no task; a merge names its task and base in its header.
				task={report.task === "" ? undefined : report.task}
				base={report.base}
			>
				{terminal ? (
					hasTerminal || merged || removed || archivable ? (
						<>
							{content !== null && hasTerminal && (
								<TerminalBody content={content} />
							)}
							{(merged || removed) && (
								<MergedStats landed={landed} ruled={hasTerminal} />
							)}
							<CardArchive report={report} />
						</>
					) : undefined
				) : text === "" && held === null ? (
					archivable ? (
						<CardArchive report={report} />
					) : undefined
				) : (
					<>
						{text !== "" && (
							<CardBody text={text} lead={report.reason !== null} />
						)}
						{held !== null && <HeldBlockers task={held} />}
						<CardArchive report={report} />
					</>
				)}
			</CardShell>
		</div>
	);
}
