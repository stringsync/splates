import type { Snapshot } from "@splates/server/tasks";
import type { JSX, ReactNode } from "react";
import { cn } from "#web/lib/utils.ts";
import type { MachineStatus } from "./api";
import { CheckpointRefusal, PowerBadge, useCheckpoint } from "./checkpoint";
import { OfflineBanner, useFreshness } from "./freshness";
import { ProjectSwitcher } from "./projects";
import { SystemStatus } from "./system-status";

/**
 * The head of a phone's drawer: the project switcher, with offline status,
 * active restart progress, and checkpoint refusals underneath when shown.
 */
export function AppHeader({
	name,
	offline,
}: {
	/** The project's name. */
	name: string;
	offline: boolean;
}): JSX.Element {
	const { signedOut } = useFreshness();
	return (
		<header className="flex min-w-0 shrink-0 flex-col">
			<div className="box-content flex h-(--top-bar-height) min-w-0 items-center gap-2 border-b px-4">
				<ProjectSwitcher
					name={name}
					path={false}
					servers={false}
					className="mx-0 min-w-0 max-w-full shrink"
				/>
			</div>
			{offline && !signedOut && <OfflineBanner />}
			<Restarting offline={offline} className="px-4 pb-2" />
		</header>
	);
}

/**
 * Server status shown in the desktop top bar: one quiet system indicator and
 * active restart or checkpoint feedback.
 */
export function AppStatus({
	snapshot,
	outdated,
	offline,
	machine,
}: {
	snapshot: Snapshot | null;
	outdated: string | null;
	offline: boolean;
	machine: MachineStatus | null;
}): JSX.Element {
	return (
		<>
			<SystemStatus
				snapshot={snapshot}
				outdated={outdated}
				offline={offline}
				machine={machine}
			/>
			<Restarting offline={offline} className="min-w-0" />
		</>
	);
}

/** How a restart goes, and why a checkpoint could not start, while they show. */
function Restarting({
	offline,
	className,
}: {
	offline: boolean;
	className?: string;
}): ReactNode {
	const { badge, refusal } = useCheckpoint();
	if ((offline || badge === null) && refusal === null) {
		return null;
	}
	return (
		<div className={cn("flex min-w-0 items-center gap-2", className)}>
			{!offline && <PowerBadge />}
			{/* Out of the menu that asked, which has closed. */}
			<CheckpointRefusal />
		</div>
	);
}
