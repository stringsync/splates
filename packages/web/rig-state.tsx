import type { RunState } from "@splates/server/rigs/browser";
import type { JSX } from "react";
import { cn } from "./lib/utils";

/** A run's state as a dot, as the Signals list marks a signal's. */
export function RunDot({ state }: { state: RunState }): JSX.Element {
	return (
		<span
			aria-hidden
			className={cn(
				"size-2 shrink-0 rounded-full",
				state === "starting" && "bg-info ring-[3px] ring-info/25",
				state === "healthy" && "bg-success",
				state === "unhealthy" && "bg-warning ring-[3px] ring-warning/25",
				state === "stopping" &&
					"bg-muted-foreground/60 ring-[3px] ring-muted-foreground/20",
				state === "exited" && "bg-destructive",
			)}
		/>
	);
}
