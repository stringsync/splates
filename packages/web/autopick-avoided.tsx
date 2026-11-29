import type { Avoided } from "@splates/server/autopick";
import { BanIcon } from "lucide-react";
import { type JSX, useEffect, useState } from "react";
import { Card } from "#web/components/ui/card.tsx";
import { autopickAvoided, clearAvoided } from "./autopick-api";
import { GalleryCardAction, GalleryGrid, IconBadge } from "./gallery-card";
import { PageSection } from "./page-section";

/**
 * The models Autopick is passing over for now: the provider errors that
 * put each there, what its status page says, when it is tried again, and a
 * button to try it at once. Shows nothing while every model is healthy.
 */
export function AutopickAvoided(): JSX.Element | null {
	const [rows, setRows] = useState<Avoided[]>([]);
	useEffect(() => {
		let live = true;
		autopickAvoided().then(
			(each) => live && setRows(each),
			() => {},
		);
		return () => {
			live = false;
		};
	}, []);
	if (rows.length === 0) {
		return null;
	}
	return (
		<PageSection
			label="Avoided models"
			title={`Avoiding ${rows.length} ${rows.length === 1 ? "model" : "models"}`}
		>
			<GalleryGrid as="ul">
				{rows.map((row) => (
					<Card
						render={<li />}
						key={`${row.agent}/${row.model ?? ""}`}
						className="interactive-surface flex min-w-0 items-center gap-3 px-3.5 py-3 shadow-none"
					>
						<IconBadge tone="rose">
							<BanIcon />
						</IconBadge>
						<div className="flex min-w-0 flex-1 flex-col gap-0.5">
							<span className="truncate font-medium text-[14px] leading-[1.3]">
								{row.agent}
								{row.model === null ? "" : ` ${row.model}`}, skipped until{" "}
								{new Date(row.until).toLocaleTimeString([], {
									hour: "2-digit",
									minute: "2-digit",
								})}
							</span>
							<span className="truncate text-[12.5px] text-muted-foreground leading-[1.35]">
								{row.errors} provider {row.errors === 1 ? "error" : "errors"} in
								the last 30 minutes
								{row.last.status === null ? "" : `, last ${row.last.status}`}
								{row.incident === null ? "" : ` · status page: ${row.incident}`}
							</span>
						</div>
						<GalleryCardAction
							onClick={() =>
								void clearAvoided(row.agent, row.model).then(setRows, () => {})
							}
						>
							Use anyway
						</GalleryCardAction>
					</Card>
				))}
			</GalleryGrid>
		</PageSection>
	);
}
