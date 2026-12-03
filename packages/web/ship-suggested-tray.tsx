import type {
	Currents,
	Listed,
	SuggestedRelease,
	SuggestedReleaseTarget,
	Suggestions,
} from "@splates/server/ship";
import { ArrowRightIcon } from "lucide-react";
import type { JSX } from "react";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { GalleryGrid, IconBadge } from "./gallery-card";
import { faceOf } from "./ship-pick-list";
import { nextVersion } from "./ship-version";

/**
 * Approved Variant D3 Suggested release tray rendered above the Ships target
 * list: quiet grouping frame holding small ship cards with no checkboxes or
 * order chrome, a quiet Dismiss, and one-tap jump straight to Review.
 */
export function ShipSuggestedTray({
	bundle,
	targets,
	current = {},
	suggestions = {},
	planning = false,
	dismissing = false,
	onReview,
	onDismiss,
}: {
	bundle: SuggestedRelease;
	targets: readonly Listed[];
	current?: Currents;
	suggestions?: Suggestions;
	planning?: boolean;
	dismissing?: boolean;
	onReview: () => void;
	onDismiss: () => void;
}): JSX.Element | null {
	const served = new Map(targets.map((each) => [each.plan.name, each]));
	const items = bundle.targets.flatMap((entry) => {
		const listed = served.get(entry.name);
		return listed === undefined ? [] : [{ entry, listed }];
	});
	if (items.length === 0) {
		return null;
	}
	const countLabel =
		items.length === 1 ? "1 target" : `${items.length} targets`;

	return (
		<section
			aria-label="Suggested release"
			className="flex flex-col gap-3 rounded-[14px] border border-border bg-muted/45 px-3.5 py-3.5"
		>
			<div className="flex items-center justify-between gap-3">
				{
					<h3 className="font-semibold text-[13.5px] text-foreground leading-none">
						Suggested release
					</h3>
				}
				<span className="font-medium text-muted-foreground text-xs tabular-nums sm:hidden">
					{countLabel}
				</span>
				<div className="hidden items-center gap-2 sm:flex">
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={planning || dismissing}
						className="text-muted-foreground hover:text-foreground"
						onClick={onDismiss}
					>
						Dismiss
					</Button>
					<Button
						type="button"
						size="sm"
						disabled={planning || dismissing}
						onClick={onReview}
					>
						{planning ? (
							"Planning…"
						) : (
							<>
								Review suggested ship
								<ArrowRightIcon data-icon="inline-end" />
							</>
						)}
					</Button>
				</div>
			</div>

			<GalleryGrid as="ul">
				{items.map(({ entry, listed }) => {
					const face = faceOf(listed);
					const suggestion = entry.suggestion ?? suggestions[entry.name];
					const bump = suggestion?.bump ?? listed.plan.bump;
					const now = current[entry.name];
					const nextVer = nextVersion(now, bump);
					const why = whyOf(
						entry,
						suggestion?.ready?.reason ?? suggestion?.reason,
					);
					return (
						<Card
							key={entry.name}
							render={<li />}
							className="flex min-h-[62px] min-w-0 flex-row items-center gap-3 px-3.5 py-3 shadow-none"
						>
							<IconBadge tone={face.tone}>{face.icon}</IconBadge>
							<div className="flex min-w-0 flex-1 flex-col gap-0.5">
								<span className="truncate font-semibold text-[14px] text-foreground leading-[1.3]">
									{entry.name}
								</span>
								<span className="min-h-[17px] truncate text-[12.5px] text-muted-foreground leading-[1.35]">
									{now !== undefined && nextVer !== undefined ? (
										<>
											<span className="font-medium text-foreground tabular-nums">
												{now} → {nextVer}
											</span>
											{why !== undefined && <> · {why}</>}
										</>
									) : (
										[bump, why]
											.filter((part) => part !== undefined && part !== "")
											.join(" · ")
									)}
								</span>
							</div>
						</Card>
					);
				})}
			</GalleryGrid>

			<div className="flex items-center gap-2 sm:hidden">
				<Button
					type="button"
					variant="outline"
					disabled={planning || dismissing}
					className="h-10 bg-card"
					onClick={onDismiss}
				>
					Dismiss
				</Button>
				<Button
					type="button"
					disabled={planning || dismissing}
					className="h-10 flex-1"
					onClick={onReview}
				>
					{planning ? (
						"Planning…"
					) : (
						<>
							Review suggested ship
							<ArrowRightIcon data-icon="inline-end" />
						</>
					)}
				</Button>
			</div>
		</section>
	);
}

function whyOf(
	entry: SuggestedReleaseTarget,
	fallbackReason?: string,
): string | undefined {
	if (
		entry.reason === "dependency" &&
		entry.requiredBy !== undefined &&
		entry.requiredBy.length > 0
	) {
		return `Needed by ${entry.requiredBy.map(shortTargetName).join(", ")}`;
	}
	return fallbackReason !== undefined && fallbackReason !== ""
		? fallbackReason
		: undefined;
}

function shortTargetName(name: string): string {
	return name.replace(/^@[^/]+\//, "");
}
