import { SparkleIcon } from "lucide-react";
import { type JSX, type SVGProps, useId } from "react";
import { cn } from "#web/lib/utils.ts";
import { ColoredMark, hasColors } from "./agent-icons";
import { BuddyAvatar } from "./buddy-avatar";

/** What the Start menu calls the item that lets Autopick the agent. */
export const AUTOPICK_NAME = "Autopick";

/**
 * Autopick's mark, in place of an agent's, beside its name in a menu. Plain
 * like an agent's icon there; `colored` gives a spark, where an
 * agent's mark shows its maker's colors, in the blue-violet-pink gradient that
 * marks AI work across the page.
 */
export function AutoIcon({
	className,
	colored,
}: {
	className?: string;
	colored?: boolean;
}): JSX.Element {
	if (!colored) {
		return <SparkleIcon aria-hidden className={cn("size-4", className)} />;
	}
	return <ColoredSpark className={cn("size-4", className)} />;
}

/**
 * The greeting on a new Autopick conversation: the buddy wearing Autopick's
 * spark in its corner pin, floating gently while it blinks, its spark
 * twinkling now and then.
 */
export function AutopickBuddy({
	size = 44,
	className,
}: {
	size?: number;
	className?: string;
}): JSX.Element {
	const mark = Math.round(size * 0.36);
	return (
		<BuddyAvatar
			agent="auto"
			name={AUTOPICK_NAME}
			size={size}
			className={cn("buddy-greet-float", className)}
			mark={
				<ColoredSpark
					className="buddy-spark-twinkle shrink-0"
					style={{ width: mark, height: mark }}
				/>
			}
		/>
	);
}

/** Autopick's spark, in the gradient that marks AI work across the page. */
function ColoredSpark(props: SVGProps<SVGSVGElement>): JSX.Element {
	const gradient = useId();
	return (
		<SparkleIcon
			aria-hidden
			stroke={`url(#${gradient})`}
			fill={`url(#${gradient})`}
			fillOpacity={0.25}
			{...props}
		>
			<defs>
				<linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
					<stop offset="0%" stopColor="#3b82f6" />
					<stop offset="50%" stopColor="#8b5cf6" />
					<stop offset="100%" stopColor="#ec4899" />
				</linearGradient>
			</defs>
		</SparkleIcon>
	);
}

/** How far apart, on the 24 box, the split mark's halves sit either side of its slash. */
const SPLIT_GAP = 1.5;

/** The four-point star of the spark icon, on a 24 box. */
const STAR =
	"M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z";

/**
 * Shows which agent Autopick chose, beside a conversation or in its composer.
 * Use instead of the regular agent mark while Autopick is on.
 */
export function AutoAgentMark({
	agent,
	className,
}: {
	agent: string;
	className?: string;
}): JSX.Element {
	const gradient = useId();
	const clip = useId();
	if (!hasColors(agent)) {
		return <AutoIcon colored className={className} />;
	}
	if (agent === "claude" || agent === "codex") {
		const edge = 24 - SPLIT_GAP;
		return (
			<svg
				aria-hidden="true"
				viewBox="0 0 24 24"
				className={cn("size-4 shrink-0", className)}
			>
				<defs>
					<clipPath id={`${clip}auto`}>
						<polygon points={`0,0 ${edge},0 0,${edge}`} />
					</clipPath>
					<clipPath id={`${clip}agent`}>
						<polygon points={`24,${SPLIT_GAP} 24,24 ${SPLIT_GAP},24`} />
					</clipPath>
				</defs>
				<g clipPath={`url(#${clip}auto)`}>
					<ColoredSpark width={24} height={24} />
				</g>
				<g clipPath={`url(#${clip}agent)`}>
					<ColoredMark agent={agent} />
				</g>
			</svg>
		);
	}
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			className={cn("size-4 shrink-0", className)}
		>
			<defs>
				<linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
					<stop offset="0%" stopColor="#3b82f6" />
					<stop offset="50%" stopColor="#8b5cf6" />
					<stop offset="100%" stopColor="#ec4899" />
				</linearGradient>
			</defs>
			<g transform="scale(0.8)">
				<ColoredMark agent={agent} />
			</g>
			<path
				transform="translate(13 13) scale(0.46)"
				d={STAR}
				fill={`url(#${gradient})`}
				stroke="var(--background)"
				strokeWidth={2}
				paintOrder="stroke"
			/>
		</svg>
	);
}
