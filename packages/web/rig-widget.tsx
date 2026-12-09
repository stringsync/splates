import type { ConversationState } from "@splates/server/conversations";
import { ExternalLinkIcon, HardHatIcon } from "lucide-react";
import type { JSX } from "react";
import { RunDot } from "./rig-state";
import { useRigRuns } from "./use-rigs-running";
import { WidgetCard } from "./widget-card";

/** Opens the conversation's attached run at its public address or on the Rigs page. */
export function RigWidget({
	rig,
}: {
	rig: NonNullable<ConversationState["rig"]>;
}): JSX.Element {
	const runs = useRigRuns();
	const run = runs?.find(
		(each) => each.id === rig.id && each.startedAt === rig.startedAt,
	);
	const status = run?.state ?? (runs ? "exited" : null);
	const remote = run?.ports[0]?.remote;
	const row = "flex min-h-8 items-center gap-2 px-3 text-sm hover:bg-accent";
	return (
		<WidgetCard
			label="attached rig"
			Icon={HardHatIcon}
			title="Rig"
			aside={
				<>
					{status && <RunDot state={status} />}{" "}
					{status === null
						? "Loading"
						: {
								healthy: "Running",
								starting: "Starting",
								unhealthy: "Unhealthy",
								stopping: "Stopping",
								exited: "Stopped",
							}[status]}
				</>
			}
		>
			{remote && /^https?:\/\//i.test(remote) && status !== "exited" && (
				<a className={row} href={remote} target="_blank" rel="noreferrer">
					<span className="truncate">
						{remote.replace(/^https?:\/\//i, "")}
					</span>
					<ExternalLinkIcon className="size-3 shrink-0" />
				</a>
			)}
			{run ? (
				<a className={row} href={`#rigs/${encodeURIComponent(run.id)}`}>
					View rig in splates
				</a>
			) : (
				<span className="block px-3 py-1 text-sm text-muted-foreground">
					{rig.label}
				</span>
			)}
		</WidgetCard>
	);
}
