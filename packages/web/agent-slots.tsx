import type { SlotsSnapshot } from "@splates/server/slots";
import { MinusIcon, PlusIcon } from "lucide-react";
import { type JSX, useEffect, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { boostSlots, dismissSlotNudge, readSlots, revertSlots } from "./api";
import { notifySlots, SLOTS_CHANGED } from "./machine";
import { Refusal, useRefusal } from "./refusal";

/**
 * Reads the machine-wide slot snapshot on mount and stays in sync with any
 * slot mutation performed elsewhere in the page.
 */
export function useSlots(): SlotsSnapshot | null {
	const [slots, setSlots] = useState<SlotsSnapshot | null>(null);
	useEffect(() => {
		let live = true;
		void readSlots().then(
			(next) => {
				if (live) {
					setSlots(next);
				}
			},
			() => {},
		);
		const updated = (event: Event) => {
			setSlots((event as CustomEvent<SlotsSnapshot>).detail);
		};
		addEventListener(SLOTS_CHANGED, updated);
		return () => {
			live = false;
			removeEventListener(SLOTS_CHANGED, updated);
		};
	}, []);
	return slots;
}

/**
 * Base agent slot limit stepper (`− 8 +`) shared between the top-bar
 * popover/sheet and Settings → Agents.
 */
export function SlotStepper({
	value,
	busy = false,
	onChange,
}: {
	value: number;
	busy?: boolean;
	onChange: (next: number) => void;
}): JSX.Element {
	return (
		<div className="inline-flex shrink-0 items-center rounded-lg border bg-background shadow-2xs">
			<button
				type="button"
				aria-label="Decrease base slot limit"
				disabled={busy || value <= 1}
				onClick={() => onChange(Math.max(1, value - 1))}
				className="flex size-8 items-center justify-center rounded-l-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
			>
				<MinusIcon className="size-3.5" />
			</button>
			<span
				aria-live="polite"
				data-slot="slot-limit-value"
				className="min-w-8 select-none text-center font-medium text-sm tabular-nums"
			>
				{value}
			</span>
			<button
				type="button"
				aria-label="Increase base slot limit"
				disabled={busy}
				onClick={() => onChange(value + 1)}
				className="flex size-8 items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
			>
				<PlusIcon className="size-3.5" />
			</button>
		</div>
	);
}

/**
 * Slim dismissible boost nudge or active-boost status strip rendered directly
 * beneath the Queue controls bar.
 */
export function SlotBoostStrip({
	slots,
}: {
	slots: SlotsSnapshot | null;
}): JSX.Element | null {
	const [busy, setBusy] = useState(false);
	const { refusal, attempt } = useRefusal();

	if (slots === null || (slots.boost === 0 && slots.nudge === null)) {
		return null;
	}

	const run = async (title: string, action: () => Promise<SlotsSnapshot>) => {
		setBusy(true);
		try {
			await attempt(
				action().then((next) => {
					notifySlots(next);
				}),
				title,
			);
		} finally {
			setBusy(false);
		}
	};

	if (slots.boost > 0) {
		return (
			<div
				role="status"
				data-slot="slot-boost-strip"
				data-state="boosted"
				className="mb-2 flex flex-col gap-1.5 rounded-xl border border-blue-500/25 bg-blue-500/8 px-3.5 py-2.5 text-sm"
			>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<p className="flex min-w-0 items-center gap-2 text-xs sm:text-sm">
						<span
							aria-hidden
							className="size-1.5 shrink-0 rounded-full bg-blue-500"
						/>
						<span>
							<strong className="font-medium text-foreground">
								Boosted to {slots.effectiveLimit} slots
							</strong>{" "}
							<span className="text-muted-foreground">
								(base {slots.baseLimit} · reverts when queue drains)
							</span>
						</span>
					</p>
					<Button
						size="xs"
						variant="outline"
						disabled={busy}
						onClick={() =>
							void run("Could not revert boost", () => revertSlots())
						}
						className="shrink-0 bg-background max-sm:h-9 max-sm:px-3"
					>
						Revert to {slots.baseLimit}
					</Button>
				</div>
				<Refusal refusal={refusal} />
			</div>
		);
	}

	const nudge = slots.nudge;
	if (nudge === null) {
		return null;
	}
	const cpuPct = Math.round(nudge.cpu * 100);

	return (
		<div
			role="status"
			data-slot="slot-boost-strip"
			data-state="nudge"
			className="mb-2 flex w-full min-w-0 flex-col gap-2 rounded-xl border border-blue-500/25 bg-blue-500/6 px-3.5 py-2.5 text-sm"
		>
			<div className="flex min-w-0 items-center justify-between gap-3 max-sm:flex-col max-sm:items-stretch">
				<p className="flex min-w-0 items-baseline gap-2 whitespace-normal text-xs leading-relaxed sm:text-sm">
					<span
						aria-hidden
						className="size-1.5 shrink-0 translate-y-[-1px] rounded-full bg-blue-500"
					/>
					<span className="min-w-0 flex-1">
						<strong className="font-medium text-foreground tabular-nums">
							{slots.waiting} waiting
						</strong>{" "}
						· Mac is calm ({cpuPct}% CPU). Allow{" "}
						<strong className="font-medium text-foreground tabular-nums">
							{nudge.suggestedLimit} slots
						</strong>{" "}
						until queue drains?
					</span>
				</p>
				<div className="flex shrink-0 items-center gap-2">
					<Button
						size="xs"
						disabled={busy}
						onClick={() =>
							void run("Could not boost slots", () => boostSlots())
						}
						className="bg-blue-600 text-white hover:bg-blue-700 max-sm:h-10 max-sm:flex-1 max-sm:text-sm"
					>
						Boost to {nudge.suggestedLimit}
					</Button>
					<Button
						size="xs"
						variant="ghost"
						disabled={busy}
						onClick={() =>
							void run("Could not dismiss nudge", () => dismissSlotNudge())
						}
						className="text-muted-foreground max-sm:h-10 max-sm:border max-sm:bg-background max-sm:px-4 max-sm:text-sm"
					>
						Dismiss
					</Button>
				</div>
			</div>
			<Refusal refusal={refusal} />
		</div>
	);
}
