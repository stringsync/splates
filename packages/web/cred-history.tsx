import type { CredWindow, Provider, Scope } from "@splates/server/creds";
import { type JSX, useEffect, useState } from "react";
import { credHistory } from "./api";
import { formatWindowDetail, formatWindowRange } from "./cred-policy";

type HistoryState =
	| { status: "loading" }
	| { status: "loaded"; windows: CredWindow[] }
	| { status: "error"; error: string };

/**
 * Expandable live-window diagnostic trail shared by Kept and Cleared cred rows.
 * Loads append-only windows (newest first) from `/api/creds/:name/history`; never
 * displays any secret value.
 */
export function CredHistoryPanel({
	name,
	scope,
	provider = "system",
}: {
	name: string;
	scope: Scope;
	provider?: Provider;
}): JSX.Element {
	const [state, setState] = useState<HistoryState>({ status: "loading" });

	useEffect(() => {
		let cancelled = false;
		setState({ status: "loading" });
		credHistory(name, { scope, provider })
			.then((windows) => {
				if (!cancelled) {
					setState({ status: "loaded", windows });
				}
			})
			.catch((caught: Error) => {
				if (!cancelled) {
					setState({ status: "error", error: caught.message });
				}
			});
		return () => {
			cancelled = true;
		};
	}, [name, scope, provider]);

	const windows = state.status === "loaded" ? state.windows : null;
	const error = state.status === "error" ? state.error : null;

	return (
		<section
			aria-label={`Live windows for ${name}`}
			className="flex flex-col gap-2 rounded-lg border bg-muted/30 px-3 py-2.5 text-xs"
		>
			<div className="flex items-center justify-between gap-2">
				<span className="font-medium text-[10.5px] text-muted-foreground uppercase tracking-wide">
					Live windows (diagnostic trail)
				</span>
				{windows !== null && (
					<span className="text-[11px] text-muted-foreground">
						{windows.length} total
					</span>
				)}
			</div>
			{error !== null && (
				<p role="alert" className="text-destructive text-xs">
					{error}
				</p>
			)}
			{windows === null && error === null && (
				<p className="text-muted-foreground text-xs">Loading history…</p>
			)}
			{windows !== null && windows.length === 0 && (
				<p className="text-muted-foreground text-xs">
					No live windows recorded yet.
				</p>
			)}
			{windows !== null && windows.length > 0 && (
				<ul className="flex flex-col divide-y divide-border/60">
					{windows.map((win) => (
						<li
							key={`${win.savedAt}:${win.clearedAt ?? "active"}`}
							className="flex flex-col gap-0.5 py-1.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
						>
							<code className="font-mono text-[11.5px] text-foreground">
								{formatWindowRange(win)}
							</code>
							<span className="text-[11.5px] text-muted-foreground">
								{formatWindowDetail(win)}
							</span>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
