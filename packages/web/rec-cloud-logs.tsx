import type { RecLogChoice } from "@splates/server/rec/browser";
import type { JSX } from "react";
import { FollowGroup, FollowRow } from "./rec-follow-group";

/**
 * Lets the person pick which of the project's `rec.logs` sources rec fetches
 * at Stop. Pass the declared `logs` and what is ticked as `chosen`, keyed
 * `logs:<name>`; `choose` hears each switch.
 */
export function RecCloudLogs({
	logs,
	error,
	chosen,
	choose,
}: {
	logs: RecLogChoice[];
	/** Why the project's `rec.logs` could not be read. */
	error?: string;
	chosen: Record<string, boolean>;
	choose: (name: string, on: boolean) => void;
}): JSX.Element | null {
	if (error !== undefined) {
		return (
			<span className="text-muted-foreground text-xs">
				Cloud logs are not offered: {error}
			</span>
		);
	}
	if (logs.length === 0) {
		return null;
	}
	return (
		<FollowGroup
			title="Cloud logs"
			note="at Stop"
			hint="Fetched at Stop for the recording's window"
			label="Cloud logs"
		>
			{logs.map((each) => (
				<FollowRow
					key={each.name}
					label={each.label ?? each.name}
					mono={each.label === undefined}
					hint={each.command}
					switchLabel={`Fetch ${each.label ?? each.name}`}
					checked={chosen[`logs:${each.name}`] ?? false}
					onCheckedChange={(next) => choose(each.name, next)}
				/>
			))}
		</FollowGroup>
	);
}
