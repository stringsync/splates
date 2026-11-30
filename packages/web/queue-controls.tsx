import { flagActive } from "@splates/server/governor/browser";
import type { WorkerPool } from "@splates/server/workers";
import { useReactive } from "core/react";
import { InfoIcon, PauseIcon, PlayIcon } from "lucide-react";
import type { JSX } from "react";
import { Button } from "#web/components/ui/button.tsx";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#web/components/ui/popover.tsx";
import type { GovernorEnvelope } from "./api";
import { useGovernor } from "./governor-inline";
import { LOCAL, localWorker, localWorkerOn } from "./local-worker";
import { PendingSpinner, useShowPending } from "./pending";
import { Refusal, useRefusal } from "./refusal";
import type { WorkerPoolView } from "./worker-pool";

/** What Pause holds back and what it leaves, which the ⓘ beside Pause explains when ungoverned. */
export const PAUSE_HOLDS =
	"Nothing caps how many agents run; merges take turns and agents ask before heavy work when the machine is busy. Pause holds back what splates starts on its own: the queue, automations, hooks and the groomer. Agents you start still start.";

/** Copy for the ⓘ beside Pause, reflecting whether the resource governor is active. */
export function pauseHoldsCopy(governor: GovernorEnvelope | null): string {
	if (governor !== null && flagActive(governor, "skipBusyApprovals")) {
		return "The resource governor paces starts and throttles heavy work automatically; merges take turns. Pause holds back what splates starts on its own: the queue, automations, hooks and the groomer. Agents you start still start.";
	}
	if (governor !== null && flagActive(governor, "admission")) {
		return "The resource governor paces starts; merges take turns and agents ask before heavy work when the machine is busy. Pause holds back what splates starts on its own: the queue, automations, hooks and the groomer. Agents you start still start.";
	}
	return PAUSE_HOLDS;
}

/**
 * What splates starts on its own, in the Queue page's bar: Pause, or Resume
 * while paused, and a line on how many agents run and wait.
 */
export function QueueControls({
	view,
	pool,
	waiting,
	busy = 0,
}: {
	view: WorkerPoolView;
	pool: WorkerPool;
	/** How many agents wait to start. */
	waiting: number;
	/** How many of those the machine's load holds back. */
	busy?: number;
}): JSX.Element {
	const { refusal, refuse } = useRefusal();
	const governor = useGovernor();
	const governorHeld =
		governor !== null && governor.mode === "active" ? governor.held.length : 0;
	const { writing } = useReactive(
		view,
		(each) => ({ writing: each.writing > 0 }),
		["changed"],
	);
	const shown = useShowPending(writing);
	const local = localWorker(pool);
	const paused = pausedIn(pool);
	const running = pool.held.length;
	const toggle = () => {
		const resuming = paused;
		// Resuming turns this machine's worker back on too, for one turned off
		// on the Workers page before it went.
		const write = resuming
			? local !== null && localWorkerOn(pool)
				? view.pause(false)
				: view.change(LOCAL, { paused: false, draining: false })
			: view.pause(true);
		void write.catch((error: unknown) =>
			refuse(resuming ? "Not resumed" : "Not paused", error),
		);
	};
	return (
		<section
			aria-label="queue controls"
			className="flex min-w-0 flex-col gap-1"
		>
			<div className="flex min-w-0 items-center gap-x-3">
				<span className="flex shrink-0 items-center gap-1">
					<Button
						size="xs"
						variant={paused ? "default" : "outline"}
						disabled={writing}
						aria-busy={writing}
						onClick={toggle}
					>
						{writing ? (
							<PendingSpinner shown={shown} />
						) : paused ? (
							<PlayIcon />
						) : (
							<PauseIcon />
						)}
						{paused ? "Resume" : "Pause"}
					</Button>
					<Popover>
						<PopoverTrigger
							render={
								<Button
									size="icon-xs"
									variant="ghost"
									aria-label="What Pause holds back"
									className="text-muted-foreground"
								/>
							}
						>
							<InfoIcon />
						</PopoverTrigger>
						<PopoverContent align="start" className="w-72 text-sm">
							{pauseHoldsCopy(governor)}
						</PopoverContent>
					</Popover>
				</span>
				<span
					role="status"
					className="min-w-0 truncate text-muted-foreground text-sm"
				>
					{standing({ paused, running, waiting, busy, governorHeld })}
				</span>
			</div>
			<Refusal refusal={refusal} />
		</section>
	);
}

/**
 * Whether what splates starts on its own is held back: paused, or this
 * machine's worker turned off before the Workers page went.
 */
export function pausedIn(pool: WorkerPool): boolean {
	return pool.paused || !localWorkerOn(pool);
}

/** The line beside the controls, kept to one line. */
export function standing({
	paused,
	running,
	waiting,
	busy = 0,
	governorHeld = 0,
}: {
	paused: boolean;
	/** How many agents run, every one, the person's own included. */
	running: number;
	waiting: number;
	/** How many waiting agents the legacy machine-load check holds back. */
	busy?: number;
	/** How many starts the active resource governor is holding back. */
	governorHeld?: number;
}): string {
	const agents = `${running} ${running === 1 ? "agent" : "agents"} running`;
	const line = waiting === 0 ? agents : `${agents} · ${waiting} waiting`;
	if (paused) {
		return `Paused · ${line} · yours still start`;
	}
	if (governorHeld > 0) {
		return `Governor holding ${governorHeld} back until load drops · ${line} · yours still start`;
	}
	return busy > 0
		? `Machine busy, holding ${busy} back until its load falls · ${line} · yours still start`
		: line;
}
