import { messageOf } from "core/error";
import { LightbulbIcon } from "lucide-react";
import { type JSX, useState } from "react";
import { Button } from "#web/components/ui/button.tsx";
import { Card } from "#web/components/ui/card.tsx";
import {
	dismissAutopickImprovements,
	sendAutopickImprovements,
} from "./autopick-api";
import { GalleryCardAction, IconBadge } from "./gallery-card";
import { PageSection } from "./page-section";
import {
	refreshAutopickImprovements,
	useAutopickImprovements,
} from "./use-autopick-improvements";

/** Render on the Autopick page to offer its possible improvements to an agent, or Dismiss them; renders nothing while there are none. */
export function AutopickImprovements(): JSX.Element | null {
	// It names nothing: the board task it sends carries the lineups, cells and
	// numbers. A dismissed or sent set stays hidden until what is flagged changes.
	const improvements = useAutopickImprovements();
	const [sent, setSent] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	const [refused, setRefused] = useState<string | null>(null);
	if (sent === null && (improvements === null || improvements.count === 0)) {
		return null;
	}
	const respond = async (action: "send" | "dismiss") => {
		setBusy(true);
		setRefused(null);
		try {
			if (action === "send") {
				setSent(await sendAutopickImprovements());
			} else if (improvements !== null) {
				await dismissAutopickImprovements(improvements.key);
			}
			await refreshAutopickImprovements();
		} catch (error) {
			setRefused(messageOf(error));
		} finally {
			setBusy(false);
		}
	};
	return (
		<PageSection title="Possible improvements">
			<Card className="group/gallery-card interactive-surface flex min-w-0 items-center gap-3 px-3.5 py-3 shadow-none">
				<IconBadge tone="amber">
					<LightbulbIcon />
				</IconBadge>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<p className="m-0 truncate font-medium text-[14px] leading-[1.3]">
						Autopick found possible improvements
					</p>
					<p className="m-0 truncate text-[12.5px] text-muted-foreground leading-[1.35]">
						An agent can review them and propose changes to the rules.
					</p>
					{refused !== null && (
						<p role="alert" className="m-0 text-destructive text-xs">
							{refused}
						</p>
					)}
				</div>
				{sent === null ? (
					<>
						{/* On a desktop Dismiss shows on hover; a phone always shows it. */}
						<Button
							size="sm"
							variant="ghost"
							className="shrink-0 text-muted-foreground sm:opacity-0 sm:group-focus-within/gallery-card:opacity-100 sm:group-hover/gallery-card:opacity-100"
							disabled={busy}
							onClick={() => void respond("dismiss")}
						>
							Dismiss
						</Button>
						<GalleryCardAction
							disabled={busy}
							onClick={() => void respond("send")}
						>
							Send to agent
						</GalleryCardAction>
					</>
				) : (
					<span className="shrink-0 text-muted-foreground text-sm">
						Sent as task #{sent}
					</span>
				)}
			</Card>
		</PageSection>
	);
}
