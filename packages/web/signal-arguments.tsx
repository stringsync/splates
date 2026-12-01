import type { JSX } from "react";
import { cn } from "#web/lib/utils.ts";

/** A call's arguments as small `key: value` chips, none for a bare name. */
export function ArgumentChips({
	args,
}: {
	args: [key: string, value: string][];
}): JSX.Element | null {
	if (args.length === 0) {
		return null;
	}
	return (
		<span className="flex min-w-0 flex-wrap gap-1">
			{args.map(([key, value]) => (
				<span
					key={key}
					title={`${key}: ${value}`}
					className="max-w-48 truncate rounded border bg-muted px-1.5 font-mono text-[11px] text-muted-foreground"
				>
					{key}: {value}
				</span>
			))}
		</span>
	);
}

/** A call's arguments as a two-column table, none for a bare name. */
export function ArgumentTable({
	args,
	className,
}: {
	args: [key: string, value: string][];
	className?: string;
}): JSX.Element | null {
	if (args.length === 0) {
		return null;
	}
	return (
		<div className={cn("mx-4 mb-3", className)}>
			<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5 font-mono text-xs">
				{args.map(([key, value]) => (
					<div key={key} className="contents">
						<dt className="text-muted-foreground">{key}</dt>
						<dd className="break-all">{value}</dd>
					</div>
				))}
			</dl>
		</div>
	);
}
