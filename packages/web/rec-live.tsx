import type { RecState } from "@splates/server/rec/browser";
import { Duration, SystemTimer, SystemWallClock } from "core/time";
import { CircleCheckIcon, Mic, MicOff, MonitorIcon } from "lucide-react";
import { type JSX, useEffect, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card, CardContent, CardHeader } from "#web/components/ui/card.tsx";
import { closeRec } from "./api";
import { PageSection } from "./page-section";
import { Spinner } from "./pending";
import { type RecAutoSendControls, RecAutoSendRow } from "./rec-auto-send-row";

const systemTimer = new SystemTimer();

const wallClock = new SystemWallClock();

/** Shows the active rec session, and finishes it with Finalize session. */
export function Live({
	status,
	host,
	onClosed,
	autoSend,
}: {
	status: RecState["status"];
	host: string;
	onClosed: () => void;
	autoSend?: RecAutoSendControls;
}): JSX.Element {
	const [closing, setClosing] = useState(false);
	const [frozenElapsed, setFrozenElapsed] = useState<number | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [now, setNow] = useState(() => wallClock.now());
	useEffect(() => {
		const every = systemTimer.setInterval(
			() => setNow(wallClock.now()),
			Duration.secs(1),
		);
		return () => every.dispose();
	}, []);

	const recording = status.recording === true;
	const liveElapsed =
		recording && status.startedAt !== undefined
			? Math.max(0, Math.floor((now - status.startedAt) / 1000))
			: null;
	const elapsed = closing ? frozenElapsed : liveElapsed;
	const elapsedText =
		elapsed === null
			? "0:00"
			: `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;

	const close = async () => {
		setFrozenElapsed(liveElapsed);
		setClosing(true);
		setProblem(null);
		try {
			await closeRec();
			onClosed();
		} catch (error) {
			setProblem((error as Error).message);
			setFrozenElapsed(null);
			setClosing(false);
		}
	};

	const processing = status.processing ?? [];
	const processingNames = processing.join(", ");
	const captionTitle =
		problem !== null
			? problem
			: closing && processing.length > 0
				? `Closing Chrome and finishing ${processingNames}…`
				: undefined;

	return (
		<PageSection title="Active session">
			<Card>
				<CardHeader className="flex-nowrap items-center justify-between gap-3 py-3.5">
					<div className="flex min-w-0 flex-col gap-0.5">
						<span className="truncate font-medium font-mono text-sm">
							{status.name}
						</span>
						<span className="flex items-center gap-1.5 text-muted-foreground text-xs">
							<MonitorIcon aria-hidden className="size-3.5 shrink-0" />
							<span className="truncate">Chrome on {host}</span>
						</span>
					</div>
					{closing ? (
						<span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 font-medium text-muted-foreground text-xs">
							<Spinner className="size-3" />
							Finalizing
						</span>
					) : recording ? (
						<span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-destructive/10 px-2.5 py-1 font-medium text-destructive text-xs">
							<span
								aria-hidden
								className="size-2 rounded-full bg-destructive"
							/>
							Recording
						</span>
					) : (
						<span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 font-medium text-muted-foreground text-xs">
							<span
								aria-hidden
								className="size-2 rounded-full bg-muted-foreground/45"
							/>
							Waiting for Start
						</span>
					)}
				</CardHeader>
				<CardContent className="flex flex-col gap-4 p-4">
					<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 px-4 py-3.5">
						<div className="flex items-center gap-2.5">
							<span
								aria-hidden
								className={
									recording && !closing
										? "size-2.5 rounded-full bg-destructive shadow-[0_0_0_4px] shadow-destructive/20"
										: "size-2.5 rounded-full bg-muted-foreground/40"
								}
							/>
							<span className="font-mono font-semibold text-2xl tracking-tight tabular-nums">
								{elapsedText}
							</span>
						</div>
						{status.mic !== undefined && (
							<div className="flex items-center gap-2">
								<div
									className={
										status.mic === "on"
											? "flex h-8 items-center gap-1.5 rounded-md border bg-background px-2.5 font-medium text-foreground text-xs"
											: "flex h-8 items-center gap-1.5 rounded-md border bg-background px-2.5 font-medium text-muted-foreground text-xs"
									}
								>
									{status.mic === "on" ? (
										<Mic aria-hidden className="size-3.5" />
									) : (
										<MicOff aria-hidden className="size-3.5" />
									)}
									<span>{status.mic === "on" ? "Mic on" : "Mic off"}</span>
								</div>
							</div>
						)}
					</div>
					{autoSend !== undefined && (
						<div className="border-t pt-3">
							<RecAutoSendRow {...autoSend} processing={processing} />
						</div>
					)}
					<div className="flex flex-col gap-3">
						<div className="flex h-10 items-center sm:h-5">
							<p
								role={problem !== null ? "alert" : "status"}
								title={captionTitle}
								className={
									problem !== null
										? "line-clamp-2 text-destructive text-xs leading-5 sm:line-clamp-1"
										: "line-clamp-2 text-muted-foreground text-xs leading-5 sm:line-clamp-1"
								}
							>
								{problem !== null ? (
									problem
								) : closing ? (
									processing.length > 0 ? (
										<>
											Closing Chrome and finishing{" "}
											<span className="font-mono text-foreground/80">
												{processingNames}
											</span>
											…
										</>
									) : (
										"Closing Chrome and finalizing session…"
									)
								) : (
									"Start and stop clips in Chrome's side panel. Finalizing saves, closes Chrome, and ends rec."
								)}
							</p>
						</div>
						<Button type="button" block disabled={closing} onClick={close}>
							{closing ? (
								<>
									<Spinner className="size-4" />
									Finalizing session…
								</>
							) : (
								<>
									<CircleCheckIcon aria-hidden className="size-4" />
									Finalize session
								</>
							)}
						</Button>
					</div>
				</CardContent>
			</Card>
		</PageSection>
	);
}
