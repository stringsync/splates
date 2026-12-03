import type { AgentPick } from "@splates/server/models";
import { type JSX, useId } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Checkbox } from "#web/components/ui/checkbox.tsx";
import { AssigneeMenu } from "./dispatching";
import { Spinner } from "./pending";

export interface RecAutoSendControls {
	enabled: boolean;
	agent: AgentPick | null;
	cancelled: readonly string[];
	dispatched: readonly string[];
	onToggle: (enabled: boolean) => void;
	onPickAgent: (agent: AgentPick | null) => void;
	onCancelClip: (name: string) => void;
}

/**
 * Quiet opt-in toggle to send saved rec clips to an agent once processing
 * finishes, with progressive disclosure for the agent picker and inline cancel
 * rows while clips are processing.
 */
export function RecAutoSendRow({
	enabled,
	agent,
	cancelled,
	dispatched,
	processing = [],
	onToggle,
	onPickAgent,
	onCancelClip,
}: RecAutoSendControls & {
	/** Clips currently processing in `rec status`, if any. */
	processing?: readonly string[];
}): JSX.Element {
	const id = useId();
	const labelId = useId();
	const activeClips = processing.filter(
		(name) =>
			!dispatched.includes(name) && (enabled || cancelled.includes(name)),
	);

	return (
		<div className="flex flex-col gap-2.5">
			<div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-2">
				<div className="inline-flex items-center gap-2.5 text-sm">
					<Checkbox
						id={id}
						aria-labelledby={labelId}
						checked={enabled}
						onCheckedChange={(checked) => onToggle(checked === true)}
					/>
					<label
						id={labelId}
						htmlFor={id}
						className="cursor-pointer select-none"
					>
						Send to an agent when saved
					</label>
				</div>
				{enabled && (
					<AssigneeMenu
						assignee={agent}
						onPick={onPickAgent}
						auto
						label="Send to"
					/>
				)}
			</div>
			{activeClips.map((clipName) => {
				const wasCancelled = cancelled.includes(clipName);
				return (
					<div
						key={clipName}
						className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs"
					>
						<span className="flex min-w-0 flex-1 items-center gap-2 text-muted-foreground">
							<Spinner className="size-3 shrink-0" />
							<span className="leading-snug">
								Processing{" "}
								<span className="font-mono text-foreground">{clipName}</span>
								{wasCancelled ? ": send cancelled" : ": will send when saved"}
							</span>
						</span>
						{!wasCancelled && (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								className="ml-auto shrink-0"
								onClick={() => onCancelClip(clipName)}
							>
								Cancel send
							</Button>
						)}
					</div>
				);
			})}
		</div>
	);
}
