import type { SlotsSnapshot } from "@splates/server/slots";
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
import { LOCAL, localWorker, localWorkerOn } from "./local-worker";
import { PendingSpinner, useShowPending } from "./pending";
import { Refusal, useRefusal } from "./refusal";
import type { WorkerPoolView } from "./worker-pool-view";

/** What Pause holds back and what it leaves. */
export const PAUSE_HOLDS =
	"A soft agent slot limit holds back queued and automatic starts when full; merges take turns and agents ask before heavy work when the machine is busy. Pause holds back everything splates starts on its own: the queue, automations, hooks and the groomer. Agents you start still start.";

/**
 * What splates starts on its own, in the Queue page's bar: Pause, or Resume
 * while paused, and a line on how many agents run and wait.
 */
export function QueueControls({
	view,
	pool,
	waiting,
	slots,
}: {
	view: WorkerPoolView;
	pool: WorkerPool;
	/** How many agents wait to start. */
	waiting: number;
	/** Machine-wide soft agent slot snapshot, when available. */
	slots?: SlotsSnapshot | undefined;
}): JSX.Element {
	const { refusal, refuse } = useRefusal();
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
							{PAUSE_HOLDS}
						</PopoverContent>
					</Popover>
				</span>
				<span
					role="status"
					className="min-w-0 truncate text-muted-foreground text-sm"
				>
					{standing({ paused, running, waiting, slots })}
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
	slots,
}: {
	paused: boolean;
	/** How many agents run, every one, the person's own included. */
	running: number;
	waiting: number;
	slots?: SlotsSnapshot | undefined;
}): string {
	const totalWaiting = Math.max(waiting, slots?.waiting ?? 0);
	const agents =
		slots !== undefined
			? `${slots.active}/${slots.effectiveLimit} slots`
			: `${running} ${running === 1 ? "agent" : "agents"} running`;
	const line =
		totalWaiting === 0 ? agents : `${agents} · ${totalWaiting} waiting`;
	if (paused) {
		return `Paused · ${line} · yours still start`;
	}
	return line;
}
