import { useReactive } from "core/react";
import { type JSX, useEffect, useState } from "react";
import { Card, CardList } from "#web/components/ui/card.tsx";
import { quarantined } from "./api";
import { ReadFailed } from "./countdown";
import { StackedBlocksSkeleton } from "./loading-skeleton";
import { PageSection } from "./page-section";
import { FilterPill, FilterPills } from "./page-tabs";
import { TasksByBoard } from "./stats-boards";
import { BY_MODEL } from "./stats-columns";
import { CostPerTask } from "./stats-cost";
import { StatsDecisions } from "./stats-decisions";
import { TimePerTask } from "./stats-flow";
import { PERIODS, type Row, type StatsReport } from "./stats-report";
import { TopBar } from "./top-bar";

/** Essential task stats by model over the selected period. */
export function StatsPage({ report }: { report: StatsReport }): JSX.Element {
	const {
		stats,
		error,
		empty,
		period,
		ended,
		models,
		cost,
		flow,
		boards,
		decisions,
		buckets,
		endedBefore,
	} = useReactive(
		report,
		(report) => ({
			stats: report.stats,
			error: report.error,
			empty: report.empty,
			period: report.period,
			ended: report.ended,
			models: report.models,
			cost: report.cost,
			flow: report.flow,
			boards: report.boards,
			decisions: report.decisions,
			buckets: report.buckets,
			endedBefore: report.endedBefore,
		}),
		["changed"],
	);
	// Read each time the page is shown: tasks end while it is away.
	useEffect(() => {
		void report.refresh();
	}, [report]);

	return (
		<section aria-label="stats" className="flex min-w-0 flex-col gap-6">
			<TopBar
				title="Stats"
				filters={
					<FilterPills label="Period">
						{PERIODS.map((each) => (
							<FilterPill
								key={each.id}
								active={each.id === period.id}
								onClick={() => void report.choose(each)}
							>
								{each.label}
							</FilterPill>
						))}
					</FilterPills>
				}
			/>
			{error !== null && (
				<ReadFailed error={error} onRetry={() => void report.refresh()} />
			)}
			{stats === null ? (
				error === null && (
					<StackedBlocksSkeleton label="Reading stats" blocks={3} />
				)
			) : empty ? (
				<p className="text-muted-foreground text-sm">
					No task has ended since splates started counting. Each one merged or
					removed from now on shows up here.
				</p>
			) : (
				<>
					{cost !== null && (
						<CostPerTask
							rates={cost}
							period={period}
							weekly={period.id === "all"}
						/>
					)}
					{flow !== null && (
						<TimePerTask
							rates={flow}
							period={period}
							weekly={period.id === "all"}
						/>
					)}
					{boards.length > 0 && (
						<TasksByBoard
							boards={boards}
							buckets={buckets}
							before={endedBefore}
							period={period}
							weekly={period.id === "all"}
						/>
					)}
					{decisions !== null &&
						(decisions.skipped > 0 || decisions.asked > 0) && (
							<StatsDecisions
								decisions={decisions}
								period={period}
								weekly={period.id === "all"}
							/>
						)}
					<ModelStats rows={models} />
					<QuarantinedTests />
					{stats.since && (
						<p className="text-muted-foreground text-xs">
							{ended} task{ended === 1 ? "" : "s"} ended{" "}
							{period.span === null ? "" : `in the last ${period.span}, `}
							counting since {new Date(stats.since).toLocaleDateString()}
						</p>
					)}
				</>
			)}
		</section>
	);
}

/** Essential task averages by model, visible together without horizontal scrolling. */
function ModelStats({ rows }: { rows: Row[] }): JSX.Element {
	return (
		<PageSection title="By model" as="h3">
			<Card className="px-4">
				<table
					aria-label="Task stats by model"
					className="w-full table-fixed text-xs tabular-nums sm:text-sm"
				>
					<thead className="text-muted-foreground text-xs">
						<tr className="border-b text-right">
							<th
								scope="col"
								className="w-[36%] py-2 pr-2 text-left font-normal"
							>
								Model
							</th>
							{BY_MODEL.map((column) => (
								<th
									scope="col"
									key={column.head}
									className="wrap-anywhere px-1 py-2 font-normal"
								>
									{column.head}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{rows.map((row) => (
							<tr
								key={row.name}
								className="border-b text-right last:border-0 hover:bg-surface-hover"
							>
								<th
									scope="row"
									className="wrap-anywhere py-2 pr-2 text-left font-normal"
								>
									{row.name}
								</th>
								{BY_MODEL.map((column) => (
									<td key={column.head} className="wrap-anywhere px-1 py-2">
										{column.cell(row)}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
				{rows.length === 0 && (
					<p className="py-3 text-muted-foreground text-sm">
						No tasks ended in this period.
					</p>
				)}
			</Card>
			<p className="text-muted-foreground text-xs">
				Tasks includes merges and removals. Time and cost are averages per task
				with recorded data. Duration runs from add to end; working time is the
				agent's active time. A dash means no recorded data.
			</p>
		</PageSection>
	);
}

/** The tests that keep flaking in merge gates, whose failures no longer refuse a merge. */
function QuarantinedTests(): JSX.Element | null {
	const [tests, setTests] = useState<Awaited<ReturnType<typeof quarantined>>>(
		[],
	);
	useEffect(() => {
		void quarantined().then(
			(found) => setTests(Array.isArray(found) ? found : []),
			() => {},
		);
	}, []);
	if (tests.length === 0) {
		return null;
	}
	return (
		<PageSection title="Quarantined tests" as="h3">
			<Card>
				<CardList className="text-sm *:hover:bg-surface-hover">
					{tests.map((test) => (
						<li
							key={`${test.file ?? ""}:${test.name}`}
							className="wrap-anywhere px-4 py-3"
						>
							{test.name}
							<span className="text-muted-foreground text-xs">
								{test.file === undefined ? "" : ` ${test.file}`} · flaked in{" "}
								{test.flakes} merges, last{" "}
								{new Date(test.last).toLocaleDateString()}
							</span>
						</li>
					))}
				</CardList>
			</Card>
			<p className="text-muted-foreground text-xs">
				A test that flakes in two merges within a week stops refusing merges;
				each has a task queued to fix it.
			</p>
		</PageSection>
	);
}
